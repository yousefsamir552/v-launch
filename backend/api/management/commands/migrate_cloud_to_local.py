"""Automated Cloud-to-Factory Media Sync & DB URL Normalization (`Neon + Cloudflare R2` -> Local).

Usage::

    python manage.py migrate_cloud_to_local --dry-run
    python manage.py migrate_cloud_to_local --workers 6
    python manage.py migrate_cloud_to_local --skip-download
    python manage.py migrate_cloud_to_local --verify-only

Phases:
1. Non-destructive R2 bucket full sync to `MEDIA_ROOT` (paginating `list_objects_v2`,
   skipping unchanged local files by byte size unless `--force-redownload`, NEVER
   deleting anything from R2 or `MEDIA_ROOT`) + ensuring 420px WebP thumbnails exist
   under `MEDIA_ROOT/thumbs/<key>.webp`.
2. Batched atomic normalization of all 16 audited DB media locations.
3. Disk verification report written to `BACKUP_ROOT/cloud_migration_report.json`.
"""

from concurrent.futures import ThreadPoolExecutor, as_completed
import json
import os
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

from django.conf import settings
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction
from django.utils import timezone

from api import models
from api.services_backup import get_backup_root
from api.storage_r2 import (
    PUBLIC_IMAGE_FOLDERS,
    THUMB_PREFIX,
    generate_thumbnail,
    get_media_root,
    is_embedded_image,
    resolve_local_media_path,
    thumb_key_for_key,
)

PUBLIC_THUMB_FOLDERS = tuple(dict.fromkeys([
    *PUBLIC_IMAGE_FOLDERS,
    'models',
    'fabrics',
    'accessories',
    'avatars',
    'factories',
    'hr',
    'settings',
    'purchase_requests',
    'purchase-requests',
    'model-accessories',
    'chatter',
]))

ALL_KNOWN_MEDIA_PREFIXES = tuple(dict.fromkeys([
    *(f'{folder}/' for folder in PUBLIC_THUMB_FOLDERS),
    'thumbs/',
    'chat_images/',
    'chat_voice/',
    'task_images/',
    'task_voice/',
    'user_sounds/',
]))

IMAGE_FILE_EXTENSIONS = frozenset({'.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp', '.tif', '.tiff'})

# Direct public URL fields -> normalized to `/media/<key>`
DIRECT_PUBLIC_MEDIA_TARGETS = (
    ('UserProfile', 'avatar'),
    ('Fabric', 'image'),
    ('Accessory', 'image'),
    ('PurchaseRequest', 'image'),
    ('FactoryBrand', 'logo_url'),
    ('ModelItem', 'image'),
    ('ModelAccessory', 'image'),
    ('ModelChatterNote', 'attachment_url'),
    ('HREmployee', 'photo'),
)


def _is_safe_rel_key(key: str) -> bool:
    clean = str(key or '').strip().lstrip('/')
    if not clean or '..' in clean or '\\' in clean or '\x00' in clean:
        return False
    return True


def _is_emoji_or_short_symbol(value: str) -> bool:
    text = str(value or '').strip()
    return (
        bool(text)
        and len(text) <= 16
        and '/' not in text
        and '\\' not in text
        and ':' not in text
        and '<' not in text
        and '>' not in text
    )


