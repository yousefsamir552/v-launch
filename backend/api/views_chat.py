from datetime import timedelta
import logging
import math
import mimetypes

from django.core.exceptions import ImproperlyConfigured, ValidationError
from django.db import IntegrityError, transaction
from django.db.models import Q
from django.http import FileResponse, Http404, HttpResponse
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import status
from rest_framework.parsers import FormParser, MultiPartParser
from rest_framework.response import Response
from rest_framework.views import APIView

from .audit_utils import get_client_ip, log_action
from .cache_version import attach_etag, build_etag, etag_matches, not_modified_response
from .storage_r2 import generate_thumbnail
from .models_auth import UserProfile
from .models_production import AuditLog, ModelItem
from .models_chat import (
    CHAT_ALLOWED_REACTION_EMOJIS,
    CHAT_BOT_ALERT_TOPIC_LABELS,
    CHAT_BOT_ALERT_TOPICS,
    CHAT_BOT_TOPIC_LOW_STOCK,
    CHAT_BOT_TOPIC_SHORTAGES,
    CHAT_BOT_TOPIC_STAGE_READY,
    CHAT_CONVERSATION_TYPE_DIRECT,
    CHAT_CONVERSATION_TYPE_GROUP,
    CHAT_DELETED_PLACEHOLDER,
    CHAT_MAX_VOICE_DURATION_SECONDS,
    CHAT_MESSAGE_TYPE_IMAGE,
    CHAT_MESSAGE_TYPE_MODEL_CARD,
    CHAT_MESSAGE_TYPE_TEXT,
    CHAT_MESSAGE_TYPE_VOICE,
    CHAT_ONLINE_WINDOW_SECONDS,
    CHAT_RING_COOLDOWN_SECONDS,
    CHAT_RING_EXPIRY_SECONDS,
    CHAT_SENDER_DELETE_WINDOW_HOURS,
    CHAT_SOFT_DELETE_RETENTION_HOURS,
    CHAT_SYSTEM_BOT_KEY,
    CHAT_SYSTEM_BOT_NAME,
    CHAT_TYPING_MODE_IDLE,
    CHAT_TYPING_MODE_RECORDING,
    CHAT_TYPING_MODE_TYPING,
    CHAT_TYPING_WINDOW_SECONDS,
    ChatConversation,
    ChatMembership,
    ChatMessage,
    ChatMessageAck,
    ChatMessageReaction,
    ChatRing,
    ChatSavedMessage,
    UserPresence,
    chat_user_key,
    is_media_storage_key_in_use,
    make_direct_conversation_key,
    maybe_purge_expired_deleted_chat_messages,
    purge_expired_deleted_chat_messages,
)
from .permissions import IsAuthenticatedProfile
from .serializers import get_ext_id, resolve_by_id
from .services_push import send_push_to_owner, send_push_to_owners
from .storage_r2 import (
    delete_chat_media_object,
    is_valid_chat_media_url,
    is_valid_chat_storage_key,
    resolve_local_chat_media_path,
    upload_chat_media_file,
)
from .throttles import ChatRingRateThrottle, ChatUploadRateThrottle
from .views_common import (
    format_validation_error,
    is_sudo_profile,
    parse_bool_flag,
    resolve_request_user_profile,
    safe_actor_name,
    safe_actor_profile,
)

logger = logging.getLogger(__name__)

CHAT_AUDIT_SECTION = 'الرسائل والشات'

MODEL_VIEW_PERM_KEYS = (
    'design_view',
    'design_edit',
    'cutting_view',
    'cutting_edit',
    'qc_view',
    'qc_edit',
    'printing_view',
    'printing_edit',
    'sewing_view',
    'sewing_edit',
    'assembly_packaging_view',
    'assembly_packaging_edit',
    'production_warehouse_view',
    'production_warehouse_edit',
    'models_tracking_view',
    'models_tracking_edit',
    'dozens_packing',
    'finished_goods_warehouse',
    'readiness_print',
    'readiness_sewing',
    'readiness_finishing',
    'readiness_ironing',
    'readiness_packaging',
    'readiness_dest',
    'previous_models_view',
    'model_stage_rollback',
    'model_secondary_requirements',
    'executive_dashboard',
    'reports_view',
    'manage_permissions',
)

LOW_STOCK_ALERT_PERM_KEYS = (
    'fabric_warehouse_view',
    'fabric_warehouse_edit',
    'accessories_warehouse_view',
    'accessories_warehouse_edit',
    'assembly_packaging_view',
    'assembly_packaging_edit',
    'purchase_requests_view',
    'purchase_requests_edit',
    'executive_dashboard',
    'reports_view',
    'manage_permissions',
)


def _profile_can_view_models(profile) -> bool:
    """هل يملك المستخدم صلاحية الاطلاع على بيانات الموديلات لإرفاق كارت موديل في الشات؟"""
    if profile is None:
        return False
    if is_sudo_profile(profile):
        return True
    return any(profile.has_perm(k) for k in MODEL_VIEW_PERM_KEYS)


def _profile_can_subscribe_bot_topic(profile, topic: str) -> bool:
    """التحقق من صلاحية القسم المقابل قبل الاشتراك في تنبيهات بوت المصنع."""
    if profile is None:
        return False
    if is_sudo_profile(profile):
        return True
    if profile.has_perm('manage_permissions') or profile.has_perm('executive_dashboard'):
        return True
    if topic == CHAT_BOT_TOPIC_LOW_STOCK:
        return any(profile.has_perm(k) for k in LOW_STOCK_ALERT_PERM_KEYS)
    if topic in (CHAT_BOT_TOPIC_SHORTAGES, CHAT_BOT_TOPIC_STAGE_READY):
        return _profile_can_view_models(profile)
    return False


def _is_active_group_admin(conv, mem, my_key: str, viewer_is_sudo: bool) -> bool:
    """يشترط عضوية فعلية في الجروب (mem is not None) لغير Sudo لمنع استيلاء المنشئ السابق."""
    if viewer_is_sudo:
        return True
    if mem is None:
        return False
    return bool(mem.is_admin or conv.created_by_key == my_key)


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


def _member_display_name(mem: ChatMembership) -> str:
    prof = getattr(mem, 'user', None)
    if prof is not None:
        return (prof.real_name or prof.username or mem.user_name or mem.user_key or 'مستخدم').strip()
    return (mem.user_name or mem.user_key or 'مستخدم').strip()


def _message_mentions_user(msg_mentions_all: bool, msg_mentioned_keys, user_key: str) -> bool:
    if msg_mentions_all:
        return True
    if not user_key or not msg_mentioned_keys:
        return False
    return str(user_key) in [str(k) for k in msg_mentioned_keys]


def _compute_unread_stats(memberships, my_key: str) -> dict:
    """
    Computes unread counts and unread mention counts across conversations,
    separating muted vs unmuted conversations in a 100% SQLite + PostgreSQL safe way.
    """
    per_conv = {}
    per_conv_mentions = {}
    muted_conv_ids = []
    total = 0
    unmuted_total = 0
    muted_total = 0
    total_mentions = 0

    for mem in memberships:
        if mem.is_muted:
            muted_conv_ids.append(mem.conversation_id)
        qs = ChatMessage.objects.filter(
            conversation_id=mem.conversation_id,
            is_deleted=False,
        ).exclude(sender_key=my_key)
        if mem.last_read_at is not None:
            qs = qs.filter(created_at__gt=mem.last_read_at)

        rows = list(qs.values_list('mentions_all', 'mentioned_user_keys'))
        cnt = len(rows)
        mention_cnt = sum(
            1 for m_all, m_keys in rows if _message_mentions_user(bool(m_all), m_keys, my_key)
        )
        cid_str = str(mem.conversation_id)
        per_conv[cid_str] = cnt
        per_conv_mentions[cid_str] = mention_cnt
        total += cnt
        total_mentions += mention_cnt
        if mem.is_muted:
            muted_total += cnt
        else:
            unmuted_total += cnt

    return {
        'per_conv_unread': per_conv,
        'per_conv_mentions': per_conv_mentions,
        'total_unread': total,
        'unmuted_unread': unmuted_total,
        'muted_unread': muted_total,
        'total_unread_mentions': total_mentions,
        'muted_conv_ids': muted_conv_ids,
    }


def _compute_unread_counts(memberships, my_key: str):
    """Computes (per_conversation_unread_dict, total_unread_count) accurately."""
    stats = _compute_unread_stats(memberships, my_key)
    return stats['per_conv_unread'], stats['total_unread']


