"""Factory Backup, Point-in-Time Restore & Single-Use Streaming Download Service.

Shared cleanly between:
- CLI management commands (`create_factory_backup`, `restore_factory_backup`)
- `sudo`-only HTTP endpoints (`/api/settings/database-backup/`, `/api/settings/backups/...`)

Strict Non-Negotiable Invariants:
1. Strict Zero-Deletion Policy: NEVER `unlink()` historical backups or user media in
   `BACKUP_ROOT` / `MEDIA_ROOT`. Overwritten local media during restore is archived to
   `MEDIA_ROOT/_trash/pre_restore_<timestamp>/<rel>`.
2. Zero RAM Spikes: All SHA-256 checksums, DB dumps, `.tar.gz` bundles, and HTTP
   downloads stream in chunks directly to/from disk (`FileResponse`).
3. Multi-Worker Gunicorn Safety: Single-use signed download tickets combine Django's
   `TimestampSigner` (180s TTL) with an atomic `select_for_update()` consumption record
   in `SystemSetting` (under `backup_ticket:<nonce>`, excluded from `/api/state/` cache bumps).
"""

import gzip
import hashlib
import io
import json
import logging
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import tarfile
import tempfile
import time
import urllib.parse
import uuid

from django.conf import settings
from django.core.management import call_command
from django.core.signing import BadSignature, SignatureExpired, TimestampSigner
from django.db import connection, transaction
from django.db.migrations.recorder import MigrationRecorder
from django.utils import timezone

from .cache_version import bump_cache_version
from .models import (
    Accessory,
    AuditLog,
    Fabric,
    Invoice,
    ModelItem,
    SystemSetting,
    UserProfile,
)
from .storage_r2 import (
    PRIVATE_MEDIA_PREFIXES,
    get_media_root,
    resolve_active_storage_backend,
)

logger = logging.getLogger(__name__)

CHUNK_SIZE = 1024 * 1024  # 1 MB streaming chunks (zero RAM spike)
SCHEDULE_SLOTS_CAIRO = ['10:00', '12:00', '14:00', '16:00', '18:00', '00:00']
TICKET_TTL_SECONDS = 180
TICKET_SIGNER_SALT = 'joneer-sudo-backup-download-v1'
TICKET_KEY_PREFIX = 'backup_ticket:'

SNAPSHOT_CATEGORIES = ('db', 'bundles', 'pre_restore_safety')
ALLOWED_SNAPSHOT_EXTENSIONS = ('.dump', '.json.gz', '.tar.gz')
SAFE_LABEL_RE = re.compile(r'[^a-zA-Z0-9_-]+')


# ---------------------------------------------------------------------------
# Path & Metadata Helpers
# ---------------------------------------------------------------------------
def get_backup_root(output_dir=None) -> Path:
    """Returns the persistent backup root directory (respecting @override_settings)."""
    if output_dir:
        return Path(str(output_dir)).resolve()
    configured = getattr(settings, 'BACKUP_ROOT', '')
    if configured:
        return Path(str(configured)).resolve()
    base_dir = getattr(settings, 'BASE_DIR', Path(__file__).resolve().parent.parent)
    return (Path(str(base_dir)) / 'backups').resolve()


def sanitize_label(label: str, default: str = 'scheduled') -> str:
    raw = str(label or '').strip()
    cleaned = SAFE_LABEL_RE.sub('_', raw).strip('_-').lower()[:40]
    return cleaned or default


def _unique_path(directory: Path, stem: str, ext: str) -> Path:
    """Guarantees we NEVER overwrite an existing snapshot file."""
    candidate = directory / f'{stem}{ext}'
    if not candidate.exists():
        return candidate
    for _ in range(10):
        alt = directory / f'{stem}_{uuid.uuid4().hex[:6]}{ext}'
        if not alt.exists():
            return alt
    return directory / f'{stem}_{int(time.time() * 1000)}{ext}'


def sidecar_meta_path(file_path: Path) -> Path:
    return file_path.with_name(file_path.name + '.meta.json')


def compute_file_sha256(file_path: Path) -> str:
    """Computes SHA-256 hex digest streaming in 1 MB chunks (zero RAM spike)."""
    h = hashlib.sha256()
    with open(file_path, 'rb') as fh:
        while True:
            chunk = fh.read(CHUNK_SIZE)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def get_django_migration_head() -> str:
    """Returns the latest applied Django migration name for the `api` app."""
    try:
        head = (
            MigrationRecorder.Migration.objects.filter(app='api')
            .order_by('-id')
            .values_list('name', flat=True)
            .first()
        )
        return str(head or '')
    except Exception:
        return ''


def collect_table_row_counts() -> dict:
    """Collects fast row counts for key factory tables."""
    counts = {}
    targets = (
        ('models', ModelItem),
        ('fabrics', Fabric),
        ('accessories', Accessory),
        ('users', UserProfile),
        ('invoices', Invoice),
        ('audit_logs', AuditLog),
    )
    for key, model_cls in targets:
        try:
            counts[key] = int(model_cls.objects.count())
        except Exception:
            counts[key] = 0
    return counts


def is_pg_dump_available() -> bool:
    return bool(shutil.which('pg_dump'))


