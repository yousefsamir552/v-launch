"""
Django settings for core project.
"""

from pathlib import Path
import importlib.util
import os
import dj_database_url
from django.core.exceptions import ImproperlyConfigured
from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = BASE_DIR.parent

# قراءة المتغيرات البيئية من backend/.env ثم جذر المستودع دون الكتابة فوق المتغيرات المضبوطة مسبقاً
load_dotenv(BASE_DIR / '.env', override=False)
if (REPO_ROOT / '.env').is_file():
    load_dotenv(REPO_ROOT / '.env', override=False)

# ---------------------------------------------------------------------------
# Security-critical settings — provided via environment variables in production.
# ---------------------------------------------------------------------------
DATABASE_URL = os.environ.get('DATABASE_URL', '').strip()
POSTGRES_DB = os.environ.get('POSTGRES_DB', '').strip()
POSTGRES_USER = os.environ.get('POSTGRES_USER', '').strip()
POSTGRES_PASSWORD = os.environ.get('POSTGRES_PASSWORD', '')
POSTGRES_HOST = os.environ.get('POSTGRES_HOST', '').strip() or 'db'
POSTGRES_PORT = os.environ.get('POSTGRES_PORT', '').strip() or '5432'
_HAS_POSTGRES_ENV = bool(POSTGRES_DB and POSTGRES_USER and POSTGRES_PASSWORD)

IS_PRODUCTION = (
    bool(DATABASE_URL)
    or _HAS_POSTGRES_ENV
    or bool(os.environ.get('RENDER'))
    or bool(os.environ.get('VERCEL'))
    or os.environ.get('ENVIRONMENT', '').strip().lower() in ('production', 'prod')
)

_debug_env = os.environ.get('DEBUG')
if _debug_env is None:
    # Local sqlite development defaults to DEBUG=True; a remote DB (Render/Neon)
    # defaults to DEBUG=False so a forgotten env var can never leak debug pages.
    DEBUG = not IS_PRODUCTION
else:
    DEBUG = _debug_env.strip().lower() in ('1', 'true', 'yes', 'on')

SECRET_KEY = os.environ.get('SECRET_KEY', '').strip()
if not SECRET_KEY:
    if DEBUG:
        SECRET_KEY = 'django-insecure-dev-only-key-do-not-use-in-production'
    else:
        raise ImproperlyConfigured(
            'SECRET_KEY environment variable is required when DEBUG is off.'
        )

# Never use '*' as a fallback: list the real hosts via ALLOWED_HOSTS.
_default_hosts = 'localhost,127.0.0.1,[::1],.onrender.com'
ALLOWED_HOSTS = [
    h.strip()
    for h in os.environ.get('ALLOWED_HOSTS', _default_hosts).split(',')
    if h.strip()
]

# Application definition
INSTALLED_APPS = [
    'django.contrib.admin',
    'django.contrib.auth',
    'django.contrib.contenttypes',
    'django.contrib.sessions',
    'django.contrib.messages',
    'django.contrib.staticfiles',

    # 1. مكتبة الـ CORS المضافة
    'corsheaders',

    # تطبيقات الـ REST والـ API
    'rest_framework',
    'api.apps.ApiConfig',
]

# 2. CorsMiddleware يجب أن يكون في أعلى قائمة الـ MIDDLEWARE
MIDDLEWARE = [
    'corsheaders.middleware.CorsMiddleware',
    'django.middleware.gzip.GZipMiddleware',
    'django.middleware.security.SecurityMiddleware',
    *(
        ['whitenoise.middleware.WhiteNoiseMiddleware']
        if importlib.util.find_spec('whitenoise') is not None
        else []
    ),
    'django.contrib.sessions.middleware.SessionMiddleware',
    'django.middleware.common.CommonMiddleware',
    'django.middleware.csrf.CsrfViewMiddleware',
    'django.contrib.auth.middleware.AuthenticationMiddleware',
    'django.contrib.messages.middleware.MessageMiddleware',
    'django.middleware.clickjacking.XFrameOptionsMiddleware',
    'api.cache_version.CacheVersionMutationMiddleware',
]

ROOT_URLCONF = 'core.urls'

TEMPLATES = [
    {
        'BACKEND': 'django.template.backends.django.DjangoTemplates',
        'DIRS': [],
        'APP_DIRS': True,
        'OPTIONS': {
            'context_processors': [
                'django.template.context_processors.debug',
                'django.template.context_processors.request',
                'django.contrib.auth.context_processors.auth',
                'django.contrib.messages.context_processors.messages',
            ],
        },
    },
]

