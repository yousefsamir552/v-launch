import gzip
import io
import json
from pathlib import Path
import shutil
import tarfile
import tempfile
import time
from unittest.mock import patch

from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import override_settings
from PIL import Image
from rest_framework import status
from rest_framework.test import APIClient, APITestCase

from .cache_version import get_cache_version
from .models import (
    Accessory,
    AuditLog,
    ChatConversation,
    ChatMessage,
    DelegatedTask,
    Fabric,
    FactoryBrand,
    GlobalSettings,
    HREmployee,
    ModelAccessory,
    ModelChatterNote,
    ModelItem,
    PurchaseRequest,
    RANK_LEVEL_ONE,
    RANK_LEVEL_THREE,
    Role,
    SystemSetting,
    UserNotificationPreference,
    UserProfile,
)
from .services import ensure_initial_seed
from .services_backup import TICKET_KEY_PREFIX, sidecar_meta_path


def _make_png_bytes(color=(30, 120, 210), size=(640, 480)) -> bytes:
    buf = io.BytesIO()
    img = Image.new('RGB', size, color=color)
    img.save(buf, format='PNG')
    return buf.getvalue()


class _FakeS3Body:
    def __init__(self, payload: bytes):
        self._payload = payload

    def iter_chunks(self, chunk_size=1024 * 1024):
        for i in range(0, len(self._payload), chunk_size):
            yield self._payload[i:i + chunk_size]

    def read(self):
        return self._payload


class _FakeR2Client:
    """In-memory paginated S3/R2 fake client for deterministic cloud migration tests."""

    def __init__(self, objects_map: dict, page_size: int = 5):
        self._objects = dict(objects_map)
        self._keys = sorted(self._objects.keys())
        self._page_size = page_size
        self.get_object_calls = []

    def list_objects_v2(self, Bucket, ContinuationToken=None):
        start = int(ContinuationToken) if ContinuationToken is not None else 0
        end = start + self._page_size
        chunk = self._keys[start:end]
        contents = [{'Key': k, 'Size': len(self._objects[k])} for k in chunk]
        is_truncated = end < len(self._keys)
        res = {
            'Contents': contents,
            'IsTruncated': is_truncated,
        }
        if is_truncated:
            res['NextContinuationToken'] = str(end)
        return res

    def get_object(self, Bucket, Key):
        self.get_object_calls.append(Key)
        return {'Body': _FakeS3Body(self._objects[Key])}