def is_pg_restore_available() -> bool:
    return bool(shutil.which('pg_restore'))


def _build_pg_cli_args_and_env():
    """Reads PostgreSQL connection settings cleanly from DATABASES['default'], DATABASE_URL, or POSTGRES_*/PG* env.

    Passwords are passed strictly via subprocess env (`PGPASSWORD`) and NEVER logged.
    Returns ``(args_list, env_dict)``.
    """
    db_cfg = settings.DATABASES.get('default', {}) or {}
    env = os.environ.copy()
    args = []

    engine = str(db_cfg.get('ENGINE') or '').lower()
    name = str(db_cfg.get('NAME') or '').strip()
    user = str(db_cfg.get('USER') or '').strip()
    password = str(db_cfg.get('PASSWORD') or '')
    host = str(db_cfg.get('HOST') or '').strip()
    port = str(db_cfg.get('PORT') or '').strip()
    options = db_cfg.get('OPTIONS') or {}
    sslmode = str(options.get('sslmode') or '').strip()

    if name and 'sqlite' not in engine:
        if host:
            args.extend(['-h', host])
            env['PGHOST'] = host
        if port:
            args.extend(['-p', port])
            env['PGPORT'] = port
        if user:
            args.extend(['-U', user])
            env['PGUSER'] = user
        if password:
            env['PGPASSWORD'] = password
        if sslmode:
            env['PGSSLMODE'] = sslmode
        env['PGDATABASE'] = name
        args.extend(['-d', name])
        return args, env

    db_url = str(os.environ.get('DATABASE_URL') or '').strip()
    if db_url:
        args.extend(['--dbname', db_url])
        return args, env

    pg_db = str(os.environ.get('POSTGRES_DB') or os.environ.get('PGDATABASE') or '').strip()
    pg_user = str(os.environ.get('POSTGRES_USER') or os.environ.get('PGUSER') or '').strip()
    pg_password = os.environ.get('POSTGRES_PASSWORD')
    if pg_password is None:
        pg_password = os.environ.get('PGPASSWORD', '')
    pg_host = str(os.environ.get('POSTGRES_HOST') or os.environ.get('PGHOST') or 'db').strip()
    pg_port = str(os.environ.get('POSTGRES_PORT') or os.environ.get('PGPORT') or '5432').strip()

    if pg_db and pg_user:
        if pg_host:
            args.extend(['-h', pg_host])
            env['PGHOST'] = pg_host
        if pg_port:
            args.extend(['-p', pg_port])
            env['PGPORT'] = pg_port
        args.extend(['-U', pg_user])
        env['PGUSER'] = pg_user
        if pg_password:
            env['PGPASSWORD'] = pg_password
        env['PGDATABASE'] = pg_db
        args.extend(['-d', pg_db])
        return args, env

    raise RuntimeError(
        'تعذر العثور على إعدادات اتصال PostgreSQL في DATABASES أو DATABASE_URL أو متغيرات POSTGRES_*/PG*.'
    )


def _resolve_under_dir(base: Path, rel: str):
    clean = str(rel or '').strip().lstrip('/')
    if not clean or '..' in clean or '\\' in clean or '\x00' in clean:
        return None
    resolved_base = base.resolve()
    candidate = (resolved_base / clean).resolve()
    try:
        candidate.relative_to(resolved_base)
    except ValueError:
        return None
    return candidate


# ---------------------------------------------------------------------------
# Backup Creation (Zero-Deletion, Streaming, Sidecar Manifest)
# ---------------------------------------------------------------------------
def create_db_backup(
    *,
    label: str = 'scheduled',
    output_dir=None,
    subdir: str = 'db',
) -> dict:
    """Creates a timestamped database dump inside `BACKUP_ROOT / <subdir>` + `.meta.json`.

    - On PostgreSQL: uses `pg_dump --format=custom --no-owner --no-acl` (timeout=300s).
    - On SQLite (local dev/tests only): streams `dumpdata` directly into gzip `.json.gz`.
    - Never deletes older backup files.
    """
    base_root = get_backup_root(output_dir)
    clean_subdir = sanitize_label(subdir, default='db')
    target_dir = base_root / clean_subdir
    target_dir.mkdir(parents=True, exist_ok=True)

    now_cairo = timezone.localtime(timezone.now())
    stamp = now_cairo.strftime('%Y-%m-%d_%H%M%S')
    clean_label = sanitize_label(label, default='scheduled')
    stem = f'joneer_db_{stamp}_{clean_label}'

    if connection.vendor == 'postgresql':
        pg_dump_bin = shutil.which('pg_dump')
        if not pg_dump_bin:
            raise RuntimeError('أداة pg_dump غير مثبتة على الخادم لإنشاء نسخة PostgreSQL.')
        dest_path = _unique_path(target_dir, stem, '.dump')
        conn_args, env = _build_pg_cli_args_and_env()
        cmd = [
            pg_dump_bin,
            '--format=custom',
            '--no-owner',
            '--no-acl',
            '--file',
            str(dest_path),
            *conn_args,
        ]
        proc = subprocess.run(
            cmd,
            env=env,
            capture_output=True,
            timeout=300,
            check=False,
        )
        if proc.returncode != 0 or not dest_path.is_file() or dest_path.stat().st_size == 0:
            err_tail = (proc.stderr or b'').decode('utf-8', errors='replace').strip()[:400]
            # Never leak credentials
            raise RuntimeError(f'فشل pg_dump (code={proc.returncode}): {err_tail or "unknown error"}')
        backup_format = 'pg_custom'
    else:
        dest_path = _unique_path(target_dir, stem, '.json.gz')
        with gzip.open(dest_path, 'wt', encoding='utf-8', compresslevel=6) as gz_fh:
            call_command(
                'dumpdata',
                natural_foreign=True,
                natural_primary=True,
                exclude=['contenttypes', 'auth.permission'],
                stdout=gz_fh,
            )
        backup_format = 'django_json_gz'

    size_bytes = dest_path.stat().st_size
    sha256_hex = compute_file_sha256(dest_path)
    row_counts = collect_table_row_counts()
    migration_head = get_django_migration_head()
    storage_backend = resolve_active_storage_backend()

    try:
        rel_path = dest_path.relative_to(base_root).as_posix()
    except ValueError:
        rel_path = f'{clean_subdir}/{dest_path.name}'

    meta = {
        'filename': dest_path.name,
        'relative_path': rel_path,
        'path': str(dest_path),
        'category': clean_subdir,
        'created_at_cairo': now_cairo.isoformat(),
        'label': clean_label,
        'format': backup_format,
        'size_bytes': int(size_bytes),
        'sha256': sha256_hex,
        'storage_backend': storage_backend,
        'django_migration_head': migration_head,
        'row_counts': row_counts,
    }
    sidecar_meta_path(dest_path).write_text(
        json.dumps(meta, ensure_ascii=False, indent=2),
        encoding='utf-8',
    )
    return meta