WSGI_APPLICATION = 'core.wsgi.application'

# Database Setup
def build_default_database_config(env=None, base_dir=BASE_DIR):
    """Build DATABASES['default'] cleanly without URL-parsing special chars in POSTGRES_PASSWORD."""
    source = os.environ if env is None else env
    db_url = str(source.get('DATABASE_URL') or '').strip()
    conn_max_age = int((str(source.get('DB_CONN_MAX_AGE') or '').strip()) or '600')

    if db_url:
        return dj_database_url.parse(
            db_url,
            conn_max_age=conn_max_age,
            conn_health_checks=True,
        )

    pg_db = str(source.get('POSTGRES_DB') or '').strip()
    pg_user = str(source.get('POSTGRES_USER') or '').strip()
    pg_password = source.get('POSTGRES_PASSWORD')
    if pg_password is None:
        pg_password = ''
    if pg_db and pg_user and pg_password:
        pg_host = str(source.get('POSTGRES_HOST') or '').strip() or 'db'
        pg_port = str(source.get('POSTGRES_PORT') or '').strip() or '5432'
        return {
            'ENGINE': 'django.db.backends.postgresql',
            'NAME': pg_db,
            'USER': pg_user,
            'PASSWORD': pg_password,
            'HOST': pg_host,
            'PORT': pg_port,
            'CONN_MAX_AGE': conn_max_age,
            'CONN_HEALTH_CHECKS': True,
        }

    return dj_database_url.parse(
        f"sqlite:///{Path(base_dir) / 'db.sqlite3'}",
        conn_max_age=conn_max_age,
        conn_health_checks=True,
    )


DATABASES = {
    'default': build_default_database_config(),
}

REST_FRAMEWORK = {
    'DEFAULT_AUTHENTICATION_CLASSES': [],
    # Fail closed: every endpoint requires a valid session token unless it
    # explicitly opts out (e.g. AuthViewSet.login).
    'DEFAULT_PERMISSION_CLASSES': [
        'api.permissions.IsAuthenticatedProfile',
    ],
    # عدد البروكسيات الموثوقة أمام Django (Render = 1) لمنع تزوير X-Forwarded-For.
    'NUM_PROXIES': int(os.environ.get('DRF_NUM_PROXIES', '1')),
    'DEFAULT_THROTTLE_RATES': {
        'login': os.environ.get('THROTTLE_LOGIN_RATE', '5/min'),
        'sync': os.environ.get('THROTTLE_SYNC_RATE', '120/min'),
        'user': os.environ.get('THROTTLE_USER_RATE', '240/min'),
        'profile_update': os.environ.get('THROTTLE_PROFILE_UPDATE_RATE', '30/min'),
        'chat_ring': os.environ.get('THROTTLE_CHAT_RING_RATE', '20/min'),
        'chat_upload': os.environ.get('THROTTLE_CHAT_UPLOAD_RATE', '30/min'),
        'client_action': os.environ.get('THROTTLE_CLIENT_ACTION_RATE', '60/min'),
    },
}

# Password strength validators are intentionally disabled: managers may create or
# update employee accounts with any password they type (even short, simple, or
# repeated across accounts) without the backend rejecting the save.
AUTH_PASSWORD_VALIDATORS = []

LANGUAGE_CODE = 'ar'
# توقيت المصنع الفعلي (مصر) حتى تتطابق تواريخ الحركات (date.today())
# وتوقيتات سجل التدقيق (timezone.localtime()) مع التوقيت المحلي.
TIME_ZONE = 'Africa/Cairo'
USE_I18N = True
USE_TZ = True

STATIC_URL = '/static/'
STATIC_ROOT = Path(os.environ.get('STATIC_ROOT', str(BASE_DIR / 'staticfiles'))).resolve()
DEFAULT_AUTO_FIELD = 'django.db.models.BigAutoField'

# 3. إعدادات السماح للفرونت إند بالتواصل مع الباك إند
# CORS مقيّد بقائمة Origins صريحة (لا يوجد Allow-All مع Credentials).
_debug_cors = (
    'http://localhost:3000,http://127.0.0.1:3000,'
    'http://localhost:5173,http://127.0.0.1:5173'
)