def _build_model_card_snapshot(model_id_raw, fallback_snapshot=None):
    """
    Resolves a ModelItem by client_id, integer pk, or model_code and builds a canonical
    snapshot dict for `message_type='model_card'`.
    Returns `(attached_model_id, snapshot_dict)` or `(None, None)` if invalid.
    """
    model_obj = None
    if model_id_raw not in (None, ''):
        model_obj = resolve_by_id(ModelItem, model_id_raw)
        if model_obj is not None:
            model_obj = (
                ModelItem.objects.select_related('factory')
                .filter(pk=model_obj.pk, is_deleted=False)
                .first()
            )
        if model_obj is None:
            model_obj = (
                ModelItem.objects.select_related('factory')
                .filter(model_code__iexact=str(model_id_raw).strip(), is_deleted=False)
                .first()
            )

    if model_obj is not None:
        ext_id = get_ext_id(model_obj)
        factory_name = model_obj.factory.name if model_obj.factory else ''
        factory_id = get_ext_id(model_obj.factory) if model_obj.factory else None
        description = (model_obj.design_notes or model_obj.model_type or '').strip()
        snapshot = {
            'id': ext_id,
            'model_pk': model_obj.pk,
            'model_code': model_obj.model_code or '',
            'image': model_obj.image or '',
            'factory_id': factory_id,
            'factory_name': factory_name,
            'status': model_obj.status or '',
            'model_type': model_obj.model_type or '',
            'description': description[:500],
        }
        return ext_id, snapshot

    if isinstance(fallback_snapshot, dict) and str(fallback_snapshot.get('model_code') or '').strip():
        mid = str(model_id_raw or fallback_snapshot.get('id') or '').strip()
        snapshot = {
            'id': mid,
            'model_pk': fallback_snapshot.get('model_pk'),
            'model_code': str(fallback_snapshot.get('model_code') or '').strip(),
            'image': str(fallback_snapshot.get('image') or '').strip(),
            'factory_id': fallback_snapshot.get('factory_id'),
            'factory_name': str(fallback_snapshot.get('factory_name') or '').strip(),
            'status': str(fallback_snapshot.get('status') or '').strip(),
            'model_type': str(fallback_snapshot.get('model_type') or '').strip(),
            'description': str(fallback_snapshot.get('description') or '').strip()[:500],
        }
        return mid, snapshot

    return None, None


def _normalize_bot_alert_topics(raw) -> list:
    """Normalizes a list of bot alert topics to unique valid keys in canonical order."""
    if not isinstance(raw, (list, tuple, set)):
        return []
    seen = set()
    cleaned = []
    for item in raw:
        key = str(item or '').strip().lower()
        if key in CHAT_BOT_ALERT_TOPICS and key not in seen:
            seen.add(key)
            cleaned.append(key)
    return cleaned


def emit_chat_bot_alert(topic: str, content: str, model_item=None) -> list:
    """
    دالة مساعدة خفيفة وآمنة لبوت التنبيهات التلقائي (🤖 بوت المصنع):
    مُغلّفة بالكامل بـ try/except حتى لا تعطل أي عملية إنتاجية أبداً.
    تُرسل رسالة تلقائية في كل جروب مشترك في `topic` مع إرفاق `attached_model_snapshot`
    تلقائياً إذا كان التنبيه يخص موديلاً.
    """
    try:
        clean_topic = str(topic or '').strip().lower()
        clean_content = str(content or '').strip()
        if clean_topic not in CHAT_BOT_ALERT_TOPICS or not clean_content:
            return []

        # فلترة في بايثون لضمان التوافق 100% بين PostgreSQL و SQLite مع JSONField.
        target_convs = [
            conv
            for conv in ChatConversation.objects.filter(
                conversation_type=CHAT_CONVERSATION_TYPE_GROUP
            ).only('id', 'auto_alert_topics')
            if clean_topic in (conv.auto_alert_topics or [])
        ]
        if not target_convs:
            return []

        attached_model_id = ''
        attached_model_snapshot = None
        msg_type = CHAT_MESSAGE_TYPE_TEXT
        if model_item is not None:
            model_identifier = (
                getattr(model_item, 'client_id', None)
                or getattr(model_item, 'pk', None)
                or model_item
            )
            mid, snap = _build_model_card_snapshot(model_identifier)
            if mid and snap:
                attached_model_id = mid
                attached_model_snapshot = snap
                msg_type = CHAT_MESSAGE_TYPE_MODEL_CARD

        now = timezone.now()
        created_ids = []
        for conv in target_convs:
            msg = ChatMessage.objects.create(
                conversation=conv,
                sender=None,
                sender_key=CHAT_SYSTEM_BOT_KEY,
                sender_name=CHAT_SYSTEM_BOT_NAME,
                message_type=msg_type,
                content=clean_content,
                attached_model_id=attached_model_id,
                attached_model_snapshot=attached_model_snapshot,
            )
            ChatConversation.objects.filter(pk=conv.pk).update(
                last_message_at=now,
                updated_at=now,
            )
            created_ids.append(msg.id)
        return created_ids
    except Exception:
        logger.warning('emit_chat_bot_alert(%s) failed silently', topic, exc_info=True)
        return []


def _extract_mentions(content: str, raw_mentioned_keys, raw_mentions_all, conv_memberships, sender_key: str):
    """Normalizes explicit + text-detected @mentions and @الكل / @all."""
    text = content or ''
    text_lower = text.lower()
    mentions_all = bool(
        parse_bool_flag(raw_mentions_all, default=False)
        or '@الكل' in text
        or '@all' in text_lower
    )

    valid_member_keys = {m.user_key for m in conv_memberships}
    keys = []
    seen = set()

    if isinstance(raw_mentioned_keys, list):
        for raw_k in raw_mentioned_keys:
            k = str(raw_k or '').strip()
            if k and k not in seen and (not valid_member_keys or k in valid_member_keys):
                seen.add(k)
                keys.append(k)

    if '@' in text:
        for mem in conv_memberships:
            if mem.user_key == sender_key or mem.user_key in seen:
                continue
            prof = getattr(mem, 'user', None)
            candidates = []
            if prof and prof.username:
                candidates.append(prof.username)
            disp = _member_display_name(mem)
            if disp:
                candidates.append(disp)
            for cand in candidates:
                if cand and f'@{cand.lower()}' in text_lower:
                    seen.add(mem.user_key)
                    keys.append(mem.user_key)
                    break

    return keys, mentions_all


def _message_preview_text(msg: ChatMessage) -> str:
    if msg.is_deleted:
        return CHAT_DELETED_PLACEHOLDER
    if msg.message_type == CHAT_MESSAGE_TYPE_IMAGE:
        return msg.content.strip() or '🖼️ صورة'
    if msg.message_type == CHAT_MESSAGE_TYPE_VOICE:
        dur = msg.audio_duration_seconds or 0
        mins, secs = divmod(int(dur), 60)
        return f'🎤 رسالة صوتية ({mins:02d}:{secs:02d})'
    if msg.message_type == CHAT_MESSAGE_TYPE_MODEL_CARD:
        snap = msg.attached_model_snapshot if isinstance(msg.attached_model_snapshot, dict) else {}
        code = str(snap.get('model_code') or msg.attached_model_id or '').strip()
        caption = (msg.content or '').strip()
        base = f'🏷️ موديل {code}' if code else '🏷️ كارت موديل'
        return f'{base} — {caption}' if caption else base
    return (msg.content or '').strip()


def _serialize_reactions(reactions_list, viewer_key: str) -> list:
    grouped = {}
    for r in reactions_list:
        grouped.setdefault(r.emoji, []).append(r)

    ordered_emojis = [e for e in CHAT_ALLOWED_REACTION_EMOJIS if e in grouped]
    for e in grouped:
        if e not in ordered_emojis:
            ordered_emojis.append(e)

    result = []
    for emoji in ordered_emojis:
        entries = grouped[emoji]
        result.append({
            'emoji': emoji,
            'count': len(entries),
            'reacted_by_me': any(e.user_key == viewer_key for e in entries),
            'users': [
                {'user_key': e.user_key, 'user_name': e.user_name or e.user_key}
                for e in entries
            ],
            'user_names': [e.user_name or e.user_key for e in entries],
        })
    return result


def _serialize_ack_info(msg: ChatMessage, conv_memberships, acks_list, viewer_key: str) -> dict:
    if not msg.require_ack or msg.is_deleted:
        return {
            'require_ack': False,
            'ack_count': 0,
            'total_recipients': 0,
            'has_acked': False,
            'acked_by': [],
            'acked_names': [],
            'pending_by': [],
            'pending_names': [],
        }

    recipients = [m for m in conv_memberships if m.user_key != msg.sender_key]
    acked_by = [
        {
            'user_key': a.user_key,
            'user_name': a.user_name or a.user_key,
            'acknowledged_at': a.acknowledged_at.isoformat() if a.acknowledged_at else None,
        }
        for a in acks_list
    ]
    acked_keys = {a.user_key for a in acks_list}
    pending_by = [
        {
            'user_key': m.user_key,
            'user_name': _member_display_name(m),
        }
        for m in recipients
        if m.user_key not in acked_keys
    ]
    return {
        'require_ack': True,
        'ack_count': len(acked_by),
        'total_recipients': len(recipients),
        'has_acked': viewer_key in acked_keys,
        'acked_by': acked_by,
        'acked_names': [item['user_name'] for item in acked_by],
        'pending_by': pending_by,
        'pending_names': [item['user_name'] for item in pending_by],
    }


