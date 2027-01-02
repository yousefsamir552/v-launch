import io
import json
import os
import socket
import tempfile
import urllib.error
from unittest.mock import patch

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import override_settings
from PIL import Image
from rest_framework import status
from rest_framework.test import APIClient, APITestCase

from .models import (
    AIUsageLog,
    Fabric,
    FabricColor,
    GlobalSettings,
    ModelItem,
    RANK_LEVEL_ONE,
    RANK_LEVEL_THREE,
    Role,
    UserProfile,
)
from .services import ensure_initial_seed
from .services_ai import (
    AIServiceError,
    generate_structured_json,
    get_ai_runtime_config,
    prepare_image_for_ai,
    test_ai_connection,
)


class _FakeHttpResponse:
    def __init__(self, payload: dict):
        self._raw = json.dumps(payload, ensure_ascii=False).encode('utf-8')

    def read(self) -> bytes:
        return self._raw

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        return False


def _make_gemini_envelope(structured_payload, *, prompt_tokens=120, output_tokens=35) -> dict:
    return {
        'candidates': [
            {
                'content': {
                    'parts': [
                        {'text': json.dumps(structured_payload, ensure_ascii=False)},
                    ]
                }
            }
        ],
        'usageMetadata': {
            'promptTokenCount': prompt_tokens,
            'candidatesTokenCount': output_tokens,
        },
    }


def _make_png_bytes(width: int, height: int, mode: str = 'RGBA') -> bytes:
    img = Image.new(mode, (width, height), (40, 120, 200, 180) if mode == 'RGBA' else (40, 120, 200))
    buf = io.BytesIO()
    img.save(buf, format='PNG')
    return buf.getvalue()