def build_origin_settings(env=None, *, debug=False):
    """Parse CORS_ALLOWED_ORIGINS and build CSRF_TRUSTED_ORIGINS including ports and HTTPS domains."""
    source = os.environ if env is None else env
    raw_cors = source.get('CORS_ALLOWED_ORIGINS')
    if raw_cors is None:
        raw_cors = _debug_cors if debug else ''
    cors_origins = []
    for item in str(raw_cors).split(','):
        cleaned = item.strip().rstrip('/')
        if cleaned and cleaned not in cors_origins:
            cors_origins.append(cleaned)

    csrf_origins = list(cors_origins)
    raw_csrf = str(source.get('CSRF_TRUSTED_ORIGINS') or '')
    for item in raw_csrf.split(','):
        cleaned = item.strip().rstrip('/')
        if cleaned and cleaned not in csrf_origins:
            csrf_origins.append(cleaned)
    return cors_origins, csrf_origins


CORS_ALLOWED_ORIGINS, CSRF_TRUSTED_ORIGINS = build_origin_settings(debug=DEBUG)
CORS_ALLOW_ALL_ORIGINS = False
CORS_ALLOW_CREDENTIALS = True
CORS_ALLOW_HEADERS = [
    'accept',
    'accept-encoding',
    'authorization',
    'content-type',
    'dnt',
    'origin',
    'user-agent',
    'x-csrftoken',
    'x-requested-with',
    'x-user-username',
    'x-current-user',
    'x-auth-token',
    'x-cron-secret',
    # ترويسات سياق تدقيق الموديلات المنتهية (تُرسل من الواجهة).
    'x-audit-context',
    'x-audit-section',
    # ترويسة التحقق الشرطي (ETag / 304 Not Modified) لتقليل استهلاك الباندويث.
    'if-none-match',
]
CORS_EXPOSE_HEADERS = ['ETag', 'Content-Disposition', 'X-Backup-Format']

# ---------------------------------------------------------------------------
# Upload limits (protects memory against oversized / malformed uploads).
# ---------------------------------------------------------------------------
DATA_UPLOAD_MAX_MEMORY_SIZE = int(
    os.environ.get('DATA_UPLOAD_MAX_MEMORY_SIZE', str(10 * 1024 * 1024))
)
FILE_UPLOAD_MAX_MEMORY_SIZE = int(
    os.environ.get('FILE_UPLOAD_MAX_MEMORY_SIZE', str(10 * 1024 * 1024))
)

# ---------------------------------------------------------------------------
# Production transport / browser security headers.
# Render terminates TLS at its edge, so SECURE_SSL_REDIRECT is opt-in via env.
# ---------------------------------------------------------------------------
SECURE_PROXY_SSL_HEADER = ('HTTP_X_FORWARDED_PROTO', 'https')
SECURE_SSL_REDIRECT = os.environ.get(
    'SECURE_SSL_REDIRECT', 'False'
).strip().lower() in ('1', 'true', 'yes', 'on')
_cookie_secure_env = os.environ.get('COOKIE_SECURE')
if _cookie_secure_env is None or not _cookie_secure_env.strip():
    COOKIE_SECURE = not DEBUG
else:
    COOKIE_SECURE = _cookie_secure_env.strip().lower() in ('1', 'true', 'yes', 'on')
SESSION_COOKIE_SECURE = COOKIE_SECURE
CSRF_COOKIE_SECURE = COOKIE_SECURE
SECURE_HSTS_SECONDS = (
    0
    if DEBUG
    else int((os.environ.get('SECURE_HSTS_SECONDS') or '').strip() or '31536000')
)
SECURE_HSTS_INCLUDE_SUBDOMAINS = os.environ.get(
    'SECURE_HSTS_INCLUDE_SUBDOMAINS', 'False'
).strip().lower() in ('1', 'true', 'yes', 'on')
SECURE_HSTS_PRELOAD = os.environ.get(
    'SECURE_HSTS_PRELOAD', 'False'
).strip().lower() in ('1', 'true', 'yes', 'on')
SECURE_CONTENT_TYPE_NOSNIFF = True
SECURE_BROWSER_XSS_FILTER = True
X_FRAME_OPTIONS = 'DENY'

# ---------------------------------------------------------------------------
# Cloudflare R2 object storage.
# Images are uploaded to R2 and only their short public URLs are stored in the
# database (see api/storage_r2.py). This is what stops the /state/ sync from
# re-downloading megabytes of Base64 image data and exhausting Neon bandwidth.
# ---------------------------------------------------------------------------
R2_ACCOUNT_ID = os.environ.get('R2_ACCOUNT_ID', '').strip()
R2_ACCESS_KEY_ID = os.environ.get('R2_ACCESS_KEY_ID', '').strip()
R2_SECRET_ACCESS_KEY = os.environ.get('R2_SECRET_ACCESS_KEY', '').strip()
R2_BUCKET_NAME = os.environ.get('R2_BUCKET_NAME', '').strip()
R2_PUBLIC_BASE_URL = os.environ.get('R2_PUBLIC_BASE_URL', '').strip().rstrip('/')
R2_REGION = os.environ.get('R2_REGION', 'auto').strip() or 'auto'
R2_ENDPOINT_URL = os.environ.get('R2_ENDPOINT_URL', '').strip() or (
    'https://{}.r2.cloudflarestorage.com'.format(R2_ACCOUNT_ID) if R2_ACCOUNT_ID else ''
)

