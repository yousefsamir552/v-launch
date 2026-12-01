from datetime import timedelta
import logging
import math
import mimetypes

from django.core.exceptions import ImproperlyConfigured, ValidationError
from django.db import IntegrityError, transaction
from django.db.models import Q
from django.http import FileResponse, Http404
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import status
from rest_framework.parsers import FormParser, MultiPartParser
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView

from .models_auth import UserProfile
from .models_chat import (
    CHAT_CONVERSATION_TYPE_DIRECT,
    CHAT_CONVERSATION_TYPE_GROUP,
    CHAT_DELETED_PLACEHOLDER,
    CHAT_MAX_VOICE_DURATION_SECONDS,
    CHAT_MESSAGE_TYPE_IMAGE,
    CHAT_MESSAGE_TYPE_TEXT,
    CHAT_MESSAGE_TYPE_VOICE,
    CHAT_ONLINE_WINDOW_SECONDS,
    CHAT_RING_COOLDOWN_SECONDS,
    CHAT_RING_EXPIRY_SECONDS,
    CHAT_SENDER_DELETE_WINDOW_HOURS,
    CHAT_SOFT_DELETE_RETENTION_HOURS,
    CHAT_TYPING_MODE_IDLE,
    CHAT_TYPING_MODE_RECORDING,
    CHAT_TYPING_MODE_TYPING,
    CHAT_TYPING_WINDOW_SECONDS,
    ChatConversation,
    ChatMembership,
    ChatMessage,
    ChatRing,
    UserPresence,
    chat_user_key,
    make_direct_conversation_key,
    maybe_purge_expired_deleted_chat_messages,
    purge_expired_deleted_chat_messages,
)
from .permissions import IsAuthenticatedProfile
from .serializers import get_ext_id, resolve_by_id
from .storage_r2 import (
    delete_object_by_key,
    resolve_local_chat_media_path,
    upload_chat_media_file,
)
from .views_common import (
    format_validation_error,
    is_sudo_profile,
    parse_bool_flag,
    resolve_request_user_profile,
    safe_actor_name,
    safe_actor_profile,
)

logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------------
# Internal helpers
# ---------------------------------------------------------------------------
def _resolve_chat_user(identifier):
    """Resolves a UserProfile by client_id, integer pk, or username."""
    if identifier in (None, ''):
        return None
    profile = resolve_by_id(UserProfile, identifier)
    if profile is not None:
        return profile
    return UserProfile.objects.filter(username__iexact=str(identifier).strip()).first()


def _user_role_label(profile) -> str:
    if not profile:
        return ''
    if getattr(profile, 'role', None):
        return profile.role.name or ''
    return getattr(profile, 'role_title', '') or ''


def _touch_presence(profile, typing_conversation_id=None, typing_mode=None, clear_typing=False, now=None):
    """Updates UserPresence (and UserProfile.last_seen) safely for regular users and Sudo."""
    if profile is None:
        return None
    ts = now or timezone.now()
    ukey = chat_user_key(profile)
    if not ukey:
        return None
    uname = safe_actor_name(profile, fallback=getattr(profile, 'username', 'مستخدم'))
    actor_fk = profile if (isinstance(profile, UserProfile) and getattr(profile, 'pk', None) and not getattr(profile._state, 'adding', False)) else None

    defaults = {
        'user_profile': actor_fk,
        'user_name': uname,
        'last_seen_at': ts,
    }
    if clear_typing:
        defaults['typing_conversation_id'] = None
        defaults['typing_mode'] = CHAT_TYPING_MODE_IDLE
        defaults['typing_updated_at'] = None
    elif typing_mode is not None:
        if typing_mode in (CHAT_TYPING_MODE_TYPING, CHAT_TYPING_MODE_RECORDING) and typing_conversation_id:
            defaults['typing_conversation_id'] = int(typing_conversation_id)
            defaults['typing_mode'] = typing_mode
            defaults['typing_updated_at'] = ts
        else:
            defaults['typing_conversation_id'] = None
            defaults['typing_mode'] = CHAT_TYPING_MODE_IDLE
            defaults['typing_updated_at'] = None

    presence, _ = UserPresence.objects.update_or_create(
        user_key=ukey,
        defaults=defaults,
    )
    if actor_fk is not None:
        UserProfile.objects.filter(pk=actor_fk.pk).update(last_seen=ts)
    return presence


def _build_presence_maps(now, viewer_is_sudo: bool):
    """Returns (online_user_keys_set, last_seen_iso_map) respecting Sudo stealth."""
    cutoff = now - timedelta(seconds=CHAT_ONLINE_WINDOW_SECONDS)
    online_keys = set()
    last_seen_map = {}

    sudo_keys = set()
    if not viewer_is_sudo:
        for sp in UserProfile.objects.filter(Q(is_sudo=True) | Q(username__iexact='sudo')):
            sudo_keys.add(chat_user_key(sp))
        sudo_keys.add('user-sudo')
        sudo_keys.add('sudo')

    for p in UserPresence.objects.select_related('user_profile').all():
        ukey = p.user_key
        if not viewer_is_sudo and (ukey in sudo_keys or (p.user_profile and is_sudo_profile(p.user_profile))):
            continue
        if p.last_seen_at:
            last_seen_map[ukey] = p.last_seen_at.isoformat()
            if p.last_seen_at >= cutoff:
                online_keys.add(ukey)

    # Fallback to UserProfile.last_seen for users who haven't polled chat/pulse yet
    qs_profiles = UserProfile.objects.filter(is_active=True, last_seen__isnull=False)
    if not viewer_is_sudo:
        qs_profiles = qs_profiles.exclude(is_sudo=True).exclude(username__iexact='sudo')
    for prof in qs_profiles:
        ukey = chat_user_key(prof)
        if ukey not in last_seen_map and prof.last_seen:
            last_seen_map[ukey] = prof.last_seen.isoformat()
            if prof.last_seen >= cutoff:
                online_keys.add(ukey)

    return online_keys, last_seen_map


def _compute_unread_counts(memberships, my_key: str):
    """Computes (per_conversation_unread_dict, total_unread_count) accurately."""
    per_conv = {}
    total = 0
    for mem in memberships:
        qs = ChatMessage.objects.filter(
            conversation_id=mem.conversation_id,
            is_deleted=False,
        ).exclude(sender_key=my_key)
        if mem.last_read_at is not None:
            qs = qs.filter(created_at__gt=mem.last_read_at)
        cnt = qs.count()
        per_conv[str(mem.conversation_id)] = cnt
        total += cnt
    return per_conv, total


def _message_preview_text(msg: ChatMessage) -> str:
    if msg.is_deleted:
        return CHAT_DELETED_PLACEHOLDER
    if msg.message_type == CHAT_MESSAGE_TYPE_IMAGE:
        return msg.content.strip() or '🖼️ صورة'
    if msg.message_type == CHAT_MESSAGE_TYPE_VOICE:
        dur = msg.audio_duration_seconds or 0
        mins, secs = divmod(int(dur), 60)
        return f'🎤 رسالة صوتية ({mins:02d}:{secs:02d})'
    return (msg.content or '').strip()


