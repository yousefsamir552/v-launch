"""Rate-limiting helpers for sensitive endpoints (login / full-state sync).

The project authenticates with a custom token (not DRF authentication), so the
default ``UserRateThrottle`` cannot key on ``request.user``. These throttles key
on the resolved ``UserProfile`` (falling back to the raw token / client IP).
"""
from rest_framework.throttling import SimpleRateThrottle


def _request_token(request):
    auth_header = request.headers.get('Authorization', '')
    if auth_header.startswith('Bearer '):
        return auth_header[7:].strip()
    return request.headers.get('X-Auth-Token', '').strip()

class LoginRateThrottle(SimpleRateThrottle):
    """Limits login attempts per client IP to slow down brute-force attacks."""
    scope = 'login'

    def get_cache_key(self, request, view):
        from .audit_utils import get_client_ip
        ident = get_client_ip(request) or self.get_ident(request)
        return self.cache_format % {
            'scope': self.scope,
            'ident': ident,
        }


class ProfileRateThrottle(SimpleRateThrottle):
    """Limits a scope per authenticated profile (falls back to token / IP)."""
    scope = 'user'

    def get_cache_key(self, request, view):
        from .audit_utils import get_client_ip
        profile = getattr(request, 'user_profile', None)
        ident = (
            getattr(profile, 'pk', None)
            or _request_token(request)
            or get_client_ip(request)
            or self.get_ident(request)
        )
        return self.cache_format % {'scope': self.scope, 'ident': ident}


class SyncRateThrottle(ProfileRateThrottle):
    """Limits the heavyweight ``/state/`` full-database sync per user."""
    scope = 'sync'


class ProfileUpdateRateThrottle(ProfileRateThrottle):
    """Limits profile & password updates to prevent current_password brute-force."""
    scope = 'profile_update'


class ChatRingRateThrottle(ProfileRateThrottle):
    """Limits urgent chat rings per user to prevent ring spamming."""
    scope = 'chat_ring'


class ChatUploadRateThrottle(ProfileRateThrottle):
    """Limits chat media uploads per user."""
    scope = 'chat_upload'


class ClientActionRateThrottle(ProfileRateThrottle):
    """Limits client-side print/export audit log entries per user."""
    scope = 'client_action'