def create_full_bundle_backup(
    *,
    label: str = 'scheduled',
    include_trash: bool = False,
    output_dir=None,
    subdir: str = 'bundles',
    db_meta: dict = None,
) -> dict:
    """Creates a standalone `.tar.gz` bundle containing `database/<dump>`, `manifest.json`, and `media/...`.

    Streams files directly from disk into gzip tar (zero RAM spike) and NEVER deletes older bundles.
    """
    base_root = get_backup_root(output_dir)
    if db_meta is None:
        db_meta = create_db_backup(label=label, output_dir=output_dir, subdir='db')

    db_path = Path(db_meta['path'])
    if not db_path.is_file():
        raise FileNotFoundError(f'Database dump file not found: {db_path}')

    clean_subdir = sanitize_label(subdir, default='bundles')
    target_dir = base_root / clean_subdir
    target_dir.mkdir(parents=True, exist_ok=True)

    now_cairo = timezone.localtime(timezone.now())
    stamp = now_cairo.strftime('%Y-%m-%d_%H%M%S')
    clean_label = sanitize_label(label, default='scheduled')
    stem = f'joneer_full_backup_{stamp}_{clean_label}'
    dest_path = _unique_path(target_dir, stem, '.tar.gz')

    media_root = get_media_root()
    media_files_count = 0
    media_total_bytes = 0

    with tarfile.open(dest_path, 'w:gz', compresslevel=6) as tar:
        # 1. Database dump streamed directly from disk
        tar.add(str(db_path), arcname=f'database/{db_path.name}', recursive=False)

        # 2. Media files streamed directly from disk (skip _trash/ unless include_trash=True)
        if media_root.is_dir():
            for dirpath, dirnames, filenames in os.walk(media_root, followlinks=False):
                dirnames.sort()
                if not include_trash:
                    # Prune top-level `_trash` directory
                    rel_dir = Path(dirpath).resolve().relative_to(media_root)
                    if str(rel_dir) in ('', '.') and '_trash' in dirnames:
                        dirnames.remove('_trash')
                filenames.sort()
                for fname in filenames:
                    full_p = Path(dirpath) / fname
                    if full_p.is_symlink() or not full_p.is_file():
                        continue
                    rel_posix = full_p.relative_to(media_root).as_posix()
                    if not include_trash and (rel_posix == '_trash' or rel_posix.startswith('_trash/')):
                        continue
                    tar.add(str(full_p), arcname=f'media/{rel_posix}', recursive=False)
                    media_files_count += 1
                    try:
                        media_total_bytes += full_p.stat().st_size
                    except OSError:
                        pass

        # 3. Manifest JSON
        manifest = {
            'schema_version': 1,
            'created_at_cairo': now_cairo.isoformat(),
            'label': clean_label,
            'format': 'full_tar_gz',
            'include_trash': bool(include_trash),
            'storage_backend': db_meta.get('storage_backend') or resolve_active_storage_backend(),
            'django_migration_head': db_meta.get('django_migration_head') or get_django_migration_head(),
            'row_counts': db_meta.get('row_counts') or collect_table_row_counts(),
            'database': {
                'arcname': f'database/{db_path.name}',
                'filename': db_path.name,
                'format': db_meta.get('format'),
                'size_bytes': db_meta.get('size_bytes'),
                'sha256': db_meta.get('sha256'),
            },
            'media': {
                'files_count': media_files_count,
                'total_bytes': media_total_bytes,
                'include_trash': bool(include_trash),
            },
        }
        manifest_bytes = json.dumps(manifest, ensure_ascii=False, indent=2).encode('utf-8')
        info = tarfile.TarInfo(name='manifest.json')
        info.size = len(manifest_bytes)
        info.mtime = int(time.time())
        tar.addfile(info, io.BytesIO(manifest_bytes))

    size_bytes = dest_path.stat().st_size
    sha256_hex = compute_file_sha256(dest_path)

    try:
        rel_path = dest_path.relative_to(base_root).as_posix()
    except ValueError:
        rel_path = f'{clean_subdir}/{dest_path.name}'

    meta = {
        'filename': dest_path.name,
        'relative_path': rel_path,
        'path': str(dest_path),
        'category': clean_subdir,
        'created_at_cairo': now_cairo.isoformat(),
        'label': clean_label,
        'format': 'full_tar_gz',
        'size_bytes': int(size_bytes),
        'sha256': sha256_hex,
        'storage_backend': db_meta.get('storage_backend') or resolve_active_storage_backend(),
        'django_migration_head': db_meta.get('django_migration_head') or get_django_migration_head(),
        'row_counts': db_meta.get('row_counts') or collect_table_row_counts(),
        'db_filename': db_path.name,
        'include_trash': bool(include_trash),
        'media_files_count': media_files_count,
        'media_total_bytes': media_total_bytes,
    }
    sidecar_meta_path(dest_path).write_text(
        json.dumps(meta, ensure_ascii=False, indent=2),
        encoding='utf-8',
    )
    return meta