def _serialize_message(msg: ChatMessage, viewer_key: str, viewer_is_sudo: bool, now=None) -> dict:
    """
    Serializes a ChatMessage for standard chat views.
    CRITICAL PRIVACY RULE: When `is_deleted=True`, NEVER expose `content` or `media_url`
    (or `media_storage_key`) in the JSON payload.
    """
    ts = now or timezone.now()
    if msg.is_deleted:
        return {
            'id': msg.id,
            'conversation_id': msg.conversation_id,
            'sender_key': msg.sender_key,
            'sender_name': msg.sender_name or 'مستخدم',
            'message_type': msg.message_type,
            'content': CHAT_DELETED_PLACEHOLDER,
            'media_url': '',
            'audio_duration_seconds': None,
            'is_deleted': True,
            'deleted_at': msg.deleted_at.isoformat() if msg.deleted_at else None,
            'can_delete': False,
            'can_hard_delete': bool(viewer_is_sudo),
            'created_at': msg.created_at.isoformat() if msg.created_at else None,
        }

    deadline = msg.created_at + timedelta(hours=CHAT_SENDER_DELETE_WINDOW_HOURS) if msg.created_at else ts
    within_window = bool(msg.created_at and (ts - msg.created_at) <= timedelta(hours=CHAT_SENDER_DELETE_WINDOW_HOURS))
    can_delete = bool(viewer_is_sudo or (msg.sender_key == viewer_key and within_window))

    return {
        'id': msg.id,
        'conversation_id': msg.conversation_id,
        'sender_key': msg.sender_key,
        'sender_name': msg.sender_name or 'مستخدم',
        'message_type': msg.message_type,
        'content': msg.content or '',
        'media_url': msg.media_url or '',
        'audio_duration_seconds': msg.audio_duration_seconds,
        'is_deleted': False,
        'deleted_at': None,
        'can_delete': can_delete,
        'can_hard_delete': bool(viewer_is_sudo),
        'delete_deadline_at': deadline.isoformat() if deadline else None,
        'created_at': msg.created_at.isoformat() if msg.created_at else None,
    }


def _serialize_deleted_audit_message(msg: ChatMessage, now=None) -> dict:
    """Full audit serialization of soft-deleted messages (exclusively for Sudo)."""
    ts = now or timezone.now()
    remaining_seconds = 0
    if msg.purge_after and msg.purge_after > ts:
        remaining_seconds = int((msg.purge_after - ts).total_seconds())
    conv = msg.conversation
    conv_title = conv.title if conv.conversation_type == CHAT_CONVERSATION_TYPE_GROUP else f'محادثة مباشرة #{conv.id}'
    return {
        'id': msg.id,
        'conversation_id': msg.conversation_id,
        'conversation_type': conv.conversation_type,
        'conversation_title': conv_title,
        'sender_key': msg.sender_key,
        'sender_name': msg.sender_name or 'مستخدم',
        'message_type': msg.message_type,
        'content': msg.content or '',
        'original_content': msg.content or '',
        'media_url': msg.media_url or '',
        'media_storage_key': msg.media_storage_key or '',
        'audio_duration_seconds': msg.audio_duration_seconds,
        'created_at': msg.created_at.isoformat() if msg.created_at else None,
        'deleted_at': msg.deleted_at.isoformat() if msg.deleted_at else None,
        'deleted_by_key': msg.deleted_by_key or '',
        'deleted_by_name': msg.deleted_by_name or '',
        'purge_after': msg.purge_after.isoformat() if msg.purge_after else None,
        'remaining_seconds': remaining_seconds,
        'remaining_hours': round(remaining_seconds / 3600.0, 1),
    }


def _serialize_conversation(
    conv: ChatConversation,
    viewer_key: str,
    viewer_is_sudo: bool,
    online_keys: set,
    last_seen_map: dict,
    unread_count: int = 0,
    last_msg: ChatMessage = None,
    now=None,
) -> dict:
    memberships = list(conv.memberships.select_related('user', 'user__role').all())
    members_payload = []
    other_member = None
    viewer_membership = None

    for mem in memberships:
        prof = mem.user
        display_name = (
            (prof.real_name or prof.username) if prof else (mem.user_name or mem.user_key)
        )
        m_item = {
            'user_key': mem.user_key,
            'user_id': mem.user_key,
            'username': prof.username if prof else mem.user_key,
            'real_name': display_name,
            'role': _user_role_label(prof) or ('إدارة عليا' if (prof and is_sudo_profile(prof)) else 'مستخدم'),
            'avatar': (prof.avatar or '') if prof else '',
            'is_admin': bool(mem.is_admin),
            'is_online': mem.user_key in online_keys,
            'last_seen_at': last_seen_map.get(mem.user_key),
            'joined_at': mem.joined_at.isoformat() if mem.joined_at else None,
        }
        members_payload.append(m_item)
        if mem.user_key == viewer_key:
            viewer_membership = mem
        elif other_member is None:
            other_member = m_item

    if conv.conversation_type == CHAT_CONVERSATION_TYPE_GROUP:
        display_name = conv.title or f'جروب #{conv.id}'
    else:
        display_name = (other_member['real_name'] if other_member else (conv.title or f'محادثة #{conv.id}'))

    can_manage_members = False
    if conv.conversation_type == CHAT_CONVERSATION_TYPE_GROUP:
        can_manage_members = bool(
            viewer_is_sudo
            or conv.created_by_key == viewer_key
            or (viewer_membership and viewer_membership.is_admin)
        )

    last_message_payload = None
    if last_msg is not None:
        last_message_payload = {
            'id': last_msg.id,
            'sender_key': last_msg.sender_key,
            'sender_name': last_msg.sender_name or 'مستخدم',
            'message_type': last_msg.message_type,
            'preview': _message_preview_text(last_msg),
            'is_deleted': bool(last_msg.is_deleted),
            'created_at': last_msg.created_at.isoformat() if last_msg.created_at else None,
        }

    return {
        'id': conv.id,
        'conversation_type': conv.conversation_type,
        'title': conv.title or '',
        'display_name': display_name,
        'created_by_key': conv.created_by_key or '',
        'created_by_name': conv.created_by_name or '',
        'members': members_payload,
        'members_count': len(members_payload),
        'other_member': other_member if conv.conversation_type == CHAT_CONVERSATION_TYPE_DIRECT else None,
        'unread_count': int(unread_count),
        'last_message': last_message_payload,
        'last_message_at': conv.last_message_at.isoformat() if conv.last_message_at else None,
        'can_manage_members': can_manage_members,
        'created_at': conv.created_at.isoformat() if conv.created_at else None,
        'updated_at': conv.updated_at.isoformat() if conv.updated_at else None,
    }


