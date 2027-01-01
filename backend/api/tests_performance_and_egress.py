"""Performance overhaul, dual-resolution images, placeholder cleanup & Neon egress tests."""

import base64
import io
from unittest.mock import patch

from django.conf import settings
from django.core.management import call_command
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import RequestFactory, TestCase, override_settings
from PIL import Image
from rest_framework.test import APIClient

from .audit_utils import (
    IMAGE_OMITTED_TOKEN,
    build_field_changes,
    log_action,
    snapshot_instance,
    strip_base64_images,
)
from .cache_version import etag_matches, get_cache_version, reset_cache_versions
from .models import (
    Accessory,
    AppNotification,
    AuditLog,
    Fabric,
    FabricColor,
    FactoryBrand,
    ModelItem,
    ModelRequirement,
    Role,
    UserProfile,
)
from .models_accounting import Customer, CustomerPayment
from .models_chat import ChatConversation, ChatMessage
from .models_hr import HRAttendanceRecord, HREmployee
from .models_tasks import DelegatedTask, PersonalTask
from .storage_r2 import (
    CACHE_CONTROL,
    STOCK_PLACEHOLDER_PATTERNS,
    reset_client,
    thumb_key_for_key,
)

R2_TEST_SETTINGS = {
    'R2_ACCOUNT_ID': 'test-account',
    'R2_ACCESS_KEY_ID': 'test-key',
    'R2_SECRET_ACCESS_KEY': 'test-secret',
    'R2_BUCKET_NAME': 'test-bucket',
    'R2_PUBLIC_BASE_URL': 'https://cdn.example.com',
    'R2_ENDPOINT_URL': 'https://test-account.r2.cloudflarestorage.com',
    'R2_REGION': 'auto',
    'R2_IMAGE_MAX_UPLOAD_BYTES': 20 * 1024 * 1024,
}


def _make_high_res_jpeg(width=1600, height=1200, quality=96) -> bytes:
    img = Image.new('RGB', (width, height), (45, 90, 180))
    px = img.load()
    for y in range(0, height, 4):
        for x in range(0, width, 4):
            px[x, y] = ((x * 5) % 256, (y * 9) % 256, ((x + y) * 7) % 256)
    buf = io.BytesIO()
    img.save(buf, format='JPEG', quality=quality)
    return buf.getvalue()


def _make_data_uri(width=120, height=120) -> str:
    raw = _make_high_res_jpeg(width, height, quality=90)
    return 'data:image/jpeg;base64,' + base64.b64encode(raw).decode('ascii')


class _FakeR2Client:
    """In-memory fake S3/R2 client for testing dual-asset uploads and on-the-fly thumb write-back."""

    def __init__(self):
        self.objects = {}
        self.head_calls = 0
        self.get_calls = 0

    def put_object(self, Bucket, Key, Body, ContentType='application/octet-stream', CacheControl=''):
        self.objects[Key] = {
            'Body': bytes(Body),
            'ContentType': ContentType,
            'CacheControl': CacheControl,
        }
        return {'ETag': '"fake"'}

    def head_object(self, Bucket, Key):
        self.head_calls += 1
        if Key not in self.objects:
            raise KeyError(f'NoSuchKey: {Key}')
        entry = self.objects[Key]
        return {
            'ContentType': entry['ContentType'],
            'CacheControl': entry['CacheControl'],
            'ContentLength': len(entry['Body']),
        }

    def get_object(self, Bucket, Key):
        self.get_calls += 1
        if Key not in self.objects:
            raise KeyError(f'NoSuchKey: {Key}')
        entry = self.objects[Key]
        return {
            'Body': io.BytesIO(entry['Body']),
            'ContentType': entry['ContentType'],
            'CacheControl': entry['CacheControl'],
        }


