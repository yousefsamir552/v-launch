import base64
from concurrent.futures import ThreadPoolExecutor
import json
import logging
import secrets
import sys
import threading

from django.conf import settings
from django.db import IntegrityError, close_old_connections, connection
from django.utils import timezone

from .models_push import (
    UserNotificationPreference,
    WebPushConfig,
    WebPushSubscription,
    push_owner_key,
)

logger = logging.getLogger(__name__)

try:
    from pywebpush import WebPushException, webpush  # type: ignore
except ImportError:  # pragma: no cover - optional in minimal test envs
    webpush = None

    class WebPushException(Exception):
        def __init__(self, message='', response=None):
            super().__init__(message)
            self.response = response


# ---------------------------------------------------------------------------
# NIST P-256 (secp256r1) parameters for pure-Python VAPID keypair fallback
# ---------------------------------------------------------------------------
_P256_P = 0xFFFFFFFF00000001000000000000000000000000FFFFFFFFFFFFFFFFFFFFFFFF
_P256_A = 0xFFFFFFFF00000001000000000000000000000000FFFFFFFFFFFFFFFFFFFFFFFC
_P256_B = 0x5AC635D8AA3A93E7B3EBBD55769886BC651D06B0CC53B0F63BCE3C3E27D2604B
_P256_N = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551
_P256_GX = 0x6B17D1F2E12C4247F8BCE6E563A440F277037D812DEB33A0F4A13945D898C296
_P256_GY = 0x4FE342E2FE1A7F9B8EE7EB4A7C0F9E162BCE33576B315ECECBB6406837BF51F5


def _b64url_encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b'=').decode('ascii')


def _p256_point_add(p1, p2):
    if p1 is None:
        return p2
    if p2 is None:
        return p1
    x1, y1 = p1
    x2, y2 = p2
    if x1 == x2 and (y1 + y2) % _P256_P == 0:
        return None
    if x1 == x2 and y1 == y2:
        lam = ((3 * x1 * x1 + _P256_A) * pow(2 * y1, -1, _P256_P)) % _P256_P
    else:
        lam = ((y2 - y1) * pow(x2 - x1, -1, _P256_P)) % _P256_P
    x3 = (lam * lam - x1 - x2) % _P256_P
    y3 = (lam * (x1 - x3) - y1) % _P256_P
    return (x3, y3)


def _p256_scalar_mult(k: int, point):
    result = None
    addend = point
    while k > 0:
        if k & 1:
            result = _p256_point_add(result, addend)
        addend = _p256_point_add(addend, addend)
        k >>= 1
    return result


def generate_vapid_keypair() -> tuple:
    """
    يولّد زوج مفاتيح P-256 ECDSA VAPID قياسي (RFC 8292):
    - public_key: 65 بايت غير مضغوطة (0x04 || X || Y) بترميز Base64URL بدون '=' (87 حرفاً)
    - private_key: 32 بايت (العدد الخاص d) بترميز Base64URL بدون '=' (43 حرفاً)
    يستخدم مكتبة cryptography إن وُجدت، ويعمل بـ pure-Python P-256 كخيار احتياطي آمن.
    """
    try:
        from cryptography.hazmat.primitives import serialization
        from cryptography.hazmat.primitives.asymmetric import ec

        priv = ec.generate_private_key(ec.SECP256R1())
        priv_int = priv.private_numbers().private_value
        priv_bytes = priv_int.to_bytes(32, byteorder='big')
        pub_bytes = priv.public_key().public_bytes(
            encoding=serialization.Encoding.X962,
            format=serialization.PublicFormat.UncompressedPoint,
        )
        return _b64url_encode(pub_bytes), _b64url_encode(priv_bytes)
    except Exception:
        d = secrets.randbelow(_P256_N - 1) + 1
        pub_x, pub_y = _p256_scalar_mult(d, (_P256_GX, _P256_GY))
        # التحقق الرياضي من وقوع النقطة على المنحنى P-256
        assert (pub_y * pub_y - (pub_x * pub_x * pub_x + _P256_A * pub_x + _P256_B)) % _P256_P == 0
        priv_bytes = d.to_bytes(32, byteorder='big')
        pub_bytes = b'\x04' + pub_x.to_bytes(32, byteorder='big') + pub_y.to_bytes(32, byteorder='big')
        return _b64url_encode(pub_bytes), _b64url_encode(priv_bytes)