def _get_or_create_direct_conversation(actor_profile, target_profile, now=None):
    """Finds or creates the canonical direct conversation between two users."""
    ts = now or timezone.now()
    my_key = chat_user_key(actor_profile)
    target_key = chat_user_key(target_profile)
    dkey = make_direct_conversation_key(my_key, target_key)
    actor_fk = actor_profile if (isinstance(actor_profile, UserProfile) and getattr(actor_profile, 'pk', None) and not getattr(actor_profile._state, 'adding', False)) else None
    target_fk = target_profile if (isinstance(target_profile, UserProfile) and getattr(target_profile, 'pk', None) and not getattr(target_profile._state, 'adding', False)) else None

    created = False
    try:
        with transaction.atomic():
            conv, created = ChatConversation.objects.get_or_create(
                direct_key=dkey,
                defaults={
                    'conversation_type': CHAT_CONVERSATION_TYPE_DIRECT,
                    'title': '',
                    'created_by': actor_fk,
                    'created_by_key': my_key,
                    'created_by_name': safe_actor_name(actor_profile),
                },
            )
    except IntegrityError:
        conv = ChatConversation.objects.get(direct_key=dkey)
        created = False

    ChatMembership.objects.get_or_create(
        conversation=conv,
        user_key=my_key,
        defaults={
            'user': actor_fk,
            'user_name': safe_actor_name(actor_profile),
            'is_admin': False,
            'last_read_at': ts,
        },
    )
    ChatMembership.objects.get_or_create(
        conversation=conv,
        user_key=target_key,
        defaults={
            'user': target_fk,
            'user_name': safe_actor_name(target_profile),
            'is_admin': False,
            'last_read_at': None,
        },
    )
    return conv, created


class BaseChatAPIView(APIView):
    """Base authenticated view for all internal chat endpoints."""

    permission_classes = [IsAuthenticatedProfile]

    def initial(self, request, *args, **kwargs):
        super().initial(request, *args, **kwargs)
        request.user_profile = resolve_request_user_profile(request)

    def _actor(self, request):
        profile = getattr(request, 'user_profile', None) or resolve_request_user_profile(request)
        return profile, chat_user_key(profile), is_sudo_profile(profile)


# ---------------------------------------------------------------------------
# Contacts
# ---------------------------------------------------------------------------
class ChatContactsView(BaseChatAPIView):
    """GET /api/chat/contacts/ — قائمة المستخدمين المتاحين للمحادثة مع حالة الاتصال."""

    def get(self, request):
        profile, my_key, viewer_is_sudo = self._actor(request)
        now = timezone.now()
        _touch_presence(profile, now=now)
        online_keys, last_seen_map = _build_presence_maps(now, viewer_is_sudo)

        qs = UserProfile.objects.select_related('role').filter(is_active=True).order_by('real_name', 'username')
        qs = qs.exclude(is_sudo=True).exclude(username__iexact='sudo')

        contacts = []
        for u in qs:
            ukey = chat_user_key(u)
            if ukey == my_key:
                continue
            contacts.append({
                'id': ukey,
                'user_key': ukey,
                'username': u.username,
                'real_name': u.real_name or u.username,
                'role': _user_role_label(u) or 'مستخدم',
                'avatar': u.avatar or '',
                'is_online': ukey in online_keys,
                'last_seen_at': last_seen_map.get(ukey),
            })

        return Response({'contacts': contacts})