def create_factory_backup(
    *,
    label: str = 'scheduled',
    include_media_tar: bool = False,
    include_trash: bool = False,
    output_dir=None,
    subdir: str = None,
) -> dict:
    """High-level entry point creating a DB snapshot and optionally a full `.tar.gz` bundle."""
    db_subdir = subdir or 'db'
    db_meta = create_db_backup(label=label, output_dir=output_dir, subdir=db_subdir)
    bundle_meta = None
    if include_media_tar:
        bundle_meta = create_full_bundle_backup(
            label=label,
            include_trash=include_trash,
            output_dir=output_dir,
            subdir='bundles',
            db_meta=db_meta,
        )
    return {
        'db': db_meta,
        'bundle': bundle_meta,
        'primary': bundle_meta or db_meta,
    }


# ---------------------------------------------------------------------------
# Verification & Point-in-Time Restore (Zero-Deletion Media Archival)
# ---------------------------------------------------------------------------
def _detect_backup_format(path: Path) -> str:
    lower = path.name.lower()
    if lower.endswith('.tar.gz') or lower.endswith('.tgz'):
        return 'full_tar_gz'
    if lower.endswith('.json.gz'):
        return 'django_json_gz'
    if lower.endswith('.dump'):
        return 'pg_custom'
    raise ValueError(f'صيغة ملف النسخة الاحتياطية غير مدعومة: {path.name}')


def _safe_tar_subpath(member_name: str, expected_prefix: str):
    clean = str(member_name or '').replace('\\', '/')
    while clean.startswith('./'):
        clean = clean[2:]
    if not clean.startswith(expected_prefix):
        return None
    rel = clean[len(expected_prefix):].strip('/')
    if not rel or '\x00' in rel:
        return None
    parts = [p for p in rel.split('/') if p]
    if not parts or any(p in ('.', '..') for p in parts):
        return None
    return '/'.join(parts)