def _serialize_read_receipts(msg: ChatMessage, conv_memberships) -> dict:
    if msg.is_deleted:
        return {
            'read_by_count': 0,
            'read_by_names': [],
            'is_read_by_all': False,
        }
    other_members = [m for m in conv_memberships if m.user_key != msg.sender_key]
    read_by_names = [
        _member_display_name(m)
        for m in other_members
        if m.last_read_at is not None and msg.created_at is not None and m.last_read_at >= msg.created_at
    ]
    read_by_count = len(read_by_names)
    total_other = len(other_members)
    return {
        'read_by_count': read_by_count,
        'read_by_names': read_by_names,
        'is_read_by_all': bool(total_other > 0 and read_by_count >= total_other),
    }


def _build_bulk_message_context(messages_list, viewer_key: str, preloaded_memberships=None):
    """Bulk-loads memberships, reactions, acks, and saved flags to avoid N+1 queries."""
    msg_ids = [m.id for m in messages_list if m.id]
    conv_ids = list({m.conversation_id for m in messages_list if m.conversation_id})

    memberships_by_conv = {}
    if preloaded_memberships is not None:
        for mem in preloaded_memberships:
            memberships_by_conv.setdefault(mem.conversation_id, []).append(mem)
    elif conv_ids:
        for mem in ChatMembership.objects.select_related('user').filter(conversation_id__in=conv_ids):
            memberships_by_conv.setdefault(mem.conversation_id, []).append(mem)

    reactions_by_msg = {}
    acks_by_msg = {}
    saved_ids = set()

    if msg_ids:
        for r in ChatMessageReaction.objects.filter(message_id__in=msg_ids).order_by('created_at', 'id'):
            reactions_by_msg.setdefault(r.message_id, []).append(r)
        for a in ChatMessageAck.objects.filter(message_id__in=msg_ids).order_by('acknowledged_at', 'id'):
            acks_by_msg.setdefault(a.message_id, []).append(a)
        saved_ids = set(
            ChatSavedMessage.objects.filter(
                user_key=viewer_key,
                message_id__in=msg_ids,
            ).values_list('message_id', flat=True)
        )

    return memberships_by_conv, reactions_by_msg, acks_by_msg, saved_ids


def _serialize_message(
    msg: ChatMessage,
    viewer_key: str,
    viewer_is_sudo: bool,
    now=None,
    conv_memberships=None,
    reactions_list=None,
    acks_list=None,
    is_saved=None,
) -> dict:
    """
    Serializes a ChatMessage for standard chat views.
    CRITICAL PRIVACY RULE: When `is_deleted=True`, NEVER expose `content`, `media_url`,
    `media_storage_key`, `attached_model_id`, or `attached_model_snapshot` in the JSON payload.
    """
    ts = now or timezone.now()
    if msg.is_deleted:
        return {
            'id': msg.id,
            'conversation_id': msg.conversation_id,
            'sender_key': msg.sender_key,
            'sender_name': msg.sender_name or 'مستخدم',
            'is_bot': msg.sender_key == CHAT_SYSTEM_BOT_KEY,
            'message_type': msg.message_type,
            'content': CHAT_DELETED_PLACEHOLDER,
            'media_url': '',
            'audio_duration_seconds': None,
            'attached_model_id': '',
            'attached_model_snapshot': None,
            'reply_to_id': None,
            'reply_to': None,
            'is_forwarded': False,
            'mentioned_user_keys': [],
            'mentions_all': False,
            'is_pinned': False,
            'pinned_at': None,
            'pinned_by_name': '',
            'require_ack': False,
            'ack_count': 0,
            'total_recipients': 0,
            'has_acked': False,
            'acked_by': [],
            'acked_names': [],
            'pending_by': [],
            'pending_names': [],
            'reactions': [],
            'is_saved': False,
            'read_by_count': 0,
            'read_by_names': [],
            'is_read_by_all': False,
            'is_deleted': True,
            'deleted_at': msg.deleted_at.isoformat() if msg.deleted_at else None,
            'can_delete': False,
            'can_hard_delete': bool(viewer_is_sudo),
            'created_at': msg.created_at.isoformat() if msg.created_at else None,
        }

    if conv_memberships is None:
        conv_memberships = list(
            ChatMembership.objects.select_related('user').filter(conversation_id=msg.conversation_id)
        )
    if reactions_list is None:
        reactions_list = list(msg.reactions.all().order_by('created_at', 'id'))
    if acks_list is None:
        acks_list = list(msg.acks.all().order_by('acknowledged_at', 'id')) if msg.require_ack else []
    if is_saved is None:
        is_saved = ChatSavedMessage.objects.filter(user_key=viewer_key, message_id=msg.id).exists()

    deadline = msg.created_at + timedelta(hours=CHAT_SENDER_DELETE_WINDOW_HOURS) if msg.created_at else ts
    within_window = bool(msg.created_at and (ts - msg.created_at) <= timedelta(hours=CHAT_SENDER_DELETE_WINDOW_HOURS))
    can_delete = bool(viewer_is_sudo or (msg.sender_key == viewer_key and within_window))

    reply_payload = None
    if msg.reply_to_id:
        parent = getattr(msg, 'reply_to', None)
        if parent is not None:
            reply_payload = {
                'id': parent.id,
                'sender_key': parent.sender_key,
                'sender_name': parent.sender_name or 'مستخدم',
                'message_type': parent.message_type,
                'preview': _message_preview_text(parent),
                'is_deleted': bool(parent.is_deleted),
            }

    read_info = _serialize_read_receipts(msg, conv_memberships)
    ack_info = _serialize_ack_info(msg, conv_memberships, acks_list, viewer_key)
    reactions_payload = _serialize_reactions(reactions_list, viewer_key)

    return {
        'id': msg.id,
        'conversation_id': msg.conversation_id,
        'sender_key': msg.sender_key,
        'sender_name': msg.sender_name or 'مستخدم',
        'is_bot': msg.sender_key == CHAT_SYSTEM_BOT_KEY,
        'message_type': msg.message_type,
        'content': msg.content or '',
        'media_url': msg.media_url or '',
        'audio_duration_seconds': msg.audio_duration_seconds,
        'attached_model_id': msg.attached_model_id or '',
        'attached_model_snapshot': msg.attached_model_snapshot if (msg.message_type == CHAT_MESSAGE_TYPE_MODEL_CARD or msg.attached_model_snapshot) else None,
        'reply_to_id': msg.reply_to_id,
        'reply_to': reply_payload,
        'is_forwarded': bool(msg.is_forwarded),
        'mentioned_user_keys': list(msg.mentioned_user_keys or []),
        'mentions_all': bool(msg.mentions_all),
        'is_pinned': bool(msg.is_pinned),
        'pinned_at': msg.pinned_at.isoformat() if msg.pinned_at else None,
        'pinned_by_name': msg.pinned_by_name or '',
        **ack_info,
        'reactions': reactions_payload,
        'is_saved': bool(is_saved),
        **read_info,
        'is_deleted': False,
        'deleted_at': None,
        'can_delete': can_delete,
        'can_hard_delete': bool(viewer_is_sudo),
        'delete_deadline_at': deadline.isoformat() if deadline else None,
        'created_at': msg.created_at.isoformat() if msg.created_at else None,
    }


