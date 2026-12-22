"""Lightweight per-process versioned cache invalidation + ETag / 304 helpers.

Goals:
- Return ``304 Not Modified`` (0 bytes!) for unchanged ``/api/state/``,
  ``/api/notifications/``, and ``/api/tasks/summary/`` reads.
- Immediately invalidate versions on ANY write/mutation (via Django signals AND
  ``CacheVersionMutationMiddleware``) so there are zero stale-write bugs.
- Combine exact write invalidation with a short safety TTL bucket (default 20s)
  so even multi-worker / multi-process deployments stay fresh automatically.
"""

import hashlib
import threading
import time

from django.http import HttpResponseNotModified
from django.utils.cache import patch_vary_headers

_LOCK = threading.Lock()
_VERSIONS = {
    'global': 1,
    'state': 1,
    'notifications': 1,
    'tasks': 1,
    'chat': 1,
    'branding': 1,
    'custom_icons': 1,
}

DEFAULT_SAFETY_TTL_SECONDS = 20

# Endpoints whose POST/PATCH writes are read-only presence pings, auth handshakes,
# or client-side audit pings and should NOT invalidate /api/state/ or other domains.
_NO_BUST_PATH_SUFFIXES = (
    '/auth/heartbeat/',
    '/auth/login/',
    '/auth/logout/',
    '/chat/typing/',
    '/audit-logs/client-action/',
)

_NO_BUST_PATH_PREFIXES = (
    '/api/push/',
    '/api/reports/velocity-monitors/',
    '/api/upload-image/',
    '/api/tasks/upload-media/',
    '/api/settings/backups/',
    '/api/settings/database-backup/',
)


def bump_cache_version(*domains: str) -> int:
    """Atomically increments version stamps for the given domains + global."""
    targets = set(domains) if domains else {'state', 'notifications', 'tasks'}
    targets.add('global')
    with _LOCK:
        for domain in targets:
            _VERSIONS[domain] = _VERSIONS.get(domain, 1) + 1
        return _VERSIONS['global']