def verify_backup_file(file_path: Path) -> dict:
    """Verifies existence, SHA-256 sidecar checksum (if present), and archive readability."""
    path = Path(file_path).resolve()
    if not path.is_file():
        raise FileNotFoundError(f'ملف النسخة الاحتياطية غير موجود: {path}')

    fmt = _detect_backup_format(path)
    size_bytes = path.stat().st_size
    if size_bytes <= 0:
        raise ValueError(f'ملف النسخة الاحتياطية فارغ: {path}')

    actual_sha256 = compute_file_sha256(path)
    sidecar = sidecar_meta_path(path)
    sidecar_meta = None
    sidecar_verified = False

    if sidecar.is_file():
        sidecar_meta = json.loads(sidecar.read_text(encoding='utf-8'))
        expected_sha = str(sidecar_meta.get('sha256') or '').strip().lower()
        if expected_sha:
            if actual_sha256.lower() != expected_sha:
                raise ValueError(
                    f'فشل التحقق من سلامة الملف (SHA-256 mismatch): '
                    f'expected={expected_sha[:16]}... actual={actual_sha256[:16]}...'
                )
            sidecar_verified = True

    details = {
        'path': str(path),
        'filename': path.name,
        'format': fmt,
        'size_bytes': int(size_bytes),
        'sha256': actual_sha256,
        'sidecar_found': sidecar_meta is not None,
        'sidecar_verified': sidecar_verified,
        'sidecar_meta': sidecar_meta,
    }

    if fmt == 'pg_custom':
        pg_restore_bin = shutil.which('pg_restore')
        if pg_restore_bin:
            proc = subprocess.run(
                [pg_restore_bin, '--list', str(path)],
                capture_output=True,
                timeout=60,
                check=False,
            )
            if proc.returncode != 0:
                err_txt = (proc.stderr or b'').decode('utf-8', errors='replace').strip()[:300]
                raise ValueError(f'فشل التحقق من أرشيف PostgreSQL (pg_restore --list): {err_txt}')
            toc_lines = [
                ln for ln in (proc.stdout or b'').decode('utf-8', errors='replace').splitlines()
                if ln.strip() and not ln.strip().startswith(';')
            ]
            details['pg_toc_entries'] = len(toc_lines)
        else:
            with open(path, 'rb') as fh:
                magic = fh.read(5)
            if magic != b'PGDMP':
                raise ValueError('ملف .dump لا يحتوي على ترويسة PostgreSQL Custom Format (PGDMP).')
            details['pg_toc_entries'] = None

    elif fmt == 'django_json_gz':
        with gzip.open(path, 'rt', encoding='utf-8') as gz_fh:
            records = json.load(gz_fh)
        if not isinstance(records, list):
            raise ValueError('ملف .json.gz لا يحتوي على مصفوفة سجلات Django صالحة.')
        details['json_records_count'] = len(records)

    elif fmt == 'full_tar_gz':
        db_members = []
        media_count = 0
        manifest_data = None
        with tarfile.open(path, 'r:gz') as tar:
            for member in tar.getmembers():
                name = str(member.name or '')
                if name.startswith('/') or '\\' in name or '..' in name.split('/'):
                    raise ValueError(f'مسار غير آمن داخل الأرشيف: {name}')
                if member.issym() or member.islnk():
                    raise ValueError(f'روابط رمزية غير مسموح بها داخل الأرشيف: {name}')
                if member.isfile():
                    if name == 'manifest.json':
                        fobj = tar.extractfile(member)
                        if fobj is not None:
                            manifest_data = json.loads(fobj.read().decode('utf-8'))
                    elif name.startswith('database/'):
                        db_members.append(name)
                    elif name.startswith('media/'):
                        if _safe_tar_subpath(name, 'media/') is None:
                            raise ValueError(f'مسار وسائط غير آمن داخل الأرشيف: {name}')
                        media_count += 1
        if not db_members:
            raise ValueError('الحزمة الشاملة (.tar.gz) لا تحتوي على ملف قاعدة بيانات داخل database/.')
        details['bundle_db_member'] = db_members[0]
        details['bundle_media_files_count'] = media_count
        details['manifest'] = manifest_data

    return details


def restore_database_file(db_path: Path) -> dict:
    """Restores either a PostgreSQL `.dump` or a Django `.json.gz` snapshot into the active DB."""
    path = Path(db_path).resolve()
    fmt = _detect_backup_format(path)

    if fmt == 'pg_custom':
        if connection.vendor != 'postgresql':
            raise RuntimeError('استرجاع ملفات .dump يتطلب قاعدة بيانات PostgreSQL نشطة.')
        pg_restore_bin = shutil.which('pg_restore')
        if not pg_restore_bin:
            raise RuntimeError('أداة pg_restore غير مثبتة على الخادم.')
        conn_args, env = _build_pg_cli_args_and_env()
        cmd = [
            pg_restore_bin,
            '--clean',
            '--if-exists',
            '--no-owner',
            '--no-acl',
            *conn_args,
            str(path),
        ]
        # Close Django connections before pg_restore alters tables
        connection.close()
        proc = subprocess.run(
            cmd,
            env=env,
            capture_output=True,
            timeout=600,
            check=False,
        )
        if proc.returncode != 0:
            err_tail = (proc.stderr or b'').decode('utf-8', errors='replace').strip()[:500]
            raise RuntimeError(f'فشل pg_restore (code={proc.returncode}): {err_tail}')
        call_command('migrate', interactive=False, verbosity=0)

    elif fmt == 'django_json_gz':
        with transaction.atomic():
            call_command('loaddata', str(path), verbosity=0)
    else:
        raise ValueError(f'صيغة قاعدة بيانات غير مدعومة للاسترجاع المباشر: {fmt}')

    bump_cache_version('global', 'state', 'notifications', 'tasks', 'chat', 'branding', 'custom_icons')
    return {
        'restored_format': fmt,
        'source_file': str(path),
        'row_counts_after': collect_table_row_counts(),
    }


def _stream_file_obj_to_temp_and_hash(fobj) -> tuple:
    """Streams a tar member file object into a `/tmp` scratch file while computing SHA-256."""
    h = hashlib.sha256()
    size = 0
    tmp = tempfile.NamedTemporaryFile(prefix='joneer_restore_media_', delete=False)
    tmp_path = Path(tmp.name)
    try:
        with tmp:
            while True:
                chunk = fobj.read(CHUNK_SIZE)
                if not chunk:
                    break
                h.update(chunk)
                tmp.write(chunk)
                size += len(chunk)
    except Exception:
        if tmp_path.exists():
            try:
                tmp_path.unlink()
            except OSError:
                pass
        raise
    return tmp_path, size, h.hexdigest()


