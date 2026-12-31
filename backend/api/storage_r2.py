"""Cloudflare R2 object storage helpers for images.

Why this module exists
----------------------
Images used to be stored as Base64 blobs inside PostgreSQL ``TextField``
columns. Every ``/state/`` sync then re-downloaded several megabytes of image
data per client, exhausting the database bandwidth quota.

Images are now written to a Cloudflare R2 bucket (S3-compatible) and only the
short public URL is persisted in PostgreSQL. This module owns:

* decoding a legacy Base64 payload (``data:image/...;base64,`` or a raw blob),
* processing it in memory with Pillow (``<=3MB`` images are stored untouched,
  without ever decompressing their pixels),
* uploading the bytes to R2 with an immutable cache header,
* normalising a field value on write (Base64 -> URL, URLs pass through),
* a ``save()`` guard so a Base64 payload can never be persisted by mistake.

The columns themselves are still ``TextField`` on purpose: this keeps the
migration zero-risk (no schema change, no downtime) while the content becomes
URL-only.
"""

import base64
import binascii
import io
import logging
import os
from pathlib import Path
import re
import shutil
import tempfile
import threading
import time
from urllib.parse import urlparse
import uuid

from django.conf import settings
from django.core.exceptions import ImproperlyConfigured, ValidationError
from django.utils import timezone

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Defaults (overridable through Django settings / environment variables)
# ---------------------------------------------------------------------------
DEFAULT_MAX_UPLOAD_BYTES = 20 * 1024 * 1024  # 20 MB
DEFAULT_TARGET_BYTES = 3 * 1024 * 1024       # 3 MB passthrough budget
DEFAULT_MAX_DIMENSION = 4096                 # 4096px

JPEG_QUALITIES = (92, 88, 85)
WEBP_QUALITIES = (90, 85)
MIN_RESIZE_EDGE = 320

CACHE_CONTROL = 'public, max-age=31536000, immutable'

# Dual-resolution thumbnail settings: fast card previews (~25-55 KB) while
# originals stay 100% full resolution and untouched for printshops & zoom.
THUMB_MAX_EDGE = 420
THUMB_QUALITY = 80
THUMB_PREFIX = 'thumbs/'

PUBLIC_IMAGE_FOLDERS = (
    'models',
    'accessories',
    'fabrics',
    'factories',
    'settings',
    'avatars',
    'hr',
    'model-accessories',
    'purchase-requests',
    'purchase_requests',
    'chatter',
    'cheques',
    'general',
)

PRIVATE_MEDIA_PREFIXES = (
    '_trash/',
    'user_sounds/',
    'chat_images/',
    'chat_voice/',
    'task_images/',
    'task_voice/',
)

# Stock placeholder URLs (bearded man on models + flower on accessories) that
# must NEVER be saved to PostgreSQL or served to the frontend.
STOCK_PLACEHOLDER_PATTERNS = (
    'photo-1521572267360-ee0c2909d518',
    'photo-1579783900882-c0d3dad7b119',
)

DATA_URL_RE = re.compile(r'^data:(image/[a-zA-Z0-9.+-]+);base64,', re.IGNORECASE)
FOLDER_RE = re.compile(r'^[a-z0-9][a-z0-9_-]{0,39}$')


def is_stock_placeholder_url(value) -> bool:
    """True when ``value`` is one of the removed legacy stock placeholder URLs."""
    if not isinstance(value, str):
        return False
    lower = value.strip().lower()
    if not lower:
        return False
    return any(pat in lower for pat in STOCK_PLACEHOLDER_PATTERNS)


def clean_public_image_url(value) -> str:
    """Returns empty string for empty or legacy stock placeholder URLs."""
    text = str(value or '').strip()
    if not text or is_stock_placeholder_url(text):
        return ''
    return text

# Base64 prefixes of the image formats browsers can render. Matching on the
# magic bytes encoded in Base64 avoids treating long plain text as an image.
EMBEDDED_PREFIXES = (
    '/9j/',          # JPEG
    'iVBORw0KGgo',   # PNG
    'R0lGOD',        # GIF87a / GIF89a
    'UklGR',         # WEBP (RIFF)
    'Qk',            # BMP
    'SUkq',          # TIFF (little-endian)
    'TU0A',          # TIFF (big-endian)
)

# Formats we can hand back to the browser untouched when they are small enough.
PASSTHROUGH_FORMATS = {
    'JPEG': ('image/jpeg', 'jpg'),
    'PNG': ('image/png', 'png'),
    'WEBP': ('image/webp', 'webp'),
    'GIF': ('image/gif', 'gif'),
}

_client = None
_THUMB_CACHE_LOCK = threading.Lock()
_KNOWN_THUMB_KEYS = set()
_MAX_KNOWN_THUMB_KEYS = 5000


def _remember_thumb_key(thumb_key: str) -> None:
    if not thumb_key:
        return
    with _THUMB_CACHE_LOCK:
        if len(_KNOWN_THUMB_KEYS) >= _MAX_KNOWN_THUMB_KEYS:
            _KNOWN_THUMB_KEYS.clear()
        _KNOWN_THUMB_KEYS.add(thumb_key)


def _forget_thumb_key(key: str) -> None:
    if not key:
        return
    with _THUMB_CACHE_LOCK:
        _KNOWN_THUMB_KEYS.discard(key)


def _is_known_thumb_key(thumb_key: str) -> bool:
    with _THUMB_CACHE_LOCK:
        return thumb_key in _KNOWN_THUMB_KEYS


def reset_known_thumb_keys() -> None:
    with _THUMB_CACHE_LOCK:
        _KNOWN_THUMB_KEYS.clear()


# ---------------------------------------------------------------------------
# Settings helpers
# ---------------------------------------------------------------------------
def _setting(name, default):
    return getattr(settings, name, default)


def max_upload_bytes():
    return int(_setting('R2_IMAGE_MAX_UPLOAD_BYTES', DEFAULT_MAX_UPLOAD_BYTES))


def target_bytes():
    return int(_setting('R2_IMAGE_TARGET_BYTES', DEFAULT_TARGET_BYTES))


def max_dimension():
    return int(_setting('R2_IMAGE_MAX_DIMENSION', DEFAULT_MAX_DIMENSION))


