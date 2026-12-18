"""
Manual Accessories Readiness Confirmation & Sewing Entry Soft-Gate service.

- Normalizes Arabic-Indic / Extended Arabic-Indic digits to Latin digits for model-code verification.
- Checks readiness before any Sewing entry (Legacy and Dynamic Visual Routing).
- Records audited overrides (include_sudo=True) and dispatches non-blocking
  AppNotification + Web Push alerts to Sudo + manage_permissions + confirm_accessories_ready users.
"""

import logging
from django.db import transaction
from django.utils import timezone

from .audit_utils import log_action
from .cache_version import bump_cache_version
from .models_auth import UserProfile
from .models_production import AppNotification, ModelItem
from .models_push import DismissedNotificationKey
from .permissions import can_confirm_accessories_ready, can_receive_notification
from .serializers import get_ext_id
from .services_push import push_owner_key, send_push_to_owners
from .services_tasks import task_user_key

logger = logging.getLogger(__name__)

_ARABIC_DIGITS_MAP = str.maketrans('٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789')


def normalize_latin_digits(value) -> str:
    if value is None:
        return ''
    return str(value).translate(_ARABIC_DIGITS_MAP)


def _parse_bool(val, default: bool = False) -> bool:
    if val is None:
        return default
    if isinstance(val, bool):
        return val
    if isinstance(val, (int, float)):
        return bool(val)
    text = str(val).strip().lower()
    if text in ('true', '1', 'yes', 'on'):
        return True
    if text in ('false', '0', 'no', 'off', ''):
        return False
    return default


def _actor_display_name(profile, fallback: str = '') -> str:
    if profile is not None:
        real = str(getattr(profile, 'real_name', '') or '').strip()
        if real:
            return real
        uname = str(getattr(profile, 'username', '') or '').strip()
        if uname:
            return uname
    clean_fallback = str(fallback or '').strip()
    return clean_fallback or 'مستخدم النظام'


def build_accessories_summary(model: ModelItem) -> list:
    """Returns structured summary of all ModelAccessory entries for the 409 gate modal."""
    rows = []
    for acc in model.accessories.all().order_by('id'):
        required = float(acc.planned_quantity or 0)
        issued = float(acc.issued_quantity or 0)
        rows.append({
            'name': str(acc.accessory_name or acc.accessory_code or 'إكسسوار').strip(),
            'code': str(acc.accessory_code or '').strip(),
            'unit': str(acc.unit or 'قطعة').strip(),
            'target_type': str(acc.target_type or 'shirt'),
            'required': required,
            'issued': issued,
            'is_issued': bool(acc.is_issued),
        })
    return rows


def check_accessories_readiness_gate(model: ModelItem, data: dict) -> dict:
    """
    Checks whether `model` may enter Sewing.

    Returns:
      - {'allowed': True, 'overridden': False} when accessories_ready_for_sewing is True
      - {'allowed': True, 'overridden': True, 'reason': str} when a valid override + exact model code is supplied
      - {'allowed': False, 'payload': {...}} otherwise (caller must return HTTP 409)
    """
    if getattr(model, 'accessories_ready_for_sewing', False):
        return {'allowed': True, 'overridden': False, 'reason': ''}

    payload_data = data if isinstance(data, dict) else {}
    raw_override = (
        payload_data.get('override_accessories_gate')
        if 'override_accessories_gate' in payload_data
        else payload_data.get('overrideAccessoriesGate')
    )
    override_flag = _parse_bool(raw_override, default=False)

    raw_confirm_code = (
        payload_data.get('confirm_model_code')
        if 'confirm_model_code' in payload_data
        else payload_data.get('confirmModelCode')
    )
    normalized_confirm = normalize_latin_digits(raw_confirm_code).strip().lower()
    normalized_expected = normalize_latin_digits(model.model_code).strip().lower()

    if override_flag and normalized_confirm and normalized_confirm == normalized_expected:
        raw_reason = (
            payload_data.get('override_reason')
            or payload_data.get('overrideReason')
            or payload_data.get('sewing_accessories_override_reason')
            or ''
        )
        return {
            'allowed': True,
            'overridden': True,
            'reason': str(raw_reason).strip()[:500],
        }

    return {
        'allowed': False,
        'overridden': False,
        'payload': {
            'code': 'accessories_not_ready',
            'detail': 'لم يتم تأكيد جاهزية إكسسوارات هذا الموديل للمكن بعد.',
            'model_id': model.pk,
            'model_ext_id': get_ext_id(model),
            'model_code': model.model_code,
            'accessories_summary': build_accessories_summary(model),
        },
    }