@override_settings(**R2_TEST_SETTINGS)
class DualAssetImageTests(TestCase):
    def setUp(self):
        reset_client()
        self.client = APIClient()
        self.role = Role.objects.create(
            name='Perf Admin',
            permissions_json={
                'design_view': True,
                'design_edit': True,
                'accessories_warehouse_view': True,
                'accessories_warehouse_edit': True,
            },
        )
        self.user = UserProfile.objects.create(
            username='perf_uploader',
            real_name='Perf Uploader',
            role=self.role,
            auth_token='token-perf-uploader',
            is_active=True,
        )
        self.client.credentials(HTTP_AUTHORIZATION='Bearer token-perf-uploader')

    def tearDown(self):
        reset_client()
        super().tearDown()

    def test_upload_stores_100_percent_untouched_original_and_fast_thumbnail(self):
        fake_r2 = _FakeR2Client()
        original_bytes = _make_high_res_jpeg(1600, 1200, quality=96)
        uploaded = SimpleUploadedFile('printshop_master.jpg', original_bytes, content_type='image/jpeg')

        with patch('api.storage_r2.get_client', return_value=fake_r2):
            res = self.client.post(
                '/api/upload-image/',
                {'file': uploaded, 'folder': 'models'},
                format='multipart',
            )

        self.assertEqual(res.status_code, 201, res.content)
        payload = res.json()
        orig_key = payload['key']
        thumb_key = payload['thumb_key']

        self.assertIn(orig_key, fake_r2.objects)
        self.assertIn(thumb_key, fake_r2.objects)
        self.assertEqual(thumb_key, thumb_key_for_key(orig_key))

        # Original MUST be 100% byte-for-byte identical (zero lossy degradation).
        self.assertEqual(fake_r2.objects[orig_key]['Body'], original_bytes)
        self.assertEqual(fake_r2.objects[orig_key]['CacheControl'], CACHE_CONTROL)

        # Thumbnail MUST be resized (<= 420px longest edge) and smaller than original.
        thumb_bytes = fake_r2.objects[thumb_key]['Body']
        self.assertLess(len(thumb_bytes), len(original_bytes))
        self.assertEqual(fake_r2.objects[thumb_key]['CacheControl'], CACHE_CONTROL)
        with Image.open(io.BytesIO(thumb_bytes)) as thumb_img:
            self.assertLessEqual(max(thumb_img.size), 420)

        # With external R2_PUBLIC_BASE_URL configured, /api/media/image/ redirects (302)
        # directly to Cloudflare R2 free egress (0 image bytes through Render).
        with patch('api.storage_r2.get_client', return_value=fake_r2):
            orig_redir = self.client.get(f'/api/media/image/?key={orig_key}&variant=original')
            self.assertEqual(orig_redir.status_code, 302)
            self.assertEqual(orig_redir['Location'], f'https://cdn.example.com/{orig_key}')
            self.assertIn('max-age=86400', orig_redir['Cache-Control'])
            self.assertIn('ETag', orig_redir)

            thumb_redir = self.client.get(f'/api/media/image/?key={orig_key}&variant=thumb')
            self.assertEqual(thumb_redir.status_code, 302)
            self.assertEqual(thumb_redir['Location'], f'https://cdn.example.com/{thumb_key}')
            self.assertIn('max-age=86400', thumb_redir['Cache-Control'])

            # Conditional 304 Not Modified works before redirect as well.
            not_mod = self.client.get(
                f'/api/media/image/?key={orig_key}&variant=thumb',
                HTTP_IF_NONE_MATCH=thumb_redir['ETag'],
            )
            self.assertEqual(not_mod.status_code, 304)

        # When R2_PUBLIC_BASE_URL is empty, /api/media/image/ serves bytes directly.
        with override_settings(R2_PUBLIC_BASE_URL=''), patch('api.storage_r2.get_client', return_value=fake_r2):
            orig_resp = self.client.get(f'/api/media/image/?key={orig_key}&variant=original')
            self.assertEqual(orig_resp.status_code, 200)
            self.assertEqual(orig_resp.content, original_bytes)
            self.assertIn('immutable', orig_resp['Cache-Control'])
            self.assertIn('ETag', orig_resp)

            thumb_resp = self.client.get(f'/api/media/image/?key={orig_key}&variant=thumb')
            self.assertEqual(thumb_resp.status_code, 200)
            self.assertEqual(thumb_resp.content, thumb_bytes)
            self.assertIn('immutable', thumb_resp['Cache-Control'])

            not_mod_direct = self.client.get(
                f'/api/media/image/?key={orig_key}&variant=thumb',
                HTTP_IF_NONE_MATCH=thumb_resp['ETag'],
            )
            self.assertEqual(not_mod_direct.status_code, 304)

    def test_on_the_fly_thumbnail_generation_and_r2_write_back_for_legacy_images(self):
        fake_r2 = _FakeR2Client()
        legacy_key = 'models/2025/05/legacyphoto123.jpg'
        original_bytes = _make_high_res_jpeg(1400, 1000, quality=95)
        fake_r2.put_object('test-bucket', legacy_key, original_bytes, 'image/jpeg', CACHE_CONTROL)

        expected_thumb_key = thumb_key_for_key(legacy_key)
        self.assertNotIn(expected_thumb_key, fake_r2.objects)

        with patch('api.storage_r2.get_client', return_value=fake_r2):
            resp = self.client.get(f'/api/media/image/?key={legacy_key}&variant=thumb')

        # Legacy missing thumb is generated & written back to R2 once, then redirected to R2 CDN.
        self.assertEqual(resp.status_code, 302)
        self.assertEqual(resp['Location'], f'https://cdn.example.com/{expected_thumb_key}')
        self.assertIn('max-age=86400', resp['Cache-Control'])
        self.assertIn(expected_thumb_key, fake_r2.objects)
        stored_thumb = fake_r2.objects[expected_thumb_key]['Body']
        self.assertLess(len(stored_thumb), len(original_bytes))
        with Image.open(io.BytesIO(stored_thumb)) as thumb_img:
            self.assertLessEqual(max(thumb_img.size), 420)

        # Second request hits in-memory known-thumb cache (zero additional R2 head/get calls).
        heads_before = fake_r2.head_calls
        gets_before = fake_r2.get_calls
        with patch('api.storage_r2.get_client', return_value=fake_r2):
            resp2 = self.client.get(f'/api/media/image/?key={legacy_key}&variant=thumb')
        self.assertEqual(resp2.status_code, 302)
        self.assertEqual(resp2['Location'], f'https://cdn.example.com/{expected_thumb_key}')
        self.assertEqual(fake_r2.head_calls, heads_before)
        self.assertEqual(fake_r2.get_calls, gets_before)

        # Self-redirect loop guard: if R2_PUBLIC_BASE_URL matches request host, serve bytes directly.
        with override_settings(R2_PUBLIC_BASE_URL='http://testserver'), patch(
            'api.storage_r2.get_client', return_value=fake_r2
        ):
            direct_resp = self.client.get(f'/api/media/image/?key={legacy_key}&variant=thumb')
            self.assertEqual(direct_resp.status_code, 200)
            self.assertEqual(direct_resp.content, stored_thumb)

    def test_private_chat_and_task_keys_blocked_on_public_media_endpoint(self):
        fake_r2 = _FakeR2Client()
        with patch('api.storage_r2.get_client', return_value=fake_r2):
            r1 = self.client.get('/api/media/image/?key=chat_images/2026/12/secret.jpg&variant=thumb')
            r2 = self.client.get('/api/media/image/?key=task_images/2026/12/secret.jpg&variant=original')
            r3 = self.client.get('/api/media/image/?key=../models/2026/12/a.jpg&variant=original')
        self.assertEqual(r1.status_code, 404)
        self.assertEqual(r2.status_code, 404)
        self.assertEqual(r3.status_code, 404)

    def test_no_stock_placeholder_urls_saved_or_returned(self):
        # Create model without image -> empty string (never bearded man Unsplash URL)
        res_m = self.client.post(
            '/api/models/',
            {'model_code': 'NO-STOCK-1', 'model_type': 'أولادي', 'target_cut_quantity': 50},
            format='json',
        )
        self.assertEqual(res_m.status_code, 201, res_m.content)
        self.assertEqual(res_m.json()['image'], '')

        # Create accessory without image -> empty string (never flower Unsplash URL)
        res_a = self.client.post(
            '/api/accessories/',
            {'code': 'ACC-NO-STOCK', 'name': 'زر تجريبي', 'unit': 'قطعة', 'current_stock': 100},
            format='json',
        )
        self.assertEqual(res_a.status_code, 201, res_a.content)
        self.assertEqual(res_a.json()['image'], '')

        # Even if a legacy DB row still contains an Unsplash stock placeholder, serializer strips it.
        bearded_url = f'https://images.unsplash.com/{STOCK_PLACEHOLDER_PATTERNS[0]}?w=500'
        flower_url = f'https://images.unsplash.com/{STOCK_PLACEHOLDER_PATTERNS[1]}?w=500'
        ModelItem.objects.filter(model_code='NO-STOCK-1').update(image=bearded_url)
        Accessory.objects.filter(code='ACC-NO-STOCK').update(image=flower_url)

        state_res = self.client.get('/api/state/')
        self.assertEqual(state_res.status_code, 200)
        state = state_res.json()
        m_out = next(m for m in state['models'] if m['model_code'] == 'NO-STOCK-1')
        a_out = next(a for a in state['accessoryItems'] if a['code'] == 'ACC-NO-STOCK')
        self.assertEqual(m_out['image'], '')
        self.assertEqual(a_out['image'], '')