def get_cache_version(domain: str = 'state', ttl_seconds: int = DEFAULT_SAFETY_TTL_SECONDS) -> str:
    """Returns a scoped version token combining this domain's counter and a short TTL bucket."""
    with _LOCK:
        ver = _VERSIONS.get(domain, 1)
    if ttl_seconds and ttl_seconds > 0:
        bucket = int(time.time() // ttl_seconds)
        return f'{ver}:{bucket}'
    return f'{ver}'


def reset_cache_versions() -> None:
    """Resets counters (useful in deterministic tests)."""
    with _LOCK:
        for key in list(_VERSIONS.keys()):
            _VERSIONS[key] = 1


def build_etag(*parts) -> str:
    """Builds a strong quoted ETag from an arbitrary sequence of version/identity parts."""
    raw = '|'.join(str(p if p is not None else '') for p in parts)
    digest = hashlib.md5(raw.encode('utf-8')).hexdigest()
    return f'"{digest}"'


_ETAG_COMPRESSION_SUFFIXES = (';gzip', '-gzip', ';br', '-br')


def _normalize_etag_token(token: str) -> str:
    """Normalizes an ETag / If-None-Match token for reliable RFC 7232 comparison.

    Django's ``GZipMiddleware`` and reverse proxies/CDNs mutate outgoing strong
    ETags by appending encoding suffixes such as ``;gzip``, ``-gzip``, ``;br``,
    or ``-br`` and/or weakening them with ``W/``. Normalizing both sides ensures
    conditional GET requests return ``304 Not Modified`` (0 bytes).
    """
    text = str(token or '').strip()
    if not text:
        return ''
    if text == '*':
        return '*'
    if text.startswith(('W/', 'w/')):
        text = text[2:].strip()
    if len(text) >= 2 and text[0] == '"' and text[-1] == '"':
        text = text[1:-1].strip()
    elif text.startswith('"') or text.endswith('"'):
        text = text.strip('"').strip()
    # Strip compression suffixes added by GZipMiddleware / proxies / CDNs.
    changed = True
    while changed and text:
        changed = False
        lower = text.lower()
        for suffix in _ETAG_COMPRESSION_SUFFIXES:
            if lower.endswith(suffix):
                text = text[:-len(suffix)].strip()
                if text.startswith('"') or text.endswith('"'):
                    text = text.strip('"').strip()
                changed = True
                break
    return text


def _normalize_etag(tag: str) -> str:
    return _normalize_etag_token(tag)


def etag_matches(request, current_etag: str) -> bool:
    """True when the request's If-None-Match header matches ``current_etag``."""
    if request is None or not current_etag:
        return False
    inm = request.META.get('HTTP_IF_NONE_MATCH') or ''
    if not inm:
        try:
            inm = request.headers.get('If-None-Match') or ''
        except Exception:
            inm = ''
    if not inm:
        return False
    target = _normalize_etag_token(current_etag)
    if not target:
        return False
    for part in str(inm).split(','):
        candidate = _normalize_etag_token(part)
        if candidate == '*' or (candidate and candidate == target):
            return True
    return False


def _apply_vary_headers(response, cache_control: str) -> None:
    cc_lower = str(cache_control or '').lower()
    if 'private' in cc_lower:
        patch_vary_headers(response, ('Accept-Encoding', 'Authorization'))
    else:
        patch_vary_headers(response, ('Accept-Encoding',))


def not_modified_response(etag: str, cache_control: str = 'private, no-cache') -> HttpResponseNotModified:
    """Builds a 304 Not Modified response carrying the ETag, Cache-Control, and Vary headers."""
    resp = HttpResponseNotModified()
    resp['ETag'] = etag
    if cache_control:
        resp['Cache-Control'] = cache_control
    _apply_vary_headers(resp, cache_control)
    return resp


def attach_etag(response, etag: str, cache_control: str = 'private, no-cache'):
    """Attaches ETag, Cache-Control, and Vary headers to a normal response."""
    response['ETag'] = etag
    if cache_control:
        response['Cache-Control'] = cache_control
    _apply_vary_headers(response, cache_control)
    return response


class CacheVersionMutationMiddleware:
    """Immediately bumps version stamps after any successful mutating API request.

    Covers bulk ``.update()`` / ``bulk_create()`` endpoints that bypass Django
    model signals, ensuring zero stale-write bugs across all views.
    """

    MUTATING_METHODS = frozenset({'POST', 'PUT', 'PATCH', 'DELETE'})

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        response = self.get_response(request)
        try:
            method = getattr(request, 'method', 'GET').upper()
            if method in self.MUTATING_METHODS:
                status_code = int(getattr(response, 'status_code', 500) or 500)
                if status_code < 400:
                    path = getattr(request, 'path', '') or ''
                    if path.startswith('/api/') and not any(
                        path.endswith(suffix) for suffix in _NO_BUST_PATH_SUFFIXES
                    ) and not any(
                        path.startswith(prefix) for prefix in _NO_BUST_PATH_PREFIXES
                    ):
                        # Avoid busting caches on empty personal-reminder checks.
                        if path.endswith('/tasks/personal/check-reminders/'):
                            data = getattr(response, 'data', None)
                            if isinstance(data, dict) and int(data.get('reminders_sent', 0) or 0) == 0:
                                return response
                            bump_cache_version('tasks', 'notifications')
                            return response

                        # Scope domain invalidation so non-state writes never thrash /api/state/.
                        if path.startswith('/api/chat/'):
                            bump_cache_version('chat')
                        elif path.startswith('/api/notifications/'):
                            bump_cache_version('notifications')
                        elif (
                            path.startswith('/api/finishing-records/')
                            or path.startswith('/api/assembly-records/')
                        ) and (
                            path.endswith('/daily-logs/') or path.endswith('/toggle-reminder/')
                        ):
                            bump_cache_version('notifications')
                        elif path.startswith('/api/material-anomalies/') and (
                            path.endswith('/ignore/') or path.endswith('/bulk-approve/')
                        ):
                            # Approving anomalies does not mutate warehouse stock balances -> never bust /api/state/.
                            bump_cache_version('notifications')
                        elif path.startswith('/api/tasks/'):
                            # Blocking DelegatedTask mutations bump 'state' explicitly via views/signals only.
                            bump_cache_version('tasks', 'notifications')
                        elif (
                            path.startswith('/api/hr-')
                            or path.startswith('/api/accounting/')
                            or path.startswith('/api/finished-goods/')
                        ):
                            bump_cache_version('tasks', 'notifications')
                        elif path.startswith('/api/branding/'):
                            bump_cache_version('branding', 'state')
                        elif path.startswith('/api/settings/custom-icons/'):
                            bump_cache_version('custom_icons')
                        else:
                            bump_cache_version('state', 'notifications', 'tasks')
        except Exception:
            pass
        return response