def get_authorized_accessories_gate_recipients() -> list:
    """Returns all active UserProfiles who are Sudo or hold confirm_accessories_ready + notif_accessory_gate_override."""
    recipients = []
    for profile in UserProfile.objects.select_related('role').filter(is_active=True):
        if can_confirm_accessories_ready(profile) and can_receive_notification(profile, 'notif_accessory_gate_override'):
            recipients.append(profile)
    return recipients


def notify_accessories_gate_override(
    model: ModelItem,
    *,
    actor_name: str,
    workshop_name: str = '',
    reason: str = '',
):
    """Dispatches non-blocking AppNotification + Web Push to Sudo / manage_permissions / confirm_accessories_ready users."""
    try:
        recipients = get_authorized_accessories_gate_recipients()
        if not recipients:
            return
        code = str(model.model_code or '').strip()
        workshop_part = f' إلى ورشة ({workshop_name})' if workshop_name else ''
        reason_part = f' — السبب: {reason}' if reason else ''
        notif_title = f'⚠️ دخول للمكن بدون تأكيد الإكسسوارات — موديل {code}'
        notif_body = (
            f'قام {actor_name} بإدخال الموديل {code} إلى قسم المكن{workshop_part} '
            f'رغم عدم تأكيد جاهزية الإكسسوارات{reason_part}.'
        )
        notif_key = f'accessories-gate-override-{model.pk}'
        owner_keys = []
        for recipient in recipients:
            AppNotification.objects.update_or_create(
                user=recipient,
                notification_key=notif_key,
                defaults={
                    'title': notif_title[:255],
                    'message': notif_body,
                    'urgency': 'overdue',
                    'stage': 'accessories_readiness',
                    'model': model,
                    'target_name': (workshop_name or code)[:200],
                    'expected_date': timezone.localdate(),
                    'is_read': False,
                    'is_dismissed': False,
                    'snoozed_until': None,
                },
            )
            owner_keys.append(push_owner_key(recipient))
            # Clear any previous dismissal for this model key so a fresh override surfaces again.
            owner_k = task_user_key(recipient)
            if owner_k:
                DismissedNotificationKey.objects.filter(
                    owner_key=owner_k,
                    notification_key=notif_key,
                ).delete()

        if owner_keys:
            send_push_to_owners(
                owner_keys,
                title=notif_title,
                body=notif_body,
                url='/?tab=sewing',
                tag=notif_key,
                category='accessories_readiness',
                notification_channel='notif_accessory_gate_override',
                require_interaction=True,
            )
        bump_cache_version('notifications', 'state')
    except Exception:
        logger.warning(
            'Failed dispatching accessories gate override notification for model=%s',
            getattr(model, 'pk', None),
            exc_info=True,
        )