class StateEtagAndGzipTests(TestCase):
    def setUp(self):
        reset_cache_versions()
        self.client = APIClient()
        self.role = Role.objects.create(
            name='Etag Manager',
            permissions_json={
                'design_view': True,
                'design_edit': True,
                'tasks_personal': True,
                'tasks_delegated': True,
                'tasks_delegate': True,
            },
        )
        self.user = UserProfile.objects.create(
            username='etag_user',
            real_name='Etag User',
            role=self.role,
            auth_token='token-etag-user',
            is_active=True,
        )
        self.client.credentials(HTTP_AUTHORIZATION='Bearer token-etag-user')

    def test_gzip_middleware_is_enabled(self):
        self.assertIn('django.middleware.gzip.GZipMiddleware', settings.MIDDLEWARE)
        self.assertIn('if-none-match', [h.lower() for h in settings.CORS_ALLOW_HEADERS])
        self.assertIn('ETag', getattr(settings, 'CORS_EXPOSE_HEADERS', []))

    def test_gzip_mutated_etags_match_and_state_returns_304_with_accept_encoding_gzip(self):
        rf = RequestFactory()
        current_etag = '"state-v2-abc123"'
        for header_val in (
            '"state-v2-abc123;gzip"',
            'W/"state-v2-abc123;gzip"',
            'W/"state-v2-abc123-gzip"',
            'W/"state-v2-abc123;br"',
            'W/"state-v2-abc123-br"',
            '"other-tag", W/"state-v2-abc123;gzip"',
            '*',
        ):
            req = rf.get('/api/state/', HTTP_IF_NONE_MATCH=header_val)
            self.assertTrue(
                etag_matches(req, current_etag),
                f'Expected If-None-Match={header_val!r} to match {current_etag!r}',
            )

        non_matching = rf.get('/api/state/', HTTP_IF_NONE_MATCH='"different-tag;gzip"')
        self.assertFalse(etag_matches(non_matching, current_etag))

        # End-to-end /api/state/ with Accept-Encoding: gzip (GZipMiddleware mutates ETag).
        res1 = self.client.get('/api/state/', HTTP_ACCEPT_ENCODING='gzip')
        self.assertEqual(res1.status_code, 200)
        self.assertEqual(res1.get('Content-Encoding'), 'gzip')
        etag_gzip = res1.get('ETag')
        self.assertTrue(etag_gzip)

        # Sending back the GZip-mutated ETag MUST return 304 Not Modified (0 bytes)!
        res2 = self.client.get(
            '/api/state/',
            HTTP_ACCEPT_ENCODING='gzip',
            HTTP_IF_NONE_MATCH=etag_gzip,
        )
        self.assertEqual(res2.status_code, 304)
        self.assertEqual(len(res2.content), 0)

        # Suffix-mutated / weak proxy forms (";gzip", "-gzip", "-br") must also return 304 (0 bytes).
        raw_token = etag_gzip.lstrip('Ww/').strip().strip('"').replace(';gzip', '')
        for mutated in (
            f'"{raw_token};gzip"',
            f'W/"{raw_token};gzip"',
            f'W/"{raw_token}-br"',
        ):
            res_mut = self.client.get(
                '/api/state/',
                HTTP_ACCEPT_ENCODING='gzip',
                HTTP_IF_NONE_MATCH=mutated,
            )
            self.assertEqual(res_mut.status_code, 304, f'Failed 304 for {mutated}')
            self.assertEqual(len(res_mut.content), 0)

    def test_heartbeat_payload_diet_omits_ui_preferences(self):
        self.user.ui_preferences = {
            'nav_mode': 'cards',
            'sidebar_collapsed': False,
            'accordion_mode': True,
            'cards_layout': {'groups': [{'id': 'g1', 'items': ['design', 'cutting']}]},
        }
        self.user.save(update_fields=['ui_preferences'])
        res = self.client.get('/api/auth/heartbeat/')
        self.assertEqual(res.status_code, 200)
        online = res.json()['onlineUsers']
        self.assertTrue(online)
        row = next(u for u in online if u['username'] == self.user.username)
        for key in ('id', 'username', 'real_name', 'avatar', 'role', 'role_id', 'is_sudo', 'is_active', 'last_seen', 'last_active', 'rank_level'):
            self.assertIn(key, row)
        self.assertNotIn('ui_preferences', row)

    def test_routing_pieces_summary_omits_duplicate_steps(self):
        from .models_production import ModelRoutingGroup, ModelRoutingPiece, ModelRoutingStep

        model = ModelItem.objects.create(
            model_code='DIET-RT-1',
            model_type='أولادي',
            target_cut_quantity=100,
            routing_mode='custom',
        )
        grp = ModelRoutingGroup.objects.create(model_item=model, name='تيشرت', garment_type='shirt', sort_order=0)
        piece = ModelRoutingPiece.objects.create(model_item=model, group=grp, name='صدر', sort_order=0, current_step_index=1)
        ModelRoutingStep.objects.create(piece=piece, step_index=1, stage_key='design', cycle_number=1, label='التصميم')
        ModelRoutingStep.objects.create(piece=piece, step_index=2, stage_key='cutting', cycle_number=1, label='القص')

        res = self.client.get('/api/state/')
        self.assertEqual(res.status_code, 200)
        m_out = next(m for m in res.json()['models'] if m['model_code'] == 'DIET-RT-1')
        self.assertEqual(len(m_out['routing_pieces']), 1)
        self.assertEqual(len(m_out['routing_pieces'][0]['steps']), 2)
        self.assertEqual(len(m_out['routing_pieces_summary']), 1)
        self.assertNotIn('steps', m_out['routing_pieces_summary'][0])
        self.assertEqual(m_out['routing_pieces_summary'][0]['steps_count'], 2)
        self.assertEqual(m_out['routing_pieces_summary'][0]['stage_keys'], ['design', 'cutting'])

    def test_state_etag_304_and_immediate_invalidation_on_mutation(self):
        # 1) Cold GET -> 200 OK with ETag
        res1 = self.client.get('/api/state/')
        self.assertEqual(res1.status_code, 200)
        etag1 = res1.get('ETag')
        self.assertTrue(etag1)

        # 2) Repeat GET with If-None-Match -> 304 Not Modified (0 bytes!)
        res2 = self.client.get('/api/state/', HTTP_IF_NONE_MATCH=etag1)
        self.assertEqual(res2.status_code, 304)
        self.assertEqual(len(res2.content), 0)

        # 3) Write/Mutation (create a model) MUST immediately invalidate ETag
        create_res = self.client.post(
            '/api/models/',
            {'model_code': 'ETAG-TEST-1', 'model_type': 'أولادي', 'target_cut_quantity': 120},
            format='json',
        )
        self.assertEqual(create_res.status_code, 201, create_res.content)

        # 4) GET with stale ETag MUST return 200 OK with new ETag and fresh model data!
        res3 = self.client.get('/api/state/', HTTP_IF_NONE_MATCH=etag1)
        self.assertEqual(res3.status_code, 200)
        etag3 = res3.get('ETag')
        self.assertNotEqual(etag1, etag3)
        codes = [m['model_code'] for m in res3.json()['models']]
        self.assertIn('ETAG-TEST-1', codes)

        # 5) Repeat GET with new ETag -> 304 Not Modified again
        res4 = self.client.get('/api/state/', HTTP_IF_NONE_MATCH=etag3)
        self.assertEqual(res4.status_code, 304)

    def test_notifications_and_tasks_summary_support_etag_304(self):
        n1 = self.client.get('/api/notifications/')
        self.assertEqual(n1.status_code, 200)
        n_etag = n1.get('ETag')
        self.assertTrue(n_etag)
        n2 = self.client.get('/api/notifications/', HTTP_IF_NONE_MATCH=n_etag)
        self.assertEqual(n2.status_code, 304)

        t1 = self.client.get('/api/tasks/summary/')
        self.assertEqual(t1.status_code, 200)
        t_etag = t1.get('ETag')
        self.assertTrue(t_etag)
        t2 = self.client.get('/api/tasks/summary/', HTTP_IF_NONE_MATCH=t_etag)
        self.assertEqual(t2.status_code, 304)

    def test_notifications_etag_304_multi_worker_and_invalidates_on_new_notification(self):
        # 1) Initial GET returns 200 OK with strong ETag
        r1 = self.client.get('/api/notifications/')
        self.assertEqual(r1.status_code, 200)
        etag1 = r1.get('ETag')
        self.assertTrue(etag1)

        # 2) Simulate hitting a different Gunicorn worker whose in-memory _VERSIONS differ:
        #    reset_cache_versions() MUST NOT break 304, and heavy generators MUST NOT run on 304!
        reset_cache_versions()
        with patch('api.views_system.generate_smart_delivery_notifications') as mock_gen:
            r2 = self.client.get('/api/notifications/', HTTP_IF_NONE_MATCH=etag1)
            self.assertEqual(r2.status_code, 304)
            self.assertEqual(r2.get('ETag'), etag1)
            mock_gen.assert_not_called()

        # 3) Creating a new AppNotification for this user MUST immediately invalidate ETag -> 200 OK + new ETag
        AppNotification.objects.create(
            user=self.user,
            notification_key='task-notif-etag-fresh-1',
            title='تنبيه جديد لاختبار ETag',
            message='تم إنشاء مهمة جديدة',
            stage='tasks',
            urgency='today',
            is_read=False,
            is_dismissed=False,
        )
        r3 = self.client.get('/api/notifications/', HTTP_IF_NONE_MATCH=etag1)
        self.assertEqual(r3.status_code, 200)
        etag3 = r3.get('ETag')
        self.assertTrue(etag3)
        self.assertNotEqual(etag3, etag1)
        notif_ids = [n.get('id') for n in r3.json().get('notifications', [])]
        self.assertIn('task-notif-etag-fresh-1', notif_ids)

        # 4) Repeating with the new ETag returns 304 Not Modified again
        r4 = self.client.get('/api/notifications/', HTTP_IF_NONE_MATCH=etag3)
        self.assertEqual(r4.status_code, 304)
        self.assertEqual(r4.get('ETag'), etag3)

    def test_non_state_models_do_not_bust_state_cache_version_or_etag(self):
        # Prime /api/state/ and capture initial ETag & state cache version.
        res1 = self.client.get('/api/state/')
        self.assertEqual(res1.status_code, 200)
        etag1 = res1.get('ETag')
        self.assertTrue(etag1)
        state_ver_before = get_cache_version('state', ttl_seconds=0)

        # 1) ChatMessage (model save) must bump only 'chat', NOT 'state'.
        conv = ChatConversation.objects.create(conversation_type='direct', title='Cache Test Chat')
        ChatMessage.objects.create(
            conversation=conv,
            sender=self.user,
            sender_key=f'user:{self.user.pk}',
            sender_name=self.user.real_name,
            content='Hello cache diet',
        )
        self.assertEqual(get_cache_version('state', ttl_seconds=0), state_ver_before)

        # 2) PersonalTask (model save + HTTP POST) must NOT bust 'state'.
        PersonalTask.objects.create(owner_key=f'user:{self.user.pk}', title='Private task')
        self.assertEqual(get_cache_version('state', ttl_seconds=0), state_ver_before)
        pt_resp = self.client.post(
            '/api/tasks/personal/',
            {'title': 'Private API task'},
            format='json',
        )
        self.assertEqual(pt_resp.status_code, 201, pt_resp.content)
        self.assertEqual(get_cache_version('state', ttl_seconds=0), state_ver_before)

        # 3) AuditLog (model save + /audit-logs/client-action/ POST) must NOT bust 'state'.
        AuditLog.objects.create(
            user_name=self.user.username,
            section='الطباعة',
            action_type='print',
            action='طباعة',
            target_name='M-1',
            details='print sheet',
        )
        self.assertEqual(get_cache_version('state', ttl_seconds=0), state_ver_before)
        ca_resp = self.client.post(
            '/api/audit-logs/client-action/',
            {'section': 'القص', 'action_type': 'print', 'details': 'طباعة تجريبية'},
            format='json',
        )
        self.assertIn(ca_resp.status_code, (200, 201), ca_resp.content)
        self.assertEqual(get_cache_version('state', ttl_seconds=0), state_ver_before)

        # 4) HRAttendanceRecord must NOT bust 'state'.
        emp = HREmployee.objects.create(name='Cache Emp', employee_code='EMP-CACHE-1')
        HRAttendanceRecord.objects.create(employee=emp, status='present')
        self.assertEqual(get_cache_version('state', ttl_seconds=0), state_ver_before)

        # 5) CustomerPayment must NOT bust 'state'.
        cust = Customer.objects.create(name='Cache Customer')
        CustomerPayment.objects.create(payment_number=995001, customer=cust, amount='250.00')
        self.assertEqual(get_cache_version('state', ttl_seconds=0), state_ver_before)

        # 6) Non-blocking DelegatedTask must NOT bust 'state'.
        DelegatedTask.objects.create(
            title='Regular delegated task',
            created_by=self.user,
            created_by_key=f'user:{self.user.pk}',
            assignee=self.user,
            assignee_key=f'user:{self.user.pk}',
            blocks_model_progression=False,
        )
        self.assertEqual(get_cache_version('state', ttl_seconds=0), state_ver_before)

        # /api/state/ with original If-None-Match MUST still return 304 Not Modified (0 bytes)!
        res_304 = self.client.get('/api/state/', HTTP_IF_NONE_MATCH=etag1)
        self.assertEqual(res_304.status_code, 304)
        self.assertEqual(len(res_304.content), 0)

    def test_state_models_and_blocking_tasks_bust_state_cache_and_preserve_3_decimals(self):
        self.role.permissions_json = {
            **self.role.permissions_json,
            'fabric_warehouse_view': True,
            'fabric_warehouse_edit': True,
        }
        self.role.save()

        res1 = self.client.get('/api/state/')
        self.assertEqual(res1.status_code, 200)
        etag1 = res1.get('ETag')
        ver1 = get_cache_version('state', ttl_seconds=0)

        # 1) Creating a FabricColor MUST bump 'state' and invalidate ETag.
        fab = Fabric.objects.create(name='Single Jersey', unit='كجم')
        col = FabricColor.objects.create(fabric=fab, color_code='C-925', quantity=10.5)
        ver2 = get_cache_version('state', ttl_seconds=0)
        self.assertNotEqual(ver1, ver2)

        res2 = self.client.get('/api/state/', HTTP_IF_NONE_MATCH=etag1)
        self.assertEqual(res2.status_code, 200)
        etag2 = res2.get('ETag')
        self.assertNotEqual(etag1, etag2)

        # 2) Creating a ModelItem + 3-decimal requirement MUST bump 'state' and return 0.925 reserved.
        model = ModelItem.objects.create(
            model_code='PREC-925',
            model_type='أولادي',
            status='مرحلة التصميم',
            target_cut_quantity=100,
        )
        ModelRequirement.objects.create(
            model=model,
            color=col,
            part_name='تيشرت',
            planned_quantity=0.925,
        )
        ver3 = get_cache_version('state', ttl_seconds=0)
        self.assertNotEqual(ver2, ver3)

        res3 = self.client.get('/api/state/', HTTP_IF_NONE_MATCH=etag2)
        self.assertEqual(res3.status_code, 200)
        etag3 = res3.get('ETag')
        col_out = next(c for c in res3.json()['fabricColors'] if c['color_code'] == 'C-925')
        self.assertAlmostEqual(float(col_out['reserved_quantity']), 0.925, places=3)

        # 3) A stage-blocking DelegatedTask MUST bump 'state' when created or toggled off.
        ver_before_hold = get_cache_version('state', ttl_seconds=0)
        hold_task = DelegatedTask.objects.create(
            title='Hold stage gate',
            created_by=self.user,
            created_by_key=f'user:{self.user.pk}',
            assignee=self.user,
            assignee_key=f'user:{self.user.pk}',
            linked_model=model,
            blocks_model_progression=True,
        )
        ver_after_hold = get_cache_version('state', ttl_seconds=0)
        self.assertNotEqual(ver_before_hold, ver_after_hold)
        res4 = self.client.get('/api/state/', HTTP_IF_NONE_MATCH=etag3)
        self.assertEqual(res4.status_code, 200)

        # Toggling blocks_model_progression from True -> False must ALSO bump 'state'.
        ver_before_release = get_cache_version('state', ttl_seconds=0)
        hold_task.blocks_model_progression = False
        hold_task.save(update_fields=['blocks_model_progression'])
        self.assertNotEqual(ver_before_release, get_cache_version('state', ttl_seconds=0))

    def test_delegated_task_http_endpoints_preserve_state_304_when_non_blocking_and_on_acknowledge(self):
        model = ModelItem.objects.create(
            model_code='ETAG-TASK-M1',
            model_type='أولادي',
            status='مرحلة التصميم',
            target_cut_quantity=80,
        )

        # Prime /api/state/ and record ETag + state cache version
        res_prime = self.client.get('/api/state/')
        self.assertEqual(res_prime.status_code, 200)
        etag1 = res_prime.get('ETag')
        ver1 = get_cache_version('state', ttl_seconds=0)

        # 1) Creating a non-blocking delegated task (even linked to a model) MUST NOT bump 'state'
        res_create_nb = self.client.post(
            '/api/tasks/delegated/',
            {
                'title': 'مهمة غير موقفة',
                'assignee_id': self.user.client_id,
                'linked_model_id': model.client_id,
                'blocks_model_progression': False,
                'urgency_mode': 'not_urgent',
            },
            format='json',
        )
        self.assertEqual(res_create_nb.status_code, 201, res_create_nb.content)
        nb_id = res_create_nb.json()['id']
        self.assertEqual(get_cache_version('state', ttl_seconds=0), ver1)

        # 2) Acknowledging a non-blocking task MUST NOT bump 'state'
        res_ack_nb = self.client.post(f'/api/tasks/delegated/{nb_id}/acknowledge/')
        self.assertEqual(res_ack_nb.status_code, 200, res_ack_nb.content)
        self.assertEqual(get_cache_version('state', ttl_seconds=0), ver1)

        # 3) Completing a non-blocking task MUST NOT bump 'state'
        res_comp_nb = self.client.post(
            f'/api/tasks/delegated/{nb_id}/complete/',
            {'completion_note': 'تم'},
            format='json',
        )
        self.assertEqual(res_comp_nb.status_code, 200, res_comp_nb.content)
        self.assertEqual(get_cache_version('state', ttl_seconds=0), ver1)

        # /api/state/ with original ETag STILL returns 304 Not Modified (0 bytes)!
        res_304 = self.client.get('/api/state/', HTTP_IF_NONE_MATCH=etag1)
        self.assertEqual(res_304.status_code, 304)
        self.assertEqual(len(res_304.content), 0)

        # 4) Creating a BLOCKING delegated task MUST bump 'state'
        res_create_blk = self.client.post(
            '/api/tasks/delegated/',
            {
                'title': 'مهمة موقفة للمكن',
                'assignee_id': self.user.client_id,
                'linked_model_id': model.client_id,
                'blocks_model_progression': True,
                'blocked_stage_code': 'sewing',
                'urgency_mode': 'urgent',
            },
            format='json',
        )
        self.assertEqual(res_create_blk.status_code, 201, res_create_blk.content)
        blk_id = res_create_blk.json()['id']
        ver_after_blk_create = get_cache_version('state', ttl_seconds=0)
        self.assertNotEqual(ver_after_blk_create, ver1)

        # Re-prime /api/state/
        res_prime2 = self.client.get('/api/state/')
        self.assertEqual(res_prime2.status_code, 200)
        etag2 = res_prime2.get('ETag')
        ver2 = get_cache_version('state', ttl_seconds=0)

        # 5) Acknowledging even a BLOCKING task MUST NOT bump 'state' -> 304 Not Modified (0 bytes)!
        res_ack_blk = self.client.post(f'/api/tasks/delegated/{blk_id}/acknowledge/')
        self.assertEqual(res_ack_blk.status_code, 200, res_ack_blk.content)
        self.assertEqual(get_cache_version('state', ttl_seconds=0), ver2)
        res_304_ack = self.client.get('/api/state/', HTTP_IF_NONE_MATCH=etag2)
        self.assertEqual(res_304_ack.status_code, 304)
        self.assertEqual(len(res_304_ack.content), 0)

        # 6) Unchecking blocks_model_progression (True -> False) via PATCH MUST bump 'state'
        res_patch_unblk = self.client.patch(
            f'/api/tasks/delegated/{blk_id}/',
            {'blocks_model_progression': False},
            format='json',
        )
        self.assertEqual(res_patch_unblk.status_code, 200, res_patch_unblk.content)
        ver3 = get_cache_version('state', ttl_seconds=0)
        self.assertNotEqual(ver3, ver2)

        # 7) Closing a blocking task via close-by-delegator MUST bump 'state'
        res_blk2 = self.client.post(
            '/api/tasks/delegated/',
            {
                'title': 'مهمة موقفة للإغلاق من طرفي',
                'assignee_id': self.user.client_id,
                'linked_model_id': model.client_id,
                'blocks_model_progression': True,
                'blocked_stage_code': 'sewing',
                'urgency_mode': 'urgent',
            },
            format='json',
        )
        self.assertEqual(res_blk2.status_code, 201, res_blk2.content)
        blk2_id = res_blk2.json()['id']
        ver_before_close = get_cache_version('state', ttl_seconds=0)
        res_close = self.client.post(
            f'/api/tasks/delegated/{blk2_id}/close-by-delegator/',
            {'note': 'تم الإغلاق'},
            format='json',
        )
        self.assertEqual(res_close.status_code, 200, res_close.content)
        self.assertNotEqual(get_cache_version('state', ttl_seconds=0), ver_before_close)