class BackupCenterAndCloudMigrationTests(APITestCase):
    def setUp(self):
        ensure_initial_seed()
        self.tmp_root = Path(tempfile.mkdtemp(prefix='joneer_backup_center_test_'))
        self.media_dir = self.tmp_root / 'media'
        self.backup_dir = self.tmp_root / 'backups'
        self.media_dir.mkdir(parents=True, exist_ok=True)
        self.backup_dir.mkdir(parents=True, exist_ok=True)

        self.sudo_user = UserProfile.objects.get(username__iexact='sudo')
        self.sudo_user.auth_token = 'tok-bc-sudo'
        self.sudo_user.save(update_fields=['auth_token'])

        self.admin_role = Role.objects.create(
            name='مدير بصلاحية إدارة الصلاحيات',
            rank_level=RANK_LEVEL_ONE,
            permissions_json={
                'manage_permissions': True,
                'edit_header_settings': True,
                'view_global_settings': True,
            },
        )
        self.admin_user = UserProfile.objects.create(
            username='bc_admin',
            real_name='مدير نظام عادي',
            role=self.admin_role,
            rank_level=RANK_LEVEL_ONE,
            auth_token='tok-bc-admin',
        )

        self.staff_role = Role.objects.create(
            name='موظف تشغيل',
            rank_level=RANK_LEVEL_THREE,
            permissions_json={'design_view': True},
        )
        self.staff_user = UserProfile.objects.create(
            username='bc_staff',
            real_name='موظف عادي',
            role=self.staff_role,
            rank_level=RANK_LEVEL_THREE,
            auth_token='tok-bc-staff',
        )

    def tearDown(self):
        shutil.rmtree(self.tmp_root, ignore_errors=True)

    def _client_for(self, token: str) -> APIClient:
        client = APIClient()
        if token:
            client.credentials(HTTP_AUTHORIZATION=f'Bearer {token}')
        return client

    def _read_response_bytes(self, resp) -> bytes:
        if getattr(resp, 'streaming', False):
            return b''.join(resp.streaming_content)
        return resp.content

    # =========================================================================
    # 1. Strictly Sudo-Only Governance Across All Backup Endpoints
    # =========================================================================
    def test_all_backup_endpoints_strictly_enforce_sudo_only(self):
        with override_settings(
            STORAGE_BACKEND='local',
            MEDIA_ROOT=self.media_dir,
            CHAT_LOCAL_MEDIA_DIR=self.media_dir,
            BACKUP_ROOT=self.backup_dir,
        ):
            for non_sudo_token in ('', self.staff_user.auth_token, self.admin_user.auth_token):
                client = self._client_for(non_sudo_token)
                expected_denied = (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN) if not non_sudo_token else (status.HTTP_403_FORBIDDEN,)

                self.assertIn(client.get('/api/settings/database-backup/').status_code, expected_denied)
                self.assertIn(client.post('/api/settings/database-backup/').status_code, expected_denied)
                self.assertIn(client.get('/api/settings/backups/status/').status_code, expected_denied)
                self.assertIn(client.post('/api/settings/backups/snapshot/', {}, format='json').status_code, expected_denied)
                self.assertIn(
                    client.post('/api/settings/backups/download-ticket/', {'mode': 'fresh_db'}, format='json').status_code,
                    expected_denied,
                )

            # Sudo receives 200 on all 4 endpoints
            sudo_client = self._client_for(self.sudo_user.auth_token)

            res_db = sudo_client.get('/api/settings/database-backup/')
            self.assertEqual(res_db.status_code, status.HTTP_200_OK)
            self.assertTrue(getattr(res_db, 'streaming', False))
            self.assertGreater(len(self._read_response_bytes(res_db)), 50)

            res_status = sudo_client.get('/api/settings/backups/status/')
            self.assertEqual(res_status.status_code, status.HTTP_200_OK)
            self.assertEqual(res_status.data['active_storage_backend'], 'local')
            self.assertEqual(
                res_status.data['schedule_slots_cairo'],
                ['10:00', '12:00', '14:00', '16:00', '18:00', '00:00'],
            )
            self.assertIsNone(res_status.data['last_remote_sync'])
            self.assertIn('media_stats', res_status.data)
            self.assertIn('disk_usage', res_status.data)
            self.assertGreaterEqual(len(res_status.data['snapshots']), 1)

            res_snap = sudo_client.post('/api/settings/backups/snapshot/', {}, format='json')
            self.assertEqual(res_snap.status_code, status.HTTP_200_OK)
            self.assertTrue(res_snap.data['ok'])
            self.assertTrue(Path(res_snap.data['snapshot']['path']).is_file())

            res_ticket = sudo_client.post(
                '/api/settings/backups/download-ticket/',
                {'mode': 'fresh_db'},
                format='json',
            )
            self.assertEqual(res_ticket.status_code, status.HTTP_200_OK)
            self.assertIn('/api/settings/backups/stream/?ticket=', res_ticket.data['download_url'])

    # =========================================================================
    # 2. Single-Use Signed Tickets, Streaming Downloads, Replay/Expiry & Zero ETag Bust
    # =========================================================================
    def test_signed_download_ticket_streaming_replay_expiry_audit_and_zero_state_cache_bust(self):
        # Populate sample public media + trash file in MEDIA_ROOT
        (self.media_dir / 'models' / '2026' / '12').mkdir(parents=True, exist_ok=True)
        (self.media_dir / 'models' / '2026' / '12' / 'sample.png').write_bytes(_make_png_bytes())
        (self.media_dir / '_trash' / '2026-12-22').mkdir(parents=True, exist_ok=True)
        (self.media_dir / '_trash' / '2026-12-22' / 'old_deleted.png').write_bytes(b'archived-trash-bytes')

        with override_settings(
            STORAGE_BACKEND='local',
            MEDIA_ROOT=self.media_dir,
            CHAT_LOCAL_MEDIA_DIR=self.media_dir,
            BACKUP_ROOT=self.backup_dir,
        ):
            sudo_client = self._client_for(self.sudo_user.auth_token)
            anon_client = self._client_for('')

            state_ver_before = get_cache_version('state', ttl_seconds=0)

            # A. fresh_db streaming download
            t1_res = sudo_client.post(
                '/api/settings/backups/download-ticket/',
                {'mode': 'fresh_db'},
                format='json',
            )
            self.assertEqual(t1_res.status_code, status.HTTP_200_OK)
            dl_url_1 = t1_res.data['download_url']

            # Stream uses AllowAny (authenticated solely by signed single-use ticket)
            stream_1 = anon_client.get(dl_url_1)
            self.assertEqual(stream_1.status_code, status.HTTP_200_OK)
            self.assertTrue(getattr(stream_1, 'streaming', False))
            self.assertIn('attachment; filename="joneer_db_backup_', stream_1['Content-Disposition'])
            db_bytes = self._read_response_bytes(stream_1)
            records = json.loads(gzip.decompress(db_bytes).decode('utf-8'))
            self.assertIsInstance(records, list)
            self.assertGreater(len(records), 0)

            # Second replay of exact same ticket MUST be rejected with 403
            replay_1 = anon_client.get(dl_url_1)
            self.assertEqual(replay_1.status_code, status.HTTP_403_FORBIDDEN)

            # B. fresh_full_bundle streaming `.tar.gz` (excluding _trash by default)
            t2_res = sudo_client.post(
                '/api/settings/backups/download-ticket/',
                {'mode': 'fresh_full_bundle', 'include_trash': False},
                format='json',
            )
            self.assertEqual(t2_res.status_code, status.HTTP_200_OK)
            stream_2 = anon_client.get(t2_res.data['download_url'])
            self.assertEqual(stream_2.status_code, status.HTTP_200_OK)
            self.assertTrue(getattr(stream_2, 'streaming', False))
            self.assertIn('attachment; filename="joneer_full_backup_', stream_2['Content-Disposition'])
            self.assertIn('.tar.gz"', stream_2['Content-Disposition'])

            tar_bytes = self._read_response_bytes(stream_2)
            with tarfile.open(fileobj=io.BytesIO(tar_bytes), mode='r:gz') as tar:
                names = tar.getnames()
                self.assertIn('manifest.json', names)
                self.assertTrue(any(n.startswith('database/') for n in names))
                self.assertIn('media/models/2026/12/sample.png', names)
                self.assertFalse(any(n.startswith('media/_trash/') for n in names))

            # C. Tampered / invalid ticket -> 403
            self.assertEqual(
                anon_client.get('/api/settings/backups/stream/?ticket=tampered-invalid-ticket').status_code,
                status.HTTP_403_FORBIDDEN,
            )

            # D. Expired ticket -> 403
            t3_res = sudo_client.post(
                '/api/settings/backups/download-ticket/',
                {'mode': 'fresh_db'},
                format='json',
            )
            self.assertEqual(t3_res.status_code, status.HTTP_200_OK)
            # Expire ticket in DB record
            for row in SystemSetting.objects.filter(key__startswith=TICKET_KEY_PREFIX):
                val = dict(row.value or {})
                if not val.get('used'):
                    val['expires_at_ts'] = int(time.time()) - 10
                    SystemSetting.objects.filter(pk=row.pk).update(value=val)
            self.assertEqual(
                anon_client.get(t3_res.data['download_url']).status_code,
                status.HTTP_403_FORBIDDEN,
            )

            # E. Snapshot + status calls also never bust /api/state/ cache version
            self.assertEqual(sudo_client.post('/api/settings/backups/snapshot/', {}, format='json').status_code, 200)
            self.assertEqual(sudo_client.get('/api/settings/backups/status/').status_code, 200)

            state_ver_after = get_cache_version('state', ttl_seconds=0)
            self.assertEqual(
                state_ver_before,
                state_ver_after,
                'Backup operations must NEVER bust /api/state/ cache version!',
            )

            # AuditLog recorded for sudo downloads
            self.assertGreaterEqual(
                AuditLog.objects.filter(
                    action_type='database_backup_downloaded',
                    user_id_ref='user-sudo',
                ).count(),
                3,
            )

    # =========================================================================
    # 3. End-to-End create_factory_backup & restore_factory_backup (Zero-Deletion)
    # =========================================================================
    def test_create_and_restore_factory_backup_end_to_end_zero_deletion(self):
        # Seed a model & media files before snapshot
        model = ModelItem.objects.create(
            model_code='RST-100',
            model_type='تيشرت',
            target_cut_quantity=120,
            image='/media/models/2026/12/original.png',
        )
        orig_media = self.media_dir / 'models' / '2026' / '12' / 'original.png'
        orig_media.parent.mkdir(parents=True, exist_ok=True)
        orig_bytes = _make_png_bytes(color=(10, 180, 90))
        orig_media.write_bytes(orig_bytes)

        identical_media = self.media_dir / 'models' / '2026' / '12' / 'same.png'
        same_bytes = _make_png_bytes(color=(50, 50, 50))
        identical_media.write_bytes(same_bytes)

        with override_settings(
            STORAGE_BACKEND='local',
            MEDIA_ROOT=self.media_dir,
            CHAT_LOCAL_MEDIA_DIR=self.media_dir,
            BACKUP_ROOT=self.backup_dir,
        ):
            # 1. Create full factory backup (DB + media bundle)
            out = io.StringIO()
            call_command(
                'create_factory_backup',
                '--label', 'pre_change',
                '--include-media-tar',
                stdout=out,
            )

            db_files = sorted((self.backup_dir / 'db').glob('joneer_db_*_pre_change.json.gz'))
            bundle_files = sorted((self.backup_dir / 'bundles').glob('joneer_full_backup_*_pre_change.tar.gz'))
            self.assertEqual(len(db_files), 1)
            self.assertEqual(len(bundle_files), 1)

            bundle_path = bundle_files[0]
            bundle_meta_file = sidecar_meta_path(bundle_path)
            self.assertTrue(bundle_meta_file.is_file())
            bundle_meta = json.loads(bundle_meta_file.read_text(encoding='utf-8'))
            self.assertEqual(bundle_meta['format'], 'full_tar_gz')
            self.assertEqual(len(bundle_meta['sha256']), 64)
            self.assertIn('models', bundle_meta['row_counts'])
            self.assertGreaterEqual(bundle_meta['row_counts']['models'], 1)

            # 2. Mutate live DB and overwrite local media file with different bytes
            ModelItem.objects.filter(pk=model.pk).update(target_cut_quantity=999)
            modified_bytes = _make_png_bytes(color=(220, 20, 20))
            orig_media.write_bytes(modified_bytes)

            # 3. Restore without --yes must fail safely (no changes)
            with self.assertRaises(CommandError):
                call_command('restore_factory_backup', '--bundle-file', str(bundle_path), '--restore-media')
            model.refresh_from_db()
            self.assertEqual(model.target_cut_quantity, 999)

            # 4. Dry-run succeeds without modifying live DB or media
            dry_out = io.StringIO()
            call_command(
                'restore_factory_backup',
                '--bundle-file', str(bundle_path),
                '--restore-media',
                '--dry-run',
                stdout=dry_out,
            )
            self.assertIn('DRY-RUN', dry_out.getvalue())
            model.refresh_from_db()
            self.assertEqual(model.target_cut_quantity, 999)
            self.assertEqual(orig_media.read_bytes(), modified_bytes)

            # 5. Live restore with --yes: creates pre_restore_safety backup, restores DB, archives differing media
            live_out = io.StringIO()
            call_command(
                'restore_factory_backup',
                '--bundle-file', str(bundle_path),
                '--restore-media',
                '--yes',
                stdout=live_out,
            )

            # Mandatory pre_restore_safety snapshot created in BACKUP_ROOT/pre_restore_safety/
            safety_dir = self.backup_dir / 'pre_restore_safety'
            self.assertTrue(safety_dir.is_dir())
            safety_files = list(safety_dir.glob('joneer_db_*_pre_restore_safety.json.gz'))
            self.assertEqual(len(safety_files), 1)
            self.assertTrue(sidecar_meta_path(safety_files[0]).is_file())

            # DB restored to target_cut_quantity=120
            model.refresh_from_db()
            self.assertEqual(model.target_cut_quantity, 120)

            # Restored media matches original bytes
            self.assertEqual(orig_media.read_bytes(), orig_bytes)
            self.assertEqual(identical_media.read_bytes(), same_bytes)

            # Differing local media file was archived (NEVER deleted!) into MEDIA_ROOT/_trash/pre_restore_.../
            archived_candidates = list((self.media_dir / '_trash').glob('pre_restore_*/models/2026/12/original.png'))
            self.assertEqual(len(archived_candidates), 1)
            self.assertEqual(archived_candidates[0].read_bytes(), modified_bytes)

            # Identical file was NOT needlessly moved to trash
            self.assertEqual(list((self.media_dir / '_trash').glob('pre_restore_*/models/2026/12/same.png')), [])

            # Original backup files still exist untouched (zero auto-deletion)
            self.assertTrue(db_files[0].is_file())
            self.assertTrue(bundle_path.is_file())

    # =========================================================================
    # 4. Automated Cloud-to-Local Migration Across ALL 16 DB Media Locations
    # =========================================================================
    def test_migrate_cloud_to_local_downloads_generates_thumbs_and_normalizes_all_16_locations(self):
        r2_base = 'https://pub-joneer-test.r2.dev'
        png_bytes = _make_png_bytes(color=(40, 90, 200), size=(800, 600))
        wav_bytes = b'RIFF\x24\x00\x00\x00WAVEfmt ' + (b'\x00' * 32)

        # Build complete R2 bucket covering all 16 media locations
        r2_objects = {
            'settings/2026/12/logo_light.png': png_bytes,
            'settings/2026/12/logo_dark.png': png_bytes,
            'settings/2026/12/site_logo.png': png_bytes,
            'avatars/2026/12/user_avatar.png': png_bytes,
            'fabrics/2026/12/cotton.png': png_bytes,
            'accessories/2026/12/button.png': png_bytes,
            'purchase-requests/2026/12/pr_item.png': png_bytes,
            'factories/2026/12/brand_logo.png': png_bytes,
            'models/2026/12/model_main.png': png_bytes,
            'model-accessories/2026/12/model_acc.png': png_bytes,
            'chatter/2026/12/chatter_pic.png': png_bytes,
            'hr/2026/12/emp_photo.png': png_bytes,
            'chat_images/2026/12/chat_pic.png': png_bytes,
            'models/2026/12/snapshot_model.png': png_bytes,
            'task_images/2026/12/task_pic.png': png_bytes,
            'task_voice/2026/12/task_note.wav': wav_bytes,
            'user_sounds/user-sudo/short_ping.wav': wav_bytes,
            'user_sounds/user-sudo/ring_buzz.wav': wav_bytes,
        }
        fake_r2 = _FakeR2Client(r2_objects, page_size=5)

        # Populate all 16 DB media locations with R2 / proxy URLs
        gs = GlobalSettings.objects.first() or GlobalSettings.objects.create()
        # 1) GlobalSettings.logo -> emoji preserved on first test, plus proxy URL tested separately below
        GlobalSettings.objects.filter(pk=gs.pk).update(
            logo='🏭',
            # 2) GlobalSettings.company_logo (full R2 URL -> bare settings/...)
            company_logo=f'{r2_base}/settings/2026/12/logo_light.png',
            # 3) GlobalSettings.company_logo_dark (/media/settings/... -> bare settings/...)
            company_logo_dark='/media/settings/2026/12/logo_dark.png',
        )

        # 4) UserProfile.avatar
        UserProfile.objects.filter(pk=self.staff_user.pk).update(
            avatar=f'{r2_base}/avatars/2026/12/user_avatar.png'
        )
        # 5) Fabric.image
        fabric = Fabric.objects.create(
            name='قطن مصري اختبار',
            image=f'{r2_base}/fabrics/2026/12/cotton.png',
        )
        # 6) Accessory.image
        acc = Accessory.objects.create(
            name='زرار اختبار',
            image=f'{r2_base}/accessories/2026/12/button.png',
        )
        # 7) PurchaseRequest.image
        pr = PurchaseRequest.objects.create(
            item_name='خيط اختبار',
            image=f'/api/media/image/?key=purchase-requests/2026/12/pr_item.png',
        )
        # 8) FactoryBrand.logo_url
        brand = FactoryBrand.objects.create(
            name='براند اختبار السحابة',
            logo_url=f'{r2_base}/factories/2026/12/brand_logo.png',
        )
        # 9) ModelItem.image
        model_item = ModelItem.objects.create(
            model_code='CLD-900',
            model_type='طقم',
            target_cut_quantity=50,
            image=f'{r2_base}/models/2026/12/model_main.png',
        )
        # 10) ModelAccessory.image
        model_acc = ModelAccessory.objects.create(
            model=model_item,
            accessory_name='تيكت اختبار',
            image=f'{r2_base}/model-accessories/2026/12/model_acc.png',
        )
        # 11) ModelChatterNote.attachment_url
        chatter = ModelChatterNote.objects.create(
            model_item=model_item,
            author=self.sudo_user,
            author_name='sudo',
            body='مرفق اختبار',
            attachment_url=f'{r2_base}/chatter/2026/12/chatter_pic.png',
        )
        # 12) HREmployee.photo
        emp = HREmployee.objects.create(
            name='موظف اختبار الهجرة',
            employee_code='EMP-CLD-1',
            photo=f'{r2_base}/hr/2026/12/emp_photo.png',
        )
        # 13 & 14) ChatMessage.media_url / media_storage_key AND attached_model_snapshot["image"]
        conv = ChatConversation.objects.create(
            title='اختبار هجرة الشات',
            created_by=self.sudo_user,
            created_by_key='user-sudo',
        )
        chat_msg = ChatMessage.objects.create(
            conversation=conv,
            sender=self.sudo_user,
            sender_key='user-sudo',
            sender_name='sudo',
            message_type='image',
            media_url=f'{r2_base}/chat_images/2026/12/chat_pic.png',
            media_storage_key='',
            attached_model_snapshot={
                'id': str(model_item.pk),
                'model_code': 'CLD-900',
                'image': f'{r2_base}/models/2026/12/snapshot_model.png',
            },
        )
        # 15) DelegatedTask.image_url/image_key & audio_url/audio_key
        task = DelegatedTask.objects.create(
            title='مهمة هجرة اختبارية',
            created_by=self.sudo_user,
            created_by_key='user-sudo',
            assignee=self.staff_user,
            assignee_key=f'user-{self.staff_user.pk}',
            image_url=f'{r2_base}/task_images/2026/12/task_pic.png',
            image_key='',
            audio_url=f'{r2_base}/task_voice/2026/12/task_note.wav',
            audio_key='',
        )
        # 16) UserNotificationPreference.custom_short_sound_key & custom_ring_sound_key
        pref, _ = UserNotificationPreference.objects.update_or_create(
            owner_key='user-sudo',
            defaults={
                'custom_short_sound_key': f'{r2_base}/user_sounds/user-sudo/short_ping.wav',
                'custom_ring_sound_key': '/media/user_sounds/user-sudo/ring_buzz.wav',
            },
        )

        with override_settings(
            STORAGE_BACKEND='local',
            MEDIA_ROOT=self.media_dir,
            CHAT_LOCAL_MEDIA_DIR=self.media_dir,
            BACKUP_ROOT=self.backup_dir,
            R2_ACCOUNT_ID='acct-test',
            R2_ACCESS_KEY_ID='key-test',
            R2_SECRET_ACCESS_KEY='secret-test',
            R2_BUCKET_NAME='joneer-bucket',
            R2_PUBLIC_BASE_URL=r2_base,
        ), patch(
            'api.management.commands.migrate_cloud_to_local._build_r2_client',
            return_value=fake_r2,
        ):
            out = io.StringIO()
            call_command('migrate_cloud_to_local', '--workers', '2', stdout=out)

            # Verify Phase 1 downloads + missing WebP thumbnail generation
            for key in r2_objects:
                self.assertTrue((self.media_dir / key).is_file(), f'Expected downloaded file: {key}')

            # Public images must now have sibling 420px WebP thumbnails
            for pub_key in (
                'models/2026/12/model_main.png',
                'models/2026/12/snapshot_model.png',
                'fabrics/2026/12/cotton.png',
                'accessories/2026/12/button.png',
                'settings/2026/12/logo_light.png',
            ):
                thumb_p = self.media_dir / 'thumbs' / f'{pub_key}.webp'
                self.assertTrue(thumb_p.is_file(), f'Expected generated thumbnail: {thumb_p}')

            # Verify Phase 2 normalization across ALL 16 DB locations
            gs.refresh_from_db()
            self.assertEqual(gs.logo, '🏭')  # Emoji preserved!
            self.assertEqual(gs.company_logo, 'settings/2026/12/logo_light.png')
            self.assertEqual(gs.company_logo_dark, 'settings/2026/12/logo_dark.png')

            self.staff_user.refresh_from_db()
            self.assertEqual(self.staff_user.avatar, '/media/avatars/2026/12/user_avatar.png')

            fabric.refresh_from_db()
            self.assertEqual(fabric.image, '/media/fabrics/2026/12/cotton.png')

            acc.refresh_from_db()
            self.assertEqual(acc.image, '/media/accessories/2026/12/button.png')

            pr.refresh_from_db()
            self.assertEqual(pr.image, '/media/purchase-requests/2026/12/pr_item.png')

            brand.refresh_from_db()
            self.assertEqual(brand.logo_url, '/media/factories/2026/12/brand_logo.png')

            model_item.refresh_from_db()
            self.assertEqual(model_item.image, '/media/models/2026/12/model_main.png')

            model_acc.refresh_from_db()
            self.assertEqual(model_acc.image, '/media/model-accessories/2026/12/model_acc.png')

            chatter.refresh_from_db()
            self.assertEqual(chatter.attachment_url, '/media/chatter/2026/12/chatter_pic.png')

            emp.refresh_from_db()
            self.assertEqual(emp.photo, '/media/hr/2026/12/emp_photo.png')

            chat_msg.refresh_from_db()
            self.assertEqual(chat_msg.media_storage_key, 'chat_images/2026/12/chat_pic.png')
            self.assertEqual(chat_msg.media_url, '/api/chat/local-media/chat_images/2026/12/chat_pic.png')
            self.assertEqual(
                chat_msg.attached_model_snapshot['image'],
                '/media/models/2026/12/snapshot_model.png',
            )

            task.refresh_from_db()
            self.assertEqual(task.image_key, 'task_images/2026/12/task_pic.png')
            self.assertEqual(task.image_url, '/api/tasks/local-media/task_images/2026/12/task_pic.png')
            self.assertEqual(task.audio_key, 'task_voice/2026/12/task_note.wav')
            self.assertEqual(task.audio_url, '/api/tasks/local-media/task_voice/2026/12/task_note.wav')

            pref.refresh_from_db()
            self.assertEqual(pref.custom_short_sound_key, 'user_sounds/user-sudo/short_ping.wav')
            self.assertEqual(pref.custom_ring_sound_key, 'user_sounds/user-sudo/ring_buzz.wav')

            # Verify Phase 3 report
            report_path = self.backup_dir / 'cloud_migration_report.json'
            self.assertTrue(report_path.is_file())
            report = json.loads(report_path.read_text(encoding='utf-8'))
            self.assertEqual(report['downloaded_objects'], len(r2_objects))
            self.assertGreaterEqual(report['generated_thumbs'], 12)
            self.assertEqual(report['missing_files_count'], 0)
            self.assertGreaterEqual(report['verified_on_disk'], 16)

            # Also verify GlobalSettings.logo proxy URL normalization when not an emoji
            GlobalSettings.objects.filter(pk=gs.pk).update(
                logo='/api/media/image/?key=settings/2026/12/site_logo.png'
            )
            call_command('migrate_cloud_to_local', '--skip-download', stdout=io.StringIO())
            gs.refresh_from_db()
            self.assertEqual(gs.logo, '/media/settings/2026/12/site_logo.png')

            # Re-running with R2 skips all already-downloaded identical-size files (idempotent!)
            fake_r2.get_object_calls.clear()
            call_command('migrate_cloud_to_local', '--workers', '1', stdout=io.StringIO())
            self.assertEqual(len(fake_r2.get_object_calls), 0)