def record_accessories_gate_override(
    model_pk: int,
    *,
    actor_profile=None,
    actor_name: str = '',
    workshop_name: str = '',
    reason: str = '',
    request=None,
) -> ModelItem:
    """Marks the override on ModelItem atomically, writes AuditLog (include_sudo=True), and dispatches alerts."""
    resolved_actor = _actor_display_name(actor_profile, fallback=actor_name)
    clean_reason = str(reason or '').strip()[:500]
    now = timezone.now()

    with transaction.atomic():
        locked_model = ModelItem.objects.select_for_update(of=('self',)).get(pk=model_pk)
        locked_model.entered_sewing_without_accessories_confirmation = True
        locked_model.sewing_accessories_override_by = resolved_actor[:150]
        locked_model.sewing_accessories_override_at = now
        locked_model.sewing_accessories_override_reason = clean_reason
        locked_model._skip_timeline_signal = True
        locked_model.save(update_fields=[
            'entered_sewing_without_accessories_confirmation',
            'sewing_accessories_override_by',
            'sewing_accessories_override_at',
            'sewing_accessories_override_reason',
            'updated_at',
        ])

    log_action(
        request,
        section='المكن',
        action_type='status_change',
        target_name=locked_model.model_code,
        details=(
            f'تجاوز بوابة جاهزية الإكسسوارات وإدخال الموديل {locked_model.model_code} للمكن'
            + (f' (ورشة: {workshop_name})' if workshop_name else '')
            + (f' — السبب: {clean_reason}' if clean_reason else '')
        ),
        changes=[
            {
                'field': 'entered_sewing_without_accessories_confirmation',
                'label': 'دخول المكن بدون تأكيد الإكسسوارات',
                'old': 'لا',
                'new': 'نعم (بتجاوز صريح)',
            },
            {
                'field': 'sewing_accessories_override_by',
                'label': 'المسؤول عن التجاوز',
                'old': '—',
                'new': resolved_actor,
            },
            *(
                [{'field': 'sewing_accessories_override_reason', 'label': 'سبب التجاوز', 'old': '—', 'new': clean_reason}]
                if clean_reason
                else []
            ),
        ],
        user=actor_profile,
        include_sudo=True,
    )

    notify_accessories_gate_override(
        locked_model,
        actor_name=resolved_actor,
        workshop_name=workshop_name,
        reason=clean_reason,
    )
    return locked_model


def get_user_accessories_gate_notifications(profile) -> list:
    """Returns open accessories-gate override notifications for authorized & subscribed users."""
    if not can_confirm_accessories_ready(profile):
        return []
    if not can_receive_notification(profile, 'notif_accessory_gate_override'):
        return []

    now = timezone.now()
    owner_k = task_user_key(profile)
    dismissed_keys = (
        set(
            DismissedNotificationKey.objects.filter(owner_key=owner_k).values_list(
                'notification_key', flat=True
            )
        )
        if owner_k
        else set()
    )
    rows = (
        AppNotification.objects.filter(
            user=profile,
            stage='accessories_readiness',
            is_dismissed=False,
        )
        .select_related('model')
        .order_by('-created_at', '-id')[:40]
    )
    out = []
    for row in rows:
        if row.is_read or row.is_dismissed:
            continue
        if row.snoozed_until and row.snoozed_until > now:
            continue
        # Hide automatically if the model's accessories readiness was later confirmed
        if row.model is not None and getattr(row.model, 'accessories_ready_for_sewing', False):
            continue
        notif_key = row.notification_key or f'accessories-gate-notif-{row.pk}'
        if notif_key in dismissed_keys or str(row.pk) in dismissed_keys:
            continue
        model_code = row.model.model_code if row.model else (row.target_name or 'جاهزية الإكسسوارات')
        model_ext_id = (row.model.client_id or str(row.model_id)) if row.model else ''
        out.append({
            'id': notif_key,
            'db_id': row.pk,
            'title': row.title,
            'message': row.message,
            'urgency': row.urgency or 'overdue',
            'stage': 'accessories_readiness',
            'kind': 'accessories_readiness',
            'permission_key': 'confirm_accessories_ready',
            'notification_channel': 'notif_accessory_gate_override',
            'link_tab': 'sewing',
            'model_id': model_ext_id,
            'model_code': model_code,
            'target_name': row.target_name or model_code,
            'expected_date': row.expected_date.isoformat() if row.expected_date else '',
            'created_at': row.created_at.isoformat() if row.created_at else '',
        })
    return out