def get_or_create_vapid_config(*, rotate: bool = False) -> dict:
    """
    يرجع إعدادات VAPID النشطة:
    1. إذا وُجدت متغيرات البيئة VAPID_PUBLIC_KEY و VAPID_PRIVATE_KEY (وليس rotate=True)، تُستخدم مباشرة.
    2. وإلا يُقرأ أو يُولَّد سجل Singleton داخل WebPushConfig تلقائياً دون أي إعداد يدوي على السيرفر.
    """
    default_claims = (
        getattr(settings, 'VAPID_CLAIMS_EMAIL', 'mailto:admin@joneer.app')
        or 'mailto:admin@joneer.app'
    ).strip()

    if not rotate:
        env_pub = (getattr(settings, 'VAPID_PUBLIC_KEY', '') or '').strip()
        env_priv = (getattr(settings, 'VAPID_PRIVATE_KEY', '') or '').strip()
        if env_pub and env_priv:
            return {
                'public_key': env_pub,
                'private_key': env_priv,
                'claims_email': default_claims,
                'source': 'env',
            }

    cfg = WebPushConfig.objects.order_by('id').first()
    if cfg is not None and cfg.public_key and cfg.private_key and not rotate:
        return {
            'public_key': cfg.public_key.strip(),
            'private_key': cfg.private_key.strip(),
            'claims_email': (cfg.claims_email or default_claims).strip(),
            'source': 'db',
        }

    pub_key, priv_key = generate_vapid_keypair()
    if cfg is not None:
        cfg.public_key = pub_key
        cfg.private_key = priv_key
        cfg.claims_email = (cfg.claims_email or default_claims).strip()
        cfg.save(update_fields=['public_key', 'private_key', 'claims_email', 'updated_at'])
    else:
        try:
            cfg, created = WebPushConfig.objects.get_or_create(
                pk=1,
                defaults={
                    'public_key': pub_key,
                    'private_key': priv_key,
                    'claims_email': default_claims,
                },
            )
            if not created and (not cfg.public_key or not cfg.private_key or rotate):
                cfg.public_key = pub_key
                cfg.private_key = priv_key
                cfg.claims_email = (cfg.claims_email or default_claims).strip()
                cfg.save(update_fields=['public_key', 'private_key', 'claims_email', 'updated_at'])
        except IntegrityError:
            cfg = WebPushConfig.objects.order_by('id').first()
            if cfg is None:
                raise

    return {
        'public_key': cfg.public_key.strip(),
        'private_key': cfg.private_key.strip(),
        'claims_email': (cfg.claims_email or default_claims).strip(),
        'source': 'db',
    }


def get_or_create_notification_preference(owner_key) -> UserNotificationPreference:
    key = push_owner_key(owner_key)
    pref, _ = UserNotificationPreference.objects.get_or_create(owner_key=key)
    return pref


def serialize_notification_preference(pref: UserNotificationPreference) -> dict:
    return {
        'owner_key': pref.owner_key,
        'chat_sound': pref.chat_sound,
        'task_sound': pref.task_sound,
        'buzz_sound': pref.buzz_sound,
        'volume': int(pref.volume),
        'show_in_app_toasts': bool(pref.show_in_app_toasts),
        'push_enabled': bool(pref.push_enabled),
        'include_automated_in_task_badge': bool(pref.include_automated_in_task_badge),
        'has_custom_short_sound': bool(pref.custom_short_sound_key),
        'custom_short_sound_name': pref.custom_short_sound_name or '',
        'has_custom_ring_sound': bool(pref.custom_ring_sound_key),
        'custom_ring_sound_name': pref.custom_ring_sound_name or '',
        'updated_at': pref.updated_at.isoformat() if pref.updated_at else None,
    }


# ---------------------------------------------------------------------------
# Non-blocking Web Push dispatcher
# ---------------------------------------------------------------------------
_PUSH_EXECUTOR = None
_PUSH_EXECUTOR_LOCK = threading.Lock()


