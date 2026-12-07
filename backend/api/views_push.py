from urllib.parse import urlparse

from django.core.exceptions import ValidationError as DjangoValidationError
from django.http import HttpResponse
from django.utils import timezone
from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import APIView

from .cache_version import attach_etag, build_etag, etag_matches, not_modified_response
from .models_auth import UserProfile
from .models_push import (
    NOTIFICATION_SOUND_KEYS,
    SOUND_CLASSIC_RING,
    SOUND_CRYSTAL_CHIME,
    SOUND_CUSTOM_RING,
    SOUND_CUSTOM_SHORT,
    SOUND_DOUBLE_PING,
    WebPushSubscription,
    push_owner_key,
)
from .permissions import IsAuthenticatedProfile
from .services import ensure_initial_seed
from .services_push import (
    get_or_create_notification_preference,
    get_or_create_vapid_config,
    send_push_to_owner,
    serialize_notification_preference,
)
from .storage_r2 import (
    delete_user_sound_object,
    read_user_custom_sound_bytes,
    upload_user_custom_sound_file,
)
from .views_common import parse_bool_flag, resolve_request_user_profile


def _resolve_actor_and_owner_key(request):
    profile = getattr(request, 'user_profile', None) or resolve_request_user_profile(request)
    owner_key = push_owner_key(profile)
    return profile, owner_key


def _is_valid_push_endpoint(url: str) -> bool:
    raw = str(url or '').strip()
    if not raw or len(raw) > 2048:
        return False
    try:
        parsed = urlparse(raw)
        return parsed.scheme in ('https', 'http') and bool(parsed.netloc)
    except Exception:
        return False


class PushConfigView(APIView):
    """GET /api/push/config/ — إعدادات Web Push والمفتاح العام VAPID وعدد الأجهزة المشتركة للمستخدم الحالي."""

    permission_classes = [IsAuthenticatedProfile]

    def get(self, request):
        ensure_initial_seed()
        _, owner_key = _resolve_actor_and_owner_key(request)
        if not owner_key:
            return Response({'detail': 'مطلوب تسجيل الدخول.'}, status=status.HTTP_401_UNAUTHORIZED)

        vapid = get_or_create_vapid_config()
        public_key = vapid.get('public_key', '')
        subscribed_count = WebPushSubscription.objects.filter(
            owner_key=owner_key,
            is_active=True,
        ).count()
        return Response({
            'enabled': bool(public_key),
            'vapid_public_key': public_key,
            'subscribed_count': subscribed_count,
        })