class AuditBase64StripAndMigrationCommandTests(TestCase):
    def test_audit_utils_strips_base64_from_snapshots_changes_and_logs(self):
        data_uri = _make_data_uri(80, 80)

        # 1) Direct strip helper
        cleaned = strip_base64_images({'img': data_uri, 'nested': [{'old': data_uri, 'ok': 'hello'}]})
        self.assertEqual(cleaned['img'], IMAGE_OMITTED_TOKEN)
        self.assertEqual(cleaned['nested'][0]['old'], IMAGE_OMITTED_TOKEN)
        self.assertEqual(cleaned['nested'][0]['ok'], 'hello')

        # 2) snapshot_instance omits Base64
        m = ModelItem(model_code='AUDIT-B64', image=data_uri)
        snap = snapshot_instance(m)
        self.assertEqual(snap['image'], IMAGE_OMITTED_TOKEN)

        # 3) build_field_changes omits Base64
        changes = build_field_changes({'image': ''}, {'image': data_uri}, model=ModelItem)
        self.assertTrue(any(c['field'] == 'image' and c['new'] == IMAGE_OMITTED_TOKEN for c in changes))

        # 4) log_action never writes Base64 into AuditLog
        entry = log_action(
            None,
            section='التصميم',
            action_type='update',
            target_name='AUDIT-B64',
            details=f'تحديث صورة الموديل: {data_uri}',
            changes=[{'field': 'image', 'label': 'الصورة', 'old': '—', 'new': data_uri}],
        )
        self.assertIsNotNone(entry)
        entry.refresh_from_db()
        self.assertNotIn('base64,', entry.details)
        self.assertIn(IMAGE_OMITTED_TOKEN, entry.details)
        self.assertEqual(entry.changes[0]['new'], IMAGE_OMITTED_TOKEN)

    @override_settings(**R2_TEST_SETTINGS)
    def test_audit_and_migrate_base64_to_r2_dry_run_and_apply(self):
        data_uri = _make_data_uri(100, 100)
        # Insert legacy Base64 rows via bulk_create / update to bypass save() guard
        model = ModelItem.objects.create(model_code='LEGACY-B64-1', image='')
        ModelItem.objects.filter(pk=model.pk).update(image=data_uri)
        brand = FactoryBrand.objects.create(name='Legacy Brand', logo_url='')
        FactoryBrand.objects.filter(pk=brand.pk).update(logo_url=data_uri)
        audit_row = AuditLog.objects.create(
            user_name='tester',
            section='التصميم',
            action_type='update',
            action='تعديل',
            target_name='LEGACY-B64-1',
            details=f'legacy blob {data_uri}',
            changes=[{'field': 'image', 'label': 'صورة', 'old': '—', 'new': data_uri}],
        )

        # 1) --dry-run must execute cleanly without mutating DB
        out = io.StringIO()
        call_command('audit_and_migrate_base64_to_r2', '--dry-run', stdout=out)
        output = out.getvalue()
        self.assertIn('DRY-RUN', output)
        self.assertIn('model_base64=2', output)
        self.assertIn('audit_base64=1', output)

        model.refresh_from_db()
        self.assertEqual(model.image, data_uri)

        # 2) --apply migrates real Base64 images to R2 (original + thumb) and cleans AuditLog
        fake_r2 = _FakeR2Client()
        out_apply = io.StringIO()
        with patch('api.storage_r2.get_client', return_value=fake_r2):
            call_command('audit_and_migrate_base64_to_r2', '--apply', stdout=out_apply)

        model.refresh_from_db()
        brand.refresh_from_db()
        audit_row.refresh_from_db()

        self.assertTrue(model.image.startswith('https://cdn.example.com/models/'))
        self.assertTrue(brand.logo_url.startswith('https://cdn.example.com/factories/'))
        # 2 originals + 2 thumbnails = 4 objects stored in R2
        self.assertEqual(len(fake_r2.objects), 4)
        self.assertNotIn('base64,', audit_row.details)
        self.assertEqual(audit_row.changes[0]['new'], IMAGE_OMITTED_TOKEN)