def restore_media_from_bundle(bundle_path: Path, *, media_root: Path = None) -> dict:
    """Non-destructively extracts `media/...` entries from a `.tar.gz` bundle into `MEDIA_ROOT`.

    Strict Zero-Deletion Invariant:
    - Guards against path traversal (`..`, absolute paths) and symlinks.
    - If a target file already exists with identical size & SHA-256 -> skipped untouched.
    - If a target file already exists with different content -> moved via `shutil.move` to
      `MEDIA_ROOT/_trash/pre_restore_YYYY-MM-DD_HHMMSS/<rel>` BEFORE writing the restored file.
    - NEVER calls `unlink()` on any user media file in `MEDIA_ROOT`.
    """
    target_root = (Path(media_root).resolve() if media_root else get_media_root())
    target_root.mkdir(parents=True, exist_ok=True)

    now_cairo = timezone.localtime(timezone.now())
    trash_stamp = now_cairo.strftime('%Y-%m-%d_%H%M%S')
    trash_base = target_root / '_trash' / f'pre_restore_{trash_stamp}'

    restored_count = 0
    skipped_identical_count = 0
    archived_files = []

    with tarfile.open(bundle_path, 'r:gz') as tar:
        for member in tar.getmembers():
            if member.issym() or member.islnk() or not member.isfile():
                continue
            rel = _safe_tar_subpath(member.name, 'media/')
            if not rel:
                continue
            # Never restore into `_trash/` if somehow present in a bundle unless explicitly part of media
            dest_path = _resolve_under_dir(target_root, rel)
            if dest_path is None:
                continue

            fobj = tar.extractfile(member)
            if fobj is None:
                continue

            tmp_path = None
            try:
                tmp_path, incoming_size, incoming_sha = _stream_file_obj_to_temp_and_hash(fobj)
                if dest_path.is_file():
                    existing_size = dest_path.stat().st_size
                    if existing_size == incoming_size and compute_file_sha256(dest_path) == incoming_sha:
                        skipped_identical_count += 1
                        continue
                    # Move differing existing file to `_trash/pre_restore_<ts>/<rel>` (ZERO DELETION)
                    trash_dest = _resolve_under_dir(trash_base, rel)
                    if trash_dest is None:
                        trash_dest = trash_base / dest_path.name
                    trash_dest.parent.mkdir(parents=True, exist_ok=True)
                    if trash_dest.exists():
                        trash_dest = trash_dest.with_name(f'{uuid.uuid4().hex[:6]}_{trash_dest.name}')
                    shutil.move(str(dest_path), str(trash_dest))
                    archived_files.append({
                        'rel_path': rel,
                        'archived_to': str(trash_dest),
                    })

                dest_path.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(str(tmp_path), str(dest_path))
                restored_count += 1
            finally:
                # Only temporary `/tmp` scratch file is cleaned up
                if tmp_path is not None and tmp_path.exists():
                    try:
                        tmp_path.unlink()
                    except OSError:
                        pass

    return {
        'restored_count': restored_count,
        'skipped_identical_count': skipped_identical_count,
        'archived_to_trash_count': len(archived_files),
        'trash_folder': str(trash_base) if archived_files else '',
        'archived_files': archived_files,
    }


def restore_factory_backup(
    *,
    db_file=None,
    bundle_file=None,
    restore_media: bool = False,
    dry_run: bool = False,
    skip_pre_backup: bool = False,
    output_dir=None,
    media_root=None,
) -> dict:
    """Orchestrates verified point-in-time DB (and optional media) restoration.

    Always runs `verify_backup_file` first, and unless `dry_run` or `skip_pre_backup`,
    automatically captures a mandatory `pre_restore_safety` snapshot into
    `BACKUP_ROOT / 'pre_restore_safety'` BEFORE touching live data.
    """
    if bool(db_file) == bool(bundle_file):
        raise ValueError('يرجى تحديد إما --db-file أو --bundle-file (أحدهما فقط).')

    target_path = Path(bundle_file if bundle_file else db_file).resolve()
    verification = verify_backup_file(target_path)

    if dry_run:
        return {
            'dry_run': True,
            'verification': verification,
            'safety_backup': None,
            'db_result': None,
            'media_result': None,
        }

    # Mandatory Pre-Restore Safety Snapshot BEFORE touching live DB/media!
    safety_backup = None
    if not skip_pre_backup:
        safety_backup = create_db_backup(
            label='pre_restore_safety',
            output_dir=output_dir,
            subdir='pre_restore_safety',
        )

    db_result = None
    media_result = None

    if bundle_file:
        db_member_name = verification['bundle_db_member']
        suffix = '.json.gz' if db_member_name.lower().endswith('.json.gz') else '.dump'
        tmp_db = None
        try:
            with tarfile.open(target_path, 'r:gz') as tar:
                member = tar.getmember(db_member_name)
                fobj = tar.extractfile(member)
                if fobj is None:
                    raise ValueError(f'تعذر قراءة ملف قاعدة البيانات من الحزمة: {db_member_name}')
                with tempfile.NamedTemporaryFile(prefix='joneer_restore_db_', suffix=suffix, delete=False) as tf:
                    tmp_db = Path(tf.name)
                    shutil.copyfileobj(fobj, tf, length=CHUNK_SIZE)
            db_result = restore_database_file(tmp_db)
        finally:
            if tmp_db is not None and tmp_db.exists():
                try:
                    tmp_db.unlink()
                except OSError:
                    pass

        if restore_media:
            media_result = restore_media_from_bundle(target_path, media_root=media_root)
    else:
        db_result = restore_database_file(target_path)

    return {
        'dry_run': False,
        'verification': verification,
        'safety_backup': safety_backup,
        'db_result': db_result,
        'media_result': media_result,
    }