def resolve_active_storage_backend() -> str:
    """Dynamically resolves the active storage backend (``'local'`` or ``'s3'``).

    Honors Django ``@override_settings`` as well as environment configuration:
    - ``STORAGE_BACKEND == 'local'`` -> ``'local'``
    - ``STORAGE_BACKEND == 's3'``    -> ``'s3'``
    - ``STORAGE_BACKEND == 'auto'``  -> ``'s3'`` when ``R2_BUCKET_NAME``,
      ``R2_ACCESS_KEY_ID``, and ``R2_SECRET_ACCESS_KEY`` are all non-empty;
      otherwise ``'local'``.
    """
    mode = str(_setting('STORAGE_BACKEND', 'auto') or 'auto').strip().lower()
    if mode == 'local':
        return 'local'
    if mode == 's3':
        return 's3'
    has_creds = all(
        bool((_setting(name, '') or '').strip())
        for name in ('R2_BUCKET_NAME', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY')
    )
    return 's3' if has_creds else 'local'


def is_local_storage() -> bool:
    return resolve_active_storage_backend() == 'local'


def is_s3_storage() -> bool:
    return resolve_active_storage_backend() == 's3'


def get_media_root() -> Path:
    """Returns the persistent local media root directory (never ephemeral /tmp)."""
    configured = _setting('MEDIA_ROOT', '')
    if configured:
        return Path(str(configured)).resolve()
    base_dir = getattr(settings, 'BASE_DIR', Path(__file__).resolve().parent.parent)
    return (Path(str(base_dir)) / 'media').resolve()


def _legacy_tmp_chat_media_dir() -> Path:
    return (Path(tempfile.gettempdir()) / 'vlaunch_chat_media').resolve()


def _resolve_under_dir(base: Path, rel_key: str):
    """Safely resolves ``rel_key`` under ``base``, forbidding traversal outside ``base``."""
    clean_key = str(rel_key or '').strip().lstrip('/')
    if not clean_key or '..' in clean_key or '\\' in clean_key:
        return None
    resolved_base = base.resolve()
    candidate = (resolved_base / clean_key).resolve()
    try:
        candidate.relative_to(resolved_base)
    except ValueError:
        return None
    return candidate


def resolve_local_media_path(key: str):
    """Safely resolves a media key inside persistent ``MEDIA_ROOT`` without path traversal."""
    return _resolve_under_dir(get_media_root(), key)


def archive_local_file_to_trash(local_path: Path, rel_key: str, *, base_dir: Path = None):
    """Strict zero-deletion archiver: moves ``local_path`` into ``_trash/YYYY-MM-DD/<subfolder>/<ts>_<name>``.

    NEVER calls ``unlink()`` or ``os.remove()``. Returns the destination ``Path`` or ``None``.
    """
    if local_path is None or not local_path.is_file():
        return None
    clean_rel = str(rel_key or '').strip().lstrip('/')
    if not clean_rel or '..' in clean_rel or '\\' in clean_rel:
        clean_rel = local_path.name
    rel_p = Path(clean_rel)
    filename = rel_p.name or local_path.name
    subfolder = rel_p.parent
    date_folder = timezone.localdate().isoformat()
    root = (base_dir or get_media_root()).resolve()
    trash_dir = root / '_trash' / date_folder
    if str(subfolder) not in ('', '.'):
        trash_dir = trash_dir / subfolder
    ts_ms = int(time.time() * 1000)
    dest = trash_dir / f'{ts_ms}_{filename}'
    if dest.exists():
        dest = trash_dir / f'{ts_ms}_{uuid.uuid4().hex[:6]}_{filename}'
    trash_dir.mkdir(parents=True, exist_ok=True)
    shutil.move(str(local_path), str(dest))
    return dest


def r2_s3_is_configured():
    """True when S3 API credentials + bucket for Cloudflare R2 are present."""
    required = (
        'R2_ACCOUNT_ID',
        'R2_ACCESS_KEY_ID',
        'R2_SECRET_ACCESS_KEY',
        'R2_BUCKET_NAME',
    )
    for name in required:
        if not (_setting(name, '') or '').strip():
            return False
    return True


def r2_is_configured():
    """True when every credential needed for an S3/R2 upload is present AND S3 backend is active."""
    if is_local_storage():
        return False
    if not r2_s3_is_configured():
        return False
    return bool((_setting('R2_PUBLIC_BASE_URL', '') or '').strip())


def public_base_url():
    base = (_setting('R2_PUBLIC_BASE_URL', '') or '').strip().rstrip('/')
    if not base:
        raise ImproperlyConfigured(
            'R2_PUBLIC_BASE_URL غير مضبوط. أضف رابط الوصول العام للـ Bucket في متغيرات البيئة.'
        )
    return base


def r2_endpoint_url():
    explicit = (_setting('R2_ENDPOINT_URL', '') or '').strip()
    if explicit:
        return explicit.rstrip('/')
    account_id = (_setting('R2_ACCOUNT_ID', '') or '').strip()
    if not account_id:
        raise ImproperlyConfigured('R2_ACCOUNT_ID غير مضبوط.')
    return 'https://{}.r2.cloudflarestorage.com'.format(account_id)


def get_client():
    """Returns a cached boto3 client for R2 (lazy import keeps startup light)."""
    global _client
    if _client is not None:
        return _client

    if not r2_s3_is_configured():
        raise ImproperlyConfigured(
            'تخزين الصور السحابي (Cloudflare R2) غير مهيأ. '
            'يرجى ضبط R2_ACCOUNT_ID و R2_ACCESS_KEY_ID و R2_SECRET_ACCESS_KEY '
            'و R2_BUCKET_NAME و R2_PUBLIC_BASE_URL.'
        )

    try:
        import boto3
        from botocore.config import Config
    except ImportError as exc:  # pragma: no cover - dependency is in requirements.txt
        raise ImproperlyConfigured(
            'مكتبة boto3 مطلوبة لرفع الصور إلى Cloudflare R2. أضفها إلى requirements.txt.'
        ) from exc

    _client = boto3.client(
        's3',
        endpoint_url=r2_endpoint_url(),
        aws_access_key_id=(_setting('R2_ACCESS_KEY_ID', '') or '').strip(),
        aws_secret_access_key=(_setting('R2_SECRET_ACCESS_KEY', '') or '').strip(),
        region_name=(_setting('R2_REGION', 'auto') or 'auto').strip() or 'auto',
        config=Config(
            signature_version='s3v4',
            retries={'max_attempts': 2, 'mode': 'standard'},
            connect_timeout=8,
            read_timeout=20,
            max_pool_connections=10,
        ),
    )
    return _client


def reset_client():
    """Drops the cached client and thumbnail cache (used by tests after overriding settings)."""
    global _client
    _client = None
    reset_known_thumb_keys()


# ---------------------------------------------------------------------------
# Detection / decoding of legacy Base64 values
# ---------------------------------------------------------------------------
def is_embedded_image(value):
    """True when ``value`` looks like a Base64 image payload (not a URL)."""
    if not isinstance(value, str):
        return False
    text = value.strip()
    if len(text) < 100:
        return False
    if DATA_URL_RE.match(text) or ';base64,' in text[:200].lower():
        return True
    compact = ''.join(text.split())
    return len(compact) >= 100 and compact.startswith(EMBEDDED_PREFIXES)


def decode_embedded_image(value):
    """Decodes a data URL or a raw Base64 payload into raw image bytes."""
    text = (value or '').strip()
    match = DATA_URL_RE.match(text)
    if match:
        payload = text[match.end():]
    elif ';base64,' in text[:200].lower():
        payload = text[text.lower().index(';base64,') + len(';base64,'):]
    else:
        payload = text

    compact = ''.join(payload.split())
    if not compact:
        raise ValidationError('محتوى الصورة (Base64) فارغ.')
    try:
        data = base64.b64decode(compact, validate=False)
    except (binascii.Error, ValueError) as exc:
        raise ValidationError('تعذر فك ترميز الصورة (Base64) المرفوعة.') from exc
    if not data:
        raise ValidationError('محتوى الصورة (Base64) فارغ.')
    return data


# ---------------------------------------------------------------------------
# Image processing (Pillow)
# ---------------------------------------------------------------------------
def _pillow():
    try:
        from PIL import Image, ImageOps
    except ImportError as exc:  # pragma: no cover - dependency is in requirements.txt
        raise ImproperlyConfigured(
            'مكتبة Pillow مطلوبة لمعالجة الصور قبل رفعها. أضفها إلى requirements.txt.'
        ) from exc
    return Image, ImageOps


def _encode(image, fmt, **params):
    buffer = io.BytesIO()
    image.save(buffer, format=fmt, **params)
    return buffer.getvalue()


def _has_alpha(image):
    if image.mode in ('RGBA', 'LA'):
        return True
    return image.mode == 'P' and 'transparency' in getattr(image, 'info', {})


def _compress_jpeg(image, target):
    """Progressive JPEG quality ladder (92 -> 88 -> 85), then 15% downscales."""
    Image, _ = _pillow()
    work = image.convert('RGB')
    while True:
        for quality in JPEG_QUALITIES:
            data = _encode(work, 'JPEG', quality=quality, optimize=True, progressive=True)
            if len(data) <= target:
                return data, 'image/jpeg', 'jpg'
        width, height = work.size
        if min(width, height) <= MIN_RESIZE_EDGE:
            data = _encode(work, 'JPEG', quality=JPEG_QUALITIES[-1], optimize=True, progressive=True)
            return data, 'image/jpeg', 'jpg'
        work = work.resize(
            (max(1, int(width * 0.85)), max(1, int(height * 0.85))),
            Image.LANCZOS,
        )


def _compress_alpha(image, target):
    """Lossless PNG first; WebP (alpha-safe) only when the PNG is too large."""
    Image, _ = _pillow()
    work = image if image.mode == 'RGBA' else image.convert('RGBA')

    data = _encode(work, 'PNG', optimize=True)
    if len(data) <= target:
        return data, 'image/png', 'png'

    for quality in WEBP_QUALITIES:
        data = _encode(work, 'WEBP', quality=quality, method=6)
        if len(data) <= target:
            return data, 'image/webp', 'webp'

    while min(work.size) > MIN_RESIZE_EDGE:
        width, height = work.size
        work = work.resize(
            (max(1, int(width * 0.85)), max(1, int(height * 0.85))),
            Image.LANCZOS,
        )
        data = _encode(work, 'WEBP', quality=85, method=6)
        if len(data) <= target:
            return data, 'image/webp', 'webp'

    data = _encode(work, 'WEBP', quality=80, method=6)
    return data, 'image/webp', 'webp'


def process_image(raw_bytes):
    """Validates and compresses an image, returning ``(bytes, content_type, ext)``.

    Files already at or below the target budget (3MB) are uploaded exactly as-is,
    without ever decompressing their pixels: only the file header is read to
    detect the format and dimensions. Larger files (the rare case) are re-encoded
    with Pillow until they fit the budget, and JPEGs are decoded with ``draft()``
    so the downscale happens during decoding (much less RAM).
    """
    if not raw_bytes:
        raise ValidationError('ملف الصورة فارغ.')
    if len(raw_bytes) > max_upload_bytes():
        limit_mb = max_upload_bytes() / (1024 * 1024)
        raise ValidationError(
            'حجم الصورة أكبر من الحد المسموح ({:.0f} ميجابايت).'.format(limit_mb)
        )

    Image, ImageOps = _pillow()
    # حد أقصى آمن للبكسلات لحماية الذاكرة (40 ميجابكسل).
    Image.MAX_IMAGE_PIXELS = 40_000_000

    try:
        # قراءة ترويسة الملف فقط (Header-only): ممنوع probe.load() هنا حتى لا
        # تُفكّ ضغط بكسلات الصورة كاملة في الرام لمجرد معرفة نوعها/أبعادها.
        with Image.open(io.BytesIO(raw_bytes)) as probe:
            fmt = (probe.format or '').upper()
            width, height = probe.size
    except Exception as exc:
        logger.info('Rejected unreadable image upload: %s', exc)
        raise ValidationError(
            'تعذر قراءة ملف الصورة. يرجى رفع صورة بصيغة JPG أو PNG أو WEBP.'
        ) from exc

    target = target_bytes()
    boundary = max_dimension()

    # التمرير المباشر الفوري: أي صورة <= 3MB تُرفع كما هي بكامل دقتها وبكسلاتها
    # دون النظر إلى أبعادها ودون أي استهلاك إضافي للرام.
    if len(raw_bytes) <= target and fmt in PASSTHROUGH_FORMATS:
        content_type, extension = PASSTHROUGH_FORMATS[fmt]
        return raw_bytes, content_type, extension

    needs_resize = max(width, height) > boundary

    try:
        with Image.open(io.BytesIO(raw_bytes)) as image:
            # draft() يفكّ ترميز JPEG مباشرة بمقياس أصغر (توفير كبير في الرام).
            if fmt == 'JPEG' and needs_resize:
                image.draft('RGB', (boundary, boundary))
            image.load()
            work = ImageOps.exif_transpose(image) or image
            if max(work.size) > boundary:
                work.thumbnail((boundary, boundary), Image.LANCZOS)
            if _has_alpha(work):
                return _compress_alpha(work, target)
            return _compress_jpeg(work, target)
    except ValidationError:
        raise
    except Exception as exc:
        logger.warning('Failed to process uploaded image: %s', exc)
        raise ValidationError('تعذر معالجة الصورة المرفوعة. يرجى تجربة صورة أخرى.') from exc


# ---------------------------------------------------------------------------
# Upload
# ---------------------------------------------------------------------------
def sanitize_folder(folder):
    value = (folder or 'general').strip().lower()
    if not FOLDER_RE.match(value):
        return 'general'
    return value


def build_object_key(folder, extension):
    now = timezone.now()
    return '{folder}/{year:04d}/{month:02d}/{name}.{ext}'.format(
        folder=sanitize_folder(folder),
        year=now.year,
        month=now.month,
        name=uuid.uuid4().hex,
        ext=(extension or 'jpg').lower().lstrip('.'),
    )


def public_url_for_key(key):
    clean = str(key or '').strip().lstrip('/')
    if is_local_storage():
        media_url = str(_setting('MEDIA_URL', '/media/') or '/media/').strip()
        if not media_url.startswith('/'):
            media_url = '/' + media_url
        if not media_url.endswith('/'):
            media_url += '/'
        return f'{media_url}{clean}'
    return '{}/{}'.format(public_base_url(), clean)


def thumb_key_for_key(original_key: str) -> str:
    """Deterministic sibling thumbnail key in R2 (e.g. thumbs/models/2026/12/abc.jpg.webp)."""
    clean = str(original_key or '').strip().lstrip('/')
    if clean.startswith(THUMB_PREFIX):
        return clean
    return f'{THUMB_PREFIX}{clean}.webp'


def is_valid_public_image_key(key) -> bool:
    """Validates a public R2 object key (forbids traversal and private chat/task folders)."""
    clean = str(key or '').strip()
    if not clean or clean.startswith('/') or '\\' in clean or '..' in clean:
        return False
    if clean.startswith(THUMB_PREFIX):
        clean = clean[len(THUMB_PREFIX):]
    for folder in PUBLIC_IMAGE_FOLDERS:
        prefix = f'{folder}/'
        if clean.startswith(prefix) and len(clean) > len(prefix):
            return True
    return False


def extract_r2_key_from_url(url) -> str:
    """Extracts the storage object key from an R2_PUBLIC_BASE_URL or local ``/media/`` URL."""
    clean = clean_public_image_url(url)
    if not clean:
        return ''
    if clean.startswith('/media/'):
        key = clean[len('/media/'):].split('?', 1)[0].strip().lstrip('/')
        if not key or '..' in key or '\\' in key:
            return ''
        return key
    base = (_setting('R2_PUBLIC_BASE_URL', '') or '').strip().rstrip('/')
    if not base or not clean.startswith(f'{base}/'):
        return ''
    key = clean[len(base) + 1:].split('?', 1)[0].strip().lstrip('/')
    if not key or '..' in key or '\\' in key:
        return ''
    return key


def build_direct_r2_public_url(key: str, request=None) -> str:
    """Returns ``{R2_PUBLIC_BASE_URL}/{key}`` ONLY when ``R2_PUBLIC_BASE_URL`` is a
    valid external ``http://`` or ``https://`` origin that does not loop back to this
    Django host or ``/api/media/image``. Otherwise returns empty string.
    """
    clean_key = str(key or '').strip().lstrip('/')
    if not clean_key or '..' in clean_key or '\\' in clean_key:
        return ''
    base = (_setting('R2_PUBLIC_BASE_URL', '') or '').strip().rstrip('/')
    if not base:
        return ''
    try:
        parsed = urlparse(base)
    except Exception:
        return ''
    if parsed.scheme.lower() not in ('http', 'https') or not parsed.netloc:
        return ''
    if '/api/media/image' in (parsed.path or '').lower():
        return ''
    if request is not None:
        try:
            req_host = (request.get_host() or '').strip().lower()
        except Exception:
            req_host = ''
        if req_host:
            base_netloc = parsed.netloc.strip().lower()
            base_host = (parsed.hostname or '').strip().lower()
            req_hostname = req_host.split(':', 1)[0]
            if base_netloc == req_host or (base_host and base_host == req_hostname):
                return ''
    return f'{base}/{clean_key}'


def thumb_url_for_image_url(url) -> str:
    """Returns the deterministic thumbnail URL for a local ``/media/`` or R2 image URL, or empty string."""
    clean = clean_public_image_url(url)
    if not clean:
        return ''
    if clean.startswith('/media/'):
        key = clean[len('/media/'):].split('?', 1)[0].strip().lstrip('/')
        if not key or '..' in key or '\\' in key or not is_valid_public_image_key(key):
            return ''
        return f'/media/{thumb_key_for_key(key)}'
    key = extract_r2_key_from_url(clean)
    if not key or not is_valid_public_image_key(key):
        return ''
    base = (_setting('R2_PUBLIC_BASE_URL', '') or '').strip().rstrip('/')
    if not base:
        return f'/media/{thumb_key_for_key(key)}' if is_local_storage() else ''
    return f'{base}/{thumb_key_for_key(key)}'


def validate_original_image(raw_bytes):
    """Validates an image WITHOUT lossy compression, returning ``(bytes, content_type, ext)``.

    System-Wide Invariant: Original uploaded model/accessory/brand photos are
    stored at 100% full original resolution and quality (exact bytes for JPEG,
    PNG, WEBP, GIF) so printshops (المطابع) can download/zoom fine details.
    """
    if not raw_bytes:
        raise ValidationError('ملف الصورة فارغ.')
    if len(raw_bytes) > max_upload_bytes():
        limit_mb = max_upload_bytes() / (1024 * 1024)
        raise ValidationError(
            'حجم الصورة أكبر من الحد المسموح ({:.0f} ميجابايت).'.format(limit_mb)
        )

    Image, ImageOps = _pillow()
    Image.MAX_IMAGE_PIXELS = 80_000_000

    try:
        with Image.open(io.BytesIO(raw_bytes)) as probe:
            fmt = (probe.format or '').upper()
            _ = probe.size
    except Exception as exc:
        logger.info('Rejected unreadable image upload: %s', exc)
        raise ValidationError(
            'تعذر قراءة ملف الصورة. يرجى رفع صورة بصيغة JPG أو PNG أو WEBP.'
        ) from exc

    if fmt in PASSTHROUGH_FORMATS:
        content_type, extension = PASSTHROUGH_FORMATS[fmt]
        return raw_bytes, content_type, extension

    # Exotic browser-unfriendly formats (e.g. BMP/TIFF): lossless PNG conversion.
    try:
        with Image.open(io.BytesIO(raw_bytes)) as image:
            image.load()
            work = ImageOps.exif_transpose(image) or image
            if work.mode not in ('RGB', 'RGBA'):
                work = work.convert('RGBA' if _has_alpha(work) else 'RGB')
            png_bytes = _encode(work, 'PNG')
            return png_bytes, 'image/png', 'png'
    except Exception as exc:
        logger.warning('Failed lossless conversion for uploaded image: %s', exc)
        raise ValidationError('تعذر معالجة الصورة المرفوعة. يرجى تجربة صورة أخرى.') from exc


def generate_thumbnail(raw_bytes, max_edge: int = THUMB_MAX_EDGE, quality: int = THUMB_QUALITY):
    """Generates a fast WebP (or JPEG fallback) thumbnail (max 420px longest edge).

    Returns ``(thumb_bytes, content_type, ext)``.
    """
    Image, ImageOps = _pillow()
    Image.MAX_IMAGE_PIXELS = 80_000_000

    with Image.open(io.BytesIO(raw_bytes)) as image:
        fmt = (image.format or '').upper()
        if fmt == 'JPEG' and max(image.size) > max_edge * 2:
            try:
                image.draft('RGB', (max_edge * 2, max_edge * 2))
            except Exception:
                pass
        image.load()
        work = ImageOps.exif_transpose(image) or image
        if max(work.size) > max_edge:
            work = work.copy()
            work.thumbnail((max_edge, max_edge), Image.LANCZOS)

        has_alpha = _has_alpha(work)
        target_mode = 'RGBA' if has_alpha else 'RGB'
        if work.mode != target_mode:
            work = work.convert(target_mode)

        try:
            thumb_bytes = _encode(work, 'WEBP', quality=quality, method=4)
            return thumb_bytes, 'image/webp', 'webp'
        except Exception:
            rgb = work.convert('RGB')
            thumb_bytes = _encode(rgb, 'JPEG', quality=quality, optimize=True, progressive=True)
            return thumb_bytes, 'image/jpeg', 'jpg'


def upload_bytes(raw_bytes, content_type, extension, folder='general'):
    """Stores bytes in the active storage backend (local disk or S3/R2) and returns ``{url, key, size, content_type}``."""
    key = build_object_key(folder, extension)

    if is_local_storage():
        local_path = resolve_local_media_path(key)
        if local_path is None:
            raise ValidationError('تعذر تحديد مسار التخزين المحلي الآمن للصورة.')
        try:
            local_path.parent.mkdir(parents=True, exist_ok=True)
            local_path.write_bytes(raw_bytes)
        except OSError as exc:
            logger.exception('Failed to write image to local storage (key=%s)', key)
            raise ValidationError(
                'تعذر حفظ الصورة على القرص المحلي. يرجى المحاولة مرة أخرى.'
            ) from exc
        return {
            'url': public_url_for_key(key),
            'key': key,
            'size': len(raw_bytes),
            'content_type': content_type,
            'storage': 'local',
        }

    client = get_client()
    bucket = (_setting('R2_BUCKET_NAME', '') or '').strip()
    if not bucket:
        raise ImproperlyConfigured('R2_BUCKET_NAME غير مضبوط.')

    try:
        client.put_object(
            Bucket=bucket,
            Key=key,
            Body=raw_bytes,
            ContentType=content_type,
            CacheControl=CACHE_CONTROL,
        )
    except Exception as exc:
        logger.exception('Failed to upload image to R2 (key=%s)', key)
        raise ValidationError(
            'تعذر رفع الصورة إلى التخزين السحابي. يرجى المحاولة مرة أخرى.'
        ) from exc

    return {
        'url': public_url_for_key(key),
        'key': key,
        'size': len(raw_bytes),
        'content_type': content_type,
        'storage': 's3',
    }


def upload_dual_asset_bytes(raw_bytes, content_type, extension, folder='general'):
    """Stores 100% original untouched in local disk or S3/R2 AND stores a fast 420px WebP sibling thumbnail."""
    result = upload_bytes(raw_bytes, content_type, extension, folder=folder)
    orig_key = result['key']
    t_key = thumb_key_for_key(orig_key)

    if is_local_storage():
        try:
            thumb_bytes, thumb_ct, _thumb_ext = generate_thumbnail(raw_bytes)
            thumb_path = resolve_local_media_path(t_key)
            if thumb_path is None:
                raise ValidationError('Invalid thumbnail path')
            thumb_path.parent.mkdir(parents=True, exist_ok=True)
            thumb_path.write_bytes(thumb_bytes)
            _remember_thumb_key(t_key)
            result['thumb_url'] = public_url_for_key(t_key)
            result['thumb_key'] = t_key
            result['thumb_size'] = len(thumb_bytes)
            result['thumb_content_type'] = thumb_ct
        except Exception as exc:
            logger.warning('Local thumbnail generation/write failed for %s: %s', orig_key, exc)
            result['thumb_url'] = result['url']
            result['thumb_key'] = ''
            result['thumb_size'] = result['size']
        return result

    bucket = (_setting('R2_BUCKET_NAME', '') or '').strip()
    client = get_client()

    try:
        thumb_bytes, thumb_ct, _thumb_ext = generate_thumbnail(raw_bytes)
        client.put_object(
            Bucket=bucket,
            Key=t_key,
            Body=thumb_bytes,
            ContentType=thumb_ct,
            CacheControl=CACHE_CONTROL,
        )
        _remember_thumb_key(t_key)
        result['thumb_url'] = public_url_for_key(t_key)
        result['thumb_key'] = t_key
        result['thumb_size'] = len(thumb_bytes)
        result['thumb_content_type'] = thumb_ct
    except Exception as exc:
        logger.warning('Thumbnail generation/upload failed for %s: %s', orig_key, exc)
        result['thumb_url'] = result['url']
        result['thumb_key'] = ''
        result['thumb_size'] = result['size']

    return result


def fetch_or_generate_image_variant(key: str, variant: str = 'original'):
    """Fetches ``original`` or ``thumb`` from local disk or R2, generating + caching thumb on the fly if missing.

    Returns ``(bytes, content_type)`` or raises ``FileNotFoundError``.
    """
    clean_key = str(key or '').strip().lstrip('/')
    if not is_valid_public_image_key(clean_key):
        raise FileNotFoundError('Invalid image key')

    if is_local_storage():
        return read_local_public_image_bytes(clean_key, variant=variant)

    client = get_client()
    bucket = (_setting('R2_BUCKET_NAME', '') or '').strip()
    if not bucket:
        raise ImproperlyConfigured('R2_BUCKET_NAME غير مضبوط.')

    def _get_r2(obj_key):
        resp = client.get_object(Bucket=bucket, Key=obj_key)
        body = resp['Body'].read()
        ct = resp.get('ContentType') or 'application/octet-stream'
        return body, ct

    want_thumb = str(variant or 'original').strip().lower() == 'thumb'
    if not want_thumb:
        try:
            return _get_r2(clean_key)
        except Exception as exc:
            raise FileNotFoundError(clean_key) from exc

    t_key = thumb_key_for_key(clean_key)
    try:
        data_ct = _get_r2(t_key)
        _remember_thumb_key(t_key)
        return data_ct
    except Exception:
        pass

    # Thumbnail does not exist yet in R2: fetch original, generate thumb, write back to R2.
    try:
        orig_bytes, _orig_ct = _get_r2(clean_key)
    except Exception as exc:
        raise FileNotFoundError(clean_key) from exc

    thumb_bytes, thumb_ct, _thumb_ext = generate_thumbnail(orig_bytes)
    try:
        client.put_object(
            Bucket=bucket,
            Key=t_key,
            Body=thumb_bytes,
            ContentType=thumb_ct,
            CacheControl=CACHE_CONTROL,
        )
        _remember_thumb_key(t_key)
    except Exception as exc:
        logger.warning('R2 write-back cache for thumbnail %s failed: %s', t_key, exc)

    return thumb_bytes, thumb_ct


def ensure_thumbnail_in_r2(key: str) -> str:
    """Ensures a 420px WebP thumbnail exists on R2 for ``key`` and returns ``thumb_key``.

    Uses an in-memory existence cache first, then a lightweight ``head_object`` check
    (zero image bytes downloaded into Render RAM), and only generates + uploads the
    thumbnail once for older legacy images that lack a sibling thumbnail.
    """
    clean_key = str(key or '').strip().lstrip('/')
    if not is_valid_public_image_key(clean_key):
        raise FileNotFoundError('Invalid image key')

    t_key = thumb_key_for_key(clean_key)
    if _is_known_thumb_key(t_key):
        return t_key

    client = get_client()
    bucket = (_setting('R2_BUCKET_NAME', '') or '').strip()
    if not bucket:
        raise ImproperlyConfigured('R2_BUCKET_NAME غير مضبوط.')

    if hasattr(client, 'head_object'):
        try:
            client.head_object(Bucket=bucket, Key=t_key)
            _remember_thumb_key(t_key)
            return t_key
        except Exception:
            pass

    # Missing thumbnail (or client without head_object): generate + write back once.
    fetch_or_generate_image_variant(clean_key, variant='thumb')
    return t_key


def upload_image_file(uploaded_file, folder='general'):
    """Validates and uploads a Django ``UploadedFile`` untouched + generates a fast thumbnail."""
    if uploaded_file is None:
        raise ValidationError('لم يتم إرسال ملف الصورة.')
    size = getattr(uploaded_file, 'size', None)
    if size and size > max_upload_bytes():
        limit_mb = max_upload_bytes() / (1024 * 1024)
        raise ValidationError(
            'حجم الصورة أكبر من الحد المسموح ({:.0f} ميجابايت).'.format(limit_mb)
        )
    raw = uploaded_file.read()
    orig_bytes, content_type, extension = validate_original_image(raw)
    return upload_dual_asset_bytes(orig_bytes, content_type, extension, folder)


def upload_embedded_image(value, folder='general'):
    """Decodes a legacy Base64 value, uploads 100% original untouched + fast thumbnail to R2."""
    raw = decode_embedded_image(value)
    orig_bytes, content_type, extension = validate_original_image(raw)
    return upload_dual_asset_bytes(orig_bytes, content_type, extension, folder)


# ---------------------------------------------------------------------------
# Write-path normalisation + fail-closed guard
# ---------------------------------------------------------------------------
def normalize_image_field(value, folder='general', field_label='الصورة'):
    """Normalises an image field to a URL before it is written to the database.

    * ``None`` / empty  -> ``''``
    * stock placeholder -> ``''`` (never persist removed stock placeholder URLs)
    * public URL / path -> returned unchanged (legacy emoji logos too)
    * Base64 payload    -> uploaded to R2 (full original + thumb), public URL returned
    """
    if value is None:
        return ''
    if not isinstance(value, str):
        raise ValidationError('{}: قيمة غير صالحة.'.format(field_label))

    text = value.strip()
    if not text or is_stock_placeholder_url(text):
        return ''

    if is_embedded_image(text):
        if is_s3_storage() and not r2_is_configured():
            raise ValidationError(
                '{}: تخزين الصور السحابي (R2) غير مهيأ حالياً، ولا يمكن حفظ صورة بصيغة Base64. '
                'يرجى ضبط بيانات R2 في متغيرات البيئة أولاً.'.format(field_label)
            )
        return upload_embedded_image(text, folder)['url']

    # السماح برمز/إيموجي قصير لشعار الموقع في الإعدادات (مثل 🏭) للتوافقية.
    if (
        folder == 'settings'
        and len(text) <= 16
        and ':' not in text
        and '/' not in text
        and '\\' not in text
        and '<' not in text
        and '>' not in text
    ):
        return text

    lower = text.lower()
    is_http = lower.startswith(('http://', 'https://'))
    is_safe_relative = text.startswith('/') and not text.startswith('//') and '..' not in text and '\\' not in text
    if not (is_http or is_safe_relative):
        raise ValidationError(
            '{}: الرابط غير صالح؛ يُسمح فقط بروابط http/https أو مسار نسبي آمن.'.format(field_label)
        )
    if len(text) > 2048:
        raise ValidationError(
            '{}: القيمة طويلة جداً وغير صالحة. يرجى رفع الصورة ثم حفظ رابطها.'.format(field_label)
        )
    return text


def guard_image_field(instance, field_name, field_label='الصورة'):
    """Model ``save()`` guard: refuses to persist a *new* Base64 payload.

    Legacy rows that already contain Base64 are allowed to be re-saved untouched
    (so unrelated edits keep working) until ``migrate_base64_to_r2`` moves them;
    only a changed/embedded value is rejected.
    """
    value = getattr(instance, field_name, '')
    if not is_embedded_image(value):
        return

    if instance.pk:
        try:
            previous = (
                type(instance)._default_manager
                .filter(pk=instance.pk)
                .values_list(field_name, flat=True)
                .first()
            )
        except Exception:  # pragma: no cover - defensive, never break a save
            previous = None
        if previous == value:
            return

    raise ValidationError({
        field_name: (
            '{} يجب أن تكون رابطاً مباشراً بعد رفعها على التخزين السحابي، '
            'ولا يجوز حفظها كـ Base64 في قاعدة البيانات.'.format(field_label)
        )
    })


# ---------------------------------------------------------------------------
# Chat media (images & voice notes) + safe R2 deletion
# ---------------------------------------------------------------------------
CHAT_MEDIA_MAX_BYTES = 5 * 1024 * 1024  # 5 MB

CHAT_AUDIO_CONTENT_TYPES = {
    'audio/webm': ('audio/webm', 'webm'),
    'video/webm': ('audio/webm', 'webm'),
    'audio/mp4': ('audio/mp4', 'm4a'),
    'video/mp4': ('audio/mp4', 'm4a'),
    'audio/x-m4a': ('audio/mp4', 'm4a'),
    'audio/m4a': ('audio/mp4', 'm4a'),
    'audio/aac': ('audio/mp4', 'm4a'),
    'audio/ogg': ('audio/ogg', 'ogg'),
    'application/ogg': ('audio/ogg', 'ogg'),
    'audio/opus': ('audio/ogg', 'ogg'),
    'audio/mpeg': ('audio/mpeg', 'mp3'),
    'audio/mp3': ('audio/mpeg', 'mp3'),
    'audio/wav': ('audio/wav', 'wav'),
    'audio/x-wav': ('audio/wav', 'wav'),
    'audio/wave': ('audio/wav', 'wav'),
}

CHAT_AUDIO_EXTENSIONS = {
    'webm': ('audio/webm', 'webm'),
    'mp4': ('audio/mp4', 'm4a'),
    'm4a': ('audio/mp4', 'm4a'),
    'ogg': ('audio/ogg', 'ogg'),
    'oga': ('audio/ogg', 'ogg'),
    'mp3': ('audio/mpeg', 'mp3'),
    'mpeg': ('audio/mpeg', 'mp3'),
    'wav': ('audio/wav', 'wav'),
}


def get_local_chat_media_dir() -> Path:
    """Returns the persistent directory for local chat/task/user_sound media (never ephemeral /tmp)."""
    media_root = get_media_root()
    configured = _setting('CHAT_LOCAL_MEDIA_DIR', '')
    if not configured:
        return media_root
    chat_dir = Path(str(configured)).resolve()
    default_media_root = getattr(settings, '_DEFAULT_MEDIA_ROOT', None)
    if (
        default_media_root is not None
        and chat_dir == Path(str(default_media_root)).resolve()
        and media_root != chat_dir
    ):
        return media_root
    return chat_dir


def resolve_local_chat_media_path(key: str, *, for_read: bool = False):
    """Safely resolves a local private media key inside persistent ``CHAT_LOCAL_MEDIA_DIR`` (``MEDIA_ROOT``).

    When ``for_read=True`` and the file does not exist in persistent storage,
    checks legacy ``/tmp/vlaunch_chat_media/<key>`` read-only so old dev files still load.
    Writes never target ``/tmp``.
    """
    primary = _resolve_under_dir(get_local_chat_media_dir(), key)
    if for_read and (primary is None or not primary.is_file()):
        legacy = _resolve_under_dir(_legacy_tmp_chat_media_dir(), key)
        if legacy is not None and legacy.is_file():
            return legacy
    return primary


CHAT_ALLOWED_STORAGE_PREFIXES = ('chat_images/', 'chat_voice/')


def is_valid_chat_storage_key(key) -> bool:
    """يتحقق من أن مفتاح وسائط الشات يبدأ بـ chat_images/ أو chat_voice/ وبلا اجتياز مسارات."""
    raw = str(key or '').strip()
    if not raw or raw.startswith('/') or '\\' in raw or '..' in raw:
        return False
    for prefix in CHAT_ALLOWED_STORAGE_PREFIXES:
        if raw.startswith(prefix) and len(raw) > len(prefix):
            return True
    return False


def is_valid_chat_media_url(url) -> bool:
    """يتحقق من أن رابط وسائط الشات يقع حصراً ضمن مسار التخزين المحلي أو نطاق R2 المعتمد."""
    raw = str(url or '').strip()
    if not raw or len(raw) > 2048 or '\\' in raw or '..' in raw:
        return False
    if raw.startswith('/api/chat/local-media/'):
        key_part = raw[len('/api/chat/local-media/'):].split('?', 1)[0]
        return is_valid_chat_storage_key(key_part)
    if raw.startswith('/media/'):
        key_part = raw[len('/media/'):].split('?', 1)[0]
        return is_valid_chat_storage_key(key_part)
    base_url = (_setting('R2_PUBLIC_BASE_URL', '') or '').strip().rstrip('/')
    if base_url and raw.startswith(f'{base_url}/'):
        rest = raw[len(base_url) + 1:]
        return bool(rest) and not rest.startswith('/') and '..' not in rest
    return False


def _has_valid_audio_magic(raw_bytes: bytes) -> bool:
    """فحص البصمة الثنائية (Magic Bytes) للصيغ الصوتية المسموحة في الشات."""
    if not raw_bytes or len(raw_bytes) < 4:
        return False
    # WebM / Matroska (EBML header)
    if raw_bytes.startswith(b'\x1a\x45\xdf\xa3'):
        return True
    # Ogg (Opus / Vorbis)
    if raw_bytes.startswith(b'OggS'):
        return True
    # MP3 with ID3 tag or MPEG frame sync
    if raw_bytes.startswith(b'ID3') or (raw_bytes[0] == 0xFF and (raw_bytes[1] & 0xE0) == 0xE0):
        return True
    # MP4 / M4A (ISO BMFF ftyp box at offset 4)
    if len(raw_bytes) >= 12 and raw_bytes[4:8] == b'ftyp':
        return True
    # WAV (RIFF....WAVE)
    if len(raw_bytes) >= 12 and raw_bytes[:4] == b'RIFF' and raw_bytes[8:12] == b'WAVE':
        return True
    return False


def process_chat_audio(raw_bytes, filename='', content_type=''):
    """Validates an uploaded chat voice recording (<=5MB, webm/mp4/ogg/mpeg/wav + Magic Bytes)."""
    if not raw_bytes:
        raise ValidationError('ملف التسجيل الصوتي فارغ.')
    if len(raw_bytes) > CHAT_MEDIA_MAX_BYTES:
        raise ValidationError('حجم التسجيل الصوتي أكبر من الحد المسموح (5 ميجابايت).')

    base_ct = str(content_type or '').split(';')[0].strip().lower()
    resolved = None
    if base_ct in CHAT_AUDIO_CONTENT_TYPES:
        resolved = CHAT_AUDIO_CONTENT_TYPES[base_ct]
    else:
        ext_part = ''
        if filename and '.' in str(filename):
            ext_part = str(filename).rsplit('.', 1)[-1].strip().lower()
        if ext_part in CHAT_AUDIO_EXTENSIONS:
            resolved = CHAT_AUDIO_EXTENSIONS[ext_part]

    if resolved is None:
        raise ValidationError(
            'صيغة الملف الصوتي غير مدعومة. الصيغ المسموحة: webm, mp4, ogg, mpeg/mp3, wav.'
        )

    if not _has_valid_audio_magic(raw_bytes):
        raise ValidationError(
            'محتوى الملف الصوتي غير صالح أو لا يطابق الصيغ الصوتية المدعومة.'
        )

    norm_ct, ext = resolved
    return raw_bytes, norm_ct, ext


def upload_chat_media_file(uploaded_file, media_kind='image'):
    """Uploads a chat image or voice note (<=5MB) to Cloudflare R2 (with safe local fallback)."""
    if uploaded_file is None:
        raise ValidationError('لم يتم إرسال أي ملف للرفع.')

    kind = str(media_kind or 'image').strip().lower()
    if kind in ('audio', 'voice'):
        kind = 'voice'
    elif kind == 'image':
        kind = 'image'
    else:
        raise ValidationError('نوع الملف غير مدعوم. المسموح فقط: image أو voice.')

    reported_size = getattr(uploaded_file, 'size', None)
    if reported_size and reported_size > CHAT_MEDIA_MAX_BYTES:
        raise ValidationError('حجم الملف أكبر من الحد المسموح (5 ميجابايت).')

    raw = uploaded_file.read()
    if not raw:
        raise ValidationError('الملف المرفوع فارغ.')
    if len(raw) > CHAT_MEDIA_MAX_BYTES:
        raise ValidationError('حجم الملف أكبر من الحد المسموح (5 ميجابايت).')

    if kind == 'image':
        data, content_type, extension = process_image(raw)
        folder = 'chat_images'
    else:
        filename = getattr(uploaded_file, 'name', '') or ''
        content_type_in = getattr(uploaded_file, 'content_type', '') or ''
        data, content_type, extension = process_chat_audio(raw, filename, content_type_in)
        folder = 'chat_voice'

    if r2_is_configured():
        result = upload_bytes(data, content_type, extension, folder=folder)
        result['message_type'] = kind
        return result

    # Safe local fallback for tests and local development without R2 credentials.
    key = build_object_key(folder, extension)
    local_path = resolve_local_chat_media_path(key)
    if local_path is not None:
        local_path.parent.mkdir(parents=True, exist_ok=True)
        local_path.write_bytes(data)

    return {
        'url': f'/api/chat/local-media/{key}',
        'key': key,
        'size': len(data),
        'content_type': content_type,
        'message_type': kind,
        'storage': 'local',
    }


def delete_object_by_key(key, allowed_prefixes=CHAT_ALLOWED_STORAGE_PREFIXES):
    """Deletes an object from Cloudflare R2 (when S3 is active) and archives any local disk copy
    (plus its sibling thumbnail) safely into ``MEDIA_ROOT/_trash/YYYY-MM-DD/...``.

    Strict zero-deletion policy for local storage: NEVER calls ``unlink()`` or ``os.remove()``.
    Enforces ``allowed_prefixes`` (default: ``chat_images/``, ``chat_voice/``) so chat
    cleanup can NEVER touch model photos, avatars, factory logos, or site settings.
    """
    clean_key = str(key or '').strip().lstrip('/')
    if not clean_key or '..' in clean_key or '\\' in clean_key:
        return False
    if allowed_prefixes:
        if not any(clean_key.startswith(p) and len(clean_key) > len(p) for p in allowed_prefixes):
            logger.warning('Refused to delete non-allowed storage key: %s', clean_key)
            return False

    archived_or_deleted = False
    if is_s3_storage() and r2_is_configured():
        bucket = (_setting('R2_BUCKET_NAME', '') or '').strip()
        if bucket:
            try:
                client = get_client()
                client.delete_object(Bucket=bucket, Key=clean_key)
                _forget_thumb_key(clean_key)
                archived_or_deleted = True
            except Exception as exc:
                logger.warning('Failed to delete R2 object (key=%s): %s', clean_key, exc)

    # Local disk strict zero-deletion policy: move file + sibling thumbnail into _trash/YYYY-MM-DD/...
    candidate_roots = []
    media_root = get_media_root()
    candidate_roots.append(media_root)
    chat_root = get_local_chat_media_dir()
    if chat_root != media_root:
        candidate_roots.append(chat_root)
    legacy_root = _legacy_tmp_chat_media_dir()
    if legacy_root not in candidate_roots:
        candidate_roots.append(legacy_root)

    keys_to_archive = [clean_key]
    if not clean_key.startswith(THUMB_PREFIX):
        keys_to_archive.append(thumb_key_for_key(clean_key))

    for root in candidate_roots:
        # Archive legacy /tmp files into persistent MEDIA_ROOT/_trash so nothing stays in /tmp
        trash_root = media_root if root == legacy_root else root
        for rel_k in keys_to_archive:
            local_path = _resolve_under_dir(root, rel_k)
            if local_path is not None and local_path.is_file():
                try:
                    archive_local_file_to_trash(local_path, rel_k, base_dir=trash_root)
                    _forget_thumb_key(rel_k)
                    archived_or_deleted = True
                except OSError as exc:
                    logger.warning('Failed to archive local media file to _trash (key=%s): %s', rel_k, exc)

    return archived_or_deleted


def delete_chat_media_object(key):
    """Deletes a chat media object strictly within chat_images/ or chat_voice/."""
    return delete_object_by_key(key, allowed_prefixes=CHAT_ALLOWED_STORAGE_PREFIXES)


# ---------------------------------------------------------------------------
# Task media (images & voice notes for Delegated Tasks)
# ---------------------------------------------------------------------------
TASK_ALLOWED_STORAGE_PREFIXES = ('task_images/', 'task_voice/')
TASK_IMAGE_MAX_BYTES = 10 * 1024 * 1024  # 10 MB
TASK_AUDIO_MAX_BYTES = 5 * 1024 * 1024   # 5 MB


def is_valid_task_storage_key(key) -> bool:
    """يتحقق من أن مفتاح وسائط المهام يبدأ بـ task_images/ أو task_voice/ وبلا اجتياز مسارات."""
    raw = str(key or '').strip()
    if not raw or raw.startswith('/') or '\\' in raw or '..' in raw:
        return False
    for prefix in TASK_ALLOWED_STORAGE_PREFIXES:
        if raw.startswith(prefix) and len(raw) > len(prefix):
            return True
    return False


def is_valid_task_media_url(url) -> bool:
    """يتحقق من أن رابط وسائط المهام يقع حصراً ضمن مسار التخزين المحلي أو نطاق R2 المعتمد."""
    raw = str(url or '').strip()
    if not raw or len(raw) > 2048 or '\\' in raw or '..' in raw:
        return False
    if raw.startswith('/api/tasks/local-media/'):
        key_part = raw[len('/api/tasks/local-media/'):].split('?', 1)[0]
        return is_valid_task_storage_key(key_part)
    if raw.startswith('/media/'):
        key_part = raw[len('/media/'):].split('?', 1)[0]
        return is_valid_task_storage_key(key_part)
    base_url = (_setting('R2_PUBLIC_BASE_URL', '') or '').strip().rstrip('/')
    if base_url and raw.startswith(f'{base_url}/'):
        rest = raw[len(base_url) + 1:]
        return bool(rest) and not rest.startswith('/') and '..' not in rest
    return False


def upload_task_media_file(uploaded_file, media_kind='image'):
    """Uploads a delegated task image (<=10MB) or voice note (<=5MB) to Cloudflare R2 (with safe local fallback)."""
    if uploaded_file is None:
        raise ValidationError('لم يتم إرسال أي ملف للرفع.')

    kind = str(media_kind or 'image').strip().lower()
    if kind in ('audio', 'voice'):
        kind = 'voice'
    elif kind == 'image':
        kind = 'image'
    else:
        raise ValidationError('نوع الملف غير مدعوم. المسموح فقط: image أو voice.')

    max_bytes = TASK_IMAGE_MAX_BYTES if kind == 'image' else TASK_AUDIO_MAX_BYTES
    limit_mb = int(max_bytes / (1024 * 1024))

    reported_size = getattr(uploaded_file, 'size', None)
    if reported_size and reported_size > max_bytes:
        raise ValidationError(f'حجم الملف أكبر من الحد المسموح ({limit_mb} ميجابايت).')

    raw = uploaded_file.read()
    if not raw:
        raise ValidationError('الملف المرفوع فارغ.')
    if len(raw) > max_bytes:
        raise ValidationError(f'حجم الملف أكبر من الحد المسموح ({limit_mb} ميجابايت).')

    if kind == 'image':
        data, content_type, extension = process_image(raw)
        folder = 'task_images'
    else:
        filename = getattr(uploaded_file, 'name', '') or ''
        content_type_in = getattr(uploaded_file, 'content_type', '') or ''
        data, content_type, extension = process_chat_audio(raw, filename, content_type_in)
        folder = 'task_voice'

    if r2_is_configured():
        result = upload_bytes(data, content_type, extension, folder=folder)
        result['media_type'] = kind
        result['storage'] = 'r2'
        return result

    # Safe local fallback for tests and local development without R2 credentials.
    key = build_object_key(folder, extension)
    local_path = resolve_local_chat_media_path(key)
    if local_path is not None:
        local_path.parent.mkdir(parents=True, exist_ok=True)
        local_path.write_bytes(data)

    return {
        'url': f'/api/tasks/local-media/{key}',
        'key': key,
        'size': len(data),
        'content_type': content_type,
        'media_type': kind,
        'storage': 'local',
    }


def delete_task_media_object(key):
    """Deletes a task media object strictly within task_images/ or task_voice/."""
    return delete_object_by_key(key, allowed_prefixes=TASK_ALLOWED_STORAGE_PREFIXES)


# ---------------------------------------------------------------------------
# Per-User Custom Notification & Ringtone Audio (private R2 + local fallback)
# ---------------------------------------------------------------------------
USER_SOUND_ALLOWED_STORAGE_PREFIXES = ('user_sounds/',)

USER_SOUND_SLOT_CONFIG = {
    'short': {
        'max_bytes': 2 * 1024 * 1024,   # 2 MB
        'max_mb_label': '2',
        'max_duration_sec': 10.5,       # 10s (+0.5s encoding tolerance)
        'max_duration_label': '10',
    },
    'ring': {
        'max_bytes': 5 * 1024 * 1024,   # 5 MB
        'max_mb_label': '5',
        'max_duration_sec': 60.5,       # 60s (+0.5s encoding tolerance)
        'max_duration_label': '60',
    },
}

USER_SOUND_ALLOWED_FORMATS = {
    'mp3': ('audio/mpeg', 'mp3'),
    'wav': ('audio/wav', 'wav'),
    'ogg': ('audio/ogg', 'ogg'),
    'm4a': ('audio/mp4', 'm4a'),
    'webm': ('audio/webm', 'webm'),
}

USER_SOUND_EXT_TO_CONTENT_TYPE = {
    'mp3': 'audio/mpeg',
    'wav': 'audio/wav',
    'ogg': 'audio/ogg',
    'm4a': 'audio/mp4',
    'webm': 'audio/webm',
}

_SAFE_OWNER_FOLDER_RE = re.compile(r'[^a-zA-Z0-9_-]+')


def is_valid_user_sound_key(key) -> bool:
    """Validates a private per-user sound storage key under user_sounds/ without path traversal."""
    raw = str(key or '').strip()
    if not raw or raw.startswith('/') or '\\' in raw or '..' in raw:
        return False
    return raw.startswith('user_sounds/') and len(raw) > len('user_sounds/')


def _detect_user_sound_magic(raw_bytes: bytes):
    """
    Inspects leading magic bytes for strictly allowed audio formats:
      - MP3: ID3 tag or MPEG Layer-3 frame sync (0xFF 0xFB / 0xF3 / 0xF2 / 0xFA / 0xE3 / 0xE2)
      - WAV: RIFF....WAVE
      - OGG: OggS
      - M4A/MP4: ftyp box at offset 4
      - WebM: EBML header (0x1A 0x45 0xDF 0xA3)
    Returns canonical format key ('mp3' | 'wav' | 'ogg' | 'm4a' | 'webm') or None.
    """
    if not raw_bytes or len(raw_bytes) < 4:
        return None
    # Explicit early rejection for executable / archive / HTML / script headers
    head_lower = raw_bytes[:64].lstrip().lower()
    if (
        raw_bytes.startswith(b'MZ')
        or raw_bytes.startswith(b'\x7fELF')
        or raw_bytes.startswith(b'PK\x03\x04')
        or raw_bytes.startswith(b'%PDF-')
        or head_lower.startswith((b'<script', b'<html', b'<!doctype', b'<svg', b'<?xml', b'<?php', b'#!'))
    ):
        return None

    # WebM / Matroska
    if raw_bytes.startswith(b'\x1a\x45\xdf\xa3'):
        return 'webm'
    # Ogg
    if raw_bytes.startswith(b'OggS'):
        return 'ogg'
    # WAV (RIFF....WAVE)
    if len(raw_bytes) >= 12 and raw_bytes[:4] == b'RIFF' and raw_bytes[8:12] == b'WAVE':
        return 'wav'
    # M4A / MP4 (ISO BMFF ftyp box at offset 4)
    if len(raw_bytes) >= 12 and raw_bytes[4:8] == b'ftyp':
        return 'm4a'
    # MP3 with ID3 tag or valid MPEG sync header
    if raw_bytes.startswith(b'ID3'):
        return 'mp3'
    if raw_bytes[0] == 0xFF and raw_bytes[1] in (0xFB, 0xF3, 0xF2, 0xFA, 0xE3, 0xE2):
        return 'mp3'
    return None


def _inspect_wav_duration_seconds(raw_bytes: bytes):
    """Computes WAV audio duration from RIFF/WAVE header on the backend; returns float or None."""
    import wave

    try:
        with wave.open(io.BytesIO(raw_bytes), 'rb') as wf:
            frames = wf.getnframes()
            rate = wf.getframerate()
            if rate and rate > 0:
                return float(frames) / float(rate)
    except Exception:
        return None
    return None


def validate_user_custom_sound(raw_bytes: bytes, slot: str, filename: str = '', reported_duration=None):
    """
    Strictly validates a per-user custom notification/ringtone audio file.
    Returns ``(raw_bytes, content_type, ext)`` or raises ``ValidationError`` with Arabic feedback.
    """
    slot_key = str(slot or '').strip().lower()
    if slot_key not in USER_SOUND_SLOT_CONFIG:
        raise ValidationError('نوع النغمة غير صالح. المسموح فقط: short أو ring.')

    cfg = USER_SOUND_SLOT_CONFIG[slot_key]
    if not raw_bytes:
        raise ValidationError('الملف الصوتي فارغ.')
    if len(raw_bytes) > cfg['max_bytes']:
        raise ValidationError(
            f"حجم الملف الصوتي يتجاوز الحد الأقصى المسموح ({cfg['max_mb_label']} ميجابايت)."
        )

    ext_part = ''
    if filename and '.' in str(filename):
        ext_part = str(filename).rsplit('.', 1)[-1].strip().lower()
    if ext_part and ext_part not in USER_SOUND_ALLOWED_FORMATS:
        raise ValidationError(
            'امتداد الملف الصوتي غير مدعوم. الصيغ المسموحة فقط: .mp3, .wav, .ogg, .m4a, .webm.'
        )

    detected = _detect_user_sound_magic(raw_bytes)
    if detected is None:
        raise ValidationError(
            'تم رفض الملف أمنياً: محتوى الملف لا يطابق صيغة صوتية سليمة (MP3 / WAV / OGG / M4A / WebM).'
        )

    if ext_part and ext_part != detected:
        raise ValidationError(
            'تم رفض الملف أمنياً: امتداد الملف لا يطابق المحتوى الصوتي الفعلي للملف.'
        )

    # Backend WAV duration verification
    if detected == 'wav':
        wav_dur = _inspect_wav_duration_seconds(raw_bytes)
        if wav_dur is not None and wav_dur > cfg['max_duration_sec']:
            raise ValidationError(
                f"مدة الملف الصوتي ({wav_dur:.1f} ثانية) تتجاوز الحد المسموح ({cfg['max_duration_label']} ثانية)."
            )

    # Validate client-reported duration when supplied
    if reported_duration not in (None, ''):
        try:
            dur_val = float(reported_duration)
        except (TypeError, ValueError):
            raise ValidationError('مدة الملف الصوتي المرسلة غير صالحة.')
        if dur_val < 0 or dur_val > cfg['max_duration_sec']:
            raise ValidationError(
                f"مدة الملف الصوتي تتجاوز الحد الأقصى المسموح ({cfg['max_duration_label']} ثانية)."
            )

    content_type, ext = USER_SOUND_ALLOWED_FORMATS[detected]
    return raw_bytes, content_type, ext


def upload_user_custom_sound_file(uploaded_file, owner_key: str, slot: str, reported_duration=None):
    """
    Validates and uploads a private per-user custom audio file to R2
    under ``user_sounds/<owner_key>/<slot>_<uuid>.<ext>`` (with safe local fallback).
    """
    if uploaded_file is None:
        raise ValidationError('لم يتم إرسال أي ملف صوتي.')

    slot_key = str(slot or '').strip().lower()
    if slot_key not in USER_SOUND_SLOT_CONFIG:
        raise ValidationError('نوع النغمة غير صالح. المسموح فقط: short أو ring.')

    cfg = USER_SOUND_SLOT_CONFIG[slot_key]
    reported_size = getattr(uploaded_file, 'size', None)
    if reported_size and reported_size > cfg['max_bytes']:
        raise ValidationError(
            f"حجم الملف الصوتي يتجاوز الحد الأقصى المسموح ({cfg['max_mb_label']} ميجابايت)."
        )

    raw = uploaded_file.read()
    filename = getattr(uploaded_file, 'name', '') or ''
    data, content_type, ext = validate_user_custom_sound(
        raw,
        slot=slot_key,
        filename=filename,
        reported_duration=reported_duration,
    )

    safe_owner = _SAFE_OWNER_FOLDER_RE.sub('_', str(owner_key or '').strip())[:80] or 'user'
    key = f'user_sounds/{safe_owner}/{slot_key}_{uuid.uuid4().hex}.{ext}'

    if r2_is_configured():
        client = get_client()
        bucket = (_setting('R2_BUCKET_NAME', '') or '').strip()
        if not bucket:
            raise ImproperlyConfigured('R2_BUCKET_NAME غير مضبوط.')
        try:
            client.put_object(
                Bucket=bucket,
                Key=key,
                Body=data,
                ContentType=content_type,
                CacheControl='private, max-age=86400',
            )
        except Exception as exc:
            logger.exception('Failed to upload custom user sound to R2 (key=%s)', key)
            raise ValidationError('تعذر حفظ الملف الصوتي على التخزين السحابي. يرجى المحاولة مرة أخرى.') from exc
        storage_backend = 'r2'
    else:
        local_path = resolve_local_chat_media_path(key)
        if local_path is None:
            raise ValidationError('تعذر تحديد مسار التخزين المحلي للملف الصوتي.')
        local_path.parent.mkdir(parents=True, exist_ok=True)
        local_path.write_bytes(data)
        storage_backend = 'local'

    clean_name = os.path.basename(str(filename or f'custom_{slot_key}.{ext}').replace('\\', '/')).strip()[:120]
    if not clean_name:
        clean_name = f'custom_{slot_key}.{ext}'

    return {
        'key': key,
        'filename': clean_name,
        'size': len(data),
        'content_type': content_type,
        'storage': storage_backend,
    }


def read_user_custom_sound_bytes(key: str):
    """
    Fetches private per-user custom sound bytes from R2 (or local fallback).
    Returns ``(raw_bytes, content_type)`` or raises ``FileNotFoundError``.
    """
    clean_key = str(key or '').strip().lstrip('/')
    if not is_valid_user_sound_key(clean_key):
        raise FileNotFoundError('Invalid user sound key')

    ext = clean_key.rsplit('.', 1)[-1].lower() if '.' in clean_key else ''
    fallback_ct = USER_SOUND_EXT_TO_CONTENT_TYPE.get(ext, 'application/octet-stream')

    if r2_is_configured():
        bucket = (_setting('R2_BUCKET_NAME', '') or '').strip()
        if bucket:
            try:
                client = get_client()
                resp = client.get_object(Bucket=bucket, Key=clean_key)
                body = resp['Body'].read()
                ct = resp.get('ContentType') or fallback_ct
                return body, ct
            except Exception as exc:
                # Try local fallback before failing
                local_path = resolve_local_chat_media_path(clean_key, for_read=True)
                if local_path is not None and local_path.is_file():
                    return local_path.read_bytes(), fallback_ct
                raise FileNotFoundError(clean_key) from exc

    local_path = resolve_local_chat_media_path(clean_key, for_read=True)
    if local_path is not None and local_path.is_file():
        return local_path.read_bytes(), fallback_ct
    raise FileNotFoundError(clean_key)


def delete_user_sound_object(key):
    """Deletes a private per-user custom sound strictly within user_sounds/."""
    return delete_object_by_key(key, allowed_prefixes=USER_SOUND_ALLOWED_STORAGE_PREFIXES)


# ---------------------------------------------------------------------------
# White-Label Factory Branding Logo (R2 key storage + safe local test fallback)
# ---------------------------------------------------------------------------
BRANDING_LOGO_ALLOWED_PREFIXES = ('settings/', 'thumbs/settings/')
BRANDING_LOGO_MAX_BYTES = 5 * 1024 * 1024  # 5 MB


def resolve_branding_logo_url(raw_value, legacy_logo='') -> str:
    """Resolves a stored storage key or public URL into a browser-safe logo URL.

    In ``local`` mode returns ``/media/<key>``. In ``s3`` mode returns ``<R2_PUBLIC_BASE_URL>/<key>``.
    Never returns raw Base64 data or emojis. Returns empty string when unset.
    """
    from urllib.parse import quote

    def _resolve_single(val: str) -> str:
        clean = str(val or '').strip()
        if not clean or is_embedded_image(clean):
            return ''
        lower = clean.lower()
        if lower.startswith(('http://', 'https://')):
            return clean_public_image_url(clean)
        if clean.startswith('/') and not clean.startswith('//') and '..' not in clean and '\\' not in clean:
            return clean
        if is_valid_public_image_key(clean):
            if is_local_storage():
                return public_url_for_key(clean)
            base = (_setting('R2_PUBLIC_BASE_URL', '') or '').strip().rstrip('/')
            if base:
                return f'{base}/{clean.lstrip("/")}'
            return f'/api/media/image/?key={quote(clean)}'
        return ''

    return _resolve_single(raw_value) or _resolve_single(legacy_logo)


def upload_branding_logo_file(uploaded_file):
    """Validates and uploads a factory branding logo under ``settings/`` in active storage (local or S3/R2).

    Returns ``{key, url, thumb_url, size, content_type, storage}``.
    """
    if uploaded_file is None:
        raise ValidationError('لم يتم إرسال ملف الشعار.')
    reported_size = getattr(uploaded_file, 'size', None)
    if reported_size and reported_size > BRANDING_LOGO_MAX_BYTES:
        raise ValidationError('حجم شعار المصنع أكبر من الحد المسموح (5 ميجابايت).')

    raw = uploaded_file.read()
    if not raw:
        raise ValidationError('ملف الشعار فارغ.')
    if len(raw) > BRANDING_LOGO_MAX_BYTES:
        raise ValidationError('حجم شعار المصنع أكبر من الحد المسموح (5 ميجابايت).')

    orig_bytes, content_type, extension = validate_original_image(raw)

    if is_s3_storage() and r2_is_configured():
        result = upload_dual_asset_bytes(orig_bytes, content_type, extension, folder='settings')
        result['storage'] = 'r2'
        return result

    if is_local_storage():
        result = upload_dual_asset_bytes(orig_bytes, content_type, extension, folder='settings')
        result['storage'] = 'local'
        return result

    # Explicit STORAGE_BACKEND=s3 without R2 credentials: fail closed
    raise ImproperlyConfigured(
        'تخزين الصور السحابي (Cloudflare R2) غير مهيأ. '
        'يرجى ضبط بيانات R2 أو تعيين STORAGE_BACKEND=local.'
    )


def delete_branding_logo_object(key) -> bool:
    """Deletes (in S3) or archives to ``_trash/`` (on local disk) a branding logo and its sibling thumbnail."""
    clean = str(key or '').strip()
    if not clean:
        return False
    # If a full R2 URL or /media/... URL was passed, extract its storage key first.
    if clean.lower().startswith(('http://', 'https://')) or clean.startswith('/media/'):
        clean = extract_r2_key_from_url(clean)
    clean = clean.lstrip('/')
    if not clean or not clean.startswith('settings/'):
        return False
    deleted_orig = delete_object_by_key(clean, allowed_prefixes=BRANDING_LOGO_ALLOWED_PREFIXES)
    deleted_thumb = delete_object_by_key(
        thumb_key_for_key(clean),
        allowed_prefixes=BRANDING_LOGO_ALLOWED_PREFIXES,
    )
    return bool(deleted_orig or deleted_thumb)


def _guess_public_image_content_type(rel_key: str) -> str:
    ext = rel_key.rsplit('.', 1)[-1].lower() if '.' in rel_key else ''
    ct_map = {
        'png': 'image/png',
        'jpg': 'image/jpeg',
        'jpeg': 'image/jpeg',
        'webp': 'image/webp',
        'gif': 'image/gif',
    }
    return ct_map.get(ext, 'application/octet-stream')


def read_local_public_image_bytes(key: str, variant: str = 'original'):
    """Reads a public image (or generates + caches its 420px WebP thumbnail on demand) from ``MEDIA_ROOT``.

    Supports all ``PUBLIC_IMAGE_FOLDERS`` and strictly forbids private folders and traversal.
    """
    clean = str(key or '').strip().lstrip('/')
    if not is_valid_public_image_key(clean):
        raise FileNotFoundError(clean)

    want_thumb = str(variant or 'original').strip().lower() == 'thumb'

    def _find_file(rel_k: str):
        p = resolve_local_media_path(rel_k)
        if p is not None and p.is_file():
            return p
        alt = _resolve_under_dir(get_local_chat_media_dir(), rel_k)
        if alt is not None and alt.is_file():
            return alt
        return None

    if not want_thumb:
        local_path = _find_file(clean)
        if local_path is None:
            raise FileNotFoundError(clean)
        return local_path.read_bytes(), _guess_public_image_content_type(clean)

    t_key = thumb_key_for_key(clean)
    thumb_path = _find_file(t_key)
    if thumb_path is not None:
        _remember_thumb_key(t_key)
        return thumb_path.read_bytes(), _guess_public_image_content_type(t_key)

    orig_path = _find_file(clean)
    if orig_path is None:
        raise FileNotFoundError(clean)

    orig_bytes = orig_path.read_bytes()
    thumb_bytes, thumb_ct, _thumb_ext = generate_thumbnail(orig_bytes)
    target_thumb_path = resolve_local_media_path(t_key)
    if target_thumb_path is not None:
        try:
            target_thumb_path.parent.mkdir(parents=True, exist_ok=True)
            target_thumb_path.write_bytes(thumb_bytes)
            _remember_thumb_key(t_key)
        except OSError as exc:
            logger.warning('Failed writing on-demand local thumbnail %s: %s', t_key, exc)

    return thumb_bytes, thumb_ct