def extract_media_key(
    raw_value,
    *,
    r2_public_base: str = '',
    r2_bucket: str = '',
    allowed_prefixes=None,
) -> str:
    """Extracts a clean relative storage key from R2 URLs, legacy proxy URLs, `/media/...`, or bare keys.

    Returns empty string if the value is empty, an emoji, Base64, or an unrelated external URL.
    """
    if not isinstance(raw_value, str):
        return ''
    text = raw_value.strip()
    if not text or is_embedded_image(text) or _is_emoji_or_short_symbol(text):
        return ''

    candidate = ''

    # 1. Legacy Django proxy URL: `/api/media/image/?key=...` or `https://.../api/media/image/?key=...`
    if '/api/media/image' in text:
        try:
            parsed = urlparse(text)
            qs = parse_qs(parsed.query)
            key_vals = qs.get('key') or []
            if key_vals:
                candidate = unquote(key_vals[0]).strip().lstrip('/')
        except Exception:
            candidate = ''

    # 2. Local media routes
    elif text.startswith('/media/'):
        candidate = unquote(text[len('/media/'):].split('?', 1)[0]).strip().lstrip('/')
    elif text.startswith('/api/chat/local-media/'):
        candidate = unquote(text[len('/api/chat/local-media/'):].split('?', 1)[0]).strip().lstrip('/')
    elif text.startswith('/api/tasks/local-media/'):
        candidate = unquote(text[len('/api/tasks/local-media/'):].split('?', 1)[0]).strip().lstrip('/')

    # 3. Full http(s) URL (R2 public URL or R2 endpoint URL or known folder path)
    elif text.lower().startswith(('http://', 'https://')):
        base = str(r2_public_base or '').strip().rstrip('/')
        if base and text.startswith(f'{base}/'):
            candidate = unquote(text[len(base) + 1:].split('?', 1)[0]).strip().lstrip('/')
        else:
            parsed = urlparse(text)
            path_part = unquote(parsed.path or '').lstrip('/')
            if r2_bucket and path_part.startswith(f'{r2_bucket}/'):
                path_part = path_part[len(r2_bucket) + 1:]
            host_lower = (parsed.hostname or '').lower()
            is_r2_host = (
                host_lower.endswith('.r2.dev')
                or host_lower.endswith('.r2.cloudflarestorage.com')
                or '.r2.' in host_lower
            )
            if is_r2_host or any(path_part.startswith(pref) for pref in ALL_KNOWN_MEDIA_PREFIXES):
                candidate = path_part

    # 4. Bare relative key (e.g. `settings/2026/...`, `user_sounds/...`, `chat_images/...`)
    elif not text.startswith('/'):
        bare = text.split('?', 1)[0].strip().lstrip('/')
        if any(bare.startswith(pref) for pref in ALL_KNOWN_MEDIA_PREFIXES):
            candidate = bare

    if not candidate or not _is_safe_rel_key(candidate):
        return ''

    if allowed_prefixes:
        if not any(candidate.startswith(pref) and len(candidate) > len(pref) for pref in allowed_prefixes):
            return ''

    return candidate


def _build_r2_client(
    *,
    account_id: str,
    access_key: str,
    secret_key: str,
    endpoint_url: str,
    region: str = 'auto',
):
    import boto3
    from botocore.config import Config

    resolved_endpoint = endpoint_url.strip().rstrip('/') if endpoint_url else (
        f'https://{account_id}.r2.cloudflarestorage.com' if account_id else ''
    )
    if not resolved_endpoint:
        raise CommandError('R2_ACCOUNT_ID أو R2_ENDPOINT_URL مطلوب للاتصال بـ Cloudflare R2.')

    return boto3.client(
        's3',
        endpoint_url=resolved_endpoint,
        aws_access_key_id=access_key,
        aws_secret_access_key=secret_key,
        region_name=region or 'auto',
        config=Config(
            signature_version='s3v4',
            retries={'max_attempts': 3, 'mode': 'standard'},
            connect_timeout=10,
            read_timeout=30,
            max_pool_connections=16,
        ),
    )


def _iter_bucket_objects(client, bucket: str):
    """Paginates through EVERY object in the R2 bucket via `list_objects_v2`."""
    continuation_token = None
    while True:
        kwargs = {'Bucket': bucket}
        if continuation_token:
            kwargs['ContinuationToken'] = continuation_token
        response = client.list_objects_v2(**kwargs)
        for obj in response.get('Contents') or []:
            yield obj
        if not response.get('IsTruncated'):
            break
        continuation_token = response.get('NextContinuationToken')
        if not continuation_token:
            break