# ---------------------------------------------------------------------------
# Status, Disk Usage, Media Stats & Snapshot Listing
# ---------------------------------------------------------------------------
def collect_media_stats() -> dict:
    media_root = get_media_root()
    public_files_count = 0
    private_files_count = 0
    trash_files_count = 0
    public_bytes = 0
    private_bytes = 0
    trash_bytes = 0

    non_trash_private = tuple(p for p in PRIVATE_MEDIA_PREFIXES if p != '_trash/')

    if media_root.is_dir():
        for dirpath, _dirnames, filenames in os.walk(media_root, followlinks=False):
            for fname in filenames:
                full_p = Path(dirpath) / fname
                if full_p.is_symlink() or not full_p.is_file():
                    continue
                try:
                    fsize = full_p.stat().st_size
                except OSError:
                    fsize = 0
                rel = full_p.relative_to(media_root).as_posix()
                if rel == '_trash' or rel.startswith('_trash/'):
                    trash_files_count += 1
                    trash_bytes += fsize
                elif any(rel.startswith(pref) for pref in non_trash_private):
                    private_files_count += 1
                    private_bytes += fsize
                else:
                    public_files_count += 1
                    public_bytes += fsize

    return {
        'public_files_count': public_files_count,
        'private_files_count': private_files_count,
        'trash_files_count': trash_files_count,
        'public_bytes': public_bytes,
        'private_bytes': private_bytes,
        'trash_bytes': trash_bytes,
        'active_media_bytes': public_bytes + private_bytes,
        'total_media_bytes': public_bytes + private_bytes + trash_bytes,
    }


def collect_disk_usage(output_dir=None) -> dict:
    root = get_backup_root(output_dir)
    probe = root
    while not probe.exists() and probe != probe.parent:
        probe = probe.parent
    try:
        usage = shutil.disk_usage(str(probe))
        return {
            'total_bytes': int(usage.total),
            'used_bytes': int(usage.used),
            'free_bytes': int(usage.free),
        }
    except OSError:
        return {'total_bytes': 0, 'used_bytes': 0, 'free_bytes': 0}


def read_last_remote_sync(output_dir=None):
    sync_file = get_backup_root(output_dir) / 'last_gdrive_sync.json'
    if not sync_file.is_file():
        return None
    try:
        data = json.loads(sync_file.read_text(encoding='utf-8'))
        return data if isinstance(data, dict) else None
    except Exception:
        return None


def _is_snapshot_file(filename: str) -> bool:
    lower = filename.lower()
    if lower.endswith('.meta.json'):
        return False
    return any(lower.endswith(ext) for ext in ALLOWED_SNAPSHOT_EXTENSIONS)


def list_saved_snapshots(output_dir=None) -> list:
    """Returns newest-first list of saved DB dumps, bundles, and pre-restore safety snapshots."""
    root = get_backup_root(output_dir)
    items = []

    for category in SNAPSHOT_CATEGORIES:
        cat_dir = root / category
        if not cat_dir.is_dir():
            continue
        for entry in cat_dir.iterdir():
            if not entry.is_file() or not _is_snapshot_file(entry.name):
                continue
            stat = entry.stat()
            meta = {}
            sc = sidecar_meta_path(entry)
            if sc.is_file():
                try:
                    loaded = json.loads(sc.read_text(encoding='utf-8'))
                    if isinstance(loaded, dict):
                        meta = loaded
                except Exception:
                    meta = {}

            created_at = str(meta.get('created_at_cairo') or '')
            if not created_at:
                dt = timezone.datetime.fromtimestamp(stat.st_mtime, tz=timezone.get_current_timezone())
                created_at = dt.isoformat()

            fmt = str(meta.get('format') or '')
            if not fmt:
                try:
                    fmt = _detect_backup_format(entry)
                except ValueError:
                    fmt = 'unknown'

            items.append({
                'filename': entry.name,
                'category': category,
                'relative_path': f'{category}/{entry.name}',
                'full_path': str(entry.resolve()),
                'created_at': created_at,
                'size_bytes': int(stat.st_size),
                'sha256': str(meta.get('sha256') or ''),
                'label': str(meta.get('label') or category),
                'format': fmt,
                'row_counts': meta.get('row_counts') if isinstance(meta.get('row_counts'), dict) else {},
                'include_trash': bool(meta.get('include_trash', False)),
                'media_files_count': int(meta.get('media_files_count', 0) or 0),
                '_sort_mtime': stat.st_mtime,
            })

    items.sort(key=lambda item: (item.get('created_at') or '', item.get('_sort_mtime', 0)), reverse=True)
    for item in items:
        item.pop('_sort_mtime', None)
    return items


