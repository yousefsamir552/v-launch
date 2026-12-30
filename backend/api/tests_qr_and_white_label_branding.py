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

        # Must expose ONLY the 7 safe public white-label keys (zero internal IDs / factory data).
        expected_keys = {
            'company_name',
            'company_subtitle',
            'company_logo_url',
            'company_logo_light_url',
            'company_logo_dark_url',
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
            self.assertTrue(logo_url.startswith('/media/settings/'))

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

    def test_dual_light_and_dark_logo_upload_fallback_removal_and_name_sync(self):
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
            # 1) Upload ONLY light logo -> both light and dark fall back to the light URL.
            light_file = SimpleUploadedFile('logo_light.png', _make_png_bytes(color=(15, 23, 42, 255)), content_type='image/png')
            up_light = admin_client.post('/api/branding/logo/', {'file': light_file, 'variant': 'light'}, format='multipart')
            self.assertEqual(up_light.status_code, status.HTTP_200_OK)
            light_url = up_light.data['company_logo_light_url']
            self.assertTrue(light_url.startswith('https://cdn.example.test/settings/'))
            self.assertEqual(up_light.data['company_logo_url'], light_url)
            self.assertEqual(up_light.data['company_logo_dark_url'], light_url)

            # 2) Upload dark logo -> light and dark each return their own distinct URLs.
            dark_file = SimpleUploadedFile('logo_dark.png', _make_png_bytes(color=(227, 227, 227, 255)), content_type='image/png')
            up_dark = admin_client.post('/api/branding/logo/', {'file': dark_file, 'variant': 'dark'}, format='multipart')
            self.assertEqual(up_dark.status_code, status.HTTP_200_OK)
            dark_url = up_dark.data['company_logo_dark_url']
            self.assertTrue(dark_url.startswith('https://cdn.example.test/settings/'))
            self.assertNotEqual(dark_url, light_url)
            self.assertEqual(up_dark.data['company_logo_light_url'], light_url)
            self.assertEqual(up_dark.data['company_logo_url'], light_url)

            # Base64 on company_logo_dark is strictly rejected at API & model level.
            fake_b64 = 'data:image/png;base64,' + ('B' * 200)
            b64_dark_res = admin_client.patch('/api/branding/', {'company_logo_dark': fake_b64}, format='json')
            self.assertEqual(b64_dark_res.status_code, status.HTTP_400_BAD_REQUEST)
            gs = GlobalSettings.get_solo()
            gs.company_logo_dark = fake_b64
            with self.assertRaises(ValidationError):
                gs.save()

            # 3) Remove light logo while dark logo still exists -> both fall back to dark logo!
            del_light = admin_client.delete('/api/branding/logo/?variant=light')
            self.assertEqual(del_light.status_code, status.HTTP_200_OK)
            self.assertEqual(del_light.data['company_logo_dark_url'], dark_url)
            self.assertEqual(del_light.data['company_logo_light_url'], dark_url)
            self.assertEqual(del_light.data['company_logo_url'], dark_url)

            # Public endpoint & GlobalSettings reflect dark fallback cleanly.
            pub = anon.get('/api/branding/')
            self.assertEqual(pub.status_code, status.HTTP_200_OK)
            self.assertEqual(pub.data['company_logo_light_url'], dark_url)
            self.assertEqual(pub.data['company_logo_dark_url'], dark_url)

            gs_res = admin_client.get('/api/global-settings/')
            self.assertEqual(gs_res.status_code, status.HTTP_200_OK)
            self.assertFalse(gs_res.data['has_light_logo'])
            self.assertTrue(gs_res.data['has_dark_logo'])

            # 4) Remove dark logo as sudo -> both become empty.
            del_dark = sudo_client.delete('/api/branding/logo/?variant=dark')
            self.assertEqual(del_dark.status_code, status.HTTP_200_OK)
            self.assertEqual(del_dark.data['company_logo_light_url'], '')
            self.assertEqual(del_dark.data['company_logo_dark_url'], '')
            self.assertEqual(del_dark.data['company_logo_url'], '')

            # 5) Invalid variant rejected with 400.
            bad_var = admin_client.delete('/api/branding/logo/?variant=sepia')
            self.assertEqual(bad_var.status_code, status.HTTP_400_BAD_REQUEST)

            # 6) company_name & site_name always stay synchronized across /api/branding/ and /api/global-settings/.
            sync_res = admin_client.patch(
                '/api/branding/',
                {
                    'company_name': 'مصنع التوحيد الموحد',
                    'footer_title': 'مصنع التوحيد - ERP',
                    'copyright_text': 'جميع الحقوق محفوظة © 2026',
                },
                format='json',
            )
            self.assertEqual(sync_res.status_code, status.HTTP_200_OK)
            gs = GlobalSettings.get_solo()
            self.assertEqual(gs.company_name, 'مصنع التوحيد الموحد')
            self.assertEqual(gs.site_name, 'مصنع التوحيد الموحد')
            self.assertEqual(gs.footer_title, 'مصنع التوحيد - ERP')
            self.assertEqual(gs.copyright_text, 'جميع الحقوق محفوظة © 2026')

    def test_factory_brand_sub_brand_white_label_fields_crud_and_state_serialization(self):
        admin_client = self._client_for('tok-wl-admin')

        create_res = admin_client.post(
            '/api/factories/',
            {
                'name': 'براند النخبة للأطفال',
                'subtitle': 'ملابس أطفال قطنية فاخرة',
                'phone': '01099887766',
                'address': 'المنطقة الصناعية - العاشر من رمضان',
                'invoice_note': 'البضاعة المباعة ترد وتستبدل خلال 14 يوماً بحالتها الأصلية.',
                'logo_url': 'https://cdn.example.test/factories/nokhba.png',
                'is_active': True,
            },
            format='json',
        )
        self.assertEqual(create_res.status_code, status.HTTP_201_CREATED)
        fac_id = create_res.data['id']
        self.assertEqual(create_res.data['name'], 'براند النخبة للأطفال')
        self.assertEqual(create_res.data['subtitle'], 'ملابس أطفال قطنية فاخرة')
        self.assertEqual(create_res.data['phone'], '01099887766')
        self.assertEqual(create_res.data['address'], 'المنطقة الصناعية - العاشر من رمضان')
        self.assertEqual(
            create_res.data['invoice_note'],
            'البضاعة المباعة ترد وتستبدل خلال 14 يوماً بحالتها الأصلية.',
        )

        # Update sub-brand fields cleanly and verify AuditLog + StateViewSet serialization.
        upd_res = admin_client.patch(
            f'/api/factories/{fac_id}/',
            {
                'subtitle': 'خط أطفال ومواليد',
                'phone': '01200001111',
                'address': 'العبور - المنطقة الأولى',
                'invoice_note': 'الأسعار شاملة التعبئة والتغليف.',
            },
            format='json',
        )
        self.assertEqual(upd_res.status_code, status.HTTP_200_OK)
        self.assertEqual(upd_res.data['subtitle'], 'خط أطفال ومواليد')
        self.assertEqual(upd_res.data['phone'], '01200001111')
        self.assertEqual(upd_res.data['address'], 'العبور - المنطقة الأولى')
        self.assertEqual(upd_res.data['invoice_note'], 'الأسعار شاملة التعبئة والتغليف.')

        state_res = admin_client.get('/api/state/')
        self.assertEqual(state_res.status_code, status.HTTP_200_OK)
        factories_list = state_res.data.get('factories', [])
        matched = next((f for f in factories_list if f.get('id') == fac_id), None)
        self.assertIsNotNone(matched)
        self.assertEqual(matched['subtitle'], 'خط أطفال ومواليد')
        self.assertEqual(matched['phone'], '01200001111')
        self.assertEqual(matched['address'], 'العبور - المنطقة الأولى')
        self.assertEqual(matched['invoice_note'], 'الأسعار شاملة التعبئة والتغليف.')

    def test_branding_logo_upload_in_local_storage_returns_media_url_and_busts_cache(self):
        from pathlib import Path

        admin_client = self._client_for('tok-wl-admin')
        anon = self._client_for()

        with override_settings(
            STORAGE_BACKEND='local',
            MEDIA_ROOT=self.tmp_media_dir,
            MEDIA_URL='/media/',
        ):
            # Capture initial branding & state ETags before uploading logo
            b_before = anon.get('/api/branding/')
            self.assertEqual(b_before.status_code, status.HTTP_200_OK)
            b_etag_before = b_before.get('ETag')
            st_before = admin_client.get('/api/state/')
            self.assertEqual(st_before.status_code, status.HTTP_200_OK)
            st_etag_before = st_before.get('ETag')

            png_bytes = _make_png_bytes(48, 48, color=(15, 118, 110, 255))
            uploaded = SimpleUploadedFile('factory_logo.png', png_bytes, content_type='image/png')
            res = admin_client.post(
                '/api/branding/logo/',
                {'file': uploaded, 'variant': 'light'},
                format='multipart',
            )
            self.assertEqual(res.status_code, status.HTTP_200_OK, res.data)

            logo_url = res.data.get('company_logo_url', '')
            logo_key = res.data.get('company_logo_key', '')
            self.assertTrue(logo_url.startswith('/media/settings/'), logo_url)
            self.assertEqual(res.data.get('company_logo_light_url'), logo_url)
            self.assertEqual(res.data.get('company_logo_dark_url'), logo_url)
            self.assertTrue(logo_key.startswith('settings/'), logo_key)

            # File must exist on local disk under MEDIA_ROOT and be served via /media/settings/...
            disk_file = Path(self.tmp_media_dir) / logo_key
            self.assertTrue(disk_file.is_file(), f'Expected local logo file at {disk_file}')
            media_resp = anon.get(logo_url)
            self.assertEqual(media_resp.status_code, status.HTTP_200_OK)
            self.assertEqual(media_resp['Content-Type'], 'image/png')

            # Both /api/branding/ and /api/state/ must immediately bust old ETag (no stale 304)
            b_after = anon.get('/api/branding/', HTTP_IF_NONE_MATCH=b_etag_before)
            self.assertEqual(b_after.status_code, status.HTTP_200_OK)
            self.assertEqual(b_after.data['company_logo_url'], logo_url)

            st_after = admin_client.get('/api/state/', HTTP_IF_NONE_MATCH=st_etag_before)
            self.assertEqual(st_after.status_code, status.HTTP_200_OK)
            self.assertEqual(st_after.data['globalSettings']['company_logo_url'], logo_url)
            self.assertTrue(st_after.data['globalSettings']['has_light_logo'])