def _get_push_executor() -> ThreadPoolExecutor:
    global _PUSH_EXECUTOR
    if _PUSH_EXECUTOR is None:
        with _PUSH_EXECUTOR_LOCK:
            if _PUSH_EXECUTOR is None:
                _PUSH_EXECUTOR = ThreadPoolExecutor(
                    max_workers=4,
                    thread_name_prefix='joneer-webpush',
                )
    return _PUSH_EXECUTOR


def _should_run_sync() -> bool:
    if getattr(settings, 'WEBPUSH_SYNC', False):
        return True
    # Django TestCase runs inside an uncommitted DB transaction; sync dispatch keeps tests deterministic
    # and avoids SQLite in-memory cross-thread visibility errors.
    argv = [str(a) for a in (sys.argv or [])]
    return 'test' in argv or 'pytest' in ' '.join(argv)


def _extract_http_status(exc: Exception):
    resp = getattr(exc, 'response', None)
    if resp is not None:
        code = getattr(resp, 'status_code', None)
        if code is not None:
            try:
                return int(code)
            except (TypeError, ValueError):
                pass
    code = getattr(exc, 'status_code', None)
    if code is not None:
        try:
            return int(code)
        except (TypeError, ValueError):
            pass
    return None


def _deliver_batch(sub_rows: list, payload_json: str, vapid_private_key: str, claims_email: str, *, in_thread: bool = False) -> dict:
    sent = 0
    failed = 0
    deactivated = 0
    try:
        if in_thread:
            close_old_connections()
        if webpush is None:
            logger.debug('pywebpush is not installed; skipping push delivery for %d subscription(s).', len(sub_rows))
            return {'sent': 0, 'failed': len(sub_rows), 'deactivated': 0}

        now = timezone.now()
        used_ids = []
        expired_ids = []

        for sub in sub_rows:
            sub_id = sub['id']
            subscription_info = {
                'endpoint': sub['endpoint'],
                'keys': {
                    'p256dh': sub['p256dh'],
                    'auth': sub['auth'],
                },
            }
            try:
                webpush(
                    subscription_info=subscription_info,
                    data=payload_json,
                    vapid_private_key=vapid_private_key,
                    vapid_claims={'sub': claims_email},
                    ttl=86400,
                    timeout=5,
                )
                sent += 1
                used_ids.append(sub_id)
            except Exception as exc:
                failed += 1
                status_code = _extract_http_status(exc)
                if status_code in (404, 410):
                    expired_ids.append(sub_id)
                    deactivated += 1
                else:
                    logger.warning(
                        'Web Push delivery failed for subscription %s (status=%s): %s',
                        sub_id,
                        status_code,
                        exc,
                    )

        if used_ids:
            try:
                WebPushSubscription.objects.filter(pk__in=used_ids).update(last_used_at=now)
            except Exception:
                logger.debug('Failed updating last_used_at on push subscriptions', exc_info=True)
        if expired_ids:
            try:
                WebPushSubscription.objects.filter(pk__in=expired_ids).update(is_active=False)
            except Exception:
                logger.warning('Failed deactivating expired push subscriptions %s', expired_ids, exc_info=True)
    except Exception:
        logger.warning('Unexpected error in Web Push delivery batch', exc_info=True)
    finally:
        if in_thread:
            try:
                connection.close()
            except Exception:
                pass

    return {'sent': sent, 'failed': failed, 'deactivated': deactivated}