def resolve_snapshot_path(filename: str, output_dir=None):
    """Safely resolves a requested snapshot filename (or `<category>/<filename>`) inside `BACKUP_ROOT`."""
    raw = str(filename or '').strip().lstrip('/')
    if not raw or '..' in raw or '\\' in raw or '\x00' in raw:
        return None, None

    root = get_backup_root(output_dir)

    if '/' in raw:
        parts = raw.split('/')
        if len(parts) != 2 or parts[0] not in SNAPSHOT_CATEGORIES:
            return None, None
        cat, fname = parts
        if not _is_snapshot_file(fname):
            return None, None
        candidate = _resolve_under_dir(root / cat, fname)
        if candidate is not None and candidate.is_file():
            return candidate, cat
        return None, None

    if not _is_snapshot_file(raw):
        return None, None
    for cat in SNAPSHOT_CATEGORIES:
        candidate = _resolve_under_dir(root / cat, raw)
        if candidate is not None and candidate.is_file():
            return candidate, cat
    return None, None


def get_backup_center_status(output_dir=None) -> dict:
    root = get_backup_root(output_dir)
    return {
        'active_storage_backend': resolve_active_storage_backend(),
        'backup_root': str(root),
        'media_root': str(get_media_root()),
        'media_stats': collect_media_stats(),
        'disk_usage': collect_disk_usage(output_dir),
        'pg_dump_available': is_pg_dump_available(),
        'last_remote_sync': read_last_remote_sync(output_dir),
        'schedule_slots_cairo': list(SCHEDULE_SLOTS_CAIRO),
        'snapshots': list_saved_snapshots(output_dir),
    }


# ---------------------------------------------------------------------------
# Single-Use Signed Download Tickets (Multi-Worker Gunicorn Safe)
# ---------------------------------------------------------------------------
def _ticket_signer() -> TimestampSigner:
    return TimestampSigner(salt=TICKET_SIGNER_SALT)


def _prune_expired_backup_tickets(now_ts: float) -> None:
    """Opportunistically removes expired ticket records (ignored by cache signals)."""
    try:
        expired_pks = []
        for row in SystemSetting.objects.filter(key__startswith=TICKET_KEY_PREFIX).only('pk', 'value'):
            val = row.value if isinstance(row.value, dict) else {}
            exp = float(val.get('expires_at_ts', 0) or 0)
            if exp <= now_ts - 60:
                expired_pks.append(row.pk)
        if expired_pks:
            SystemSetting.objects.filter(pk__in=expired_pks).delete()
    except Exception:
        pass


def issue_backup_download_ticket(
    *,
    mode: str,
    issued_by: str,
    filename: str = '',
    include_trash: bool = False,
) -> dict:
    """Issues a short-lived (180s), single-use, cryptographically signed download ticket."""
    clean_mode = str(mode or '').strip()
    if clean_mode not in ('fresh_db', 'fresh_full_bundle', 'existing_snapshot'):
        raise ValueError('وضع التحميل غير صالح. المسموح: fresh_db | fresh_full_bundle | existing_snapshot.')

    clean_filename = str(filename or '').strip()
    if clean_mode == 'existing_snapshot':
        resolved_path, _cat = resolve_snapshot_path(clean_filename)
        if resolved_path is None:
            raise FileNotFoundError('ملف النسخة الاحتياطية المطلوب غير موجود على السيرفر.')

    now_ts = time.time()
    _prune_expired_backup_tickets(now_ts)

    nonce = secrets.token_urlsafe(32)
    ticket_payload = {
        'mode': clean_mode,
        'filename': clean_filename,
        'include_trash': bool(include_trash),
        'issued_by': str(issued_by or 'sudo'),
        'issued_at': timezone.now().isoformat(),
        'expires_at_ts': int(now_ts) + TICKET_TTL_SECONDS,
        'used': False,
    }
    SystemSetting.objects.create(
        key=f'{TICKET_KEY_PREFIX}{nonce}',
        value=ticket_payload,
    )
    signed = _ticket_signer().sign(nonce)
    download_url = f'/api/settings/backups/stream/?ticket={urllib.parse.quote(signed, safe="")}'
    return {
        'ticket': signed,
        'download_url': download_url,
        'expires_in_seconds': TICKET_TTL_SECONDS,
        'mode': clean_mode,
    }


def consume_backup_download_ticket(signed_ticket: str):
    """Validates signature, 180s TTL, and atomically marks single-use consumption in DB."""
    raw = str(signed_ticket or '').strip()
    if not raw or len(raw) > 512:
        return None
    try:
        nonce = _ticket_signer().unsign(raw, max_age=TICKET_TTL_SECONDS)
    except (BadSignature, SignatureExpired):
        return None

    key = f'{TICKET_KEY_PREFIX}{nonce}'
    now_ts = time.time()
    with transaction.atomic():
        row = SystemSetting.objects.select_for_update().filter(key=key).first()
        if row is None or not isinstance(row.value, dict):
            return None
        val = dict(row.value)
        if val.get('used'):
            return None
        expires_at = float(val.get('expires_at_ts', 0) or 0)
        if now_ts > expires_at:
            return None
        val['used'] = True
        val['consumed_at'] = timezone.now().isoformat()
        SystemSetting.objects.filter(pk=row.pk).update(value=val)
        return val