class Command(BaseCommand):
    help = (
        'ينقل جميع صور وملفات Cloudflare R2 محلياً إلى MEDIA_ROOT مع توليد المصغّرات (420px WebP) '
        'وتطبيع جميع مواقع الوسائط الـ 16 في قاعدة البيانات وكتابة تقرير تحقق شامل.'
    )

    def add_arguments(self, parser):
        parser.add_argument(
            '--dry-run',
            action='store_true',
            default=False,
            help='وضع الفحص بدون تنزيل ملفات أو تعديل قاعدة البيانات.',
        )
        parser.add_argument(
            '--skip-download',
            action='store_true',
            default=False,
            help='تخطي تنزيل الملفات من Cloudflare R2 والاكتفاء بتوليد المصغّرات وتطبيع قاعدة البيانات والتحقق.',
        )
        parser.add_argument(
            '--verify-only',
            action='store_true',
            default=False,
            help='التحقق من وجود جميع ملفات الوسائط المرجعية في قاعدة البيانات على القرص المحلي فقط.',
        )
        parser.add_argument(
            '--force-redownload',
            action='store_true',
            default=False,
            help='إعادة تنزيل جميع ملفات R2 حتى لو كانت موجودة محلياً بنفس الحجم.',
        )
        parser.add_argument(
            '--workers',
            type=int,
            default=6,
            help='عدد خيوط التنزيل المتوازية من R2 (افتراضي: 6).',
        )
        # Optional R2 credential overrides (works even when STORAGE_BACKEND=local in .env)
        parser.add_argument('--r2-account-id', type=str, default='')
        parser.add_argument('--r2-access-key-id', type=str, default='')
        parser.add_argument('--r2-secret-access-key', type=str, default='')
        parser.add_argument('--r2-bucket-name', type=str, default='')
        parser.add_argument('--r2-endpoint-url', type=str, default='')
        parser.add_argument('--r2-public-base-url', type=str, default='')

    def _resolve_r2_config(self, options) -> dict:
        def _pick(opt_key: str, env_key: str, default: str = '') -> str:
            cli_val = str(options.get(opt_key) or '').strip()
            if cli_val:
                return cli_val
            settings_val = str(getattr(settings, env_key, '') or '').strip()
            if settings_val:
                return settings_val
            return str(os.environ.get(env_key, default) or default).strip()

        return {
            'account_id': _pick('r2_account_id', 'R2_ACCOUNT_ID'),
            'access_key': _pick('r2_access_key_id', 'R2_ACCESS_KEY_ID'),
            'secret_key': _pick('r2_secret_access_key', 'R2_SECRET_ACCESS_KEY'),
            'bucket': _pick('r2_bucket_name', 'R2_BUCKET_NAME'),
            'endpoint_url': _pick('r2_endpoint_url', 'R2_ENDPOINT_URL'),
            'public_base_url': _pick('r2_public_base_url', 'R2_PUBLIC_BASE_URL').rstrip('/'),
            'region': str(getattr(settings, 'R2_REGION', 'auto') or 'auto').strip(),
        }

    # -----------------------------------------------------------------------
    # Phase 1: R2 Sync + Missing WebP Thumbnail Generation
    # -----------------------------------------------------------------------
    def _phase1_sync_r2_and_thumbs(self, *, r2_cfg: dict, options: dict) -> dict:
        dry_run = bool(options.get('dry_run'))
        skip_download = bool(options.get('skip_download'))
        verify_only = bool(options.get('verify_only'))
        force_redownload = bool(options.get('force_redownload'))
        workers = max(1, int(options.get('workers') or 6))

        media_root = get_media_root()
        if not dry_run and not verify_only:
            media_root.mkdir(parents=True, exist_ok=True)

        downloaded_objects = 0
        skipped_existing = 0
        failed_downloads = []

        if not skip_download and not verify_only:
            has_creds = bool(
                r2_cfg['bucket']
                and r2_cfg['access_key']
                and r2_cfg['secret_key']
                and (r2_cfg['account_id'] or r2_cfg['endpoint_url'])
            )
            if not has_creds:
                raise CommandError(
                    'بيانات Cloudflare R2 غير مكتملة (R2_ACCOUNT_ID / R2_ACCESS_KEY_ID / '
                    'R2_SECRET_ACCESS_KEY / R2_BUCKET_NAME). مرّرها عبر البيئة أو وسائط --r2-*، '
                    'أو استخدم --skip-download / --verify-only.'
                )

            client = _build_r2_client(
                account_id=r2_cfg['account_id'],
                access_key=r2_cfg['access_key'],
                secret_key=r2_cfg['secret_key'],
                endpoint_url=r2_cfg['endpoint_url'],
                region=r2_cfg['region'],
            )
            bucket = r2_cfg['bucket']

            pending_downloads = []
            for obj in _iter_bucket_objects(client, bucket):
                key = str(obj.get('Key') or '').strip().lstrip('/')
                if not key or key.endswith('/') or not _is_safe_rel_key(key):
                    continue
                local_path = resolve_local_media_path(key)
                if local_path is None:
                    continue
                remote_size = int(obj.get('Size') or 0)
                if (
                    not force_redownload
                    and local_path.is_file()
                    and local_path.stat().st_size == remote_size
                ):
                    skipped_existing += 1
                    continue
                pending_downloads.append((key, local_path))

            if dry_run:
                downloaded_objects = len(pending_downloads)
            else:
                def _download_one(item):
                    obj_key, dest_path = item
                    resp = client.get_object(Bucket=bucket, Key=obj_key)
                    body = resp['Body']
                    dest_path.parent.mkdir(parents=True, exist_ok=True)
                    with open(dest_path, 'wb') as out_fh:
                        if hasattr(body, 'iter_chunks'):
                            for chunk in body.iter_chunks(chunk_size=1024 * 1024):
                                if chunk:
                                    out_fh.write(chunk)
                        else:
                            out_fh.write(body.read())
                    return obj_key

                if workers == 1 or len(pending_downloads) <= 1:
                    for item in pending_downloads:
                        try:
                            _download_one(item)
                            downloaded_objects += 1
                        except Exception as exc:
                            failed_downloads.append({'key': item[0], 'error': str(exc)})
                else:
                    with ThreadPoolExecutor(max_workers=workers) as pool:
                        futures = {pool.submit(_download_one, item): item[0] for item in pending_downloads}
                        for fut in as_completed(futures):
                            obj_key = futures[fut]
                            try:
                                fut.result()
                                downloaded_objects += 1
                            except Exception as exc:
                                failed_downloads.append({'key': obj_key, 'error': str(exc)})

        # Generate missing 420px WebP thumbnails for every public image in MEDIA_ROOT
        generated_thumbs = 0
        failed_thumbs = []
        if not verify_only and media_root.is_dir():
            for folder in PUBLIC_THUMB_FOLDERS:
                folder_dir = media_root / folder
                if not folder_dir.is_dir():
                    continue
                for dirpath, _dirnames, filenames in os.walk(folder_dir, followlinks=False):
                    for fname in filenames:
                        full_p = Path(dirpath) / fname
                        if full_p.is_symlink() or not full_p.is_file():
                            continue
                        if full_p.suffix.lower() not in IMAGE_FILE_EXTENSIONS:
                            continue
                        rel_key = full_p.relative_to(media_root).as_posix()
                        if rel_key.startswith(THUMB_PREFIX) or rel_key.startswith('_trash/'):
                            continue
                        t_key = thumb_key_for_key(rel_key)
                        thumb_path = resolve_local_media_path(t_key)
                        if thumb_path is None or thumb_path.is_file():
                            continue
                        if dry_run:
                            generated_thumbs += 1
                            continue
                        try:
                            orig_bytes = full_p.read_bytes()
                            thumb_bytes, _ct, _ext = generate_thumbnail(orig_bytes)
                            thumb_path.parent.mkdir(parents=True, exist_ok=True)
                            thumb_path.write_bytes(thumb_bytes)
                            generated_thumbs += 1
                        except Exception as exc:
                            failed_thumbs.append({'key': rel_key, 'error': str(exc)})

        return {
            'downloaded_objects': downloaded_objects,
            'skipped_existing_objects': skipped_existing,
            'failed_downloads': failed_downloads,
            'generated_thumbs': generated_thumbs,
            'failed_thumbs': failed_thumbs,
        }

    # -----------------------------------------------------------------------
    # Phase 2: Exhaustive Normalization of All 16 DB Media Locations
    # -----------------------------------------------------------------------
    def _phase2_normalize_db(self, *, r2_cfg: dict, dry_run: bool) -> dict:
        by_model = {}
        r2_base = r2_cfg['public_base_url']
        r2_bucket = r2_cfg['bucket']

        def _bump(label: str, count: int = 1):
            by_model[label] = by_model.get(label, 0) + count

        # 1-3: GlobalSettings.logo, company_logo, company_logo_dark
        with transaction.atomic():
            for gs in models.GlobalSettings.objects.all().only('pk', 'logo', 'company_logo', 'company_logo_dark'):
                updates = {}

                # 1. GlobalSettings.logo (preserve emoji like '🏭'; normalize R2 or /api/media/image/ -> /media/<key>)
                logo_val = gs.logo or ''
                if logo_val and not _is_emoji_or_short_symbol(logo_val):
                    logo_key = extract_media_key(logo_val, r2_public_base=r2_base, r2_bucket=r2_bucket)
                    if logo_key:
                        target_logo = f'/media/{logo_key}'
                        if logo_val != target_logo:
                            updates['logo'] = target_logo
                            _bump('GlobalSettings.logo')

                # 2. GlobalSettings.company_logo -> bare key `settings/...`
                cl_val = gs.company_logo or ''
                if cl_val:
                    cl_key = extract_media_key(
                        cl_val,
                        r2_public_base=r2_base,
                        r2_bucket=r2_bucket,
                        allowed_prefixes=('settings/',),
                    )
                    if cl_key and cl_val != cl_key:
                        updates['company_logo'] = cl_key
                        _bump('GlobalSettings.company_logo')

                # 3. GlobalSettings.company_logo_dark -> bare key `settings/...`
                cld_val = gs.company_logo_dark or ''
                if cld_val:
                    cld_key = extract_media_key(
                        cld_val,
                        r2_public_base=r2_base,
                        r2_bucket=r2_bucket,
                        allowed_prefixes=('settings/',),
                    )
                    if cld_key and cld_val != cld_key:
                        updates['company_logo_dark'] = cld_key
                        _bump('GlobalSettings.company_logo_dark')

                if updates and not dry_run:
                    models.GlobalSettings.objects.filter(pk=gs.pk).update(**updates)

        # 4-12: Direct public image URL fields -> `/media/<key>`
        for model_name, field_name in DIRECT_PUBLIC_MEDIA_TARGETS:
            model_cls = getattr(models, model_name, None)
            if model_cls is None:
                continue
            label = f'{model_name}.{field_name}'
            qs = (
                model_cls.objects
                .exclude(**{f'{field_name}__isnull': True})
                .exclude(**{field_name: ''})
                .only('pk', field_name)
            )
            batch_updates = []
            for obj in qs.iterator(chunk_size=200):
                raw_val = getattr(obj, field_name, '') or ''
                key = extract_media_key(raw_val, r2_public_base=r2_base, r2_bucket=r2_bucket)
                if not key:
                    continue
                target_url = f'/media/{key}'
                if raw_val != target_url:
                    batch_updates.append((obj.pk, target_url))
                    _bump(label)
                if len(batch_updates) >= 200:
                    if not dry_run:
                        with transaction.atomic():
                            for pk_val, new_url in batch_updates:
                                model_cls.objects.filter(pk=pk_val).update(**{field_name: new_url})
                    batch_updates.clear()
            if batch_updates and not dry_run:
                with transaction.atomic():
                    for pk_val, new_url in batch_updates:
                        model_cls.objects.filter(pk=pk_val).update(**{field_name: new_url})

        # 13 & 14: ChatMessage (media_url + media_storage_key, AND attached_model_snapshot["image"])
        chat_qs = models.ChatMessage.objects.only(
            'pk', 'media_url', 'media_storage_key', 'attached_model_snapshot'
        )
        chat_batch = []
        for msg in chat_qs.iterator(chunk_size=200):
            updates = {}

            # 13. media_url & media_storage_key
            raw_m_key = (msg.media_storage_key or '').strip()
            raw_m_url = (msg.media_url or '').strip()
            resolved_chat_key = (
                extract_media_key(
                    raw_m_key,
                    r2_public_base=r2_base,
                    r2_bucket=r2_bucket,
                    allowed_prefixes=('chat_images/', 'chat_voice/'),
                )
                or extract_media_key(
                    raw_m_url,
                    r2_public_base=r2_base,
                    r2_bucket=r2_bucket,
                    allowed_prefixes=('chat_images/', 'chat_voice/'),
                )
            )
            if resolved_chat_key:
                target_chat_url = f'/api/chat/local-media/{resolved_chat_key}'
                if raw_m_key != resolved_chat_key:
                    updates['media_storage_key'] = resolved_chat_key
                if raw_m_url != target_chat_url:
                    updates['media_url'] = target_chat_url
                if 'media_storage_key' in updates or 'media_url' in updates:
                    _bump('ChatMessage.media')

            # 14. attached_model_snapshot (JSONField)
            snap = msg.attached_model_snapshot
            if isinstance(snap, dict):
                snap_copy = dict(snap)
                snap_changed = False
                for snap_field in ('image', 'image_thumb'):
                    raw_img = snap_copy.get(snap_field)
                    if isinstance(raw_img, str) and raw_img.strip():
                        img_key = extract_media_key(raw_img, r2_public_base=r2_base, r2_bucket=r2_bucket)
                        if img_key:
                            target_snap_url = f'/media/{img_key}'
                            if raw_img.strip() != target_snap_url:
                                snap_copy[snap_field] = target_snap_url
                                snap_changed = True
                if snap_changed:
                    updates['attached_model_snapshot'] = snap_copy
                    _bump('ChatMessage.attached_model_snapshot')

            if updates:
                chat_batch.append((msg.pk, updates))
            if len(chat_batch) >= 200:
                if not dry_run:
                    with transaction.atomic():
                        for pk_val, upd in chat_batch:
                            models.ChatMessage.objects.filter(pk=pk_val).update(**upd)
                chat_batch.clear()
        if chat_batch and not dry_run:
            with transaction.atomic():
                for pk_val, upd in chat_batch:
                    models.ChatMessage.objects.filter(pk=pk_val).update(**upd)

        # 15: DelegatedTask (image_url / image_key & audio_url / audio_key)
        task_qs = models.DelegatedTask.objects.only('pk', 'image_url', 'image_key', 'audio_url', 'audio_key')
        task_batch = []
        for task in task_qs.iterator(chunk_size=200):
            updates = {}

            img_key = (
                extract_media_key(
                    task.image_key or '',
                    r2_public_base=r2_base,
                    r2_bucket=r2_bucket,
                    allowed_prefixes=('task_images/',),
                )
                or extract_media_key(
                    task.image_url or '',
                    r2_public_base=r2_base,
                    r2_bucket=r2_bucket,
                    allowed_prefixes=('task_images/',),
                )
            )
            if img_key:
                target_img_url = f'/api/tasks/local-media/{img_key}'
                if (task.image_key or '').strip() != img_key:
                    updates['image_key'] = img_key
                if (task.image_url or '').strip() != target_img_url:
                    updates['image_url'] = target_img_url
                if 'image_key' in updates or 'image_url' in updates:
                    _bump('DelegatedTask.image')

            aud_key = (
                extract_media_key(
                    task.audio_key or '',
                    r2_public_base=r2_base,
                    r2_bucket=r2_bucket,
                    allowed_prefixes=('task_voice/',),
                )
                or extract_media_key(
                    task.audio_url or '',
                    r2_public_base=r2_base,
                    r2_bucket=r2_bucket,
                    allowed_prefixes=('task_voice/',),
                )
            )
            if aud_key:
                target_aud_url = f'/api/tasks/local-media/{aud_key}'
                if (task.audio_key or '').strip() != aud_key:
                    updates['audio_key'] = aud_key
                if (task.audio_url or '').strip() != target_aud_url:
                    updates['audio_url'] = target_aud_url
                if 'audio_key' in updates or 'audio_url' in updates:
                    _bump('DelegatedTask.audio')

            if updates:
                task_batch.append((task.pk, updates))
            if len(task_batch) >= 200:
                if not dry_run:
                    with transaction.atomic():
                        for pk_val, upd in task_batch:
                            models.DelegatedTask.objects.filter(pk=pk_val).update(**upd)
                task_batch.clear()
        if task_batch and not dry_run:
            with transaction.atomic():
                for pk_val, upd in task_batch:
                    models.DelegatedTask.objects.filter(pk=pk_val).update(**upd)

        # 16: UserNotificationPreference.custom_short_sound_key & custom_ring_sound_key -> bare `user_sounds/...`
        pref_qs = models.UserNotificationPreference.objects.only(
            'pk', 'custom_short_sound_key', 'custom_ring_sound_key'
        )
        with transaction.atomic():
            for pref in pref_qs.iterator(chunk_size=200):
                updates = {}
                for field_name in ('custom_short_sound_key', 'custom_ring_sound_key'):
                    raw_val = (getattr(pref, field_name, '') or '').strip()
                    if not raw_val:
                        continue
                    s_key = extract_media_key(
                        raw_val,
                        r2_public_base=r2_base,
                        r2_bucket=r2_bucket,
                        allowed_prefixes=('user_sounds/',),
                    )
                    if s_key and raw_val != s_key:
                        updates[field_name] = s_key
                        _bump(f'UserNotificationPreference.{field_name}')
                if updates and not dry_run:
                    models.UserNotificationPreference.objects.filter(pk=pref.pk).update(**updates)

        return by_model

    # -----------------------------------------------------------------------
    # Phase 3: Verification Against MEDIA_ROOT on Disk
    # -----------------------------------------------------------------------
    def _phase3_verify_on_disk(self, *, r2_cfg: dict) -> dict:
        r2_base = r2_cfg['public_base_url']
        r2_bucket = r2_cfg['bucket']
        verified_on_disk = 0
        missing_files = []

        def _check(model_label: str, pk_val, field_name: str, raw_value, allowed_prefixes=None):
            nonlocal verified_on_disk
            key = extract_media_key(
                raw_value,
                r2_public_base=r2_base,
                r2_bucket=r2_bucket,
                allowed_prefixes=allowed_prefixes,
            )
            if not key:
                return
            local_path = resolve_local_media_path(key)
            if local_path is not None and local_path.is_file():
                verified_on_disk += 1
            else:
                missing_files.append({
                    'model': model_label,
                    'pk': pk_val,
                    'field': field_name,
                    'key': key,
                })

        for gs in models.GlobalSettings.objects.all().only('pk', 'logo', 'company_logo', 'company_logo_dark'):
            _check('GlobalSettings', gs.pk, 'logo', gs.logo)
            _check('GlobalSettings', gs.pk, 'company_logo', gs.company_logo, allowed_prefixes=('settings/',))
            _check('GlobalSettings', gs.pk, 'company_logo_dark', gs.company_logo_dark, allowed_prefixes=('settings/',))

        for model_name, field_name in DIRECT_PUBLIC_MEDIA_TARGETS:
            model_cls = getattr(models, model_name, None)
            if model_cls is None:
                continue
            qs = (
                model_cls.objects
                .exclude(**{f'{field_name}__isnull': True})
                .exclude(**{field_name: ''})
                .only('pk', field_name)
            )
            for obj in qs.iterator(chunk_size=200):
                _check(model_name, obj.pk, field_name, getattr(obj, field_name, ''))

        for msg in models.ChatMessage.objects.only('pk', 'media_url', 'media_storage_key', 'attached_model_snapshot').iterator(chunk_size=200):
            if msg.media_storage_key or msg.media_url:
                _check(
                    'ChatMessage',
                    msg.pk,
                    'media',
                    msg.media_storage_key or msg.media_url,
                    allowed_prefixes=('chat_images/', 'chat_voice/'),
                )
            if isinstance(msg.attached_model_snapshot, dict) and msg.attached_model_snapshot.get('image'):
                _check('ChatMessage', msg.pk, 'attached_model_snapshot.image', msg.attached_model_snapshot.get('image'))

        for task in models.DelegatedTask.objects.only('pk', 'image_url', 'image_key', 'audio_url', 'audio_key').iterator(chunk_size=200):
            if task.image_key or task.image_url:
                _check('DelegatedTask', task.pk, 'image', task.image_key or task.image_url, allowed_prefixes=('task_images/',))
            if task.audio_key or task.audio_url:
                _check('DelegatedTask', task.pk, 'audio', task.audio_key or task.audio_url, allowed_prefixes=('task_voice/',))

        for pref in models.UserNotificationPreference.objects.only('pk', 'custom_short_sound_key', 'custom_ring_sound_key').iterator(chunk_size=200):
            if pref.custom_short_sound_key:
                _check('UserNotificationPreference', pref.pk, 'custom_short_sound_key', pref.custom_short_sound_key, allowed_prefixes=('user_sounds/',))
            if pref.custom_ring_sound_key:
                _check('UserNotificationPreference', pref.pk, 'custom_ring_sound_key', pref.custom_ring_sound_key, allowed_prefixes=('user_sounds/',))

        return {
            'verified_on_disk': verified_on_disk,
            'missing_files_count': len(missing_files),
            'missing_files': missing_files,
        }

    def handle(self, *args, **options):
        dry_run = bool(options.get('dry_run'))
        verify_only = bool(options.get('verify_only'))
        mode = 'verify_only' if verify_only else ('dry_run' if dry_run else 'apply')

        r2_cfg = self._resolve_r2_config(options)
        self.stdout.write(f'=== Joneer Cloud-to-Local Migration [{mode.upper()}] ===')

        phase1 = self._phase1_sync_r2_and_thumbs(r2_cfg=r2_cfg, options=options)
        if verify_only:
            normalized_by_model = {}
        else:
            normalized_by_model = self._phase2_normalize_db(r2_cfg=r2_cfg, dry_run=dry_run)
        phase3 = self._phase3_verify_on_disk(r2_cfg=r2_cfg)

        total_normalized = sum(normalized_by_model.values())
        report = {
            'created_at_cairo': timezone.localtime(timezone.now()).isoformat(),
            'mode': mode,
            'media_root': str(get_media_root()),
            'downloaded_objects': phase1['downloaded_objects'],
            'skipped_existing_objects': phase1['skipped_existing_objects'],
            'failed_downloads_count': len(phase1['failed_downloads']),
            'failed_downloads': phase1['failed_downloads'],
            'generated_thumbs': phase1['generated_thumbs'],
            'failed_thumbs_count': len(phase1['failed_thumbs']),
            'normalized_db_fields_by_model': normalized_by_model,
            'total_normalized_db_fields': total_normalized,
            'verified_on_disk': phase3['verified_on_disk'],
            'missing_files_count': phase3['missing_files_count'],
            'missing_files': phase3['missing_files'],
        }

        backup_root = get_backup_root()
        backup_root.mkdir(parents=True, exist_ok=True)
        report_path = backup_root / 'cloud_migration_report.json'
        report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')

        self.stdout.write(
            f"Phase 1 (R2 & Thumbs): downloaded_objects={report['downloaded_objects']}, "
            f"skipped_existing={report['skipped_existing_objects']}, "
            f"generated_thumbs={report['generated_thumbs']}"
        )
        self.stdout.write(
            f"Phase 2 (DB Normalization): total_normalized={total_normalized} | "
            f"by_model={json.dumps(normalized_by_model, ensure_ascii=False)}"
        )
        self.stdout.write(
            f"Phase 3 (Verification): verified_on_disk={report['verified_on_disk']}, "
            f"missing_files={report['missing_files_count']}"
        )
        self.stdout.write(self.style.SUCCESS(f'Report saved to: {report_path}'))