def send_push_to_owners(
    owner_keys,
    title: str,
    body: str,
    *,
    url: str = '/',
    tag=None,
    category: str = 'task',
    notification_channel=None,
    require_interaction: bool = False,
    async_dispatch: bool = True,
    force: bool = False,
) -> dict:
    """
    يرسل إشعار Web Push لمجموعة مستخدمين (أو Sudo) بأمان كامل ودون حجب أو تعطيل أي طلب API.
    - يحترم تفضيل UserNotificationPreference.push_enabled (الافتراضي True) ما لم يُمرَّر force=True.
    - يعطّل الاشتراكات المنتهية (404 / 410) تلقائياً.
    """
    try:
        clean_keys = []
        seen = set()
        for raw in owner_keys or ():
            key = push_owner_key(raw)
            if key and key not in seen:
                seen.add(key)
                clean_keys.append(key)

        if not clean_keys:
            return {'sent': 0, 'failed': 0, 'deactivated': 0, 'queued': 0}

        # Filter recipients by granular notification channel when specified (Sudo always passes).
        if notification_channel:
            from .models_auth import UserProfile, can_receive_notification
            filtered_keys = []
            non_sudo_keys = [k for k in clean_keys if k != 'user-sudo']
            profiles_by_key = {}
            if non_sudo_keys:
                pks = [int(k) for k in non_sudo_keys if str(k).isdigit()]
                from django.db.models import Q
                q_cond = Q(client_id__in=non_sudo_keys) | Q(username__in=non_sudo_keys)
                if pks:
                    q_cond |= Q(pk__in=pks)
                for prof in UserProfile.objects.select_related('role').filter(q_cond):
                    if prof.client_id:
                        profiles_by_key[prof.client_id] = prof
                    profiles_by_key[str(prof.pk)] = prof
                    profiles_by_key[prof.username] = prof
            for key in clean_keys:
                if key == 'user-sudo':
                    filtered_keys.append(key)
                    continue
                prof = profiles_by_key.get(key)
                if prof is None:
                    # Unknown key (no profile resolved): fail closed when channel is explicitly gated
                    continue
                if can_receive_notification(prof, notification_channel):
                    filtered_keys.append(key)
            clean_keys = filtered_keys
            if not clean_keys:
                return {'sent': 0, 'failed': 0, 'deactivated': 0, 'queued': 0}

        if not force:
            disabled_keys = set(
                UserNotificationPreference.objects.filter(
                    owner_key__in=clean_keys,
                    push_enabled=False,
                ).values_list('owner_key', flat=True)
            )
            enabled_keys = [k for k in clean_keys if k not in disabled_keys]
        else:
            enabled_keys = clean_keys

        if not enabled_keys:
            return {'sent': 0, 'failed': 0, 'deactivated': 0, 'queued': 0}

        sub_rows = list(
            WebPushSubscription.objects.filter(
                owner_key__in=enabled_keys,
                is_active=True,
            ).values('id', 'endpoint', 'p256dh', 'auth')
        )
        if not sub_rows:
            return {'sent': 0, 'failed': 0, 'deactivated': 0, 'queued': 0}

        vapid = get_or_create_vapid_config()
        private_key = vapid.get('private_key') or ''
        claims_email = vapid.get('claims_email') or 'mailto:admin@joneer.app'
        if not private_key:
            return {'sent': 0, 'failed': len(sub_rows), 'deactivated': 0, 'queued': 0}

        payload = {
            'title': str(title or 'Joneer ERP').strip()[:140],
            'body': str(body or '').strip()[:280],
            'url': str(url or '/').strip() or '/',
            'tag': str(tag).strip()[:120] if tag else None,
            'category': str(category or 'task').strip() or 'task',
            'requireInteraction': bool(require_interaction),
        }
        payload_json = json.dumps(payload, ensure_ascii=False)

        if not async_dispatch or _should_run_sync():
            res = _deliver_batch(sub_rows, payload_json, private_key, claims_email, in_thread=False)
            res['queued'] = len(sub_rows)
            return res

        _get_push_executor().submit(
            _deliver_batch,
            sub_rows,
            payload_json,
            private_key,
            claims_email,
            in_thread=True,
        )
        return {'sent': 0, 'failed': 0, 'deactivated': 0, 'queued': len(sub_rows)}
    except Exception:
        logger.warning('send_push_to_owners failed safely (non-blocking)', exc_info=True)
        return {'sent': 0, 'failed': 0, 'deactivated': 0, 'queued': 0}


def send_push_to_owner(
    owner_key,
    title: str,
    body: str,
    *,
    url: str = '/',
    tag=None,
    category: str = 'task',
    notification_channel=None,
    require_interaction: bool = False,
    async_dispatch: bool = True,
    force: bool = False,
) -> dict:
    return send_push_to_owners(
        [owner_key],
        title,
        body,
        url=url,
        tag=tag,
        category=category,
        notification_channel=notification_channel,
        require_interaction=require_interaction,
        async_dispatch=async_dispatch,
        force=force,
    )