# ---------------------------------------------------------------------------
# Conversations & Groups
# ---------------------------------------------------------------------------
class ChatConversationListCreateView(BaseChatAPIView):
    """
    GET  /api/chat/conversations/ — قائمة محادثات وجروبات المستخدم مع العداد غير المقروء وحالة الاتصال.
    POST /api/chat/conversations/ — فتح/إنشاء محادثة مباشرة أو إنشاء جروب جديد.
    """

    def get(self, request):
        profile, my_key, viewer_is_sudo = self._actor(request)
        now = timezone.now()
        _touch_presence(profile, now=now)
        online_keys, last_seen_map = _build_presence_maps(now, viewer_is_sudo)

        memberships = list(
            ChatMembership.objects.select_related('conversation')
            .filter(user_key=my_key)
        )
        per_conv_unread, total_unread = _compute_unread_counts(memberships, my_key)

        conv_ids = [m.conversation_id for m in memberships]
        conversations = list(
            ChatConversation.objects.filter(id__in=conv_ids)
            .prefetch_related('memberships__user__role')
            .order_by('-last_message_at', '-updated_at', '-id')
        )

        # Fetch latest message per conversation efficiently
        last_msg_map = {}
        if conv_ids:
            for msg in ChatMessage.objects.filter(conversation_id__in=conv_ids).order_by('conversation_id', '-created_at', '-id'):
                if msg.conversation_id not in last_msg_map:
                    last_msg_map[msg.conversation_id] = msg

        results = [
            _serialize_conversation(
                conv,
                viewer_key=my_key,
                viewer_is_sudo=viewer_is_sudo,
                online_keys=online_keys,
                last_seen_map=last_seen_map,
                unread_count=per_conv_unread.get(str(conv.id), 0),
                last_msg=last_msg_map.get(conv.id),
                now=now,
            )
            for conv in conversations
        ]

        return Response({
            'conversations': results,
            'total_unread_count': total_unread,
        })

    def post(self, request):
        profile, my_key, viewer_is_sudo = self._actor(request)
        now = timezone.now()
        _touch_presence(profile, now=now)
        data = request.data or {}

        conv_type = str(data.get('conversation_type') or CHAT_CONVERSATION_TYPE_DIRECT).strip().lower()
        if conv_type not in (CHAT_CONVERSATION_TYPE_DIRECT, CHAT_CONVERSATION_TYPE_GROUP):
            return Response(
                {'detail': 'نوع المحادثة غير صالح. المسموح: direct أو group.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        online_keys, last_seen_map = _build_presence_maps(now, viewer_is_sudo)

        if conv_type == CHAT_CONVERSATION_TYPE_DIRECT:
            target_id = (
                data.get('target_user_id')
                or data.get('user_id')
                or data.get('peer_id')
                or (data.get('member_ids')[0] if isinstance(data.get('member_ids'), list) and data.get('member_ids') else None)
            )
            target = _resolve_chat_user(target_id)
            if target is None or (not target.is_active and not is_sudo_profile(target)):
                return Response({'detail': 'المستخدم المحدد غير موجود أو غير نشط.'}, status=status.HTTP_400_BAD_REQUEST)
            if not viewer_is_sudo and is_sudo_profile(target):
                return Response({'detail': 'المستخدم المحدد غير موجود.'}, status=status.HTTP_400_BAD_REQUEST)
            if chat_user_key(target) == my_key:
                return Response({'detail': 'لا يمكن إنشاء محادثة مباشرة مع نفسك.'}, status=status.HTTP_400_BAD_REQUEST)

            conv, created = _get_or_create_direct_conversation(profile, target, now=now)
            last_msg = conv.messages.order_by('-created_at', '-id').first()
            mem = ChatMembership.objects.filter(conversation=conv, user_key=my_key).first()
            unread = 0
            if mem:
                per_conv, _ = _compute_unread_counts([mem], my_key)
                unread = per_conv.get(str(conv.id), 0)
            payload = _serialize_conversation(
                conv,
                viewer_key=my_key,
                viewer_is_sudo=viewer_is_sudo,
                online_keys=online_keys,
                last_seen_map=last_seen_map,
                unread_count=unread,
                last_msg=last_msg,
                now=now,
            )
            return Response(payload, status=status.HTTP_201_CREATED if created else status.HTTP_200_OK)

        # Group conversation creation
        title = str(data.get('title') or '').strip()
        if not title:
            return Response({'detail': 'يرجى إدخال اسم الجروب.'}, status=status.HTTP_400_BAD_REQUEST)

        raw_member_ids = data.get('member_ids') or []
        if not isinstance(raw_member_ids, list):
            return Response({'detail': 'قائمة الأعضاء يجب أن تكون مصفوفة.'}, status=status.HTTP_400_BAD_REQUEST)

        resolved_members = []
        seen_keys = {my_key}
        for mid in raw_member_ids:
            u = _resolve_chat_user(mid)
            if u is None or (not u.is_active and not is_sudo_profile(u)):
                continue
            if not viewer_is_sudo and is_sudo_profile(u):
                continue
            ukey = chat_user_key(u)
            if ukey and ukey not in seen_keys:
                seen_keys.add(ukey)
                resolved_members.append(u)

        actor_fk = safe_actor_profile(request)
        with transaction.atomic():
            conv = ChatConversation.objects.create(
                conversation_type=CHAT_CONVERSATION_TYPE_GROUP,
                title=title[:150],
                direct_key=None,
                created_by=actor_fk,
                created_by_key=my_key,
                created_by_name=safe_actor_name(profile),
                last_message_at=now,
            )
            ChatMembership.objects.create(
                conversation=conv,
                user=actor_fk,
                user_key=my_key,
                user_name=safe_actor_name(profile),
                is_admin=True,
                last_read_at=now,
            )
            for member_prof in resolved_members:
                ChatMembership.objects.create(
                    conversation=conv,
                    user=member_prof,
                    user_key=chat_user_key(member_prof),
                    user_name=safe_actor_name(member_prof),
                    is_admin=False,
                    last_read_at=None,
                )

        payload = _serialize_conversation(
            conv,
            viewer_key=my_key,
            viewer_is_sudo=viewer_is_sudo,
            online_keys=online_keys,
            last_seen_map=last_seen_map,
            unread_count=0,
            last_msg=None,
            now=now,
        )
        return Response(payload, status=status.HTTP_201_CREATED)


class ChatConversationDetailView(BaseChatAPIView):
    """GET / PATCH /api/chat/conversations/<pk>/ — تفاصيل المحادثة أو تعديل اسم الجروب."""

    def _get_conversation_for_actor(self, pk, my_key, viewer_is_sudo):
        conv = get_object_or_404(ChatConversation, pk=pk)
        mem = ChatMembership.objects.filter(conversation=conv, user_key=my_key).first()
        if mem is None and not viewer_is_sudo:
            return conv, None, Response(
                {'detail': 'ليس لديك صلاحية الوصول إلى هذه المحادثة.'},
                status=status.HTTP_403_FORBIDDEN,
            )
        return conv, mem, None

    def get(self, request, pk):
        profile, my_key, viewer_is_sudo = self._actor(request)
        conv, mem, err = self._get_conversation_for_actor(pk, my_key, viewer_is_sudo)
        if err:
            return err
        now = timezone.now()
        online_keys, last_seen_map = _build_presence_maps(now, viewer_is_sudo)
        unread = 0
        if mem:
            per_conv, _ = _compute_unread_counts([mem], my_key)
            unread = per_conv.get(str(conv.id), 0)
        last_msg = conv.messages.order_by('-created_at', '-id').first()
        return Response(
            _serialize_conversation(
                conv,
                viewer_key=my_key,
                viewer_is_sudo=viewer_is_sudo,
                online_keys=online_keys,
                last_seen_map=last_seen_map,
                unread_count=unread,
                last_msg=last_msg,
                now=now,
            )
        )

    def patch(self, request, pk):
        profile, my_key, viewer_is_sudo = self._actor(request)
        conv, mem, err = self._get_conversation_for_actor(pk, my_key, viewer_is_sudo)
        if err:
            return err
        if conv.conversation_type != CHAT_CONVERSATION_TYPE_GROUP:
            return Response({'detail': 'يمكن تعديل الاسم للجروبات فقط.'}, status=status.HTTP_400_BAD_REQUEST)
        if not (viewer_is_sudo or conv.created_by_key == my_key or (mem and mem.is_admin)):
            return Response({'detail': 'تعديل بيانات الجروب متاح لمنشئ الجروب أو المشرف فقط.'}, status=status.HTTP_403_FORBIDDEN)

        title = str((request.data or {}).get('title') or '').strip()
        if not title:
            return Response({'detail': 'اسم الجروب لا يمكن أن يكون فارغاً.'}, status=status.HTTP_400_BAD_REQUEST)
        conv.title = title[:150]
        conv.save(update_fields=['title', 'updated_at'])

        now = timezone.now()
        online_keys, last_seen_map = _build_presence_maps(now, viewer_is_sudo)
        last_msg = conv.messages.order_by('-created_at', '-id').first()
        return Response(
            _serialize_conversation(
                conv,
                viewer_key=my_key,
                viewer_is_sudo=viewer_is_sudo,
                online_keys=online_keys,
                last_seen_map=last_seen_map,
                unread_count=0,
                last_msg=last_msg,
                now=now,
            )
        )


class ChatConversationMembersView(BaseChatAPIView):
    """POST /api/chat/conversations/<pk>/members/ — إضافة عضو أو أكثر إلى جروب."""

    def post(self, request, pk):
        profile, my_key, viewer_is_sudo = self._actor(request)
        conv = get_object_or_404(ChatConversation, pk=pk)
        if conv.conversation_type != CHAT_CONVERSATION_TYPE_GROUP:
            return Response({'detail': 'إضافة الأعضاء متاحة للجروبات فقط.'}, status=status.HTTP_400_BAD_REQUEST)

        mem = ChatMembership.objects.filter(conversation=conv, user_key=my_key).first()
        if not (viewer_is_sudo or conv.created_by_key == my_key or (mem and mem.is_admin)):
            return Response({'detail': 'إضافة الأعضاء متاحة لمنشئ الجروب أو المشرف فقط.'}, status=status.HTTP_403_FORBIDDEN)

        data = request.data or {}
        ids = []
        if data.get('user_id'):
            ids.append(data.get('user_id'))
        if isinstance(data.get('user_ids'), list):
            ids.extend(data.get('user_ids'))
        if isinstance(data.get('member_ids'), list):
            ids.extend(data.get('member_ids'))

        if not ids:
            return Response({'detail': 'يرجى تحديد عضو واحد على الأقل للإضافة.'}, status=status.HTTP_400_BAD_REQUEST)

        added = 0
        for uid in ids:
            target = _resolve_chat_user(uid)
            if target is None or (not target.is_active and not is_sudo_profile(target)):
                continue
            if not viewer_is_sudo and is_sudo_profile(target):
                continue
            tkey = chat_user_key(target)
            _, created = ChatMembership.objects.get_or_create(
                conversation=conv,
                user_key=tkey,
                defaults={
                    'user': target,
                    'user_name': safe_actor_name(target),
                    'is_admin': False,
                    'last_read_at': None,
                },
            )
            if created:
                added += 1

        now = timezone.now()
        online_keys, last_seen_map = _build_presence_maps(now, viewer_is_sudo)
        last_msg = conv.messages.order_by('-created_at', '-id').first()
        payload = _serialize_conversation(
            conv,
            viewer_key=my_key,
            viewer_is_sudo=viewer_is_sudo,
            online_keys=online_keys,
            last_seen_map=last_seen_map,
            unread_count=0,
            last_msg=last_msg,
            now=now,
        )
        payload['added_count'] = added
        return Response(payload, status=status.HTTP_200_OK)


def _remove_member_from_group(request, conv, target_identifier):
    profile = getattr(request, 'user_profile', None) or resolve_request_user_profile(request)
    my_key = chat_user_key(profile)
    viewer_is_sudo = is_sudo_profile(profile)

    if conv.conversation_type != CHAT_CONVERSATION_TYPE_GROUP:
        return Response({'detail': 'إزالة الأعضاء متاحة للجروبات فقط.'}, status=status.HTTP_400_BAD_REQUEST)

    target_prof = _resolve_chat_user(target_identifier)
    target_key = chat_user_key(target_prof) if target_prof else str(target_identifier or '').strip()
    if not target_key:
        return Response({'detail': 'يرجى تحديد العضو المراد إزالته.'}, status=status.HTTP_400_BAD_REQUEST)

    actor_mem = ChatMembership.objects.filter(conversation=conv, user_key=my_key).first()
    is_self = target_key == my_key
    can_remove = bool(
        is_self
        or viewer_is_sudo
        or conv.created_by_key == my_key
        or (actor_mem and actor_mem.is_admin)
    )
    if not can_remove:
        return Response({'detail': 'ليس لديك صلاحية إزالة هذا العضو من الجروب.'}, status=status.HTTP_403_FORBIDDEN)

    target_mem = ChatMembership.objects.filter(conversation=conv, user_key=target_key).first()
    if target_mem is None:
        return Response({'detail': 'العضو غير موجود في هذا الجروب.'}, status=status.HTTP_404_NOT_FOUND)

    target_mem.delete()

    # Ensure at least one admin remains if the group still has members
    if not ChatMembership.objects.filter(conversation=conv, is_admin=True).exists():
        first_remaining = ChatMembership.objects.filter(conversation=conv).order_by('joined_at', 'id').first()
        if first_remaining is not None:
            first_remaining.is_admin = True
            first_remaining.save(update_fields=['is_admin'])

    now = timezone.now()
    online_keys, last_seen_map = _build_presence_maps(now, viewer_is_sudo)
    last_msg = conv.messages.order_by('-created_at', '-id').first()
    payload = _serialize_conversation(
        conv,
        viewer_key=my_key,
        viewer_is_sudo=viewer_is_sudo,
        online_keys=online_keys,
        last_seen_map=last_seen_map,
        unread_count=0,
        last_msg=last_msg,
        now=now,
    )
    payload['removed_user_key'] = target_key
    return Response(payload, status=status.HTTP_200_OK)


class ChatConversationMemberDeleteView(BaseChatAPIView):
    """DELETE /api/chat/conversations/<pk>/members/<member_key>/ — إزالة عضو من الجروب."""

    def delete(self, request, pk, member_key):
        conv = get_object_or_404(ChatConversation, pk=pk)
        return _remove_member_from_group(request, conv, member_key)


class ChatConversationRemoveMemberView(BaseChatAPIView):
    """POST /api/chat/conversations/<pk>/remove-member/ — إزالة عضو من الجروب عبر body."""

    def post(self, request, pk):
        conv = get_object_or_404(ChatConversation, pk=pk)
        data = request.data or {}
        target_id = data.get('user_id') or data.get('user_key') or data.get('member_id')
        return _remove_member_from_group(request, conv, target_id)


class ChatConversationLeaveView(BaseChatAPIView):
    """POST /api/chat/conversations/<pk>/leave/ — مغادرة الجروب."""

    def post(self, request, pk):
        profile, my_key, _ = self._actor(request)
        conv = get_object_or_404(ChatConversation, pk=pk)
        return _remove_member_from_group(request, conv, my_key)


# ---------------------------------------------------------------------------
# Messages inside a conversation
# ---------------------------------------------------------------------------
class ChatConversationMessagesView(BaseChatAPIView):
    """
    GET  /api/chat/conversations/<pk>/messages/ — استرجاع رسائل المحادثة (مع إخفاء محتوى وروابط المحذوفات).
    POST /api/chat/conversations/<pk>/messages/ — إرسال رسالة (نص / صورة / ريكورد بحد أقصى 120 ثانية).
    """

    def get(self, request, pk):
        profile, my_key, viewer_is_sudo = self._actor(request)
        conv = get_object_or_404(ChatConversation, pk=pk)
        mem = ChatMembership.objects.filter(conversation=conv, user_key=my_key).first()
        if mem is None and not viewer_is_sudo:
            return Response(
                {'detail': 'ليس لديك صلاحية الاطلاع على هذه المحادثة.'},
                status=status.HTTP_403_FORBIDDEN,
            )

        now = timezone.now()
        _touch_presence(profile, now=now)

        qs = ChatMessage.objects.filter(conversation=conv).order_by('created_at', 'id')
        after_id = request.query_params.get('after_id')
        if after_id and str(after_id).isdigit():
            qs = qs.filter(id__gt=int(after_id))

        before_id = request.query_params.get('before_id')
        if before_id and str(before_id).isdigit():
            qs = qs.filter(id__lt=int(before_id))

        try:
            limit = int(request.query_params.get('limit') or 150)
        except (TypeError, ValueError):
            limit = 150
        limit = max(1, min(limit, 300))

        # Take the latest `limit` messages while returning them in chronological order
        total_count = qs.count()
        if total_count > limit and not after_id:
            qs = qs[total_count - limit:]

        messages = [
            _serialize_message(m, viewer_key=my_key, viewer_is_sudo=viewer_is_sudo, now=now)
            for m in qs
        ]
        return Response({
            'conversation_id': conv.id,
            'messages': messages,
            'has_more': total_count > limit and not after_id,
        })

    def post(self, request, pk):
        profile, my_key, viewer_is_sudo = self._actor(request)
        conv = get_object_or_404(ChatConversation, pk=pk)
        mem = ChatMembership.objects.filter(conversation=conv, user_key=my_key).first()
        if mem is None:
            if viewer_is_sudo:
                mem, _ = ChatMembership.objects.get_or_create(
                    conversation=conv,
                    user_key=my_key,
                    defaults={
                        'user': safe_actor_profile(request),
                        'user_name': safe_actor_name(profile),
                        'is_admin': True,
                    },
                )
            else:
                return Response(
                    {'detail': 'لا يمكنك الإرسال في محادثة لست عضواً بها.'},
                    status=status.HTTP_403_FORBIDDEN,
                )

        data = request.data or {}
        message_type = str(data.get('message_type') or CHAT_MESSAGE_TYPE_TEXT).strip().lower()
        if message_type not in (CHAT_MESSAGE_TYPE_TEXT, CHAT_MESSAGE_TYPE_IMAGE, CHAT_MESSAGE_TYPE_VOICE):
            return Response(
                {'detail': 'نوع الرسالة غير صالح. المسموح: text أو image أو voice.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        content = str(data.get('content') or '').strip()
        media_url = str(data.get('media_url') or '').strip()
        media_storage_key = str(data.get('media_storage_key') or '').strip()
        raw_duration = data.get('audio_duration_seconds')
        duration_val = None

        if raw_duration not in (None, ''):
            try:
                duration_val = int(round(float(raw_duration)))
            except (TypeError, ValueError):
                return Response(
                    {'detail': 'مدة التسجيل الصوتي يجب أن تكون رقماً صحيحاً بالثواني.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            if duration_val < 0:
                return Response(
                    {'detail': 'مدة التسجيل الصوتي غير صالحة.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            if duration_val > CHAT_MAX_VOICE_DURATION_SECONDS:
                return Response(
                    {'detail': f'الحد الأقصى للرسالة الصوتية هو دقيقتين ({CHAT_MAX_VOICE_DURATION_SECONDS} ثانية) فقط.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )

        if message_type == CHAT_MESSAGE_TYPE_TEXT:
            if not content:
                return Response({'detail': 'لا يمكن إرسال رسالة نصية فارغة.'}, status=status.HTTP_400_BAD_REQUEST)
        elif message_type == CHAT_MESSAGE_TYPE_IMAGE:
            if not media_url:
                return Response({'detail': 'يجب رفع الصورة أولاً قبل إرسال رسالة صورة.'}, status=status.HTTP_400_BAD_REQUEST)
        elif message_type == CHAT_MESSAGE_TYPE_VOICE:
            if not media_url:
                return Response({'detail': 'يجب رفع ملف الريكورد الصوتي أولاً.'}, status=status.HTTP_400_BAD_REQUEST)
            if duration_val is None or duration_val <= 0:
                duration_val = 1

        now = timezone.now()
        try:
            with transaction.atomic():
                msg = ChatMessage.objects.create(
                    conversation=conv,
                    sender=safe_actor_profile(request),
                    sender_key=my_key,
                    sender_name=safe_actor_name(profile),
                    message_type=message_type,
                    content=content,
                    media_url=media_url,
                    media_storage_key=media_storage_key[:255],
                    audio_duration_seconds=duration_val if message_type == CHAT_MESSAGE_TYPE_VOICE else None,
                )
                ChatConversation.objects.filter(pk=conv.pk).update(
                    last_message_at=msg.created_at,
                    updated_at=msg.created_at,
                )
                ChatMembership.objects.filter(pk=mem.pk).update(last_read_at=msg.created_at)
        except ValidationError as exc:
            return Response(
                {'detail': format_validation_error(exc)},
                status=status.HTTP_400_BAD_REQUEST,
            )

        _touch_presence(profile, clear_typing=True, now=now)
        return Response(
            _serialize_message(msg, viewer_key=my_key, viewer_is_sudo=viewer_is_sudo, now=now),
            status=status.HTTP_201_CREATED,
        )


class ChatConversationMarkReadView(BaseChatAPIView):
    """POST /api/chat/conversations/<pk>/mark-read/ — تعليم رسائل المحادثة كمقروءة."""

    def post(self, request, pk):
        profile, my_key, viewer_is_sudo = self._actor(request)
        conv = get_object_or_404(ChatConversation, pk=pk)
        mem = ChatMembership.objects.filter(conversation=conv, user_key=my_key).first()
        if mem is None:
            if not viewer_is_sudo:
                return Response({'detail': 'لست عضواً في هذه المحادثة.'}, status=status.HTTP_403_FORBIDDEN)
            return Response({'conversation_id': conv.id, 'unread_count': 0, 'total_unread_count': 0})

        now = timezone.now()
        mem.last_read_at = now
        mem.save(update_fields=['last_read_at'])
        _touch_presence(profile, now=now)

        memberships = list(ChatMembership.objects.filter(user_key=my_key))
        _, total_unread = _compute_unread_counts(memberships, my_key)
        return Response({
            'conversation_id': conv.id,
            'last_read_at': now.isoformat(),
            'unread_count': 0,
            'total_unread_count': total_unread,
        })


# ---------------------------------------------------------------------------
# Delete message (2-hour owner window + 48-hour Sudo soft-delete retention)
# ---------------------------------------------------------------------------
class ChatMessageDetailView(BaseChatAPIView):
    """DELETE /api/chat/messages/<pk>/ — حذف الرسالة وفق سياسة الساعتين + 48 ساعة Soft Delete."""

    def delete(self, request, pk):
        profile, my_key, viewer_is_sudo = self._actor(request)
        msg = get_object_or_404(ChatMessage.objects.select_related('conversation'), pk=pk)
        now = timezone.now()

        if not viewer_is_sudo:
            if msg.sender_key != my_key:
                return Response(
                    {'detail': 'لا يمكنك حذف رسالة قام بإرسالها مستخدم آخر.'},
                    status=status.HTTP_403_FORBIDDEN,
                )
            elapsed = now - msg.created_at
            if elapsed > timedelta(hours=CHAT_SENDER_DELETE_WINDOW_HOURS):
                return Response(
                    {'detail': 'انتهت مهلة حذف الرسالة المسموحة خلال ساعتين.'},
                    status=status.HTTP_403_FORBIDDEN,
                )

        hard_delete_flag = parse_bool_flag(
            request.query_params.get('hard_delete', (request.data or {}).get('hard_delete')),
            default=False,
        )

        if hard_delete_flag:
            if not viewer_is_sudo:
                return Response(
                    {'detail': 'المسح الفوري النهائي متاح لحساب Sudo فقط.'},
                    status=status.HTTP_403_FORBIDDEN,
                )
            storage_key = (msg.media_storage_key or '').strip()
            if storage_key:
                delete_object_by_key(storage_key)
            msg_id = msg.id
            msg.delete()
            return Response(
                {'id': msg_id, 'deleted': True, 'hard_deleted': True},
                status=status.HTTP_200_OK,
            )

        # Soft Delete (48-hour retention for Sudo audit before permanent R2 + DB purge)
        if not msg.is_deleted:
            msg.is_deleted = True
            msg.deleted_at = now
            msg.deleted_by = safe_actor_profile(request)
            msg.deleted_by_key = my_key
            msg.deleted_by_name = safe_actor_name(profile)
            msg.purge_after = now + timedelta(hours=CHAT_SOFT_DELETE_RETENTION_HOURS)
            msg.save(
                update_fields=[
                    'is_deleted',
                    'deleted_at',
                    'deleted_by',
                    'deleted_by_key',
                    'deleted_by_name',
                    'purge_after',
                ]
            )

        payload = _serialize_message(msg, viewer_key=my_key, viewer_is_sudo=viewer_is_sudo, now=now)
        payload['purge_after'] = msg.purge_after.isoformat() if msg.purge_after else None
        return Response(payload, status=status.HTTP_200_OK)


class ChatDeletedAuditView(BaseChatAPIView):
    """GET /api/chat/deleted-audit/ — سجل الرسائل والوسائط المحذوفة خلال مهلة 48 ساعة (Sudo فقط)."""

    def get(self, request):
        profile, my_key, viewer_is_sudo = self._actor(request)
        if not viewer_is_sudo:
            return Response(
                {'detail': 'سجل الرسائل المحذوفة مخصص لحساب الإدارة العليا (Sudo) فقط.'},
                status=status.HTTP_403_FORBIDDEN,
            )

        now = timezone.now()
        # نظّف المنتهي أولاً قبل العرض لضمان عدم إرجاع أي رسالة تخطت الـ 48 ساعة.
        purge_expired_deleted_chat_messages(now=now)

        qs = (
            ChatMessage.objects.select_related('conversation')
            .filter(is_deleted=True)
            .filter(Q(purge_after__isnull=True) | Q(purge_after__gt=now))
            .order_by('-deleted_at', '-id')
        )
        items = [_serialize_deleted_audit_message(m, now=now) for m in qs[:200]]
        return Response({
            'count': len(items),
            'retention_hours': CHAT_SOFT_DELETE_RETENTION_HOURS,
            'deleted_messages': items,
        })


# ---------------------------------------------------------------------------
# Media Upload (Images + Voice Notes -> R2 / Local fallback)
# ---------------------------------------------------------------------------
class ChatUploadMediaView(BaseChatAPIView):
    """POST /api/chat/upload-media/ — رفع صورة (<=5MB) أو ريكورد صوتي (<=5MB و <=120 ثانية)."""

    parser_classes = [MultiPartParser, FormParser]

    def post(self, request):
        profile, _, _ = self._actor(request)
        _touch_presence(profile)

        uploaded_file = (
            request.FILES.get('file')
            or request.FILES.get('media')
            or request.FILES.get('image')
            or request.FILES.get('audio')
            or request.FILES.get('voice')
        )
        if uploaded_file is None:
            return Response({'detail': 'يرجى إرفاق ملف صورة أو تسجيل صوتي.'}, status=status.HTTP_400_BAD_REQUEST)

        raw_type = str(
            request.data.get('media_type')
            or request.data.get('message_type')
            or ''
        ).strip().lower()
        if not raw_type:
            ct = str(getattr(uploaded_file, 'content_type', '') or '').lower()
            raw_type = CHAT_MESSAGE_TYPE_VOICE if (ct.startswith('audio/') or 'webm' in ct or 'ogg' in ct) else CHAT_MESSAGE_TYPE_IMAGE
        if raw_type == 'audio':
            raw_type = CHAT_MESSAGE_TYPE_VOICE

        raw_duration = request.data.get('audio_duration_seconds')
        duration_val = None
        if raw_duration not in (None, ''):
            try:
                duration_val = int(round(float(raw_duration)))
            except (TypeError, ValueError):
                return Response({'detail': 'مدة الريكورد غير صالحة.'}, status=status.HTTP_400_BAD_REQUEST)
            if duration_val > CHAT_MAX_VOICE_DURATION_SECONDS:
                return Response(
                    {'detail': f'الحد الأقصى للرسالة الصوتية هو دقيقتين ({CHAT_MAX_VOICE_DURATION_SECONDS} ثانية) فقط.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )

        try:
            uploaded = upload_chat_media_file(uploaded_file, media_kind=raw_type)
        except ValidationError as exc:
            return Response(
                {'detail': format_validation_error(exc)},
                status=status.HTTP_400_BAD_REQUEST,
            )
        except ImproperlyConfigured as exc:
            return Response(
                {'detail': str(exc)},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )

        return Response(
            {
                'media_url': uploaded['url'],
                'media_storage_key': uploaded['key'],
                'message_type': uploaded.get('message_type', raw_type),
                'size': uploaded.get('size', 0),
                'content_type': uploaded.get('content_type', ''),
                'audio_duration_seconds': duration_val,
            },
            status=status.HTTP_201_CREATED,
        )


class ChatLocalMediaServeView(APIView):
    """GET /api/chat/local-media/<key> — تقديم وسائط الشات في بيئة التطوير المحلية بدون R2."""

    permission_classes = [AllowAny]

    def get(self, request, key):
        local_path = resolve_local_chat_media_path(key)
        if local_path is None or not local_path.is_file():
            raise Http404
        content_type, _ = mimetypes.guess_type(str(local_path))
        return FileResponse(open(local_path, 'rb'), content_type=content_type or 'application/octet-stream')


# ---------------------------------------------------------------------------
# Ring / Nudge (30-second Cooldown)
# ---------------------------------------------------------------------------
class ChatRingCreateView(BaseChatAPIView):
    """POST /api/chat/ring/ — إرسال رنة فورية لمستخدم مع Cooldown 30 ثانية."""

    def post(self, request):
        profile, my_key, viewer_is_sudo = self._actor(request)
        now = timezone.now()
        _touch_presence(profile, now=now)

        data = request.data or {}
        conv = None
        target = None
        target_key = ''
        target_name = ''

        conversation_id = data.get('conversation_id')
        target_user_id = data.get('target_user_id') or data.get('user_id')

        if conversation_id:
            conv = get_object_or_404(ChatConversation, pk=conversation_id)
            if conv.conversation_type != CHAT_CONVERSATION_TYPE_DIRECT:
                return Response(
                    {'detail': 'خاصية الرنة متاحة في المحادثات المباشرة فقط.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            if not ChatMembership.objects.filter(conversation=conv, user_key=my_key).exists() and not viewer_is_sudo:
                return Response({'detail': 'لست عضواً في هذه المحادثة.'}, status=status.HTTP_403_FORBIDDEN)
            other_mem = conv.memberships.select_related('user').exclude(user_key=my_key).first()
            if other_mem is None:
                return Response({'detail': 'لا يوجد طرف آخر لإرسال الرنة إليه.'}, status=status.HTTP_400_BAD_REQUEST)
            target = other_mem.user
            target_key = other_mem.user_key
            target_name = safe_actor_name(target, fallback=other_mem.user_name or target_key)
        elif target_user_id:
            target = _resolve_chat_user(target_user_id)
            if target is None or (not target.is_active and not is_sudo_profile(target)):
                return Response({'detail': 'المستخدم المحدد غير موجود.'}, status=status.HTTP_400_BAD_REQUEST)
            if not viewer_is_sudo and is_sudo_profile(target):
                return Response({'detail': 'المستخدم المحدد غير موجود.'}, status=status.HTTP_400_BAD_REQUEST)
            target_key = chat_user_key(target)
            target_name = safe_actor_name(target)
            if target_key != my_key:
                conv, _ = _get_or_create_direct_conversation(profile, target, now=now)
        else:
            return Response(
                {'detail': 'يرجى تحديد target_user_id أو conversation_id لإرسال الرنة.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        if not target_key or target_key == my_key:
            return Response({'detail': 'لا يمكنك إرسال رنة لنفسك.'}, status=status.HTTP_400_BAD_REQUEST)

        # Enforce 30-second cooldown between same sender and same target
        cooldown_cutoff = now - timedelta(seconds=CHAT_RING_COOLDOWN_SECONDS)
        recent_ring = (
            ChatRing.objects.filter(
                sender_key=my_key,
                target_key=target_key,
                created_at__gt=cooldown_cutoff,
            )
            .order_by('-created_at')
            .first()
        )
        if recent_ring is not None:
            elapsed = (now - recent_ring.created_at).total_seconds()
            remaining = max(1, int(math.ceil(CHAT_RING_COOLDOWN_SECONDS - elapsed)))
            return Response(
                {
                    'detail': f'يرجى الانتظار {remaining} ثانية قبل إرسال رنة أخرى.',
                    'retry_after_seconds': remaining,
                },
                status=status.HTTP_429_TOO_MANY_REQUESTS,
            )

        ring = ChatRing.objects.create(
            conversation=conv,
            sender=safe_actor_profile(request),
            sender_key=my_key,
            sender_name=safe_actor_name(profile),
            target=target if (isinstance(target, UserProfile) and getattr(target, 'pk', None)) else None,
            target_key=target_key,
            target_name=target_name,
            expires_at=now + timedelta(seconds=CHAT_RING_EXPIRY_SECONDS),
        )

        return Response(
            {
                'id': ring.id,
                'conversation_id': ring.conversation_id,
                'sender_key': ring.sender_key,
                'sender_name': ring.sender_name,
                'target_key': ring.target_key,
                'target_name': ring.target_name,
                'cooldown_seconds': CHAT_RING_COOLDOWN_SECONDS,
                'expires_at': ring.expires_at.isoformat(),
                'created_at': ring.created_at.isoformat(),
            },
            status=status.HTTP_201_CREATED,
        )


class ChatRingDismissView(BaseChatAPIView):
    """POST /api/chat/ring/<pk>/dismiss/ — كتم وإيقاف الرنة عند المستلم فوراً."""

    def post(self, request, pk):
        profile, my_key, viewer_is_sudo = self._actor(request)
        ring = get_object_or_404(ChatRing, pk=pk)
        if ring.target_key != my_key and not viewer_is_sudo:
            return Response(
                {'detail': 'لا يمكنك كتم رنة غير موجهة إليك.'},
                status=status.HTTP_403_FORBIDDEN,
            )
        now = timezone.now()
        if not ring.is_dismissed:
            ring.is_dismissed = True
            ring.dismissed_at = now
            ring.save(update_fields=['is_dismissed', 'dismissed_at'])
        return Response({
            'id': ring.id,
            'is_dismissed': True,
            'dismissed_at': ring.dismissed_at.isoformat() if ring.dismissed_at else now.isoformat(),
        })


# ---------------------------------------------------------------------------
# Live Typing/Recording & Lightweight Pulse
# ---------------------------------------------------------------------------
class ChatTypingView(BaseChatAPIView):
    """POST /api/chat/typing/ — تحديث حالة (يكتب الآن / يسجّل ريكورد) بخفة فائقة."""

    def post(self, request):
        profile, my_key, _ = self._actor(request)
        data = request.data or {}
        mode = str(data.get('mode') or data.get('typing_mode') or '').strip().lower()
        if mode not in (CHAT_TYPING_MODE_IDLE, CHAT_TYPING_MODE_TYPING, CHAT_TYPING_MODE_RECORDING):
            return Response(
                {'detail': 'قيمة mode غير صالحة. المسموح: typing أو recording أو فارغ.'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        conv_id = data.get('conversation_id')
        if conv_id not in (None, ''):
            try:
                conv_id = int(conv_id)
            except (TypeError, ValueError):
                return Response({'detail': 'معرف المحادثة غير صالح.'}, status=status.HTTP_400_BAD_REQUEST)
        else:
            conv_id = None

        _touch_presence(profile, typing_conversation_id=conv_id, typing_mode=mode)
        return Response({'ok': True, 'mode': mode, 'conversation_id': conv_id})


class ChatPulseView(BaseChatAPIView):
    """
    GET /api/chat/pulse/ — استعلام نبض خفيف يُستدعى كل 4-5 ثواني:
    - يحدّث last_seen_at
    - يشغّل تنظيف المحذوفات المنتهية (48 ساعة) بشكل throttled كل 15 دقيقة
    - يرجّع total_unread_count + per_conversation_unread + latest_message_id
      + incoming_rings + online_user_keys + last_seen_map + typing_map
    """

    def get(self, request):
        profile, my_key, viewer_is_sudo = self._actor(request)
        now = timezone.now()
        _touch_presence(profile, now=now)

        # التنظيف التلقائي الخفيف للمحذوفات المنتهية بعد 48 ساعة (مقيّد كل 15 دقيقة)
        maybe_purge_expired_deleted_chat_messages(interval_seconds=900)

        memberships = list(ChatMembership.objects.filter(user_key=my_key))
        conv_ids = [m.conversation_id for m in memberships]
        per_conv_unread, total_unread = _compute_unread_counts(memberships, my_key)

        latest_msg = None
        if conv_ids:
            latest_msg = (
                ChatMessage.objects.filter(conversation_id__in=conv_ids, is_deleted=False)
                .order_by('-id')
                .first()
            )

        latest_message_payload = None
        if latest_msg is not None:
            latest_message_payload = {
                'id': latest_msg.id,
                'conversation_id': latest_msg.conversation_id,
                'sender_key': latest_msg.sender_key,
                'sender_name': latest_msg.sender_name or 'مستخدم',
                'message_type': latest_msg.message_type,
                'preview': _message_preview_text(latest_msg),
                'created_at': latest_msg.created_at.isoformat() if latest_msg.created_at else None,
            }

        # Incoming active rings for current user
        rings_qs = ChatRing.objects.filter(
            target_key=my_key,
            is_dismissed=False,
            expires_at__gt=now,
        ).order_by('-created_at')
        incoming_rings = [
            {
                'id': r.id,
                'conversation_id': r.conversation_id,
                'sender_key': r.sender_key,
                'sender_name': r.sender_name or 'مستخدم',
                'created_at': r.created_at.isoformat() if r.created_at else None,
                'expires_at': r.expires_at.isoformat() if r.expires_at else None,
            }
            for r in rings_qs
        ]

        # Online users & last seen map
        online_keys, last_seen_map = _build_presence_maps(now, viewer_is_sudo)

        # Active typing / recording within the last 6 seconds for caller's conversations
        typing_cutoff = now - timedelta(seconds=CHAT_TYPING_WINDOW_SECONDS)
        typing_map = {}
        if conv_ids:
            typing_qs = UserPresence.objects.filter(
                typing_conversation_id__in=conv_ids,
                typing_mode__in=[CHAT_TYPING_MODE_TYPING, CHAT_TYPING_MODE_RECORDING],
                typing_updated_at__gte=typing_cutoff,
            ).exclude(user_key=my_key)
            for p in typing_qs:
                cid = str(p.typing_conversation_id)
                typing_map.setdefault(cid, []).append({
                    'user_key': p.user_key,
                    'user_name': p.user_name or 'مستخدم',
                    'mode': p.typing_mode,
                })

        return Response({
            'total_unread_count': total_unread,
            'per_conversation_unread': per_conv_unread,
            'latest_message_id': latest_msg.id if latest_msg else None,
            'latest_message': latest_message_payload,
            'incoming_rings': incoming_rings,
            'online_user_keys': sorted(online_keys),
            'last_seen_map': last_seen_map,
            'typing_map': typing_map,
            'server_time': now.isoformat(),
        })