def _serialize_messages_bulk(messages_list, viewer_key: str, viewer_is_sudo: bool, now=None, preloaded_memberships=None) -> list:
    memberships_by_conv, reactions_by_msg, acks_by_msg, saved_ids = _build_bulk_message_context(
        messages_list,
        viewer_key=viewer_key,
        preloaded_memberships=preloaded_memberships,
    )
    return [
        _serialize_message(
            m,
            viewer_key=viewer_key,
            viewer_is_sudo=viewer_is_sudo,
            now=now,
            conv_memberships=memberships_by_conv.get(m.conversation_id, []),
            reactions_list=reactions_by_msg.get(m.id, []),
            acks_list=acks_by_msg.get(m.id, []),
            is_saved=(m.id in saved_ids),
        )
        for m in messages_list
    ]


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
        'attached_model_id': msg.attached_model_id or '',
        'attached_model_snapshot': msg.attached_model_snapshot,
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
    unread_mentions_count: int = 0,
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
            'last_read_at': mem.last_read_at.isoformat() if mem.last_read_at else None,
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
        'unread_mentions_count': int(unread_mentions_count),
        'is_muted': bool(viewer_membership.is_muted) if viewer_membership else False,
        'last_message': last_message_payload,
        'last_message_at': conv.last_message_at.isoformat() if conv.last_message_at else None,
        'auto_alert_topics': _normalize_bot_alert_topics(conv.auto_alert_topics) if conv.conversation_type == CHAT_CONVERSATION_TYPE_GROUP else [],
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
        unread_stats = _compute_unread_stats(memberships, my_key)
        per_conv_unread = unread_stats['per_conv_unread']
        per_conv_mentions = unread_stats['per_conv_mentions']
        total_unread = unread_stats['total_unread']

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
                unread_mentions_count=per_conv_mentions.get(str(conv.id), 0),
                last_msg=last_msg_map.get(conv.id),
                now=now,
            )
            for conv in conversations
        ]

        return Response({
            'conversations': results,
            'total_unread_count': total_unread,
            'unread_mentions_count': unread_stats['total_unread_mentions'],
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
        auto_alert_topics = _normalize_bot_alert_topics(data.get('auto_alert_topics'))
        for topic in auto_alert_topics:
            if not _profile_can_subscribe_bot_topic(profile, topic):
                return Response(
                    {'detail': f'ليس لديك صلاحية تفعيل تنبيهات القسم ({CHAT_BOT_ALERT_TOPIC_LABELS.get(topic, topic)}).'},
                    status=status.HTTP_403_FORBIDDEN,
                )
        with transaction.atomic():
            conv = ChatConversation.objects.create(
                conversation_type=CHAT_CONVERSATION_TYPE_GROUP,
                title=title[:150],
                direct_key=None,
                created_by=actor_fk,
                created_by_key=my_key,
                created_by_name=safe_actor_name(profile),
                auto_alert_topics=auto_alert_topics,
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

        log_action(
            request,
            section=CHAT_AUDIT_SECTION,
            action_type='create',
            target_name=conv.title,
            details=f'أنشأ جروب عمل "{conv.title}" بعدد {len(resolved_members) + 1} أعضاء',
            user=profile,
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
        if not _is_active_group_admin(conv, mem, my_key, viewer_is_sudo):
            return Response({'detail': 'تعديل بيانات الجروب متاح لمنشئ الجروب أو المشرف فقط.'}, status=status.HTTP_403_FORBIDDEN)

        title = str((request.data or {}).get('title') or '').strip()
        if not title:
            return Response({'detail': 'اسم الجروب لا يمكن أن يكون فارغاً.'}, status=status.HTTP_400_BAD_REQUEST)
        old_title = conv.title
        conv.title = title[:150]
        conv.save(update_fields=['title', 'updated_at'])

        if old_title != conv.title:
            log_action(
                request,
                section=CHAT_AUDIT_SECTION,
                action_type='update',
                target_name=conv.title,
                details=f'عدّل اسم جروب العمل من "{old_title}" إلى "{conv.title}"',
                changes=[{'field': 'title', 'label': 'اسم الجروب', 'old': old_title, 'new': conv.title}],
                user=profile,
            )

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
        if not _is_active_group_admin(conv, mem, my_key, viewer_is_sudo):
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
        added_names = []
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
                added_names.append(safe_actor_name(target))

        if added > 0:
            log_action(
                request,
                section=CHAT_AUDIT_SECTION,
                action_type='update',
                target_name=conv.title or f'جروب #{conv.id}',
                details=f'أضاف {added} عضو إلى الجروب ({", ".join(added_names[:10])})',
                user=profile,
            )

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
    is_self = (target_key == my_key) and (actor_mem is not None)
    can_remove = bool(
        is_self
        or _is_active_group_admin(conv, actor_mem, my_key, viewer_is_sudo)
    )
    if not can_remove:
        return Response({'detail': 'ليس لديك صلاحية إزالة هذا العضو من الجروب.'}, status=status.HTTP_403_FORBIDDEN)

    target_mem = ChatMembership.objects.filter(conversation=conv, user_key=target_key).first()
    if target_mem is None:
        return Response({'detail': 'العضو غير موجود في هذا الجروب.'}, status=status.HTTP_404_NOT_FOUND)

    removed_name = target_mem.user_name or target_key
    target_mem.delete()

    # Ensure at least one admin remains if the group still has members
    if not ChatMembership.objects.filter(conversation=conv, is_admin=True).exists():
        first_remaining = ChatMembership.objects.filter(conversation=conv).order_by('joined_at', 'id').first()
        if first_remaining is not None:
            first_remaining.is_admin = True
            first_remaining.save(update_fields=['is_admin'])

    log_action(
        request,
        section=CHAT_AUDIT_SECTION,
        action_type='delete',
        target_name=conv.title or f'جروب #{conv.id}',
        details=(
            f'غادر الجروب "{conv.title}"'
            if is_self
            else f'أزال العضو "{removed_name}" من الجروب "{conv.title}"'
        ),
        user=profile,
    )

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
    GET  /api/chat/conversations/<pk>/messages/ — استرجاع رسائل المحادثة (مع البحث ?search= وعلامات القراءة والريأكشن والرسائل المثبتة).
    POST /api/chat/conversations/<pk>/messages/ — إرسال رسالة (نص / صورة / ريكورد / كارت موديل + رد + منشن + تأكيد علم).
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

        qs = (
            ChatMessage.objects.filter(conversation=conv)
            .select_related('reply_to', 'pinned_by')
            .order_by('created_at', 'id')
        )

        search_q = str(request.query_params.get('search') or '').strip()
        if search_q:
            # NEVER search inside soft-deleted messages
            qs = qs.filter(is_deleted=False)
            q_lower = search_q.lower()
            matched_ids = set(
                qs.filter(
                    Q(content__icontains=search_q)
                    | Q(sender_name__icontains=search_q)
                    | Q(attached_model_id__icontains=search_q)
                ).values_list('id', flat=True)
            )
            for mc_id, snap in qs.filter(message_type=CHAT_MESSAGE_TYPE_MODEL_CARD).values_list(
                'id', 'attached_model_snapshot'
            ):
                if isinstance(snap, dict):
                    blob = ' '.join(
                        str(snap.get(k) or '')
                        for k in ('model_code', 'factory_name', 'status', 'model_type', 'description')
                    ).lower()
                    if q_lower in blob:
                        matched_ids.add(mc_id)
            qs = qs.filter(id__in=matched_ids)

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

        msg_list = list(qs)
        conv_memberships = list(
            ChatMembership.objects.select_related('user').filter(conversation=conv)
        )
        messages = _serialize_messages_bulk(
            msg_list,
            viewer_key=my_key,
            viewer_is_sudo=viewer_is_sudo,
            now=now,
            preloaded_memberships=conv_memberships,
        )

        pinned_qs = list(
            ChatMessage.objects.filter(conversation=conv, is_deleted=False, is_pinned=True)
            .select_related('reply_to', 'pinned_by')
            .order_by('-pinned_at', '-id')
        )
        pinned_messages = _serialize_messages_bulk(
            pinned_qs,
            viewer_key=my_key,
            viewer_is_sudo=viewer_is_sudo,
            now=now,
            preloaded_memberships=conv_memberships,
        )

        return Response({
            'conversation_id': conv.id,
            'messages': messages,
            'pinned_messages': pinned_messages,
            'has_more': total_count > limit and not after_id,
            'search': search_q,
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
        allowed_types = (
            CHAT_MESSAGE_TYPE_TEXT,
            CHAT_MESSAGE_TYPE_IMAGE,
            CHAT_MESSAGE_TYPE_VOICE,
            CHAT_MESSAGE_TYPE_MODEL_CARD,
        )
        if message_type not in allowed_types:
            return Response(
                {'detail': 'نوع الرسالة غير صالح. المسموح: text أو image أو voice أو model_card.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        content = str(data.get('content') or '').strip()
        media_url = str(data.get('media_url') or '').strip()
        media_storage_key = str(data.get('media_storage_key') or '').strip()
        raw_duration = data.get('audio_duration_seconds')
        duration_val = None

        # C-03: فحص صارم لمفتاح ورابط الوسائط لمنع حذف ملفات خارج الشات أو حقن روابط خارجية.
        if media_storage_key and not is_valid_chat_storage_key(media_storage_key):
            return Response(
                {'detail': 'مفتاح تخزين الوسائط غير صالح؛ يُسمح فقط بمفاتيح chat_images/ أو chat_voice/.'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if media_url and not is_valid_chat_media_url(media_url):
            return Response(
                {'detail': 'رابط الوسائط غير صالح أو خارج نطاق التخزين المعتمد.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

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

        attached_model_id = ''
        attached_model_snapshot = None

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
        elif message_type == CHAT_MESSAGE_TYPE_MODEL_CARD:
            if not _profile_can_view_models(profile):
                return Response(
                    {'detail': 'ليس لديك صلاحية الاطلاع على الموديلات لإرفاق كارت موديل.'},
                    status=status.HTTP_403_FORBIDDEN,
                )
            raw_mid = data.get('attached_model_id') or data.get('model_id') or data.get('model_code')
            raw_snap = data.get('attached_model_snapshot')
            resolved_mid, resolved_snap = _build_model_card_snapshot(raw_mid, raw_snap)
            if not resolved_snap:
                return Response(
                    {'detail': 'يرجى تحديد موديل صالح لإرفاق كارت الموديل.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            attached_model_id = str(resolved_mid or '')[:120]
            attached_model_snapshot = resolved_snap

        # Optional reply_to
        reply_to_obj = None
        raw_reply_id = data.get('reply_to_id') or data.get('reply_to')
        if raw_reply_id not in (None, ''):
            try:
                reply_pk = int(raw_reply_id)
            except (TypeError, ValueError):
                return Response({'detail': 'معرف الرسالة المردود عليها غير صالح.'}, status=status.HTTP_400_BAD_REQUEST)
            reply_to_obj = ChatMessage.objects.filter(pk=reply_pk, conversation=conv).first()
            if reply_to_obj is None:
                return Response(
                    {'detail': 'الرسالة المردود عليها غير موجودة في هذه المحادثة.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )

        conv_memberships = list(
            ChatMembership.objects.select_related('user').filter(conversation=conv)
        )
        mentioned_user_keys, mentions_all = _extract_mentions(
            content,
            data.get('mentioned_user_keys'),
            data.get('mentions_all'),
            conv_memberships,
            my_key,
        )
        require_ack = parse_bool_flag(data.get('require_ack'), default=False)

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
                    attached_model_id=attached_model_id,
                    attached_model_snapshot=attached_model_snapshot,
                    reply_to=reply_to_obj,
                    mentioned_user_keys=mentioned_user_keys,
                    mentions_all=mentions_all,
                    require_ack=require_ack,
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

        # Refresh memberships list with updated sender last_read_at
        for m in conv_memberships:
            if m.pk == mem.pk:
                m.last_read_at = msg.created_at

        # إشعار Web Push غير حاجب لأعضاء المحادثة عدا المرسل (مع احترام الكتم إلا عند المنشن)
        try:
            mentioned_set = set(mentioned_user_keys or [])
            mentioned_recipients = []
            regular_recipients = []
            for m in conv_memberships:
                recipient_key = str(m.user_key or '').strip()
                if not recipient_key or recipient_key == my_key or recipient_key == CHAT_SYSTEM_BOT_KEY:
                    continue
                is_mentioned = bool(mentions_all or recipient_key in mentioned_set)
                if m.is_muted and not is_mentioned:
                    continue
                if is_mentioned:
                    mentioned_recipients.append(recipient_key)
                else:
                    regular_recipients.append(recipient_key)

            if mentioned_recipients or regular_recipients:
                sender_label = msg.sender_name or 'زميلك'
                if message_type == CHAT_MESSAGE_TYPE_IMAGE:
                    preview_body = content[:140] if content else '📷 صورة جديدة'
                elif message_type == CHAT_MESSAGE_TYPE_VOICE:
                    preview_body = '🎤 رسالة صوتية'
                elif message_type == CHAT_MESSAGE_TYPE_MODEL_CARD:
                    model_code = (attached_model_snapshot or {}).get('model_code') or ''
                    preview_body = f'📦 كارت موديل {model_code}'.strip()
                else:
                    preview_body = (content or 'لديك رسالة جديدة في الشات الداخلي')[:140]

                group_suffix = (
                    f' — {conv.title}'
                    if conv.conversation_type == CHAT_CONVERSATION_TYPE_GROUP and conv.title
                    else ''
                )
                target_url = f'/?chat={conv.pk}'
                msg_tag = f'chat-msg-{msg.pk}'

                if mentioned_recipients:
                    send_push_to_owners(
                        mentioned_recipients,
                        title=f'🔔 منشن من {sender_label}{group_suffix}',
                        body=preview_body,
                        url=target_url,
                        tag=msg_tag,
                        category='chat',
                        require_interaction=False,
                    )
                if regular_recipients:
                    send_push_to_owners(
                        regular_recipients,
                        title=f'💬 {sender_label}{group_suffix}',
                        body=preview_body,
                        url=target_url,
                        tag=msg_tag,
                        category='chat',
                        require_interaction=False,
                    )
        except Exception:
            logger.warning('Failed to dispatch chat message push notification', exc_info=True)

        _touch_presence(profile, clear_typing=True, now=now)
        return Response(
            _serialize_message(
                msg,
                viewer_key=my_key,
                viewer_is_sudo=viewer_is_sudo,
                now=now,
                conv_memberships=conv_memberships,
                reactions_list=[],
                acks_list=[],
                is_saved=False,
            ),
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
            if storage_key and not is_media_storage_key_in_use(storage_key, exclude_message_id=msg.pk):
                delete_chat_media_object(storage_key)
            msg_id = msg.id
            msg_type = msg.message_type
            conv_label = msg.conversation.title or f'محادثة #{msg.conversation_id}'
            msg.delete()
            AuditLog.objects.create(
                user_id_ref=getattr(profile, 'client_id', '') or 'user-sudo',
                user_name=getattr(profile, 'username', '') or 'sudo',
                user_full_name=safe_actor_name(profile),
                section=CHAT_AUDIT_SECTION,
                action_type='chat_hard_delete',
                action='مسح نهائي لرسالة شات (Sudo)',
                target_name=f'{conv_label} — رسالة #{msg_id}',
                details=f'نفّذ مسحاً فورياً نهائياً لرسالة شات ({msg_type}) رقم #{msg_id} في {conv_label}',
                changes=[],
                ip_address=get_client_ip(request),
                timestamp=timezone.localtime().strftime('%Y-%m-%d %H:%M:%S'),
            )
            return Response(
                {'id': msg_id, 'deleted': True, 'hard_deleted': True},
                status=status.HTTP_200_OK,
            )

        # Soft Delete (48-hour retention for Sudo audit before permanent R2 + DB purge)
        if not msg.is_deleted:
            msg.is_deleted = True
            msg.is_pinned = False
            msg.pinned_at = None
            msg.pinned_by = None
            msg.pinned_by_key = ''
            msg.pinned_by_name = ''
            msg.deleted_at = now
            msg.deleted_by = safe_actor_profile(request)
            msg.deleted_by_key = my_key
            msg.deleted_by_name = safe_actor_name(profile)
            msg.purge_after = now + timedelta(hours=CHAT_SOFT_DELETE_RETENTION_HOURS)
            msg.save(
                update_fields=[
                    'is_deleted',
                    'is_pinned',
                    'pinned_at',
                    'pinned_by',
                    'pinned_by_key',
                    'pinned_by_name',
                    'deleted_at',
                    'deleted_by',
                    'deleted_by_key',
                    'deleted_by_name',
                    'purge_after',
                ]
            )
            conv_label = msg.conversation.title or f'محادثة #{msg.conversation_id}'
            log_action(
                request,
                section=CHAT_AUDIT_SECTION,
                action_type='delete',
                target_name=f'{conv_label} — رسالة #{msg.id}',
                details=f'حذف رسالة شات ({msg.message_type}) رقم #{msg.id} في {conv_label} (حذف ناعم مع احتفاظ 48 ساعة)',
                user=profile,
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
    throttle_classes = [ChatUploadRateThrottle]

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


class ChatLocalMediaServeView(BaseChatAPIView):
    """GET /api/chat/local-media/<key> — تقديم وسائط الشات المحلية بمصادقة وفحص عضوية المحادثة."""

    permission_classes = [IsAuthenticatedProfile]

    def get(self, request, key):
        profile, my_key, viewer_is_sudo = self._actor(request)
        clean_key = str(key or '').strip().lstrip('/')
        if not is_valid_chat_storage_key(clean_key):
            raise Http404

        msgs_qs = ChatMessage.objects.filter(media_storage_key=clean_key)
        if not viewer_is_sudo:
            user_conv_ids = ChatMembership.objects.filter(user_key=my_key).values_list('conversation_id', flat=True)
            allowed = msgs_qs.filter(
                is_deleted=False,
                conversation_id__in=user_conv_ids,
            ).exists()
            if not allowed:
                return Response(
                    {'detail': 'ليس لديك صلاحية الوصول إلى هذا الملف.'},
                    status=status.HTTP_403_FORBIDDEN,
                )
        else:
            # Sudo يمكنه استعراض الملف إذا كان مرتبطاً برسالة (بما فيها المحذوفة خلال مهلة 48 ساعة).
            if not msgs_qs.exists():
                raise Http404

        local_path = resolve_local_chat_media_path(clean_key, for_read=True)
        if local_path is None or not local_path.is_file():
            raise Http404
        variant = str(request.query_params.get('variant') or 'original').strip().lower()
        media_etag = build_etag('chat-local-media-v1', clean_key, variant, local_path.stat().st_mtime_ns)
        if etag_matches(request, media_etag):
            return not_modified_response(media_etag, cache_control='private, max-age=86400')
        if variant == 'thumb' and clean_key.startswith('chat_images/'):
            try:
                thumb_bytes, thumb_ct, _ = generate_thumbnail(local_path.read_bytes())
                resp = HttpResponse(thumb_bytes, content_type=thumb_ct)
                return attach_etag(resp, media_etag, cache_control='private, max-age=86400')
            except Exception:
                pass
        content_type, _ = mimetypes.guess_type(str(local_path))
        resp = FileResponse(open(local_path, 'rb'), content_type=content_type or 'application/octet-stream')
        return attach_etag(resp, media_etag, cache_control='private, max-age=86400')


# ---------------------------------------------------------------------------
# Ring / Nudge (30-second Cooldown)
# ---------------------------------------------------------------------------
class ChatRingCreateView(BaseChatAPIView):
    """POST /api/chat/ring/ — إرسال رنة فورية لمستخدم مع Cooldown 30 ثانية."""

    throttle_classes = [ChatRingRateThrottle]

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

        log_action(
            request,
            section=CHAT_AUDIT_SECTION,
            action_type='custom',
            target_name=target_name,
            details=f'أرسل رنة تنبيه فورية إلى {target_name}',
            user=profile,
        )

        # إشعار Web Push فوري وعالي الأولوية لرنة الاستدعاء (Buzz)
        try:
            send_push_to_owner(
                target_key,
                title=f'🔔 {ring.sender_name or "زميلك"} بيرن عليك!',
                body='يطلب انتباهك الفوري في المراسلات الداخلية للمصنع',
                url=f'/?chat={ring.conversation_id}' if ring.conversation_id else '/?chat=1',
                tag=f'chat-ring-{ring.pk}',
                category='buzz',
                require_interaction=True,
            )
        except Exception:
            logger.warning('Failed to dispatch chat buzz push notification', exc_info=True)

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
        profile, my_key, viewer_is_sudo = self._actor(request)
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
            if not viewer_is_sudo and not ChatMembership.objects.filter(
                conversation_id=conv_id,
                user_key=my_key,
            ).exists():
                return Response(
                    {'detail': 'لست عضواً في هذه المحادثة.'},
                    status=status.HTTP_403_FORBIDDEN,
                )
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
        muted_set = {m.conversation_id for m in memberships if m.is_muted}
        unread_stats = _compute_unread_stats(memberships, my_key)
        per_conv_unread = unread_stats['per_conv_unread']
        per_conv_mentions = unread_stats['per_conv_mentions']
        total_unread = unread_stats['total_unread']

        latest_msg = None
        latest_alertable_msg = None
        if conv_ids:
            latest_msg = (
                ChatMessage.objects.filter(conversation_id__in=conv_ids, is_deleted=False)
                .order_by('-id')
                .first()
            )
            # Find latest message from another user that should play a sound (unmuted conv OR mentions me)
            recent_other_msgs = list(
                ChatMessage.objects.filter(conversation_id__in=conv_ids, is_deleted=False)
                .exclude(sender_key=my_key)
                .order_by('-id')[:40]
            )
            for cand in recent_other_msgs:
                is_muted_conv = cand.conversation_id in muted_set
                mentions_me = _message_mentions_user(
                    bool(cand.mentions_all),
                    cand.mentioned_user_keys,
                    my_key,
                )
                if (not is_muted_conv) or mentions_me:
                    latest_alertable_msg = cand
                    break

        def _serialize_pulse_msg(m):
            if m is None:
                return None
            is_muted_conv = m.conversation_id in muted_set
            mentions_me = (
                m.sender_key != my_key
                and _message_mentions_user(bool(m.mentions_all), m.mentioned_user_keys, my_key)
            )
            return {
                'id': m.id,
                'conversation_id': m.conversation_id,
                'sender_key': m.sender_key,
                'sender_name': m.sender_name or 'مستخدم',
                'message_type': m.message_type,
                'preview': _message_preview_text(m),
                'is_muted_conversation': is_muted_conv,
                'mentions_me': mentions_me,
                'should_play_sound': bool(m.sender_key != my_key and ((not is_muted_conv) or mentions_me)),
                'created_at': m.created_at.isoformat() if m.created_at else None,
            }

        latest_message_payload = _serialize_pulse_msg(latest_msg)
        latest_alertable_payload = _serialize_pulse_msg(latest_alertable_msg)

        # Incoming active rings for current user (rings ALWAYS bypass mute!)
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
            'unmuted_unread_count': unread_stats['unmuted_unread'],
            'muted_unread_count': unread_stats['muted_unread'],
            'unread_mentions_count': unread_stats['total_unread_mentions'],
            'per_conversation_unread': per_conv_unread,
            'per_conversation_mentions': per_conv_mentions,
            'muted_conversation_ids': unread_stats['muted_conv_ids'],
            'latest_message_id': latest_msg.id if latest_msg else None,
            'latest_message': latest_message_payload,
            'latest_alertable_message_id': latest_alertable_msg.id if latest_alertable_msg else None,
            'latest_alertable_message': latest_alertable_payload,
            'incoming_rings': incoming_rings,
            'online_user_keys': sorted(online_keys),
            'last_seen_map': last_seen_map,
            'typing_map': typing_map,
            'server_time': now.isoformat(),
        })


# ---------------------------------------------------------------------------
# Phase 2 Endpoints: Media Drawer, Mute, Forward, Pin, React, Ack, Saved
# ---------------------------------------------------------------------------
class ChatConversationMediaView(BaseChatAPIView):
    """GET /api/chat/conversations/<pk>/media/ — درج الوسائط والموديلات (صور / ريكوردات / كروت موديلات)."""

    def get(self, request, pk):
        profile, my_key, viewer_is_sudo = self._actor(request)
        conv = get_object_or_404(ChatConversation, pk=pk)
        mem = ChatMembership.objects.filter(conversation=conv, user_key=my_key).first()
        if mem is None and not viewer_is_sudo:
            return Response(
                {'detail': 'ليس لديك صلاحية الاطلاع على وسائط هذه المحادثة.'},
                status=status.HTTP_403_FORBIDDEN,
            )

        now = timezone.now()
        conv_memberships = list(
            ChatMembership.objects.select_related('user').filter(conversation=conv)
        )
        media_msgs = list(
            ChatMessage.objects.filter(
                conversation=conv,
                is_deleted=False,
                message_type__in=[
                    CHAT_MESSAGE_TYPE_IMAGE,
                    CHAT_MESSAGE_TYPE_VOICE,
                    CHAT_MESSAGE_TYPE_MODEL_CARD,
                ],
            )
            .select_related('reply_to', 'pinned_by')
            .order_by('-created_at', '-id')[:300]
        )
        serialized = _serialize_messages_bulk(
            media_msgs,
            viewer_key=my_key,
            viewer_is_sudo=viewer_is_sudo,
            now=now,
            preloaded_memberships=conv_memberships,
        )
        images = [m for m in serialized if m['message_type'] == CHAT_MESSAGE_TYPE_IMAGE and m['media_url']]
        voices = [m for m in serialized if m['message_type'] == CHAT_MESSAGE_TYPE_VOICE and m['media_url']]
        model_cards = [m for m in serialized if m['message_type'] == CHAT_MESSAGE_TYPE_MODEL_CARD]

        return Response({
            'conversation_id': conv.id,
            'images': images,
            'voices': voices,
            'model_cards': model_cards,
            'counts': {
                'images': len(images),
                'voices': len(voices),
                'model_cards': len(model_cards),
            },
        })


class ChatConversationToggleMuteView(BaseChatAPIView):
    """POST /api/chat/conversations/<pk>/toggle-mute/ — كتم/إلغاء كتم صوت المحادثة مع إبقاء المنشن والرنة."""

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
                    {'detail': 'لست عضواً في هذه المحادثة.'},
                    status=status.HTTP_403_FORBIDDEN,
                )

        data = request.data or {}
        if 'is_muted' in data and data.get('is_muted') is not None:
            mem.is_muted = parse_bool_flag(data.get('is_muted'), default=False)
        else:
            mem.is_muted = not bool(mem.is_muted)
        mem.save(update_fields=['is_muted'])
        return Response({
            'conversation_id': conv.id,
            'is_muted': bool(mem.is_muted),
        })


class ChatConversationBotAlertsView(BaseChatAPIView):
    """
    PATCH /api/chat/conversations/<pk>/bot-alerts/ —
    تحديث مواضيع تنبيهات «🤖 بوت المصنع التلقائي» للجروب (shortages / low_stock / stage_ready).
    """

    def patch(self, request, pk):
        profile, my_key, viewer_is_sudo = self._actor(request)
        conv = get_object_or_404(ChatConversation, pk=pk)
        if conv.conversation_type != CHAT_CONVERSATION_TYPE_GROUP:
            return Response(
                {'detail': 'تنبيهات بوت المصنع متاحة للجروبات فقط.'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        mem = ChatMembership.objects.filter(conversation=conv, user_key=my_key).first()
        if not _is_active_group_admin(conv, mem, my_key, viewer_is_sudo):
            return Response(
                {'detail': 'تعديل إعدادات بوت التنبيهات متاح لمنشئ الجروب أو المشرف فقط.'},
                status=status.HTTP_403_FORBIDDEN,
            )

        data = request.data or {}
        raw_topics = data.get('auto_alert_topics')
        if raw_topics is None:
            raw_topics = data.get('topics', [])
        if not isinstance(raw_topics, list):
            return Response(
                {'detail': 'قائمة مواضيع التنبيهات يجب أن تكون مصفوفة.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        cleaned = _normalize_bot_alert_topics(raw_topics)
        for topic in cleaned:
            if not _profile_can_subscribe_bot_topic(profile, topic):
                return Response(
                    {'detail': f'ليس لديك صلاحية تفعيل تنبيهات القسم ({CHAT_BOT_ALERT_TOPIC_LABELS.get(topic, topic)}).'},
                    status=status.HTTP_403_FORBIDDEN,
                )
        old_topics = list(conv.auto_alert_topics or [])
        conv.auto_alert_topics = cleaned
        conv.save(update_fields=['auto_alert_topics', 'updated_at'])

        log_action(
            request,
            section=CHAT_AUDIT_SECTION,
            action_type='settings',
            target_name=conv.title or f'جروب #{conv.id}',
            details=f'عدّل مواضيع تنبيهات بوت المصنع للجروب "{conv.title}"',
            changes=[{
                'field': 'auto_alert_topics',
                'label': 'مواضيع تنبيهات البوت',
                'old': ', '.join(old_topics) or 'بدون',
                'new': ', '.join(cleaned) or 'بدون',
            }],
            user=profile,
        )

        now = timezone.now()
        online_keys, last_seen_map = _build_presence_maps(now, viewer_is_sudo)
        last_msg = conv.messages.order_by('-created_at', '-id').first()
        unread = 0
        if mem:
            per_conv, _ = _compute_unread_counts([mem], my_key)
            unread = per_conv.get(str(conv.id), 0)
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


class ChatMessageForwardView(BaseChatAPIView):
    """
    POST /api/chat/messages/<pk>/forward/ — تحويل رسالة (نص/صورة/ريكورد/موديل) لمحادثة أو أكثر
    مع مشاركة نفس media_url و media_storage_key دون إعادة رفع على R2.
    """

    def post(self, request, pk):
        profile, my_key, viewer_is_sudo = self._actor(request)
        src_msg = get_object_or_404(ChatMessage.objects.select_related('conversation'), pk=pk)

        if src_msg.is_deleted:
            return Response(
                {'detail': 'لا يمكن تحويل رسالة محذوفة.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        src_mem = ChatMembership.objects.filter(conversation=src_msg.conversation, user_key=my_key).first()
        if src_mem is None and not viewer_is_sudo:
            return Response(
                {'detail': 'ليس لديك صلاحية الوصول إلى الرسالة الأصلية.'},
                status=status.HTTP_403_FORBIDDEN,
            )

        data = request.data or {}
        raw_ids = data.get('target_conversation_ids')
        if raw_ids is None and data.get('target_conversation_id') is not None:
            raw_ids = [data.get('target_conversation_id')]
        if not isinstance(raw_ids, list) or len(raw_ids) == 0:
            return Response(
                {'detail': 'يرجى تحديد محادثة واحدة على الأقل للتحويل إليها.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        target_ids = []
        seen = set()
        for tid in raw_ids:
            try:
                int_id = int(tid)
            except (TypeError, ValueError):
                return Response({'detail': 'معرف محادثة الهدف غير صالح.'}, status=status.HTTP_400_BAD_REQUEST)
            if int_id not in seen:
                seen.add(int_id)
                target_ids.append(int_id)

        target_convs = {c.id: c for c in ChatConversation.objects.filter(id__in=target_ids)}
        if len(target_convs) != len(target_ids):
            return Response({'detail': 'إحدى محادثات الهدف غير موجودة.'}, status=status.HTTP_404_NOT_FOUND)

        target_mems = {
            m.conversation_id: m
            for m in ChatMembership.objects.filter(conversation_id__in=target_ids, user_key=my_key)
        }
        if not viewer_is_sudo:
            for tid in target_ids:
                if tid not in target_mems:
                    return Response(
                        {'detail': 'لا يمكنك التحويل إلى محادثة لست عضواً بها.'},
                        status=status.HTTP_403_FORBIDDEN,
                    )

        now = timezone.now()
        actor_fk = safe_actor_profile(request)
        actor_name = safe_actor_name(profile)
        created_msgs = []

        with transaction.atomic():
            for tid in target_ids:
                t_conv = target_convs[tid]
                t_mem = target_mems.get(tid)
                if t_mem is None and viewer_is_sudo:
                    t_mem, _ = ChatMembership.objects.get_or_create(
                        conversation=t_conv,
                        user_key=my_key,
                        defaults={
                            'user': actor_fk,
                            'user_name': actor_name,
                            'is_admin': True,
                        },
                    )
                fwd_msg = ChatMessage.objects.create(
                    conversation=t_conv,
                    sender=actor_fk,
                    sender_key=my_key,
                    sender_name=actor_name,
                    message_type=src_msg.message_type,
                    content=src_msg.content,
                    media_url=src_msg.media_url,
                    media_storage_key=src_msg.media_storage_key,
                    audio_duration_seconds=src_msg.audio_duration_seconds,
                    attached_model_id=src_msg.attached_model_id,
                    attached_model_snapshot=src_msg.attached_model_snapshot,
                    is_forwarded=True,
                )
                ChatConversation.objects.filter(pk=t_conv.pk).update(
                    last_message_at=fwd_msg.created_at,
                    updated_at=fwd_msg.created_at,
                )
                if t_mem is not None:
                    ChatMembership.objects.filter(pk=t_mem.pk).update(last_read_at=fwd_msg.created_at)
                created_msgs.append(fwd_msg)

        _touch_presence(profile, now=now)
        log_action(
            request,
            section=CHAT_AUDIT_SECTION,
            action_type='create',
            target_name=f'رسالة #{src_msg.id}',
            details=f'حوّل رسالة ({src_msg.message_type}) رقم #{src_msg.id} إلى {len(created_msgs)} محادثة',
            user=profile,
        )
        serialized = _serialize_messages_bulk(
            created_msgs,
            viewer_key=my_key,
            viewer_is_sudo=viewer_is_sudo,
            now=now,
        )
        return Response(
            {
                'source_message_id': src_msg.id,
                'forwarded_count': len(serialized),
                'forwarded_messages': serialized,
            },
            status=status.HTTP_201_CREATED,
        )


class ChatMessageTogglePinView(BaseChatAPIView):
    """POST /api/chat/messages/<pk>/toggle-pin/ — تثبيت أو فك تثبيت رسالة في المحادثة."""

    def post(self, request, pk):
        profile, my_key, viewer_is_sudo = self._actor(request)
        msg = get_object_or_404(ChatMessage.objects.select_related('conversation', 'reply_to'), pk=pk)

        if not ChatMembership.objects.filter(conversation=msg.conversation, user_key=my_key).exists() and not viewer_is_sudo:
            return Response(
                {'detail': 'ليس لديك صلاحية التثبيت في هذه المحادثة.'},
                status=status.HTTP_403_FORBIDDEN,
            )
        if msg.is_deleted:
            return Response(
                {'detail': 'لا يمكن تثبيت رسالة محذوفة.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        now = timezone.now()
        if msg.is_pinned:
            msg.is_pinned = False
            msg.pinned_at = None
            msg.pinned_by = None
            msg.pinned_by_key = ''
            msg.pinned_by_name = ''
        else:
            msg.is_pinned = True
            msg.pinned_at = now
            msg.pinned_by = safe_actor_profile(request)
            msg.pinned_by_key = my_key
            msg.pinned_by_name = safe_actor_name(profile)

        msg.save(
            update_fields=[
                'is_pinned',
                'pinned_at',
                'pinned_by',
                'pinned_by_key',
                'pinned_by_name',
            ]
        )
        return Response(
            _serialize_message(msg, viewer_key=my_key, viewer_is_sudo=viewer_is_sudo, now=now)
        )


class ChatMessageReactView(BaseChatAPIView):
    """POST /api/chat/messages/<pk>/react/ — إضافة أو إزالة ريأكشن (👍 / ✅ / 👀)."""

    def post(self, request, pk):
        profile, my_key, viewer_is_sudo = self._actor(request)
        msg = get_object_or_404(ChatMessage.objects.select_related('conversation', 'reply_to'), pk=pk)

        if not ChatMembership.objects.filter(conversation=msg.conversation, user_key=my_key).exists() and not viewer_is_sudo:
            return Response(
                {'detail': 'ليس لديك صلاحية التفاعل في هذه المحادثة.'},
                status=status.HTTP_403_FORBIDDEN,
            )
        if msg.is_deleted:
            return Response(
                {'detail': 'لا يمكن التفاعل على رسالة محذوفة.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        emoji = str((request.data or {}).get('emoji') or '').strip()
        if emoji not in CHAT_ALLOWED_REACTION_EMOJIS:
            return Response(
                {'detail': f'الريأكشن غير مدعوم. المسموح: {" ".join(CHAT_ALLOWED_REACTION_EMOJIS)}'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        existing = ChatMessageReaction.objects.filter(
            message=msg,
            user_key=my_key,
            emoji=emoji,
        ).first()
        if existing is not None:
            existing.delete()
            action = 'removed'
        else:
            ChatMessageReaction.objects.create(
                message=msg,
                user_key=my_key,
                user_name=safe_actor_name(profile),
                emoji=emoji,
            )
            action = 'added'

        now = timezone.now()
        reactions_list = list(msg.reactions.all().order_by('created_at', 'id'))
        serialized_msg = _serialize_message(
            msg,
            viewer_key=my_key,
            viewer_is_sudo=viewer_is_sudo,
            now=now,
            reactions_list=reactions_list,
        )
        return Response({
            'message_id': msg.id,
            'emoji': emoji,
            'action': action,
            'reactions': serialized_msg['reactions'],
            'message': serialized_msg,
        })


class ChatMessageAcknowledgeView(BaseChatAPIView):
    """POST /api/chat/messages/<pk>/acknowledge/ — تأكيد العلم والتنفيذ مع إرجاع العداد والأسماء."""

    def post(self, request, pk):
        profile, my_key, viewer_is_sudo = self._actor(request)
        msg = get_object_or_404(ChatMessage.objects.select_related('conversation', 'reply_to'), pk=pk)

        if not ChatMembership.objects.filter(conversation=msg.conversation, user_key=my_key).exists() and not viewer_is_sudo:
            return Response(
                {'detail': 'ليس لديك صلاحية تأكيد العلم في هذه المحادثة.'},
                status=status.HTTP_403_FORBIDDEN,
            )
        if msg.is_deleted:
            return Response(
                {'detail': 'لا يمكن تأكيد العلم على رسالة محذوفة.'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if not msg.require_ack:
            return Response(
                {'detail': 'هذه الرسالة لا تتطلب تأكيد العلم والتنفيذ.'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if msg.sender_key == my_key:
            return Response(
                {'detail': 'أنت مرسل هذه الرسالة ولا تحتاج لتأكيد العلم.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        _, ack_created = ChatMessageAck.objects.get_or_create(
            message=msg,
            user_key=my_key,
            defaults={'user_name': safe_actor_name(profile)},
        )
        if ack_created:
            conv_label = msg.conversation.title or f'محادثة #{msg.conversation_id}'
            log_action(
                request,
                section=CHAT_AUDIT_SECTION,
                action_type='status_change',
                target_name=f'{conv_label} — رسالة #{msg.id}',
                details=f'أقرّ بالعلم والتنفيذ لرسالة رسمية رقم #{msg.id} في {conv_label}',
                user=profile,
            )

        now = timezone.now()
        conv_memberships = list(
            ChatMembership.objects.select_related('user').filter(conversation=msg.conversation)
        )
        acks_list = list(msg.acks.all().order_by('acknowledged_at', 'id'))
        serialized_msg = _serialize_message(
            msg,
            viewer_key=my_key,
            viewer_is_sudo=viewer_is_sudo,
            now=now,
            conv_memberships=conv_memberships,
            acks_list=acks_list,
        )
        return Response({
            'message_id': msg.id,
            'require_ack': True,
            'ack_count': serialized_msg['ack_count'],
            'total_recipients': serialized_msg['total_recipients'],
            'has_acked': serialized_msg['has_acked'],
            'acked_by': serialized_msg['acked_by'],
            'acked_names': serialized_msg['acked_names'],
            'pending_by': serialized_msg['pending_by'],
            'pending_names': serialized_msg['pending_names'],
            'message': serialized_msg,
        })


class ChatMessageToggleSaveView(BaseChatAPIView):
    """POST /api/chat/messages/<pk>/toggle-save/ — حفظ أو إلغاء حفظ رسالة بنجمة ⭐."""

    def post(self, request, pk):
        profile, my_key, viewer_is_sudo = self._actor(request)
        msg = get_object_or_404(ChatMessage.objects.select_related('conversation'), pk=pk)

        existing = ChatSavedMessage.objects.filter(user_key=my_key, message=msg).first()
        if existing is not None:
            existing.delete()
            return Response({'message_id': msg.id, 'is_saved': False})

        if not ChatMembership.objects.filter(conversation=msg.conversation, user_key=my_key).exists() and not viewer_is_sudo:
            return Response(
                {'detail': 'ليس لديك صلاحية حفظ رسائل من هذه المحادثة.'},
                status=status.HTTP_403_FORBIDDEN,
            )
        if msg.is_deleted:
            return Response(
                {'detail': 'لا يمكن حفظ رسالة محذوفة.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        ChatSavedMessage.objects.create(user_key=my_key, message=msg)
        return Response({'message_id': msg.id, 'is_saved': True})


class ChatSavedMessagesView(BaseChatAPIView):
    """GET /api/chat/saved/ — قائمة جميع الرسائل المحفوظة بنجمة ⭐ للمستخدم."""

    def get(self, request):
        profile, my_key, viewer_is_sudo = self._actor(request)
        now = timezone.now()

        saved_entries = list(
            ChatSavedMessage.objects.select_related(
                'message',
                'message__conversation',
                'message__reply_to',
                'message__pinned_by',
            )
            .filter(user_key=my_key, message__is_deleted=False)
            .order_by('-saved_at', '-id')[:200]
        )

        # Restrict to conversations the user is currently a member of (unless Sudo)
        if not viewer_is_sudo:
            my_conv_ids = set(
                ChatMembership.objects.filter(user_key=my_key).values_list('conversation_id', flat=True)
            )
            saved_entries = [e for e in saved_entries if e.message.conversation_id in my_conv_ids]

        msgs = [e.message for e in saved_entries]
        serialized_msgs = _serialize_messages_bulk(
            msgs,
            viewer_key=my_key,
            viewer_is_sudo=viewer_is_sudo,
            now=now,
        )
        serialized_by_id = {m['id']: m for m in serialized_msgs}

        # Build human-readable conversation titles (including peer names for direct chats)
        conv_ids = list({e.message.conversation_id for e in saved_entries})
        conv_title_map = {}
        if conv_ids:
            mems_by_conv = {}
            for mem in ChatMembership.objects.select_related('user').filter(conversation_id__in=conv_ids):
                mems_by_conv.setdefault(mem.conversation_id, []).append(mem)
            for e in saved_entries:
                conv = e.message.conversation
                if conv.id in conv_title_map:
                    continue
                if conv.conversation_type == CHAT_CONVERSATION_TYPE_GROUP:
                    conv_title_map[conv.id] = conv.title or f'جروب #{conv.id}'
                else:
                    other = next((m for m in mems_by_conv.get(conv.id, []) if m.user_key != my_key), None)
                    conv_title_map[conv.id] = _member_display_name(other) if other else f'محادثة #{conv.id}'

        items = []
        for entry in saved_entries:
            msg_dict = serialized_by_id.get(entry.message_id)
            if msg_dict is None:
                continue
            conv = entry.message.conversation
            items.append({
                'id': entry.id,
                'saved_at': entry.saved_at.isoformat() if entry.saved_at else None,
                'conversation_id': conv.id,
                'conversation_type': conv.conversation_type,
                'conversation_title': conv_title_map.get(conv.id, f'محادثة #{conv.id}'),
                'message': msg_dict,
            })

        return Response({
            'count': len(items),
            'saved_messages': items,
        })
