"""Tests for Dual Storage Engine (local + s3), strict _trash/ zero-deletion policy,
public /media/ serving isolation, and offline Web Push timeout guard.
"""

from datetime import timedelta
import io
from pathlib import Path
import shutil
import tempfile
from types import SimpleNamespace
from unittest.mock import patch

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings
from django.utils import timezone
from PIL import Image
from rest_framework.test import APIClient

from .models import UserProfile
from .models_chat import (
    CHAT_CONVERSATION_TYPE_DIRECT,
    CHAT_MESSAGE_TYPE_IMAGE,
    ChatConversation,
    ChatMessage,
    purge_expired_deleted_chat_messages,
)
from .models_push import WebPushSubscription
from .services_push import send_push_to_owner
from .storage_r2 import (
    delete_branding_logo_object,
    delete_object_by_key,
    is_valid_chat_media_url,
    is_valid_task_media_url,
    reset_client,
    resolve_active_storage_backend,
    resolve_branding_logo_url,
    thumb_key_for_key,
    thumb_url_for_image_url,
    upload_branding_logo_file,
    upload_chat_media_file,
)


def _make_jpeg_bytes(width=800, height=600, color=(40, 120, 210)) -> bytes:
    img = Image.new('RGB', (width, height), color)
    buf = io.BytesIO()
    img.save(buf, format='JPEG', quality=92)
    return buf.getvalue()


def _make_png_bytes(width=128, height=128, color=(15, 23, 42, 255)) -> bytes:
    img = Image.new('RGBA', (width, height), color)
    buf = io.BytesIO()
    img.save(buf, format='PNG')
    return buf.getvalue()


class DualStorageResolutionTests(TestCase):
    def tearDown(self):
        reset_client()
        super().tearDown()

    def test_auto_mode_resolves_to_s3_when_r2_creds_present_and_local_when_absent(self):
        with override_settings(
            STORAGE_BACKEND='auto',
            R2_BUCKET_NAME='joneer-bucket',
            R2_ACCESS_KEY_ID='key-123',
            R2_SECRET_ACCESS_KEY='secret-456',
        ):
            self.assertEqual(resolve_active_storage_backend(), 's3')

        with override_settings(
            STORAGE_BACKEND='auto',
            R2_BUCKET_NAME='',
            R2_ACCESS_KEY_ID='',
            R2_SECRET_ACCESS_KEY='',
        ):
            self.assertEqual(resolve_active_storage_backend(), 'local')

        # Missing even one credential in auto mode falls back cleanly to local
        with override_settings(
            STORAGE_BACKEND='auto',
            R2_BUCKET_NAME='joneer-bucket',
            R2_ACCESS_KEY_ID='key-123',
            R2_SECRET_ACCESS_KEY='',
        ):
            self.assertEqual(resolve_active_storage_backend(), 'local')

    def test_explicit_local_and_s3_override_auto_detection(self):
        with override_settings(
            STORAGE_BACKEND='local',
            R2_BUCKET_NAME='joneer-bucket',
            R2_ACCESS_KEY_ID='key-123',
            R2_SECRET_ACCESS_KEY='secret-456',
        ):
            self.assertEqual(resolve_active_storage_backend(), 'local')

        with override_settings(
            STORAGE_BACKEND='s3',
            R2_BUCKET_NAME='',
            R2_ACCESS_KEY_ID='',
            R2_SECRET_ACCESS_KEY='',
        ):
            self.assertEqual(resolve_active_storage_backend(), 's3')