class PushSubscribeView(APIView):
    """POST /api/push/subscribe/ — حفظ/تحديث اشتراك Web Push للجهاز الحالي (يدعم المستخدمين العاديين و Sudo)."""

    permission_classes = [IsAuthenticatedProfile]

    def post(self, request):
        ensure_initial_seed()
        profile, owner_key = _resolve_actor_and_owner_key(request)
        if not owner_key:
            return Response({'detail': 'مطلوب تسجيل الدخول.'}, status=status.HTTP_401_UNAUTHORIZED)

        data = request.data if isinstance(request.data, dict) else {}
        keys_obj = data.get('keys') if isinstance(data.get('keys'), dict) else {}

        endpoint = str(data.get('endpoint') or '').strip()
        p256dh = str(data.get('p256dh') or keys_obj.get('p256dh') or '').strip()
        auth = str(data.get('auth') or keys_obj.get('auth') or '').strip()
        user_agent = str(
            data.get('user_agent') or request.META.get('HTTP_USER_AGENT') or ''
        ).strip()[:255]

        if not _is_valid_push_endpoint(endpoint):
            return Response(
                {'detail': 'رابط اشتراك الإشعارات (endpoint) غير صالح.'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if not p256dh or not auth:
            return Response(
                {'detail': 'مفاتيح التشفير (p256dh و auth) مطلوبة لتفعيل إشعارات الجهاز.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        user_fk = profile if (isinstance(profile, UserProfile) and getattr(profile, 'pk', None)) else None
        now = timezone.now()
        sub, created = WebPushSubscription.objects.update_or_create(
            endpoint=endpoint,
            defaults={
                'owner_key': owner_key,
                'user': user_fk,
                'p256dh': p256dh[:255],
                'auth': auth[:255],
                'user_agent': user_agent,
                'is_active': True,
                'last_used_at': now,
            },
        )
        subscribed_count = WebPushSubscription.objects.filter(
            owner_key=owner_key,
            is_active=True,
        ).count()
        return Response(
            {
                'ok': True,
                'id': sub.pk,
                'owner_key': sub.owner_key,
                'subscribed_count': subscribed_count,
            },
            status=status.HTTP_201_CREATED if created else status.HTTP_200_OK,
        )


class PushUnsubscribeView(APIView):
    """POST /api/push/unsubscribe/ — إلغاء تفعيل اشتراك Web Push للجهاز الحالي."""

    permission_classes = [IsAuthenticatedProfile]

    def post(self, request):
        ensure_initial_seed()
        _, owner_key = _resolve_actor_and_owner_key(request)
        if not owner_key:
            return Response({'detail': 'مطلوب تسجيل الدخول.'}, status=status.HTTP_401_UNAUTHORIZED)

        data = request.data if isinstance(request.data, dict) else {}
        endpoint = str(data.get('endpoint') or '').strip()
        clear_all = parse_bool_flag(data.get('all'), default=False)

        if endpoint:
            deactivated = WebPushSubscription.objects.filter(
                owner_key=owner_key,
                endpoint=endpoint,
            ).update(is_active=False)
        elif clear_all:
            deactivated = WebPushSubscription.objects.filter(
                owner_key=owner_key,
                is_active=True,
            ).update(is_active=False)
        else:
            return Response(
                {'detail': 'يرجى تمرير endpoint لإلغاء الاشتراك.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        subscribed_count = WebPushSubscription.objects.filter(
            owner_key=owner_key,
            is_active=True,
        ).count()
        return Response({
            'ok': True,
            'deactivated': int(deactivated),
            'subscribed_count': subscribed_count,
        })


class PushTestView(APIView):
    """POST /api/push/test/ — إرسال إشعار Web Push تجريبي فوري لأجهزة المستخدم الحالي."""

    permission_classes = [IsAuthenticatedProfile]

    def post(self, request):
        ensure_initial_seed()
        _, owner_key = _resolve_actor_and_owner_key(request)
        if not owner_key:
            return Response({'detail': 'مطلوب تسجيل الدخول.'}, status=status.HTTP_401_UNAUTHORIZED)

        subscribed_count = WebPushSubscription.objects.filter(
            owner_key=owner_key,
            is_active=True,
        ).count()
        if subscribed_count == 0:
            return Response(
                {
                    'sent': 0,
                    'failed': 0,
                    'subscribed_count': 0,
                    'detail': 'لا يوجد جهاز مفعّل لاستقبال الإشعارات لهذا الحساب حالياً.',
                },
                status=status.HTTP_200_OK,
            )

        result = send_push_to_owner(
            owner_key,
            title='🔔 إشعار تجريبي — Joneer ERP',
            body='ممتاز! إشعارات الجهاز تعمل بنجاح حتى عند إغلاق الموقع.',
            url='/?tab=tasks',
            tag=f'joneer-test-push-{owner_key}',
            category='task',
            require_interaction=False,
            async_dispatch=False,
            force=True,
        )
        return Response({
            'sent': int(result.get('sent', 0)),
            'failed': int(result.get('failed', 0)),
            'deactivated': int(result.get('deactivated', 0)),
            'subscribed_count': WebPushSubscription.objects.filter(
                owner_key=owner_key,
                is_active=True,
            ).count(),
        })


class PushPreferencesView(APIView):
    """GET / PATCH /api/push/preferences/ — قراءة وحفظ تفضيلات الأصوات والإشعارات للمستخدم الحالي و Sudo."""

    permission_classes = [IsAuthenticatedProfile]

    def get(self, request):
        ensure_initial_seed()
        _, owner_key = _resolve_actor_and_owner_key(request)
        if not owner_key:
            return Response({'detail': 'مطلوب تسجيل الدخول.'}, status=status.HTTP_401_UNAUTHORIZED)
        pref = get_or_create_notification_preference(owner_key)
        return Response(serialize_notification_preference(pref))

    def patch(self, request):
        ensure_initial_seed()
        _, owner_key = _resolve_actor_and_owner_key(request)
        if not owner_key:
            return Response({'detail': 'مطلوب تسجيل الدخول.'}, status=status.HTTP_401_UNAUTHORIZED)

        data = request.data if isinstance(request.data, dict) else {}
        pref = get_or_create_notification_preference(owner_key)
        update_fields = []

        for field_name in ('chat_sound', 'task_sound', 'buzz_sound'):
            if field_name in data:
                raw_val = str(data.get(field_name) or '').strip()
                if raw_val not in NOTIFICATION_SOUND_KEYS:
                    return Response(
                        {
                            'detail': f'قيمة الصوت غير صالحة للحقل {field_name}. القيم المتاحة: {", ".join(NOTIFICATION_SOUND_KEYS)}',
                        },
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                if raw_val == SOUND_CUSTOM_SHORT and not pref.custom_short_sound_key:
                    return Response(
                        {'detail': 'يرجى رفع نغمة إشعار مخصصة أولاً قبل اختيارها.'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                if raw_val == SOUND_CUSTOM_RING and not pref.custom_ring_sound_key:
                    return Response(
                        {'detail': 'يرجى رفع رنة استدعاء مخصصة أولاً قبل اختيارها.'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                setattr(pref, field_name, raw_val)
                update_fields.append(field_name)

        if 'volume' in data:
            raw_vol = data.get('volume')
            if isinstance(raw_vol, bool):
                return Response(
                    {'detail': 'مستوى الصوت يجب أن يكون رقماً صحيحاً بين 0 و 100.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            try:
                vol_int = int(raw_vol)
            except (TypeError, ValueError):
                return Response(
                    {'detail': 'مستوى الصوت يجب أن يكون رقماً صحيحاً بين 0 و 100.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            if vol_int < 0 or vol_int > 100:
                return Response(
                    {'detail': 'مستوى الصوت يجب أن يكون بين 0 و 100.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            pref.volume = vol_int
            update_fields.append('volume')

        if 'show_in_app_toasts' in data:
            pref.show_in_app_toasts = parse_bool_flag(data.get('show_in_app_toasts'), default=True)
            update_fields.append('show_in_app_toasts')

        if 'push_enabled' in data:
            pref.push_enabled = parse_bool_flag(data.get('push_enabled'), default=True)
            update_fields.append('push_enabled')

        if 'include_automated_in_task_badge' in data:
            pref.include_automated_in_task_badge = parse_bool_flag(
                data.get('include_automated_in_task_badge'),
                default=False,
            )
            update_fields.append('include_automated_in_task_badge')

        if update_fields:
            update_fields.append('updated_at')
            pref.save(update_fields=update_fields)

        return Response(serialize_notification_preference(pref))


class PushUploadCustomSoundView(APIView):
    """
    POST /api/push/preferences/upload-sound/
    رفع ملف صوتي مخصص للمستخدم الحالي أو Sudo (مع فحص Magic Bytes والمدة والحجم على الخادم).
    - slot='short': نغمة الشات/المهام (<= 2MB, <= 10s)
    - slot='ring': رنة الاستدعاء Buzz (<= 5MB, <= 60s)
    """

    permission_classes = [IsAuthenticatedProfile]

    def post(self, request):
        ensure_initial_seed()
        _, owner_key = _resolve_actor_and_owner_key(request)
        if not owner_key:
            return Response({'detail': 'مطلوب تسجيل الدخول.'}, status=status.HTTP_401_UNAUTHORIZED)

        slot = str(request.data.get('slot') or '').strip().lower()
        if slot not in ('short', 'ring'):
            return Response(
                {'detail': 'نوع الصوت غير صالح. يجب تحديد slot بقيمة short أو ring.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        uploaded = request.FILES.get('file') or request.FILES.get('audio')
        if uploaded is None:
            return Response(
                {'detail': 'يرجى اختيار ملف صوتي للرفع.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        reported_duration = request.data.get('duration_sec') or request.data.get('duration')
        try:
            result = upload_user_custom_sound_file(
                uploaded,
                owner_key=owner_key,
                slot=slot,
                reported_duration=reported_duration,
            )
        except DjangoValidationError as exc:
            msg = exc.messages[0] if getattr(exc, 'messages', None) else str(exc)
            return Response({'detail': msg}, status=status.HTTP_400_BAD_REQUEST)

        pref = get_or_create_notification_preference(owner_key)
        if slot == 'short':
            old_key = pref.custom_short_sound_key
            pref.custom_short_sound_key = result['key']
            pref.custom_short_sound_name = result['filename']
            pref.save(update_fields=['custom_short_sound_key', 'custom_short_sound_name', 'updated_at'])
        else:
            old_key = pref.custom_ring_sound_key
            pref.custom_ring_sound_key = result['key']
            pref.custom_ring_sound_name = result['filename']
            pref.save(update_fields=['custom_ring_sound_key', 'custom_ring_sound_name', 'updated_at'])

        if old_key and old_key != result['key']:
            delete_user_sound_object(old_key)

        return Response(
            {
                'ok': True,
                'slot': slot,
                'filename': result['filename'],
                'size': result['size'],
                'preferences': serialize_notification_preference(pref),
            },
            status=status.HTTP_201_CREATED,
        )


class PushDeleteCustomSoundView(APIView):
    """DELETE /api/push/preferences/delete-sound/<slot>/ — حذف الصوت المخصص للمستخدم الحالي أو Sudo."""

    permission_classes = [IsAuthenticatedProfile]

    def delete(self, request, slot):
        ensure_initial_seed()
        _, owner_key = _resolve_actor_and_owner_key(request)
        if not owner_key:
            return Response({'detail': 'مطلوب تسجيل الدخول.'}, status=status.HTTP_401_UNAUTHORIZED)

        slot_key = str(slot or '').strip().lower()
        if slot_key not in ('short', 'ring'):
            return Response(
                {'detail': 'نوع الصوت غير صالح. المسموح فقط: short أو ring.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        pref = get_or_create_notification_preference(owner_key)
        update_fields = []
        if slot_key == 'short':
            old_key = pref.custom_short_sound_key
            pref.custom_short_sound_key = ''
            pref.custom_short_sound_name = ''
            update_fields.extend(['custom_short_sound_key', 'custom_short_sound_name'])
            if pref.chat_sound == SOUND_CUSTOM_SHORT:
                pref.chat_sound = SOUND_DOUBLE_PING
                update_fields.append('chat_sound')
            if pref.task_sound == SOUND_CUSTOM_SHORT:
                pref.task_sound = SOUND_CRYSTAL_CHIME
                update_fields.append('task_sound')
            if pref.buzz_sound == SOUND_CUSTOM_SHORT:
                pref.buzz_sound = SOUND_CLASSIC_RING
                update_fields.append('buzz_sound')
        else:
            old_key = pref.custom_ring_sound_key
            pref.custom_ring_sound_key = ''
            pref.custom_ring_sound_name = ''
            update_fields.extend(['custom_ring_sound_key', 'custom_ring_sound_name'])
            if pref.buzz_sound == SOUND_CUSTOM_RING:
                pref.buzz_sound = SOUND_CLASSIC_RING
                update_fields.append('buzz_sound')
            if pref.chat_sound == SOUND_CUSTOM_RING:
                pref.chat_sound = SOUND_DOUBLE_PING
                update_fields.append('chat_sound')
            if pref.task_sound == SOUND_CUSTOM_RING:
                pref.task_sound = SOUND_CRYSTAL_CHIME
                update_fields.append('task_sound')

        update_fields.append('updated_at')
        pref.save(update_fields=update_fields)
        if old_key:
            delete_user_sound_object(old_key)

        return Response({
            'ok': True,
            'slot': slot_key,
            'preferences': serialize_notification_preference(pref),
        })


class PushServeCustomSoundView(APIView):
    """
    GET /api/push/preferences/sound/<slot>/
    تقديم الملف الصوتي المخصص لصاحب الحساب المصادق عليه فقط (عزل تام لكل مستخدم و Sudo)
    مع Cache-Control: private, max-age=86400 و ETag.
    """

    permission_classes = [IsAuthenticatedProfile]

    def get(self, request, slot):
        ensure_initial_seed()
        _, owner_key = _resolve_actor_and_owner_key(request)
        if not owner_key:
            return Response({'detail': 'مطلوب تسجيل الدخول.'}, status=status.HTTP_401_UNAUTHORIZED)

        slot_key = str(slot or '').strip().lower()
        if slot_key not in ('short', 'ring'):
            return Response(
                {'detail': 'نوع الصوت غير صالح.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        pref = get_or_create_notification_preference(owner_key)
        storage_key = pref.custom_short_sound_key if slot_key == 'short' else pref.custom_ring_sound_key
        if not storage_key:
            return Response(
                {'detail': 'لا يوجد ملف صوتي مخصص مرفوع لهذا الحساب.'},
                status=status.HTTP_404_NOT_FOUND,
            )

        etag = build_etag('user-sound-v1', owner_key, slot_key, storage_key)
        if etag_matches(request, etag):
            resp_304 = not_modified_response(etag)
            resp_304['Cache-Control'] = 'private, max-age=86400'
            return resp_304

        try:
            raw_bytes, content_type = read_user_custom_sound_bytes(storage_key)
        except FileNotFoundError:
            return Response(
                {'detail': 'تعذر العثور على الملف الصوتي المخصص.'},
                status=status.HTTP_404_NOT_FOUND,
            )

        resp = HttpResponse(raw_bytes, content_type=content_type)
        resp['X-Content-Type-Options'] = 'nosniff'
        return attach_etag(resp, etag, cache_control='private, max-age=86400')