class AIServiceAndEndpointsTests(APITestCase):
    FAKE_SECRET_KEY = 'AIzaSy-TEST-SUPER-SECRET-KEY-987654321'

    def setUp(self):
        ensure_initial_seed()
        self.sudo_user = UserProfile.objects.get(username__iexact='sudo')
        self.sudo_user.auth_token = 'tok-ai-sudo'
        self.sudo_user.save(update_fields=['auth_token'])

        self.admin_role = Role.objects.create(
            name='مدير نظام AI للاختبار',
            rank_level=RANK_LEVEL_ONE,
            permissions_json={'manage_permissions': True},
        )
        self.admin_user = UserProfile.objects.create(
            username='ai_admin_user',
            real_name='مدير الذكاء الاصطناعي',
            role=self.admin_role,
            rank_level=RANK_LEVEL_ONE,
            auth_token='tok-ai-admin',
        )

        self.regular_role = Role.objects.create(
            name='موظف عادي AI للاختبار',
            rank_level=RANK_LEVEL_THREE,
            permissions_json={'design_view': True},
        )
        self.regular_user = UserProfile.objects.create(
            username='ai_regular_user',
            real_name='موظف عادي',
            role=self.regular_role,
            rank_level=RANK_LEVEL_THREE,
            auth_token='tok-ai-regular',
        )

    def _client_for(self, token: str) -> APIClient:
        client = APIClient()
        if token:
            client.credentials(HTTP_AUTHORIZATION=f'Bearer {token}')
        return client

    # =========================================================================
    # 1. Structured JSON Generation + Usage Logging + Header-Only Key Passing
    # =========================================================================
    @override_settings(
        GEMINI_API_KEY=FAKE_SECRET_KEY,
        GEMINI_DEFAULT_MODEL='gemini-2.5-flash-lite',
        GEMINI_TIMEOUT_SECONDS=20,
    )
    @patch('api.services_ai.urllib.request.urlopen')
    def test_generate_structured_json_success_and_logs_usage(self, mock_urlopen):
        captured_requests = []

        def _fake_urlopen(req, timeout=None):
            captured_requests.append((req, timeout))
            return _FakeHttpResponse(
                _make_gemini_envelope(
                    {'fabric_name': 'قطن 100%', 'weight_kg': 14.5},
                    prompt_tokens=210,
                    output_tokens=42,
                )
            )

        mock_urlopen.side_effect = _fake_urlopen
        schema = {
            'type': 'OBJECT',
            'properties': {
                'fabric_name': {'type': 'STRING'},
                'weight_kg': {'type': 'NUMBER'},
            },
            'required': ['fabric_name', 'weight_kg'],
        }
        sample_jpeg = prepare_image_for_ai(_make_png_bytes(400, 300))

        result = generate_structured_json(
            'Extract fabric info from image',
            schema,
            image_bytes=sample_jpeg,
            image_mime='image/jpeg',
            feature='model_fabric_scan',
            user=self.admin_user,
            temperature=0.0,
        )

        self.assertEqual(result, {'fabric_name': 'قطن 100%', 'weight_kg': 14.5})
        self.assertEqual(len(captured_requests), 1)
        req, timeout = captured_requests[0]
        self.assertEqual(timeout, 20)

        # Key MUST be passed via x-goog-api-key header and NEVER in URL.
        self.assertEqual(
            req.full_url,
            'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-lite:generateContent',
        )
        self.assertNotIn(self.FAKE_SECRET_KEY, req.full_url)
        self.assertEqual(req.get_header('X-goog-api-key'), self.FAKE_SECRET_KEY)

        sent_body = json.loads(req.data.decode('utf-8'))
        self.assertEqual(sent_body['generationConfig']['responseMimeType'], 'application/json')
        self.assertEqual(sent_body['generationConfig']['responseSchema'], schema)
        self.assertEqual(sent_body['generationConfig']['temperature'], 0.0)
        parts = sent_body['contents'][0]['parts']
        self.assertEqual(len(parts), 2)
        self.assertEqual(parts[1]['inline_data']['mime_type'], 'image/jpeg')
        self.assertTrue(len(parts[1]['inline_data']['data']) > 20)

        # Verify AIUsageLog persisted accurately.
        log = AIUsageLog.objects.get(feature='model_fabric_scan')
        self.assertTrue(log.success)
        self.assertEqual(log.model_name, 'gemini-2.5-flash-lite')
        self.assertEqual(log.user_id, self.admin_user.pk)
        self.assertEqual(log.input_tokens, 210)
        self.assertEqual(log.output_tokens, 42)
        self.assertEqual(log.error_code, '')
        self.assertGreaterEqual(log.latency_ms, 0)

    # =========================================================================
    # 2. Image Preparation (Downscale Large RGBA PNG -> RGB JPEG)
    # =========================================================================
    def test_prepare_image_for_ai_downscales_large_image_preserving_aspect_ratio(self):
        large_png = _make_png_bytes(3200, 1600, mode='RGBA')
        prepared_bytes = prepare_image_for_ai(large_png, max_dimension=1600)

        with Image.open(io.BytesIO(prepared_bytes)) as out_img:
            self.assertEqual(out_img.format, 'JPEG')
            self.assertEqual(out_img.mode, 'RGB')
            self.assertEqual(out_img.size, (1600, 800))

    def test_prepare_image_for_ai_rejects_corrupt_bytes(self):
        with self.assertRaises(AIServiceError) as ctx:
            prepare_image_for_ai(b'not-a-valid-image')
        self.assertEqual(ctx.exception.error_code, 'invalid_image')

    # =========================================================================
    # 3. Error Handling (Missing Key, Disabled, 429, Timeout, Invalid JSON)
    #    + Guarantee GEMINI_API_KEY Never Leaks in URL or Error Messages
    # =========================================================================
    @override_settings(GEMINI_API_KEY='')
    def test_missing_api_key_raises_safe_arabic_error_and_logs(self):
        cfg = get_ai_runtime_config()
        self.assertFalse(cfg['configured'])

        with self.assertRaises(AIServiceError) as ctx:
            generate_structured_json(
                'Hello',
                {'type': 'OBJECT', 'properties': {'status': {'type': 'STRING'}}},
                feature='cheque_scan',
                user=self.admin_user,
            )

        self.assertEqual(ctx.exception.error_code, 'not_configured')
        self.assertIn('GEMINI_API_KEY', ctx.exception.message)
        log = AIUsageLog.objects.filter(feature='cheque_scan').first()
        self.assertIsNotNone(log)
        self.assertFalse(log.success)
        self.assertEqual(log.error_code, 'not_configured')

    @override_settings(GEMINI_API_KEY=FAKE_SECRET_KEY)
    def test_disabled_ai_raises_safe_arabic_error(self):
        gs = GlobalSettings.get_solo()
        gs.ai_enabled = False
        gs.save(update_fields=['ai_enabled'])

        with self.assertRaises(AIServiceError) as ctx:
            generate_structured_json(
                'Hello',
                {'type': 'OBJECT', 'properties': {'status': {'type': 'STRING'}}},
                feature='cheque_scan',
            )

        self.assertEqual(ctx.exception.error_code, 'disabled')
        self.assertNotIn(self.FAKE_SECRET_KEY, ctx.exception.message)

    @override_settings(GEMINI_API_KEY=FAKE_SECRET_KEY)
    @patch('api.services_ai.urllib.request.urlopen')
    def test_rate_limit_429_error_is_safe_and_never_leaks_key(self, mock_urlopen):
        captured_urls = []

        def _raise_429(req, timeout=None):
            captured_urls.append(req.full_url)
            raise urllib.error.HTTPError(
                url=req.full_url,
                code=429,
                msg=f'Too Many Requests for key {self.FAKE_SECRET_KEY}',
                hdrs={},
                fp=io.BytesIO(b'{"error": {"code": 429}}'),
            )

        mock_urlopen.side_effect = _raise_429

        with self.assertRaises(AIServiceError) as ctx:
            generate_structured_json(
                'Hello',
                {'type': 'OBJECT', 'properties': {'status': {'type': 'STRING'}}},
                feature='model_fabric_scan',
                user=self.admin_user,
            )

        self.assertEqual(ctx.exception.error_code, 'rate_limited')
        self.assertIn('429', ctx.exception.message)
        self.assertNotIn(self.FAKE_SECRET_KEY, ctx.exception.message)
        self.assertEqual(len(captured_urls), 1)
        self.assertNotIn(self.FAKE_SECRET_KEY, captured_urls[0])

        log = AIUsageLog.objects.filter(feature='model_fabric_scan').first()
        self.assertIsNotNone(log)
        self.assertFalse(log.success)
        self.assertEqual(log.error_code, 'rate_limited')

    @override_settings(GEMINI_API_KEY=FAKE_SECRET_KEY)
    @patch('api.services_ai.urllib.request.urlopen')
    def test_timeout_error_is_safe_and_never_leaks_key(self, mock_urlopen):
        def _raise_timeout(req, timeout=None):
            self.assertNotIn(self.FAKE_SECRET_KEY, req.full_url)
            raise socket.timeout(f'timed out while sending {self.FAKE_SECRET_KEY}')

        mock_urlopen.side_effect = _raise_timeout

        with self.assertRaises(AIServiceError) as ctx:
            generate_structured_json(
                'Hello',
                {'type': 'OBJECT', 'properties': {'status': {'type': 'STRING'}}},
                feature='cheque_scan',
            )

        self.assertEqual(ctx.exception.error_code, 'timeout')
        self.assertIn('مهلة', ctx.exception.message)
        self.assertNotIn(self.FAKE_SECRET_KEY, ctx.exception.message)

        log = AIUsageLog.objects.filter(feature='cheque_scan').first()
        self.assertIsNotNone(log)
        self.assertFalse(log.success)
        self.assertEqual(log.error_code, 'timeout')

    @override_settings(GEMINI_API_KEY=FAKE_SECRET_KEY)
    @patch('api.services_ai.urllib.request.urlopen')
    def test_invalid_json_candidate_raises_safe_error(self, mock_urlopen):
        mock_urlopen.return_value = _FakeHttpResponse(
            {
                'candidates': [
                    {'content': {'parts': [{'text': 'NOT VALID JSON {{'}]}}
                ]
            }
        )

        with self.assertRaises(AIServiceError) as ctx:
            generate_structured_json(
                'Hello',
                {'type': 'OBJECT', 'properties': {'status': {'type': 'STRING'}}},
                feature='general',
            )

        self.assertEqual(ctx.exception.error_code, 'invalid_json')
        self.assertNotIn(self.FAKE_SECRET_KEY, ctx.exception.message)

    # =========================================================================
    # 4. API Endpoints & Strict Admin Permissions
    # =========================================================================
    @override_settings(GEMINI_API_KEY=FAKE_SECRET_KEY)
    def test_ai_endpoints_permissions_and_status_payloads(self):
        # Unauthenticated caller rejected
        unauth = self._client_for('').get('/api/ai/status/')
        self.assertIn(unauth.status_code, (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN))

        # Seed usage logs for stats verification
        AIUsageLog.objects.create(
            feature='connection_test',
            model_name='gemini-2.5-flash-lite',
            user=self.admin_user,
            success=True,
            latency_ms=300,
            input_tokens=50,
            output_tokens=10,
        )
        AIUsageLog.objects.create(
            feature='model_fabric_scan',
            model_name='gemini-2.5-flash-lite',
            user=self.admin_user,
            success=False,
            latency_ms=500,
            input_tokens=0,
            output_tokens=0,
            error_code='rate_limited',
        )

        # Regular user CAN read GET /api/ai/status/ (without stats & without secret key)
        reg_status = self._client_for(self.regular_user.auth_token).get('/api/ai/status/')
        self.assertEqual(reg_status.status_code, status.HTTP_200_OK)
        self.assertEqual(
            set(reg_status.data.keys()),
            {'configured', 'enabled', 'ready', 'model'},
        )
        self.assertNotIn('stats', reg_status.data)
        self.assertTrue(reg_status.data['configured'])
        self.assertTrue(reg_status.data['enabled'])
        self.assertTrue(reg_status.data['ready'])
        self.assertNotIn(self.FAKE_SECRET_KEY, json.dumps(reg_status.data))

        # Regular user CANNOT PATCH /api/ai/settings/ or POST /api/ai/test-connection/
        reg_patch = self._client_for(self.regular_user.auth_token).patch(
            '/api/ai/settings/',
            {'ai_enabled': False},
            format='json',
        )
        self.assertEqual(reg_patch.status_code, status.HTTP_403_FORBIDDEN)

        reg_test = self._client_for(self.regular_user.auth_token).post('/api/ai/test-connection/')
        self.assertEqual(reg_test.status_code, status.HTTP_403_FORBIDDEN)

        # Admin CAN read GET /api/ai/status/ WITH monthly stats
        admin_status = self._client_for(self.admin_user.auth_token).get('/api/ai/status/')
        self.assertEqual(admin_status.status_code, status.HTTP_200_OK)
        self.assertIn('stats', admin_status.data)
        self.assertEqual(admin_status.data['stats']['month_calls'], 2)
        self.assertEqual(admin_status.data['stats']['month_success_calls'], 1)
        self.assertEqual(admin_status.data['stats']['month_input_tokens'], 50)
        self.assertEqual(admin_status.data['stats']['month_output_tokens'], 10)
        self.assertEqual(admin_status.data['stats']['avg_latency_ms'], 400)
        self.assertNotIn(self.FAKE_SECRET_KEY, json.dumps(admin_status.data))

        # Admin CAN PATCH /api/ai/settings/
        patch_res = self._client_for(self.admin_user.auth_token).patch(
            '/api/ai/settings/',
            {'ai_enabled': False, 'ai_model': 'gemini-2.5-flash'},
            format='json',
        )
        self.assertEqual(patch_res.status_code, status.HTTP_200_OK)
        self.assertFalse(patch_res.data['enabled'])
        self.assertFalse(patch_res.data['ready'])
        self.assertEqual(patch_res.data['model'], 'gemini-2.5-flash')

        # Reject empty/invalid model name
        bad_patch = self._client_for(self.admin_user.auth_token).patch(
            '/api/ai/settings/',
            {'ai_model': '   '},
            format='json',
        )
        self.assertEqual(bad_patch.status_code, status.HTTP_400_BAD_REQUEST)

    @override_settings(GEMINI_API_KEY=FAKE_SECRET_KEY)
    @patch('api.services_ai.urllib.request.urlopen')
    def test_admin_test_connection_endpoint_and_service(self, mock_urlopen):
        mock_urlopen.return_value = _FakeHttpResponse(
            _make_gemini_envelope({'status': 'ok'}, prompt_tokens=15, output_tokens=6)
        )

        res = self._client_for(self.admin_user.auth_token).post('/api/ai/test-connection/')
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertTrue(res.data['ok'])
        self.assertEqual(res.data['model'], 'gemini-2.5-flash-lite')
        self.assertGreaterEqual(res.data['latency_ms'], 0)
        self.assertNotIn(self.FAKE_SECRET_KEY, json.dumps(res.data))

        self.assertTrue(
            AIUsageLog.objects.filter(
                feature='connection_test',
                user=self.admin_user,
                success=True,
            ).exists()
        )

    @override_settings(GEMINI_API_KEY='')
    def test_test_ai_connection_without_key_returns_ok_false(self):
        result = test_ai_connection(user=self.sudo_user)
        self.assertFalse(result['ok'])
        self.assertEqual(result['error_code'], 'not_configured')
        self.assertIn('GEMINI_API_KEY', result['message'])

    # =========================================================================
    # 5. Phase 2: Model Fabric Code Scanner (/api/ai/scan-model-fabrics/)
    # =========================================================================
    @override_settings(GEMINI_API_KEY=FAKE_SECRET_KEY)
    @patch('api.services_ai.urllib.request.urlopen')
    def test_scan_model_fabrics_uploaded_image_matching_normalization_and_dedup(self, mock_urlopen):
        designer_role = Role.objects.create(
            name='مصمم أزياء للاختبار',
            rank_level=RANK_LEVEL_THREE,
            permissions_json={'design_view': True, 'design_edit': True},
        )
        designer_user = UserProfile.objects.create(
            username='ai_designer_user',
            real_name='مصمم اختبارات',
            role=designer_role,
            rank_level=RANK_LEVEL_THREE,
            auth_token='tok-ai-designer',
        )

        shirt_fabric = Fabric.objects.create(
            name='سنجل ليكرا قطن',
            unit='كيلو',
            intended_part='shirt',
        )
        pants_fabric = Fabric.objects.create(
            name='ميلتون شتوي',
            unit='كيلو',
            intended_part='pants',
        )
        deleted_fabric = Fabric.objects.create(
            name='قماش محذوف',
            unit='كيلو',
            intended_part='shirt',
            is_deleted=True,
        )

        col_sl15 = FabricColor.objects.create(
            fabric=shirt_fabric,
            color_code='SL15',
            color_name='نبيتي',
            hex_code='#7f1d1d',
            quantity=100.0,
            reserved_quantity=25.5,
        )
        col_sm1 = FabricColor.objects.create(
            fabric=pants_fabric,
            color_code='SM1',
            color_name='رمادي غامق',
            hex_code='#475569',
            quantity=60.0,
            reserved_quantity=10.0,
        )
        FabricColor.objects.create(
            fabric=deleted_fabric,
            color_code='SX999',
            color_name='محذوف',
            quantity=50.0,
        )

        # Gemini returns spaced code "SL 15", duplicate "sl-15", leading-zero Arabic "SM ٠١", and unmatched "SX999"
        mock_urlopen.return_value = _FakeHttpResponse(
            _make_gemini_envelope(
                {
                    'items': [
                        {'code': 'SM ٠١', 'part_type': 'bottom', 'color_ar': 'رمادي', 'outfit_index': 2},
                        {'code': 'SL 15', 'part_type': 'top', 'color_ar': 'نبيتي', 'outfit_index': 1},
                        {'code': 'sl-15', 'part_type': 'top', 'color_ar': 'نبيتي', 'outfit_index': 1},
                        {'code': 'SX999', 'part_type': 'top', 'color_ar': 'سماوي', 'outfit_index': 3},
                    ]
                },
                prompt_tokens=340,
                output_tokens=88,
            )
        )

        img_file = SimpleUploadedFile('model_board.png', _make_png_bytes(1800, 1200), content_type='image/png')
        res = self._client_for(designer_user.auth_token).post(
            '/api/ai/scan-model-fabrics/',
            {'image': img_file},
            format='multipart',
        )

        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(res.data['matched_count'], 2)
        self.assertEqual(res.data['unmatched_count'], 1)
        items = res.data['items']
        self.assertEqual(len(items), 3)

        # Sorted visually by outfit_index: 1 (SL15) -> 2 (SM01->SM1) -> 3 (SX999)
        first = items[0]
        self.assertEqual(first['normalized_code'], 'SL15')
        self.assertEqual(first['part_type'], 'top')
        self.assertEqual(first['intended_part'], 'shirt')
        self.assertEqual(first['color_ar'], 'نبيتي')
        self.assertEqual(first['outfit_index'], 1)
        self.assertTrue(first['matched'])
        self.assertEqual(first['fabric_id'], shirt_fabric.client_id)
        self.assertEqual(first['fabric_name'], 'سنجل ليكرا قطن')
        self.assertEqual(first['fabric_color_id'], col_sl15.client_id)
        self.assertEqual(first['fabric_color_code'], 'SL15')
        self.assertEqual(first['available_stock'], 74.5)

        second = items[1]
        self.assertEqual(second['normalized_code'], 'SM01')
        self.assertEqual(second['part_type'], 'bottom')
        self.assertEqual(second['intended_part'], 'pants')
        self.assertTrue(second['matched'])
        self.assertEqual(second['fabric_id'], pants_fabric.client_id)
        self.assertEqual(second['fabric_color_id'], col_sm1.client_id)
        self.assertEqual(second['fabric_color_code'], 'SM1')
        self.assertEqual(second['available_stock'], 50.0)

        third = items[2]
        self.assertEqual(third['normalized_code'], 'SX999')
        self.assertFalse(third['matched'])
        self.assertEqual(third['warning'], 'الكود غير مسجل في مخزن الأقمشة')
        self.assertNotIn('fabric_id', third)

        # Verify AIUsageLog recorded with feature='model_fabric_scan'
        log = AIUsageLog.objects.filter(feature='model_fabric_scan', user=designer_user).first()
        self.assertIsNotNone(log)
        self.assertTrue(log.success)
        self.assertEqual(log.input_tokens, 340)
        self.assertEqual(log.output_tokens, 88)

    @override_settings(GEMINI_API_KEY=FAKE_SECRET_KEY, STORAGE_BACKEND='local', ACTIVE_STORAGE_BACKEND='local')
    @patch('api.services_ai.urllib.request.urlopen')
    def test_scan_model_fabrics_existing_model_id_from_saved_image(self, mock_urlopen):
        tmp_media = tempfile.mkdtemp(prefix='joneer_ai_scan_media_')
        rel_key = 'models/2027/01/test_saved_model.jpg'
        abs_path = os.path.join(tmp_media, rel_key)
        os.makedirs(os.path.dirname(abs_path), exist_ok=True)
        with open(abs_path, 'wb') as fh:
            fh.write(prepare_image_for_ai(_make_png_bytes(800, 600)))

        fabric = Fabric.objects.create(name='قطن لاكوست', unit='كيلو', intended_part='shirt')
        color = FabricColor.objects.create(
            fabric=fabric,
            color_code='SL17',
            color_name='سماوي',
            quantity=45.0,
            reserved_quantity=5.0,
        )
        model_item = ModelItem.objects.create(
            model_code='AI-SCAN-MOD-1',
            model_type='أولادي',
            image=f'/media/{rel_key}',
        )

        mock_urlopen.return_value = _FakeHttpResponse(
            _make_gemini_envelope(
                {
                    'items': [
                        {'code': 'SL17', 'part_type': 'top', 'color_ar': 'سماوي', 'outfit_index': 1},
                    ]
                },
                prompt_tokens=180,
                output_tokens=30,
            )
        )

        with override_settings(MEDIA_ROOT=tmp_media):
            res = self._client_for(self.admin_user.auth_token).post(
                '/api/ai/scan-model-fabrics/',
                {'model_id': model_item.client_id},
                format='json',
            )

        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(res.data['matched_count'], 1)
        self.assertEqual(res.data['items'][0]['fabric_color_id'], color.client_id)
        self.assertEqual(res.data['items'][0]['intended_part'], 'shirt')
        self.assertEqual(res.data['items'][0]['available_stock'], 40.0)

    @override_settings(GEMINI_API_KEY=FAKE_SECRET_KEY)
    def test_scan_model_fabrics_forbids_unauthorized_user(self):
        img_file = SimpleUploadedFile('model.png', _make_png_bytes(200, 200), content_type='image/png')

        # Regular user with design_view=True ONLY (no edit permission) MUST receive 403
        res_regular = self._client_for(self.regular_user.auth_token).post(
            '/api/ai/scan-model-fabrics/',
            {'image': img_file},
            format='multipart',
        )
        self.assertEqual(res_regular.status_code, status.HTTP_403_FORBIDDEN)

        # Unauthenticated caller rejected
        res_unauth = self._client_for('').post('/api/ai/scan-model-fabrics/', {'model_id': 'mod-1'}, format='json')
        self.assertIn(res_unauth.status_code, (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN))