class LocalStorageAndTrashPolicyTests(TestCase):
    def setUp(self):
        self.tmp_dir = Path(tempfile.mkdtemp(prefix='joneer_local_media_test_')).resolve()
        self.client = APIClient()
        self.user = UserProfile.objects.create(
            username='local_uploader',
            real_name='Local Uploader',
            auth_token='tok-local-uploader',
            is_active=True,
        )
        self.client.credentials(HTTP_AUTHORIZATION='Bearer tok-local-uploader')

    def tearDown(self):
        reset_client()
        shutil.rmtree(self.tmp_dir, ignore_errors=True)
        super().tearDown()

    def _local_settings(self):
        return override_settings(
            STORAGE_BACKEND='local',
            MEDIA_ROOT=self.tmp_dir,
            CHAT_LOCAL_MEDIA_DIR=self.tmp_dir,
            R2_ACCOUNT_ID='',
            R2_ACCESS_KEY_ID='',
            R2_SECRET_ACCESS_KEY='',
            R2_BUCKET_NAME='',
            R2_PUBLIC_BASE_URL='',
        )

    def test_local_upload_image_writes_original_and_thumb_and_serves_public_while_blocking_private(self):
        orig_bytes = _make_jpeg_bytes(900, 700)

        with self._local_settings():
            for folder in ('models', 'chatter', 'purchase_requests'):
                up = SimpleUploadedFile(f'{folder}_photo.jpg', orig_bytes, content_type='image/jpeg')
                res = self.client.post(
                    '/api/upload-image/',
                    {'file': up, 'folder': folder},
                    format='multipart',
                )
                self.assertEqual(res.status_code, 201, f'Upload failed for folder {folder}: {res.content}')
                data = res.json()
                key = data['key']
                thumb_key = data['thumb_key']

                self.assertTrue(key.startswith(f'{folder}/'))
                self.assertEqual(data['url'], f'/media/{key}')
                self.assertEqual(data['thumb_url'], f'/media/{thumb_key}')
                self.assertEqual(thumb_key, thumb_key_for_key(key))
                self.assertEqual(thumb_url_for_image_url(data['url']), data['thumb_url'])

                # Verify files exist on local disk (lossless original + 420px WebP thumb)
                disk_orig = self.tmp_dir / key
                disk_thumb = self.tmp_dir / thumb_key
                self.assertTrue(disk_orig.is_file())
                self.assertTrue(disk_thumb.is_file())
                self.assertEqual(disk_orig.read_bytes(), orig_bytes)
                with Image.open(disk_thumb) as thumb_img:
                    self.assertLessEqual(max(thumb_img.size), 420)

                # Public /media/<key> and /media/thumbs/<key>.webp serve with 200 OK
                anon = APIClient()
                pub_orig_res = anon.get(data['url'])
                self.assertEqual(pub_orig_res.status_code, 200)
                self.assertEqual(b''.join(pub_orig_res.streaming_content), orig_bytes)
                self.assertIn('immutable', pub_orig_res['Cache-Control'])

                pub_thumb_res = anon.get(data['thumb_url'])
                self.assertEqual(pub_thumb_res.status_code, 200)
                self.assertEqual(pub_thumb_res['Content-Type'], 'image/webp')

                # /api/media/image/ also works cleanly in local mode for all folders
                api_res = anon.get(f'/api/media/image/?key={key}&variant=thumb')
                self.assertEqual(api_res.status_code, 200)
                self.assertEqual(api_res['Content-Type'], 'image/webp')

            # Create files in every private/archived folder and confirm /media/ blocks them (403/404)
            private_rel_paths = (
                '_trash/2026-12-22/chat_images/secret.jpg',
                'user_sounds/user-1/short_abc.wav',
                'chat_images/2026/12/private_chat.jpg',
                'chat_voice/2026/12/private_voice.webm',
                'task_images/2026/12/private_task.jpg',
                'task_voice/2026/12/private_task.ogg',
            )
            anon = APIClient()
            for rel_p in private_rel_paths:
                full_p = self.tmp_dir / rel_p
                full_p.parent.mkdir(parents=True, exist_ok=True)
                full_p.write_bytes(b'top-secret-bytes')
                blocked_res = anon.get(f'/media/{rel_p}')
                self.assertIn(
                    blocked_res.status_code,
                    (403, 404),
                    f'Private path /media/{rel_p} MUST be blocked, got {blocked_res.status_code}',
                )

    def test_on_demand_thumbnail_generation_for_local_disk_images(self):
        orig_bytes = _make_jpeg_bytes(1000, 800)
        with self._local_settings():
            rel_key = 'chatter/2026/12/legacy_local.jpg'
            orig_path = self.tmp_dir / rel_key
            orig_path.parent.mkdir(parents=True, exist_ok=True)
            orig_path.write_bytes(orig_bytes)

            t_key = thumb_key_for_key(rel_key)
            thumb_path = self.tmp_dir / t_key
            self.assertFalse(thumb_path.exists())

            anon = APIClient()
            res = anon.get(f'/api/media/image/?key={rel_key}&variant=thumb')
            self.assertEqual(res.status_code, 200)
            self.assertEqual(res['Content-Type'], 'image/webp')
            self.assertTrue(thumb_path.is_file())

    def test_delete_object_by_key_and_chat_purge_never_unlink_and_archive_to_trash(self):
        orig_bytes = _make_jpeg_bytes(640, 480)
        with self._local_settings():
            # 1) Direct delete_object_by_key with sibling thumbnail -> both archived to _trash/YYYY-MM-DD/
            logo_file = SimpleUploadedFile('brand.png', _make_png_bytes(), content_type='image/png')
            logo_meta = upload_branding_logo_file(logo_file)
            logo_key = logo_meta['key']
            logo_thumb_key = thumb_key_for_key(logo_key)

            self.assertEqual(logo_meta['url'], f'/media/{logo_key}')
            self.assertEqual(resolve_branding_logo_url(logo_key), f'/media/{logo_key}')
            self.assertTrue((self.tmp_dir / logo_key).is_file())
            self.assertTrue((self.tmp_dir / logo_thumb_key).is_file())

            archived = delete_branding_logo_object(logo_key)
            self.assertTrue(archived)
            # Original locations moved out of active path...
            self.assertFalse((self.tmp_dir / logo_key).exists())
            self.assertFalse((self.tmp_dir / logo_thumb_key).exists())
            # ...and BOTH files exist safely inside _trash/YYYY-MM-DD/!
            today_str = timezone.localdate().isoformat()
            trash_root = self.tmp_dir / '_trash' / today_str
            archived_logo_files = list(trash_root.rglob(f'*{Path(logo_key).name}'))
            archived_thumb_files = list(trash_root.rglob(f'*{Path(logo_thumb_key).name}'))
            self.assertEqual(len(archived_logo_files), 1)
            self.assertEqual(len(archived_thumb_files), 1)
            self.assertGreater(archived_logo_files[0].stat().st_size, 0)
            self.assertGreater(archived_thumb_files[0].stat().st_size, 0)

            # 2) Expired chat message purge archives chat image (and thumb if present) into _trash/YYYY-MM-DD/
            chat_file = SimpleUploadedFile('chat_pic.jpg', orig_bytes, content_type='image/jpeg')
            uploaded_chat = upload_chat_media_file(chat_file, media_kind='image')
            chat_key = uploaded_chat['key']
            chat_disk_path = self.tmp_dir / chat_key
            self.assertTrue(chat_disk_path.is_file())

            # Also create a sibling thumb for the chat image to verify both are archived
            chat_thumb_key = thumb_key_for_key(chat_key)
            chat_thumb_path = self.tmp_dir / chat_thumb_key
            chat_thumb_path.parent.mkdir(parents=True, exist_ok=True)
            chat_thumb_path.write_bytes(b'RIFFfakewebp')

            conv = ChatConversation.objects.create(
                conversation_type=CHAT_CONVERSATION_TYPE_DIRECT,
                direct_key='u1:u2',
                created_by_key='u1',
            )
            ChatMessage.objects.create(
                conversation=conv,
                sender_key='u1',
                sender_name='User 1',
                message_type=CHAT_MESSAGE_TYPE_IMAGE,
                media_url=uploaded_chat['url'],
                media_storage_key=chat_key,
                is_deleted=True,
                deleted_at=timezone.now() - timedelta(hours=50),
                purge_after=timezone.now() - timedelta(hours=2),
            )

            purge_res = purge_expired_deleted_chat_messages()
            self.assertEqual(purge_res['purged_count'], 1)
            self.assertEqual(purge_res['media_deleted_count'], 1)
            self.assertFalse(chat_disk_path.exists())
            self.assertFalse(chat_thumb_path.exists())

            archived_chat_files = list(trash_root.rglob(f'*{Path(chat_key).name}'))
            archived_chat_thumbs = list(trash_root.rglob(f'*{Path(chat_thumb_key).name}'))
            self.assertEqual(len(archived_chat_files), 1)
            self.assertEqual(len(archived_chat_thumbs), 1)
            self.assertEqual(archived_chat_files[0].read_bytes(), orig_bytes)
            self.assertEqual(archived_chat_thumbs[0].read_bytes(), b'RIFFfakewebp')

    def test_chat_and_task_media_url_validators_accept_local_api_media_and_r2(self):
        with override_settings(R2_PUBLIC_BASE_URL='https://cdn.example.com'):
            self.assertTrue(is_valid_chat_media_url('/api/chat/local-media/chat_images/2026/12/a.jpg'))
            self.assertTrue(is_valid_chat_media_url('/media/chat_images/2026/12/a.jpg'))
            self.assertTrue(is_valid_chat_media_url('/media/chat_voice/2026/12/a.webm'))
            self.assertTrue(is_valid_chat_media_url('https://cdn.example.com/chat_images/2026/12/a.jpg'))
            self.assertFalse(is_valid_chat_media_url('/media/models/2026/12/a.jpg'))
            self.assertFalse(is_valid_chat_media_url('https://evil.example.com/chat_images/a.jpg'))

            self.assertTrue(is_valid_task_media_url('/api/tasks/local-media/task_images/2026/12/a.jpg'))
            self.assertTrue(is_valid_task_media_url('/media/task_images/2026/12/a.jpg'))
            self.assertTrue(is_valid_task_media_url('/media/task_voice/2026/12/a.ogg'))
            self.assertTrue(is_valid_task_media_url('https://cdn.example.com/task_images/2026/12/a.jpg'))
            self.assertFalse(is_valid_task_media_url('/media/models/2026/12/a.jpg'))
            self.assertFalse(is_valid_task_media_url('/api/tasks/local-media/../secret.txt'))

    def test_webpush_passes_explicit_timeout_5_seconds(self):
        WebPushSubscription.objects.create(
            owner_key='owner-timeout-test',
            endpoint='https://fcm.googleapis.com/fcm/send/fake-token-123',
            p256dh='fake-p256dh-key',
            auth='fake-auth-secret',
            is_active=True,
        )

        with patch('api.services_push.webpush', return_value=SimpleNamespace(status_code=201)) as mock_wp:
            res = send_push_to_owner(
                'owner-timeout-test',
                title='Test Timeout',
                body='Verify timeout=5 guard',
                async_dispatch=False,
                force=True,
            )

        self.assertEqual(res['sent'], 1)
        self.assertEqual(mock_wp.call_count, 1)
        self.assertEqual(mock_wp.call_args.kwargs.get('timeout'), 5)
