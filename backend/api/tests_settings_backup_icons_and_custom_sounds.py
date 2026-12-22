import gzip
import io
import json
import struct
import tempfile
import wave

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import override_settings
from rest_framework import status
from rest_framework.test import APIClient, APITestCase

from .models import (
    AuditLog,
    CustomUiIcon,
    RANK_LEVEL_ONE,
    RANK_LEVEL_THREE,
    Role,
    UserNotificationPreference,
    UserProfile,
)
from .services import ensure_initial_seed


def _make_wav_bytes(duration_sec: float = 0.5, sample_rate: int = 8000) -> bytes:
    """Builds a real PCM WAV file with exact frame count for backend duration inspection."""
    num_frames = max(1, int(sample_rate * duration_sec))
    buf = io.BytesIO()
    with wave.open(buf, 'wb') as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(b'\x00\x00' * num_frames)
    return buf.getvalue()


def _make_mp3_bytes(use_id3: bool = True, extra_bytes: int = 128) -> bytes:
    header = b'ID3\x03\x00\x00\x00\x00\x00\x00' if use_id3 else b'\xff\xfb\x90\x00'
    return header + (b'\x00' * extra_bytes)


class SettingsBackupIconsAndCustomSoundsTests(APITestCase):
    def setUp(self):
        ensure_initial_seed()
        self.tmp_media_dir = tempfile.mkdtemp(prefix='joneer_test_sounds_')

        self.sudo_user = UserProfile.objects.get(username__iexact='sudo')
        self.sudo_user.auth_token = 'tok-p2-sudo'
        self.sudo_user.save(update_fields=['auth_token'])

        self.admin_role = Role.objects.create(
            name='مدير عام للاختبار',
            rank_level=RANK_LEVEL_ONE,
            permissions_json={
                'manage_permissions': True,
                'edit_header_settings': True,
            },
        )
        self.admin_user = UserProfile.objects.create(
            username='p2_admin',
            real_name='مدير الاختبار',
            role=self.admin_role,
            rank_level=RANK_LEVEL_ONE,
            auth_token='tok-p2-admin',
        )

        self.regular_role = Role.objects.create(
            name='موظف عادي',
            rank_level=RANK_LEVEL_THREE,
            permissions_json={'design_view': True},
        )
        self.user_a = UserProfile.objects.create(
            username='p2_user_a',
            real_name='مستخدم أ',
            role=self.regular_role,
            rank_level=RANK_LEVEL_THREE,
            auth_token='tok-p2-user-a',
        )
        self.user_b = UserProfile.objects.create(
            username='p2_user_b',
            real_name='مستخدم ب',
            role=self.regular_role,
            rank_level=RANK_LEVEL_THREE,
            auth_token='tok-p2-user-b',
        )

    def _client_for(self, token: str) -> APIClient:
        client = APIClient()
        if token:
            client.credentials(HTTP_AUTHORIZATION=f'Bearer {token}')
        return client

    # =========================================================================
    # 1. Full Database Backup Download (Strictly Sudo-Only + Streaming)
    # =========================================================================
    def test_database_backup_rejects_non_sudo(self):
        unauth_res = self._client_for('').get('/api/settings/database-backup/')
        self.assertIn(unauth_res.status_code, (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN))

        user_res = self._client_for(self.user_a.auth_token).get('/api/settings/database-backup/')
        self.assertEqual(user_res.status_code, status.HTTP_403_FORBIDDEN)

        post_res = self._client_for(self.user_a.auth_token).post('/api/settings/database-backup/')
        self.assertEqual(post_res.status_code, status.HTTP_403_FORBIDDEN)

        # Even a regular admin with manage_permissions=True MUST receive 403 (strict sudo-only)
        admin_get = self._client_for(self.admin_user.auth_token).get('/api/settings/database-backup/')
        self.assertEqual(admin_get.status_code, status.HTTP_403_FORBIDDEN)

        admin_post = self._client_for(self.admin_user.auth_token).post('/api/settings/database-backup/')
        self.assertEqual(admin_post.status_code, status.HTTP_403_FORBIDDEN)

    def test_database_backup_succeeds_for_sudo_streaming_with_audit_log(self):
        tmp_backup_dir = tempfile.mkdtemp(prefix='joneer_test_backups_')
        with override_settings(BACKUP_ROOT=tmp_backup_dir):
            res_sudo = self._client_for(self.sudo_user.auth_token).get('/api/settings/database-backup/')
            self.assertEqual(res_sudo.status_code, status.HTTP_200_OK)
            self.assertIn('attachment; filename="joneer_db_backup_', res_sudo['Content-Disposition'])
            self.assertEqual(res_sudo['X-Backup-Format'], 'django-json-gz')
            raw_bytes = b''.join(res_sudo.streaming_content) if getattr(res_sudo, 'streaming', False) else res_sudo.content
            self.assertTrue(len(raw_bytes) > 50)

            # Decompress and verify valid JSON array snapshot containing factory models
            decompressed = gzip.decompress(raw_bytes).decode('utf-8')
            records = json.loads(decompressed)
            self.assertIsInstance(records, list)
            self.assertGreater(len(records), 0)

            # Verify AuditLog entry recorded for Sudo
            self.assertTrue(
                AuditLog.objects.filter(
                    action_type='database_backup_downloaded',
                    user_id_ref='user-sudo',
                ).exists()
            )

    # =========================================================================
    # 2. Custom Illustrator SVG Icons & Strict XSS/XXE Sanitizer
    # =========================================================================
    def test_custom_svg_icon_upload_current_color_etag_and_reset(self):
        valid_svg = (
            b'<svg xmlns="http://www.w3.org/2000/svg" width="48px" height="48px">'
            b'<defs><style>.cls-1{fill:#123456;stroke:#654321;stroke-width:2;}</style></defs>'
            b'<path class="cls-1" d="M2 2 L22 22"/>'
            b'<circle cx="12" cy="12" r="5" fill="none" stroke="#ff0000"/>'
            b'</svg>'
        )

        # Regular user cannot upload
        denied = self._client_for(self.user_a.auth_token).post(
            '/api/settings/custom-icons/dashboard/',
            {'file': SimpleUploadedFile('dash.svg', valid_svg, content_type='image/svg+xml')},
            format='multipart',
        )
        self.assertEqual(denied.status_code, status.HTTP_403_FORBIDDEN)

        # Admin uploads with use_current_color=True
        up_res = self._client_for(self.admin_user.auth_token).post(
            '/api/settings/custom-icons/dashboard/',
            {
                'file': SimpleUploadedFile('dash.svg', valid_svg, content_type='image/svg+xml'),
                'use_current_color': 'true',
            },
            format='multipart',
        )
        self.assertEqual(up_res.status_code, status.HTTP_200_OK)
        svg_out = up_res.data['svg']
        self.assertIn('viewBox="0 0 48 48"', svg_out)
        self.assertNotIn('width="48', svg_out)
        self.assertNotIn('height="48', svg_out)
        self.assertNotIn('<style', svg_out.lower())
        self.assertIn('currentColor', svg_out)
        self.assertNotIn('#123456', svg_out)
        self.assertNotIn('#ff0000', svg_out)
        # fill="none" must be preserved
        self.assertIn('fill="none"', svg_out)

        # Authenticated regular user can GET with ETag caching -> 304 Not Modified
        list_res = self._client_for(self.user_a.auth_token).get('/api/settings/custom-icons/')
        self.assertEqual(list_res.status_code, status.HTTP_200_OK)
        self.assertIn('dashboard', list_res.data['icons'])
        etag = list_res['ETag']
        self.assertTrue(bool(etag))

        cached_res = self._client_for(self.user_a.auth_token).get(
            '/api/settings/custom-icons/',
            HTTP_IF_NONE_MATCH=etag,
        )
        self.assertEqual(cached_res.status_code, status.HTTP_304_NOT_MODIFIED)

        # Upload with use_current_color=False keeps explicit colors
        up_color_res = self._client_for(self.sudo_user.auth_token).post(
            '/api/settings/custom-icons/design/',
            {
                'file': SimpleUploadedFile(
                    'design.svg',
                    b'<svg viewBox="0 0 24 24"><rect x="2" y="2" width="20" height="20" fill="#2563eb"/></svg>',
                    content_type='image/svg+xml',
                ),
                'use_current_color': 'false',
            },
            format='multipart',
        )
        self.assertEqual(up_color_res.status_code, status.HTTP_200_OK)
        self.assertIn('#2563eb', up_color_res.data['svg'])
        self.assertFalse(up_color_res.data['use_current_color'])

        # Reset single icon
        del_res = self._client_for(self.admin_user.auth_token).delete('/api/settings/custom-icons/dashboard/')
        self.assertEqual(del_res.status_code, status.HTTP_200_OK)
        self.assertFalse(CustomUiIcon.objects.filter(icon_key='dashboard').exists())
        self.assertTrue(CustomUiIcon.objects.filter(icon_key='design').exists())

        # Reset all icons
        reset_all_res = self._client_for(self.sudo_user.auth_token).post('/api/settings/custom-icons/reset-all/')
        self.assertEqual(reset_all_res.status_code, status.HTTP_200_OK)
        self.assertEqual(CustomUiIcon.objects.count(), 0)

    def test_custom_svg_strips_malicious_xss_payloads(self):
        malicious_svg = (
            b'<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" '
            b'viewBox="0 0 24 24" onload="alert(1)">'
            b'<script>alert("xss")</script>'
            b'<foreignObject width="20" height="20"><body onload="evil()"></body></foreignObject>'
            b'<iframe src="https://evil.example"></iframe>'
            b'<a xlink:href="javascript:alert(2)"><path d="M1 1 L10 10" onclick="steal()" onmouseover="x()"/></a>'
            b'<path d="M3 3 L20 20" onclick="boom()" fill="#000"/>'
            b'<use xlink:href="https://evil.example/a.svg#x"/>'
            b'</svg>'
        )
        res = self._client_for(self.sudo_user.auth_token).post(
            '/api/settings/custom-icons/cutting/',
            {'file': SimpleUploadedFile('xss.svg', malicious_svg, content_type='image/svg+xml')},
            format='multipart',
        )
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        out = res.data['svg'].lower()
        self.assertNotIn('<script', out)
        self.assertNotIn('alert(', out)
        self.assertNotIn('onload', out)
        self.assertNotIn('onclick', out)
        self.assertNotIn('onmouseover', out)
        self.assertNotIn('foreignobject', out)
        self.assertNotIn('iframe', out)
        self.assertNotIn('javascript:', out)
        self.assertNotIn('evil.example', out)
        self.assertIn('<path', out)

    def test_custom_svg_rejects_xxe_oversized_and_non_xml(self):
        xxe_svg = (
            b'<?xml version="1.0"?>'
            b'<!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>'
            b'<svg viewBox="0 0 24 24"><path d="M0 0"/></svg>'
        )
        res_xxe = self._client_for(self.sudo_user.auth_token).post(
            '/api/settings/custom-icons/qc/',
            {'file': SimpleUploadedFile('xxe.svg', xxe_svg, content_type='image/svg+xml')},
            format='multipart',
        )
        self.assertEqual(res_xxe.status_code, status.HTTP_400_BAD_REQUEST)

        # Oversized > 100 KB
        huge_svg = b'<svg viewBox="0 0 24 24"><path d="M0 0"/>' + (b' ' * (102 * 1024)) + b'</svg>'
        res_huge = self._client_for(self.sudo_user.auth_token).post(
            '/api/settings/custom-icons/qc/',
            {'file': SimpleUploadedFile('huge.svg', huge_svg, content_type='image/svg+xml')},
            format='multipart',
        )
        self.assertEqual(res_huge.status_code, status.HTTP_400_BAD_REQUEST)

        # Non-XML binary/text payload
        res_bad = self._client_for(self.sudo_user.auth_token).post(
            '/api/settings/custom-icons/qc/',
            {'file': SimpleUploadedFile('not_xml.svg', b'not an xml file at all', content_type='image/svg+xml')},
            format='multipart',
        )
        self.assertEqual(res_bad.status_code, status.HTTP_400_BAD_REQUEST)

    # =========================================================================
    # 3. Per-User Custom Notification & Ringtone Audio Uploads
    # =========================================================================
    def test_custom_audio_upload_isolation_for_regular_user_and_sudo(self):
        with override_settings(
            CHAT_LOCAL_MEDIA_DIR=self.tmp_media_dir,
            R2_ACCOUNT_ID='',
            R2_ACCESS_KEY_ID='',
            R2_SECRET_ACCESS_KEY='',
            R2_BUCKET_NAME='',
            R2_PUBLIC_BASE_URL='',
        ):
            # Selecting custom_short before uploading must fail (400)
            pre_patch = self._client_for(self.user_a.auth_token).patch(
                '/api/push/preferences/',
                {'chat_sound': 'custom_short'},
                format='json',
            )
            self.assertEqual(pre_patch.status_code, status.HTTP_400_BAD_REQUEST)

            # User A uploads valid WAV short alert
            wav_bytes = _make_wav_bytes(duration_sec=0.5)
            up_a = self._client_for(self.user_a.auth_token).post(
                '/api/push/preferences/upload-sound/',
                {
                    'slot': 'short',
                    'duration_sec': '0.5',
                    'file': SimpleUploadedFile('my_ping.wav', wav_bytes, content_type='audio/wav'),
                },
                format='multipart',
            )
            self.assertEqual(up_a.status_code, status.HTTP_201_CREATED)
            self.assertTrue(up_a.data['preferences']['has_custom_short_sound'])
            self.assertEqual(up_a.data['preferences']['custom_short_sound_name'], 'my_ping.wav')

            # User A selects custom_short for chat_sound
            patch_a = self._client_for(self.user_a.auth_token).patch(
                '/api/push/preferences/',
                {'chat_sound': 'custom_short'},
                format='json',
            )
            self.assertEqual(patch_a.status_code, status.HTTP_200_OK)
            self.assertEqual(patch_a.data['chat_sound'], 'custom_short')

            # User A retrieves their own custom audio with private cache + ETag
            get_a = self._client_for(self.user_a.auth_token).get('/api/push/preferences/sound/short/')
            self.assertEqual(get_a.status_code, status.HTTP_200_OK)
            self.assertEqual(get_a.content, wav_bytes)
            self.assertIn('private', get_a['Cache-Control'])
            self.assertIn('max-age=86400', get_a['Cache-Control'])
            etag_a = get_a['ETag']
            self.assertTrue(bool(etag_a))

            # Conditional GET -> 304 Not Modified
            get_a_304 = self._client_for(self.user_a.auth_token).get(
                '/api/push/preferences/sound/short/',
                HTTP_IF_NONE_MATCH=etag_a,
            )
            self.assertEqual(get_a_304.status_code, status.HTTP_304_NOT_MODIFIED)

            # User B is strictly isolated and gets 404 (never receives User A's sound)
            get_b = self._client_for(self.user_b.auth_token).get('/api/push/preferences/sound/short/')
            self.assertEqual(get_b.status_code, status.HTTP_404_NOT_FOUND)

            # Sudo uploads valid MP3 ringtone and serves it back cleanly
            mp3_bytes = _make_mp3_bytes(use_id3=True, extra_bytes=256)
            up_sudo = self._client_for(self.sudo_user.auth_token).post(
                '/api/push/preferences/upload-sound/',
                {
                    'slot': 'ring',
                    'duration_sec': '12.5',
                    'file': SimpleUploadedFile('sudo_buzz.mp3', mp3_bytes, content_type='audio/mpeg'),
                },
                format='multipart',
            )
            self.assertEqual(up_sudo.status_code, status.HTTP_201_CREATED)
            self.assertTrue(up_sudo.data['preferences']['has_custom_ring_sound'])
            self.assertEqual(up_sudo.data['preferences']['owner_key'], 'user-sudo')

            patch_sudo = self._client_for(self.sudo_user.auth_token).patch(
                '/api/push/preferences/',
                {'buzz_sound': 'custom_ring'},
                format='json',
            )
            self.assertEqual(patch_sudo.status_code, status.HTTP_200_OK)
            self.assertEqual(patch_sudo.data['buzz_sound'], 'custom_ring')

            get_sudo = self._client_for(self.sudo_user.auth_token).get('/api/push/preferences/sound/ring/')
            self.assertEqual(get_sudo.status_code, status.HTTP_200_OK)
            self.assertEqual(get_sudo.content, mp3_bytes)

            # User A cannot access Sudo's ringtone
            get_a_ring = self._client_for(self.user_a.auth_token).get('/api/push/preferences/sound/ring/')
            self.assertEqual(get_a_ring.status_code, status.HTTP_404_NOT_FOUND)

            # Delete User A's custom short sound -> resets chat_sound back to default
            del_a = self._client_for(self.user_a.auth_token).delete('/api/push/preferences/delete-sound/short/')
            self.assertEqual(del_a.status_code, status.HTTP_200_OK)
            self.assertFalse(del_a.data['preferences']['has_custom_short_sound'])
            self.assertEqual(del_a.data['preferences']['chat_sound'], 'double_ping')

            # Confirm preference persisted cleanly in DB
            pref_a = UserNotificationPreference.objects.get(owner_key=up_a.data['preferences']['owner_key'])
            self.assertEqual(pref_a.custom_short_sound_key, '')

    def test_custom_audio_rejects_fake_malware_oversized_and_too_long_files(self):
        with override_settings(
            CHAT_LOCAL_MEDIA_DIR=self.tmp_media_dir,
            R2_ACCOUNT_ID='',
            R2_ACCESS_KEY_ID='',
            R2_SECRET_ACCESS_KEY='',
            R2_BUCKET_NAME='',
            R2_PUBLIC_BASE_URL='',
        ):
            # 1) Fake .mp3 containing <script>
            res_script = self._client_for(self.user_a.auth_token).post(
                '/api/push/preferences/upload-sound/',
                {
                    'slot': 'short',
                    'file': SimpleUploadedFile('evil.mp3', b'<script>alert(1)</script>', content_type='audio/mpeg'),
                },
                format='multipart',
            )
            self.assertEqual(res_script.status_code, status.HTTP_400_BAD_REQUEST)

            # 2) Fake .mp3 containing Windows PE executable (MZ) bytes
            res_exe = self._client_for(self.user_a.auth_token).post(
                '/api/push/preferences/upload-sound/',
                {
                    'slot': 'short',
                    'file': SimpleUploadedFile('trojan.mp3', b'MZ\x90\x00\x03\x00\x00\x00' + b'\x00' * 64, content_type='audio/mpeg'),
                },
                format='multipart',
            )
            self.assertEqual(res_exe.status_code, status.HTTP_400_BAD_REQUEST)

            # 3) Extension/magic mismatch (WAV bytes masquerading as .mp3)
            res_mismatch = self._client_for(self.user_a.auth_token).post(
                '/api/push/preferences/upload-sound/',
                {
                    'slot': 'short',
                    'file': SimpleUploadedFile('fake.mp3', _make_wav_bytes(0.2), content_type='audio/mpeg'),
                },
                format='multipart',
            )
            self.assertEqual(res_mismatch.status_code, status.HTTP_400_BAD_REQUEST)

            # 4) Oversized short sound (> 2 MB)
            oversized_short = _make_mp3_bytes(use_id3=True, extra_bytes=(2 * 1024 * 1024) + 100)
            res_big_short = self._client_for(self.user_a.auth_token).post(
                '/api/push/preferences/upload-sound/',
                {
                    'slot': 'short',
                    'file': SimpleUploadedFile('big_short.mp3', oversized_short, content_type='audio/mpeg'),
                },
                format='multipart',
            )
            self.assertEqual(res_big_short.status_code, status.HTTP_400_BAD_REQUEST)

            # 5) Oversized ring sound (> 5 MB)
            oversized_ring = _make_mp3_bytes(use_id3=False, extra_bytes=(5 * 1024 * 1024) + 100)
            res_big_ring = self._client_for(self.user_a.auth_token).post(
                '/api/push/preferences/upload-sound/',
                {
                    'slot': 'ring',
                    'file': SimpleUploadedFile('big_ring.mp3', oversized_ring, content_type='audio/mpeg'),
                },
                format='multipart',
            )
            self.assertEqual(res_big_ring.status_code, status.HTTP_400_BAD_REQUEST)

            # 6) Real WAV whose header duration exceeds 10s for short slot (12s at 1000Hz = 24KB)
            long_wav = _make_wav_bytes(duration_sec=12.0, sample_rate=1000)
            res_long_wav = self._client_for(self.user_a.auth_token).post(
                '/api/push/preferences/upload-sound/',
                {
                    'slot': 'short',
                    'file': SimpleUploadedFile('too_long.wav', long_wav, content_type='audio/wav'),
                },
                format='multipart',
            )
            self.assertEqual(res_long_wav.status_code, status.HTTP_400_BAD_REQUEST)

            # 7) Client-reported duration > 60.5s for ring slot
            res_long_ring = self._client_for(self.user_a.auth_token).post(
                '/api/push/preferences/upload-sound/',
                {
                    'slot': 'ring',
                    'duration_sec': '75',
                    'file': SimpleUploadedFile('long_ring.mp3', _make_mp3_bytes(), content_type='audio/mpeg'),
                },
                format='multipart',
            )
            self.assertEqual(res_long_ring.status_code, status.HTTP_400_BAD_REQUEST)
