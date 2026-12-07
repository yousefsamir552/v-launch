import io
import tempfile
from unittest.mock import MagicMock, patch

from django.core.exceptions import ValidationError
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import override_settings
from PIL import Image
from rest_framework import status
from rest_framework.test import APIClient, APITestCase

from .cache_version import reset_cache_versions
from .models import (
    AuditLog,
    GlobalSettings,
    RANK_LEVEL_ONE,
    RANK_LEVEL_THREE,
    Role,
    UserProfile,
)
from .services import ensure_initial_seed
from .storage_r2 import reset_client


def _make_png_bytes(width: int = 32, height: int = 32, color=(26, 115, 232, 255)) -> bytes:
    img = Image.new('RGBA', (width, height), color)
    buf = io.BytesIO()
    img.save(buf, format='PNG')
    return buf.getvalue()


class WhiteLabelBrandingAndQrTests(APITestCase):
    def setUp(self):
        ensure_initial_seed()
        reset_cache_versions()
        reset_client()
        self.tmp_media_dir = tempfile.mkdtemp(prefix='joneer_test_branding_')

        self.sudo_user = UserProfile.objects.get(username__iexact='sudo')
        self.sudo_user.auth_token = 'tok-wl-sudo'
        self.sudo_user.save(update_fields=['auth_token'])

        self.admin_role = Role.objects.create(
            name='مدير هوية المصنع',
            rank_level=RANK_LEVEL_ONE,
            permissions_json={
                'edit_header_settings': True,
                'view_global_settings': True,
                'manage_permissions': True,
            },
        )
        self.admin_user = UserProfile.objects.create(
            username='wl_admin',
            real_name='مدير الإعدادات',
            role=self.admin_role,
            rank_level=RANK_LEVEL_ONE,
            auth_token='tok-wl-admin',
        )

        self.regular_role = Role.objects.create(
            name='موظف تشغيل عادي',
            rank_level=RANK_LEVEL_THREE,
            permissions_json={'design_view': True},
        )
        self.regular_user = UserProfile.objects.create(
            username='wl_regular',
            real_name='موظف عادي',
            role=self.regular_role,
            rank_level=RANK_LEVEL_THREE,
            auth_token='tok-wl-regular',
        )

    def _client_for(self, token: str = '') -> APIClient:
        client = APIClient()
        if token:
            client.credentials(HTTP_AUTHORIZATION=f'Bearer {token}')
        return client

    def test_public_branding_endpoint_is_open_safe_and_etag_cached(self):
        anon = self._client_for()
        res1 = anon.get('/api/branding/')
        self.assertEqual(res1.status_code, status.HTTP_200_OK)

        # Must expose ONLY the 5 safe public white-label keys (zero internal IDs / factory data).
        expected_keys = {
            'company_name',
            'company_subtitle',
            'company_logo_url',
            'company_phone',
            'company_address',
        }
        self.assertEqual(set(res1.data.keys()), expected_keys)
        self.assertNotIn('id', res1.data)
        self.assertNotIn('whatsapp_supplier_template', res1.data)
        self.assertNotIn('default_sewing_instructions', res1.data)
        self.assertNotIn('updated_by', res1.data)

        etag1 = res1.get('ETag')
        self.assertTrue(etag1)

        # Conditional GET with matching ETag returns 304 Not Modified.
        res_304 = anon.get('/api/branding/', HTTP_IF_NONE_MATCH=etag1)
        self.assertEqual(res_304.status_code, status.HTTP_304_NOT_MODIFIED)

        # Updating branding invalidates ETag immediately and returns fresh data.
        admin_client = self._client_for('tok-wl-admin')
        upd = admin_client.patch(
            '/api/branding/',
            {
                'company_name': 'مصنع النور للملابس الجاهزة',
                'company_subtitle': 'إدارة خطوط الإنتاج والجودة',
                'company_phone': '+201001234567',
                'company_address': 'العاشر من رمضان - المنطقة الصناعية الثالثة',
            },
            format='json',
        )
        self.assertEqual(upd.status_code, status.HTTP_200_OK)
        self.assertEqual(upd.data['company_name'], 'مصنع النور للملابس الجاهزة')
        self.assertEqual(upd.data['company_subtitle'], 'إدارة خطوط الإنتاج والجودة')
        self.assertEqual(upd.data['company_phone'], '+201001234567')
        self.assertEqual(upd.data['company_address'], 'العاشر من رمضان - المنطقة الصناعية الثالثة')

        # Old ETag must no longer produce 304; must return 200 with updated branding.
        res2 = anon.get('/api/branding/', HTTP_IF_NONE_MATCH=etag1)
        self.assertEqual(res2.status_code, status.HTTP_200_OK)
        self.assertEqual(res2.data['company_name'], 'مصنع النور للملابس الجاهزة')
        self.assertNotEqual(res2.get('ETag'), etag1)

        # Verify AuditLog recorded the update.
        self.assertTrue(
            AuditLog.objects.filter(
                user_id_ref=self.admin_user.client_id,
                user_name='مدير الإعدادات',
                section='الإعدادات',
                action_type='settings',
                target_name='هوية المصنع (White-Label)',
            ).exists()
        )

    def test_non_admin_and_unauthenticated_cannot_update_branding_or_logo(self):
        anon = self._client_for()
        regular = self._client_for('tok-wl-regular')

        self.assertEqual(
            anon.patch('/api/branding/', {'company_name': 'Hacked'}, format='json').status_code,
            status.HTTP_401_UNAUTHORIZED,
        )
        self.assertEqual(
            regular.patch('/api/branding/', {'company_name': 'Hacked'}, format='json').status_code,
            status.HTTP_403_FORBIDDEN,
        )

        logo_file = SimpleUploadedFile('logo.png', _make_png_bytes(), content_type='image/png')
        self.assertEqual(
            regular.post('/api/branding/logo/', {'file': logo_file}, format='multipart').status_code,
            status.HTTP_403_FORBIDDEN,
        )
        self.assertEqual(
            regular.delete('/api/branding/logo/').status_code,
            status.HTTP_403_FORBIDDEN,
        )

    def test_admin_and_sudo_can_upload_and_remove_logo_on_r2_and_base64_is_blocked(self):
        mock_s3 = MagicMock()
        r2_settings = {
            'R2_ACCOUNT_ID': 'test-account',
            'R2_ACCESS_KEY_ID': 'test-key',
            'R2_SECRET_ACCESS_KEY': 'test-secret',
            'R2_BUCKET_NAME': 'test-bucket',
            'R2_PUBLIC_BASE_URL': 'https://cdn.example.test',
        }

        admin_client = self._client_for('tok-wl-admin')
        sudo_client = self._client_for('tok-wl-sudo')
        anon = self._client_for()

        with override_settings(**r2_settings), patch('api.storage_r2.get_client', return_value=mock_s3):
            # 1) Admin uploads factory logo -> stored as R2 key in DB, returned as public CDN URL.
            png_file = SimpleUploadedFile('factory_logo.png', _make_png_bytes(), content_type='image/png')
            upload_res = admin_client.post('/api/branding/logo/', {'file': png_file}, format='multipart')
            self.assertEqual(upload_res.status_code, status.HTTP_200_OK)
            logo_key = upload_res.data.get('company_logo_key', '')
            self.assertTrue(logo_key.startswith('settings/'))
            self.assertTrue(upload_res.data['company_logo_url'].startswith('https://cdn.example.test/settings/'))
            self.assertGreaterEqual(mock_s3.put_object.call_count, 1)

            gs = GlobalSettings.get_solo()
            self.assertEqual(gs.company_logo, logo_key)
            self.assertFalse(gs.company_logo.startswith('data:image/'))

            # Public branding reflects the R2 URL immediately.
            pub = anon.get('/api/branding/')
            self.assertEqual(pub.status_code, status.HTTP_200_OK)
            self.assertEqual(pub.data['company_logo_url'], upload_res.data['company_logo_url'])

            # AuditLog recorded for admin upload.
            self.assertTrue(
                AuditLog.objects.filter(
                    user_id_ref=self.admin_user.client_id,
                    user_name='مدير الإعدادات',
                    target_name='شعار المصنع (White-Label)',
                ).exists()
            )

            # 2) Base64 payload is strictly rejected at API & model levels.
            fake_b64 = 'data:image/png;base64,' + ('A' * 200)
            b64_res = admin_client.patch(
                '/api/branding/',
                {'company_logo': fake_b64},
                format='json',
            )
            self.assertEqual(b64_res.status_code, status.HTTP_400_BAD_REQUEST)

            gs.company_logo = fake_b64
            with self.assertRaises(ValidationError):
                gs.save()

            # 3) Sudo can also update branding and delete the logo cleanly.
            sudo_upd = sudo_client.patch(
                '/api/branding/',
                {'company_name': 'El-Nour Textiles'},
                format='json',
            )
            self.assertEqual(sudo_upd.status_code, status.HTTP_200_OK)
            self.assertEqual(sudo_upd.data['company_name'], 'El-Nour Textiles')

            del_res = sudo_client.delete('/api/branding/logo/')
            self.assertEqual(del_res.status_code, status.HTTP_200_OK)
            self.assertEqual(del_res.data['company_logo_url'], '')
            self.assertGreaterEqual(mock_s3.delete_object.call_count, 1)

            gs.refresh_from_db()
            self.assertEqual(gs.company_logo, '')

    def test_state_global_settings_and_pwa_manifest_include_white_label_branding(self):
        admin_client = self._client_for('tok-wl-admin')
        admin_client.patch(
            '/api/branding/',
            {
                'company_name': 'مصنع الرواد للتريكو',
                'company_subtitle': 'نظام إدارة الإنتاج الذكي',
                'company_phone': '01223334455',
                'company_address': 'القاهرة - مدينة العبور',
            },
            format='json',
        )

        # StateViewSet globalSettings includes all white-label fields.
        state_res = admin_client.get('/api/state/')
        self.assertEqual(state_res.status_code, status.HTTP_200_OK)
        gs_data = state_res.data.get('globalSettings', {})
        self.assertEqual(gs_data.get('company_name'), 'مصنع الرواد للتريكو')
        self.assertEqual(gs_data.get('company_subtitle'), 'نظام إدارة الإنتاج الذكي')
        self.assertEqual(gs_data.get('company_phone'), '01223334455')
        self.assertEqual(gs_data.get('company_address'), 'القاهرة - مدينة العبور')
        self.assertIn('company_logo_url', gs_data)

        # PWA manifest reflects white-label company_name & subtitle.
        manifest_res = self._client_for().get('/api/manifest.webmanifest')
        self.assertEqual(manifest_res.status_code, status.HTTP_200_OK)
        import json
        manifest = json.loads(manifest_res.content.decode('utf-8'))
        self.assertEqual(manifest['name'], 'مصنع الرواد للتريكو')
        self.assertEqual(manifest['description'], 'نظام إدارة الإنتاج الذكي')

    def test_local_fallback_logo_upload_and_serve_without_r2(self):
        with override_settings(
            MEDIA_ROOT=self.tmp_media_dir,
            R2_ACCOUNT_ID='',
            R2_ACCESS_KEY_ID='',
            R2_SECRET_ACCESS_KEY='',
            R2_BUCKET_NAME='',
            R2_PUBLIC_BASE_URL='',
        ):
            admin_client = self._client_for('tok-wl-admin')
            png_file = SimpleUploadedFile('local_logo.png', _make_png_bytes(), content_type='image/png')
            res = admin_client.post('/api/branding/logo/', {'file': png_file}, format='multipart')
            self.assertEqual(res.status_code, status.HTTP_200_OK)
            logo_url = res.data['company_logo_url']
            self.assertTrue(logo_url.startswith('/api/media/image/?key=settings'))

            # Serving the local fallback logo works publicly (for Login screen).
            img_res = self._client_for().get(logo_url)
            self.assertEqual(img_res.status_code, status.HTTP_200_OK)
            self.assertEqual(img_res['Content-Type'], 'image/png')

    def test_global_settings_update_syncs_public_branding_and_busts_etag(self):
        anon = self._client_for()
        initial = anon.get('/api/branding/')
        self.assertEqual(initial.status_code, status.HTTP_200_OK)
        initial_etag = initial.get('ETag')

        admin_client = self._client_for('tok-wl-admin')
        upd = admin_client.post(
            '/api/global-settings/update_settings/',
            {
                'company_name': 'مصنع المستقبل للملابس',
                'company_subtitle': 'الجودة أولاً',
                'company_phone': '01119998877',
                'company_address': 'الإسكندرية - برج العرب',
            },
            format='json',
        )
        self.assertEqual(upd.status_code, status.HTTP_200_OK)
        self.assertEqual(upd.data['company_name'], 'مصنع المستقبل للملابس')
        self.assertEqual(upd.data['site_name'], 'مصنع المستقبل للملابس')

        refreshed = anon.get('/api/branding/', HTTP_IF_NONE_MATCH=initial_etag)
        self.assertEqual(refreshed.status_code, status.HTTP_200_OK)
        self.assertEqual(refreshed.data['company_name'], 'مصنع المستقبل للملابس')
        self.assertEqual(refreshed.data['company_subtitle'], 'الجودة أولاً')
        self.assertEqual(refreshed.data['company_phone'], '01119998877')
        self.assertEqual(refreshed.data['company_address'], 'الإسكندرية - برج العرب')