R2_IMAGE_MAX_UPLOAD_BYTES = int(
    os.environ.get('R2_IMAGE_MAX_UPLOAD_BYTES', str(20 * 1024 * 1024))
)
# Up to this size an image is uploaded untouched (passthrough, no pixel decode);
# larger images are re-encoded with Pillow until they fit (~1.5-3MB).
R2_IMAGE_TARGET_BYTES = int(
    os.environ.get('R2_IMAGE_TARGET_BYTES', str(3 * 1024 * 1024))
)
R2_IMAGE_MAX_DIMENSION = int(os.environ.get('R2_IMAGE_MAX_DIMENSION', '4096'))

# ---------------------------------------------------------------------------
# Dual Storage Engine (auto | local | s3) & Persistent Media / Backup Roots
# ---------------------------------------------------------------------------
# - 'local': store all media persistently on local disk under MEDIA_ROOT
# - 's3':    store all media on Cloudflare R2 / S3-compatible object storage
# - 'auto':  use 's3' when R2_BUCKET_NAME + R2_ACCESS_KEY_ID + R2_SECRET_ACCESS_KEY
#            are all non-empty; otherwise fall back cleanly to 'local'.
STORAGE_BACKEND = (os.environ.get('STORAGE_BACKEND', 'auto') or 'auto').strip().lower()
if STORAGE_BACKEND not in ('auto', 'local', 's3'):
    STORAGE_BACKEND = 'auto'

if STORAGE_BACKEND == 'local':
    ACTIVE_STORAGE_BACKEND = 'local'
elif STORAGE_BACKEND == 's3':
    ACTIVE_STORAGE_BACKEND = 's3'
else:
    ACTIVE_STORAGE_BACKEND = (
        's3'
        if (R2_BUCKET_NAME and R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY)
        else 'local'
    )

MEDIA_URL = '/media/'
_DEFAULT_MEDIA_ROOT = Path(os.environ.get('MEDIA_ROOT', str(BASE_DIR / 'media'))).resolve()
MEDIA_ROOT = _DEFAULT_MEDIA_ROOT
CHAT_LOCAL_MEDIA_DIR = Path(
    os.environ.get('CHAT_LOCAL_MEDIA_DIR', str(MEDIA_ROOT))
).resolve()
BACKUP_ROOT = Path(os.environ.get('BACKUP_ROOT', str(BASE_DIR / 'backups'))).resolve()
SERVE_MEDIA_VIA_DJANGO = os.environ.get(
    'SERVE_MEDIA_VIA_DJANGO', 'False'
).strip().lower() in ('1', 'true', 'yes', 'on')

# ---------------------------------------------------------------------------
# Web Push (VAPID) Configuration — env override with zero-config DB fallback.
# ---------------------------------------------------------------------------
VAPID_PUBLIC_KEY = os.environ.get('VAPID_PUBLIC_KEY', '').strip()
VAPID_PRIVATE_KEY = os.environ.get('VAPID_PRIVATE_KEY', '').strip()
VAPID_CLAIMS_EMAIL = (
    os.environ.get('VAPID_CLAIMS_EMAIL', 'mailto:admin@joneer.app').strip()
    or 'mailto:admin@joneer.app'
)

# ---------------------------------------------------------------------------
# Protected Cron Dispatcher Secret (Render Keep-Alive & Closed-Site Reminders)
# ---------------------------------------------------------------------------
CRON_SECRET = os.environ.get('CRON_SECRET', '').strip()

# ---------------------------------------------------------------------------
# Google Gemini AI Integration (env-only API key; never stored in DB or exposed)
# ---------------------------------------------------------------------------
GEMINI_API_KEY = os.environ.get('GEMINI_API_KEY', '').strip()
GEMINI_DEFAULT_MODEL = (
    os.environ.get('GEMINI_DEFAULT_MODEL', 'gemini-2.5-flash-lite').strip()
    or 'gemini-2.5-flash-lite'
)
GEMINI_TIMEOUT_SECONDS = int(
    (os.environ.get('GEMINI_TIMEOUT_SECONDS') or '25').strip() or '25'
)
