"""
Material Anomaly & Tampering Monitor service (رقابة الخامات والانحرافات).

Enforces:
- Strict permission-gated alerts (AppNotification + Web Push ONLY to users with
  `material_anomaly_alerts`, `material_anomaly_resolve`, `manage_permissions`, or Sudo).
- Atomic warehouse reconciliation using Decimal math and safe `select_for_update(of=('self',))`.
- Zero circular / infinite triggers during remediation via thread-local suppression.
"""
from contextlib import contextmanager
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
import logging
import threading

from django.db import transaction
from django.db.models import Q
from django.utils import timezone

from .audit_utils import log_action
from .cache_version import bump_cache_version
from .models_auth import UserProfile
from .models_production import (
    AppNotification,
    CuttingRecord,
    ModelAccessory,
    ModelItem,
    ModelRequirement,
    ModelTimeline,
)
from .models_push import DismissedNotificationKey, push_owner_key
from .models_tasks import task_user_key
from .models_warehouse import (
    ANOMALY_TYPE_DELETED_MODEL_UNREFUNDED,
    ANOMALY_TYPE_MANUAL_STOCK_ADJUSTMENT,
    ANOMALY_TYPE_POST_CUTTING_FABRIC,
    ANOMALY_TYPE_POST_ISSUE_ACCESSORY,
    ANOMALY_TYPE_ROUTING_WITH_MATERIALS,
    Accessory,
    AccessoryTransaction,
    FabricColor,
    FabricTransaction,
    MATERIAL_ANOMALY_SEVERITY_LABELS,
    MATERIAL_ANOMALY_STATUS_LABELS,
    MATERIAL_ANOMALY_TYPE_LABELS,
    MaterialAnomalyEvent,
)
from .permissions import can_receive_notification, can_view_material_anomalies
from .serializers import resolve_by_id
from .services_pipeline import recompute_model_part_totals, sync_reserved_quantities
from .services_push import send_push_to_owners

logger = logging.getLogger(__name__)

_SUPPRESS_LOCAL = threading.local()


def is_anomaly_recording_suppressed() -> bool:
    return bool(getattr(_SUPPRESS_LOCAL, 'depth', 0) > 0)


@contextmanager
def suppress_anomaly_recording():
    """Prevents remediation actions from triggering circular anomaly events."""
    depth = getattr(_SUPPRESS_LOCAL, 'depth', 0)
    _SUPPRESS_LOCAL.depth = depth + 1
    try:
        yield
    finally:
        _SUPPRESS_LOCAL.depth = max(0, getattr(_SUPPRESS_LOCAL, 'depth', 1) - 1)


def _to_dec(value, default: Decimal = Decimal('0'), places: int = 3) -> Decimal:
    if value is None or value == '':
        return default
    try:
        d = Decimal(str(value).strip())
        if not d.is_finite():
            return default
        q = Decimal('10') ** (-places)
        return d.quantize(q, rounding=ROUND_HALF_UP)
    except (InvalidOperation, TypeError, ValueError):
        return default


def _fmt_num(val) -> str:
    d = _to_dec(val, Decimal('0'), places=3)
    s = format(d.normalize(), 'f')
    if '.' in s:
        s = s.rstrip('0').rstrip('.')
    return s or '0'


def _profile_display_name(profile, fallback: str = 'مدير النظام') -> str:
    if profile is None:
        return fallback
    return (
        str(getattr(profile, 'real_name', '') or '').strip()
        or str(getattr(profile, 'username', '') or '').strip()
        or fallback
    )


def get_authorized_anomaly_recipients() -> list:
    """Returns active UserProfiles authorized and subscribed to receive material anomaly alerts."""
    recipients = []
    seen_pks = set()
    qs = UserProfile.objects.select_related('role').filter(is_active=True)
    for prof in qs:
        if prof.pk in seen_pks:
            continue
        if can_view_material_anomalies(prof) and can_receive_notification(prof, 'notif_material_anomalies'):
            seen_pks.add(prof.pk)
            recipients.append(prof)
    # Always include Sudo accounts even if is_active was somehow toggled
    for sudo_prof in UserProfile.objects.select_related('role').filter(is_sudo=True):
        if sudo_prof.pk not in seen_pks:
            seen_pks.add(sudo_prof.pk)
            recipients.append(sudo_prof)
    return recipients


def _extract_int_id(val):
    if val is None or val == '':
        return None
    if isinstance(val, int):
        return val
    s = str(val).strip()
    return int(s) if s.isdigit() else None


def _derive_forensic_mechanism(event: MaterialAnomalyEvent, before: dict, after: dict) -> tuple:
    """
    Returns (source_method_code, source_method_label, source_screen_label) describing
    EXACTLY how and from which screen the anomaly event occurred.
    """
    atype = str(event.anomaly_type or '').strip()
    mtype = str(event.material_type or 'fabric').strip()
    target_kind = str(before.get('target_kind') or after.get('target_kind') or '').strip()
    action_kind = str(after.get('action') or before.get('action') or '').strip().lower()
    wh_screen = 'مخزن الإكسسوارات' if mtype == 'accessory' else 'مخزن القماش'

    if atype == ANOMALY_TYPE_MANUAL_STOCK_ADJUSTMENT:
        if action_kind == 'cycle_count':
            return (
                'cycle_count',
                'تسوية جرد فعلي للمخزن (⚖️ الجرد الفعلي)',
                f'الجرد الفعلي — {wh_screen}',
            )
        if action_kind == 'deduct':
            return (
                'manual_withdrawal',
                'حركة صرف مخزني يدوي بدون ربط بموديل (- صرف)',
                wh_screen,
            )
        if action_kind == 'add':
            return (
                'manual_addition',
                'حركة وارد / إضافة يدوية للمخزن (+ وارد)',
                wh_screen,
            )
        if action_kind in ('delete', 'delete_transaction', 'edit_transaction'):
            return (
                'transaction_edit_delete',
                'حذف أو تعديل حركة مخزنية سابقة',
                wh_screen,
            )
        return (
            'direct_balance_edit',
            'تعديل مباشر لرقم الرصيد من بطاقة الصنف (زر التعديل ✎)',
            wh_screen,
        )

    if atype in (ANOMALY_TYPE_POST_CUTTING_FABRIC, ANOMALY_TYPE_POST_ISSUE_ACCESSORY):
        if target_kind == 'cutting_record' and action_kind == 'delete':
            return (
                'transaction_edit_delete',
                'حذف أو تعديل فرشة قص مسجلة',
                'قسم القص',
            )
        screen = 'قسم القص' if target_kind == 'cutting_record' else 'بطاقة الموديل / التصميم'
        return (
            'post_stage_model_edit',
            'تعديل مخصصات أو استهلاك موديل بعد الصرف / القص',
            screen,
        )

    if atype == ANOMALY_TYPE_ROUTING_WITH_MATERIALS:
        return (
            'routing_change',
            'تعديل خط السير لموديل عليه خامات مصروفة',
            'خط سير الموديل',
        )

    if atype == ANOMALY_TYPE_DELETED_MODEL_UNREFUNDED:
        return (
            'deleted_model',
            'حذف موديل بأرصدة خامات غير مستردة',
            'إدارة الموديلات',
        )

    return (
        'other',
        MATERIAL_ANOMALY_TYPE_LABELS.get(atype, atype),
        wh_screen,
    )


def _viewer_can_see_price(viewer_profile, material_type: str) -> bool:
    if viewer_profile is None:
        return False
    if getattr(viewer_profile, 'is_sudo', False) or str(getattr(viewer_profile, 'username', '') or '').lower() == 'sudo':
        return True
    has_perm = getattr(viewer_profile, 'has_perm', None)
    if not callable(has_perm):
        return False
    if has_perm('manage_permissions'):
        return True
    if material_type == 'accessory':
        return bool(has_perm('view_accessory_prices') or has_perm('edit_accessory_prices'))
    if material_type == 'fabric':
        return bool(has_perm('view_fabric_prices') or has_perm('edit_fabric_prices'))
    return False


def enrich_and_serialize_material_anomalies(events, *, viewer_profile=None) -> list:
    """
    Bulk-enriches and serializes a list of MaterialAnomalyEvent rows with rich forensic context
    (exact mechanism, screen, model linkage, recorded reason, actor role, consumable promotion)
    using O(1) batched lookups and ZERO N+1 queries.
    """
    event_list = list(events or [])
    if not event_list:
        return []

    model_pks = set()
    model_codes = set()
    acc_pks = set()
    acc_client_ids = set()
    color_pks = set()
    actor_pks = set()

    for ev in event_list:
        before = ev.before_payload if isinstance(ev.before_payload, dict) else {}
        after = ev.after_payload if isinstance(ev.after_payload, dict) else {}
        if ev.model_item_id:
            model_pks.add(ev.model_item_id)
        elif ev.model_code_snapshot:
            model_codes.add(ev.model_code_snapshot.strip())
        if ev.actor_user_id:
            actor_pks.add(ev.actor_user_id)
        if ev.material_type == 'accessory':
            for raw_id in (after.get('accessory_id'), before.get('accessory_id'), ev.material_id_snapshot):
                pk_val = _extract_int_id(raw_id)
                if pk_val is not None:
                    acc_pks.add(pk_val)
                elif raw_id:
                    acc_client_ids.add(str(raw_id).strip())
        elif ev.material_type == 'fabric':
            for raw_id in (after.get('color_id'), before.get('color_id'), ev.material_id_snapshot):
                pk_val = _extract_int_id(raw_id)
                if pk_val is not None:
                    color_pks.add(pk_val)

    models_by_pk = {}
    models_by_code = {}
    if model_pks or model_codes:
        m_cond = Q()
        if model_pks:
            m_cond |= Q(pk__in=model_pks)
        if model_codes:
            m_cond |= Q(model_code__in=model_codes, is_deleted=False)
        for m in ModelItem.objects.filter(m_cond).only('id', 'client_id', 'model_code', 'model_type', 'status'):
            models_by_pk[m.pk] = m
            if m.model_code:
                models_by_code[m.model_code.strip().lower()] = m

    accessories_by_pk = {}
    accessories_by_cid = {}
    if acc_pks or acc_client_ids:
        a_cond = Q()
        if acc_pks:
            a_cond |= Q(pk__in=acc_pks)
        if acc_client_ids:
            a_cond |= Q(client_id__in=acc_client_ids)
        for a in Accessory.objects.filter(a_cond).only(
            'id', 'client_id', 'code', 'name', 'unit', 'price_per_unit', 'supplier', 'is_general_consumable'
        ):
            accessories_by_pk[a.pk] = a
            if a.client_id:
                accessories_by_cid[a.client_id] = a

    colors_by_pk = {}
    if color_pks:
        for col in FabricColor.objects.select_related('fabric').filter(pk__in=color_pks):
            colors_by_pk[col.pk] = col

    actors_by_pk = {}
    if actor_pks:
        for u in UserProfile.objects.select_related('role').filter(pk__in=actor_pks):
            actors_by_pk[u.pk] = u

    can_see_acc_price = _viewer_can_see_price(viewer_profile, 'accessory')
    can_see_fab_price = _viewer_can_see_price(viewer_profile, 'fabric')

    results = []
    for event in event_list:
        before = event.before_payload if isinstance(event.before_payload, dict) else {}
        after = event.after_payload if isinstance(event.after_payload, dict) else {}
        target_kind = str(before.get('target_kind') or after.get('target_kind') or '').strip()
        is_revertible = bool(
            event.status == 'open'
            and target_kind in ('model_requirement', 'model_accessory', 'fabric_color', 'accessory', 'cutting_record')
        )
        is_correctable = bool(
            event.status == 'open'
            and target_kind in ('model_requirement', 'model_accessory', 'fabric_color', 'accessory', 'cutting_record')
        )

        source_method_code, source_method_label, source_screen_label = _derive_forensic_mechanism(
            event, before, after
        )

        # Model linkage context
        model_obj = models_by_pk.get(event.model_item_id) if event.model_item_id else None
        if model_obj is None and event.model_code_snapshot:
            model_obj = models_by_code.get(event.model_code_snapshot.strip().lower())
        linked_model_code = (
            str(event.model_code_snapshot or '').strip()
            or (str(model_obj.model_code or '').strip() if model_obj else '')
        )
        is_linked_to_model = bool(linked_model_code or model_obj is not None)
        linked_model_badge = (
            f'موديل #{linked_model_code}'
            if linked_model_code
            else 'غير مرتبط بموديل (صرف / تعديل حر بالمخزن)'
        )
        linked_model_ext_id = (
            (model_obj.client_id or str(model_obj.pk)) if model_obj is not None else ''
        )
        linked_model_type = (
            str(event.model_name_snapshot or '').strip()
            or (str(model_obj.model_type or '').strip() if model_obj else '')
        )
        linked_model_stage = str(model_obj.status or '').strip() if model_obj is not None else ''

        # Reason / notes written by the actor
        raw_reason = (
            after.get('notes')
            or before.get('notes')
            or after.get('reason')
            or before.get('reason')
            or after.get('session_title')
            or before.get('session_title')
            or ''
        )
        recorded_reason = str(raw_reason).strip()
        recorded_reason_display = (
            recorded_reason if recorded_reason else 'لم يكتب الموظف سبباً أو ملاحظة'
        )

        # Actor role title
        actor_obj = actors_by_pk.get(event.actor_user_id) if event.actor_user_id else None
        actor_role_title = ''
        if actor_obj is not None:
            actor_role_title = (
                (actor_obj.role.name if actor_obj.role else '')
                or (actor_obj.role_title or '')
                or ('الإدارة العليا' if actor_obj.is_sudo_account() else '')
            )

        # Related material lookup (Accessory / FabricColor)
        acc_obj = None
        if event.material_type == 'accessory':
            for raw_id in (after.get('accessory_id'), before.get('accessory_id'), event.material_id_snapshot):
                pk_val = _extract_int_id(raw_id)
                if pk_val is not None and pk_val in accessories_by_pk:
                    acc_obj = accessories_by_pk[pk_val]
                    break
                if raw_id and str(raw_id).strip() in accessories_by_cid:
                    acc_obj = accessories_by_cid[str(raw_id).strip()]
                    break

        color_obj = None
        if event.material_type == 'fabric':
            for raw_id in (after.get('color_id'), before.get('color_id'), event.material_id_snapshot):
                pk_val = _extract_int_id(raw_id)
                if pk_val is not None and pk_val in colors_by_pk:
                    color_obj = colors_by_pk[pk_val]
                    break

        supplier_name = ''
        estimated_financial_impact = None
        delta_dec = _to_dec(event.stock_delta, Decimal('0'), places=3)
        if acc_obj is not None:
            supplier_name = str(acc_obj.supplier or '').strip()
            if can_see_acc_price and delta_dec != 0 and float(acc_obj.price_per_unit or 0) > 0:
                estimated_financial_impact = round(
                    float(delta_dec) * float(acc_obj.price_per_unit), 2
                )
        elif color_obj is not None:
            supplier_name = str(getattr(color_obj.fabric, 'supplier', '') or '').strip()
            if can_see_fab_price and delta_dec != 0 and float(color_obj.price_per_unit or 0) > 0:
                estimated_financial_impact = round(
                    float(delta_dec) * float(color_obj.price_per_unit), 2
                )

        can_promote_to_consumable = bool(
            event.status == 'open'
            and event.material_type == 'accessory'
            and acc_obj is not None
            and not bool(acc_obj.is_general_consumable)
            and not is_linked_to_model
            and event.anomaly_type == ANOMALY_TYPE_MANUAL_STOCK_ADJUSTMENT
        )

        status_label = 'معتمد' if event.status == 'ignored' else MATERIAL_ANOMALY_STATUS_LABELS.get(event.status, event.status)

        results.append({
            'id': event.pk,
            'anomaly_type': event.anomaly_type,
            'anomaly_type_label': MATERIAL_ANOMALY_TYPE_LABELS.get(event.anomaly_type, event.anomaly_type),
            'severity': event.severity,
            'severity_label': MATERIAL_ANOMALY_SEVERITY_LABELS.get(event.severity, event.severity),
            'status': event.status,
            'status_label': status_label,
            'model_item_id': event.model_item_id,
            'model_code_snapshot': event.model_code_snapshot or '',
            'model_name_snapshot': event.model_name_snapshot or '',
            'material_type': event.material_type,
            'material_id_snapshot': event.material_id_snapshot or '',
            'material_name_snapshot': event.material_name_snapshot or '',
            'before_payload': before,
            'after_payload': after,
            'stock_delta': float(delta_dec),
            'actor_name': event.actor_name or '',
            'actor_user_id': event.actor_user_id,
            'actor_role_title': actor_role_title,
            'occurred_at': event.occurred_at.isoformat() if event.occurred_at else '',
            'resolved_by_name': event.resolved_by_name or '',
            'resolved_at': event.resolved_at.isoformat() if event.resolved_at else None,
            'resolution_note': event.resolution_note or '',
            'corrected_value': (
                float(_to_dec(event.corrected_value, Decimal('0'), places=3))
                if event.corrected_value is not None
                else None
            ),
            'is_revertible': is_revertible,
            'is_correctable': is_correctable,
            # Rich forensic fields
            'source_method_code': source_method_code,
            'source_method_label': source_method_label,
            'source_screen_label': source_screen_label,
            'is_linked_to_model': is_linked_to_model,
            'linked_model_badge': linked_model_badge,
            'linked_model_ext_id': linked_model_ext_id,
            'linked_model_type': linked_model_type,
            'linked_model_stage': linked_model_stage,
            'recorded_reason': recorded_reason,
            'recorded_reason_display': recorded_reason_display,
            'supplier_name': supplier_name,
            'estimated_financial_impact': estimated_financial_impact,
            'accessory_pk': acc_obj.pk if acc_obj is not None else None,
            'accessory_ext_id': (acc_obj.client_id or str(acc_obj.pk)) if acc_obj is not None else '',
            'accessory_is_general_consumable': bool(acc_obj.is_general_consumable) if acc_obj is not None else False,
            'can_promote_to_consumable': can_promote_to_consumable,
        })
    return results


def serialize_material_anomaly(event: MaterialAnomalyEvent, *, viewer_profile=None) -> dict:
    return enrich_and_serialize_material_anomalies([event], viewer_profile=viewer_profile)[0]


def record_material_anomaly(
    *,
    anomaly_type: str,
    severity: str = 'high',
    model_item=None,
    model_code_snapshot: str = '',
    model_name_snapshot: str = '',
    material_type: str = 'fabric',
    material_id_snapshot: str = '',
    material_name_snapshot: str = '',
    before_payload: dict = None,
    after_payload: dict = None,
    stock_delta=Decimal('0'),
    actor_name: str = '',
    actor_profile=None,
    actor_user_id=None,
):
    """
    Records a MaterialAnomalyEvent and notifies ONLY authorized users
    (material_anomaly_alerts / material_anomaly_resolve / manage_permissions / Sudo).
    No-op when inside `suppress_anomaly_recording()`.
    """
    if is_anomaly_recording_suppressed():
        return None

    clean_severity = severity if severity in ('medium', 'high', 'critical') else 'high'
    clean_mat_type = material_type if material_type in ('fabric', 'accessory', 'routing') else 'fabric'

    resolved_model_code = (
        str(model_code_snapshot or '').strip()
        or (str(getattr(model_item, 'model_code', '') or '').strip() if model_item is not None else '')
    )
    resolved_model_name = (
        str(model_name_snapshot or '').strip()
        or (str(getattr(model_item, 'model_type', '') or '').strip() if model_item is not None else '')
    )
    resolved_actor_name = (
        str(actor_name or '').strip()
        or _profile_display_name(actor_profile, fallback='مستخدم النظام')
    )
    resolved_actor_id = (
        actor_user_id
        if actor_user_id is not None
        else (getattr(actor_profile, 'pk', None) if actor_profile is not None else None)
    )
    delta_dec = _to_dec(stock_delta, Decimal('0'), places=3)

    event = MaterialAnomalyEvent.objects.create(
        anomaly_type=anomaly_type,
        severity=clean_severity,
        status='open',
        model_item=model_item if getattr(model_item, 'pk', None) else None,
        model_code_snapshot=resolved_model_code[:120],
        model_name_snapshot=resolved_model_name[:200],
        material_type=clean_mat_type,
        material_id_snapshot=str(material_id_snapshot or '')[:120],
        material_name_snapshot=str(material_name_snapshot or '')[:255],
        before_payload=before_payload if isinstance(before_payload, dict) else {},
        after_payload=after_payload if isinstance(after_payload, dict) else {},
        stock_delta=delta_dec,
        actor_name=resolved_actor_name[:200],
        actor_user_id=resolved_actor_id,
    )

    # Dispatch AppNotification + Web Push ONLY to authorized auditors
    try:
        recipients = get_authorized_anomaly_recipients()
        type_label = MATERIAL_ANOMALY_TYPE_LABELS.get(anomaly_type, anomaly_type)
        sev_prefix = '🚨' if clean_severity == 'critical' else '⚠️'
        model_part = f' — موديل {resolved_model_code}' if resolved_model_code else ''
        notif_title = f'{sev_prefix} رقابة الخامات: {type_label}{model_part}'
        sign = '+' if delta_dec > 0 else ''
        delta_part = f' | أثر المخزن: {sign}{_fmt_num(delta_dec)}' if delta_dec != 0 else ''
        notif_body = (
            f'قام {resolved_actor_name} بعملية ({type_label}) على {material_name_snapshot or "خامة"}'
            f'{model_part}{delta_part}. يرجى المراجعة من شاشة رقابة الخامات.'
        )
        notif_key = f'material-anomaly-{event.pk}'
        notif_urgency = 'critical' if clean_severity == 'critical' else 'overdue'

        owner_keys = []
        for recipient in recipients:
            AppNotification.objects.update_or_create(
                user=recipient,
                notification_key=notif_key,
                defaults={
                    'title': notif_title[:255],
                    'message': notif_body,
                    'urgency': notif_urgency,
                    'stage': 'material_anomaly',
                    'model': event.model_item,
                    'target_name': (material_name_snapshot or type_label)[:200],
                    'expected_date': timezone.localdate(),
                    'is_read': False,
                    'is_dismissed': False,
                    'snoozed_until': None,
                },
            )
            owner_keys.append(push_owner_key(recipient))

        if owner_keys:
            send_push_to_owners(
                owner_keys,
                title=notif_title,
                body=notif_body,
                url='/?tab=settings&settings_tab=material_anomalies',
                tag=notif_key,
                category='material_anomaly',
                notification_channel='notif_material_anomalies',
                require_interaction=(clean_severity == 'critical'),
            )
        bump_cache_version('notifications', 'state')
    except Exception:
        logger.warning(
            'Failed dispatching material anomaly notification for event=%s',
            event.pk,
            exc_info=True,
        )

    return event


def get_user_material_anomaly_notifications(profile) -> list:
    """
    Returns open material anomaly AppNotifications ONLY if the user holds
    `material_anomaly_alerts`/`material_anomaly_resolve`/`manage_permissions`/Sudo
    AND is subscribed to `notif_material_anomalies`.
    """
    if not can_view_material_anomalies(profile):
        return []
    if not can_receive_notification(profile, 'notif_material_anomalies'):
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
            stage='material_anomaly',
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
        notif_key = row.notification_key or f'material-anomaly-notif-{row.pk}'
        if notif_key in dismissed_keys or str(row.pk) in dismissed_keys:
            continue
        model_code = row.model.model_code if row.model else (row.target_name or 'رقابة الخامات')
        model_ext_id = (row.model.client_id or str(row.model_id)) if row.model else ''
        out.append({
            'id': notif_key,
            'db_id': row.pk,
            'title': row.title,
            'message': row.message,
            'urgency': row.urgency or 'critical',
            'stage': 'material_anomaly',
            'kind': 'material_anomaly',
            'permission_key': 'material_anomaly_alerts',
            'notification_channel': 'notif_material_anomalies',
            'link_tab': 'settings:material_anomalies',
            'model_code': model_code,
            'model_id': model_ext_id,
            'source_name': row.target_name or 'رقابة الخامات والانحرافات',
            'target_name': row.target_name or 'رقابة الخامات والانحرافات',
            'expected_date': (
                row.expected_date.isoformat()
                if row.expected_date
                else (timezone.localtime(row.created_at).date().isoformat() if row.created_at else '')
            ),
            'days_diff': 0,
            'is_read': bool(row.is_read),
            'created_at': row.created_at.isoformat() if row.created_at else '',
        })
    return out


def _close_anomaly_notifications(event_id: int):
    notif_key = f'material-anomaly-{event_id}'
    AppNotification.objects.filter(notification_key=notif_key).update(
        is_read=True,
        is_dismissed=True,
    )


def _apply_fabric_stock_adjustment(
    *,
    color: FabricColor,
    stock_delta: Decimal,
    model_item,
    model_code: str,
    notes: str,
) -> dict:
    """
    Applies a Decimal `stock_delta` (+add / -deduct) to a locked FabricColor row
    and writes a FabricTransaction log.
    """
    delta = _to_dec(stock_delta, Decimal('0'), places=3)
    old_stock = _to_dec(color.quantity, Decimal('0'), places=3)
    if delta == 0:
        return {'old_stock': old_stock, 'new_stock': old_stock, 'delta': Decimal('0'), 'txn': None}

    if delta < 0:
        deduct_amt = abs(delta)
        if old_stock + Decimal('0.0005') < deduct_amt:
            raise ValueError(
                f'رصيد القماش ({color.fabric.name} - {color.color_code}) غير كافٍ للتسوية: '
                f'المتاح {_fmt_num(old_stock)} والمطلوب خصم {_fmt_num(deduct_amt)}.'
            )
        new_stock = max(Decimal('0'), (old_stock - deduct_amt).quantize(Decimal('0.001')))
        op = 'deduct'
        amt = deduct_amt
    else:
        new_stock = (old_stock + delta).quantize(Decimal('0.001'))
        op = 'add'
        amt = delta

    color.quantity = float(new_stock)
    color.save(update_fields=['quantity'])
    txn = FabricTransaction.objects.create(
        color=color,
        fabric=color.fabric,
        model=model_item if getattr(model_item, 'pk', None) else None,
        model_code_ref=model_code or '',
        notes=notes,
        operation=op,
        amount=float(amt),
        unit_price_snapshot=color.price_per_unit or 0,
        timestamp=timezone.now().strftime('%Y-%m-%d %H:%M'),
    )
    return {'old_stock': old_stock, 'new_stock': new_stock, 'delta': delta, 'txn': txn}


def _apply_accessory_stock_adjustment(
    *,
    acc: Accessory,
    stock_delta: Decimal,
    model_item,
    model_code: str,
    notes: str,
) -> dict:
    """
    Applies a Decimal `stock_delta` (+add / -deduct) to a locked Accessory row
    and writes an AccessoryTransaction log.
    """
    delta = _to_dec(stock_delta, Decimal('0'), places=3)
    old_stock = _to_dec(acc.current_stock, Decimal('0'), places=3)
    if delta == 0:
        return {'old_stock': old_stock, 'new_stock': old_stock, 'delta': Decimal('0'), 'txn': None}

    if delta < 0:
        deduct_amt = abs(delta)
        if old_stock + Decimal('0.0005') < deduct_amt:
            raise ValueError(
                f'رصيد الإكسسوار ({acc.name}) غير كافٍ للتسوية: '
                f'المتاح {_fmt_num(old_stock)} والمطلوب خصم {_fmt_num(deduct_amt)}.'
            )
        new_stock = max(Decimal('0'), (old_stock - deduct_amt).quantize(Decimal('0.001')))
        op = 'deduct'
        amt = deduct_amt
    else:
        new_stock = (old_stock + delta).quantize(Decimal('0.001'))
        op = 'add'
        amt = delta

    acc.current_stock = new_stock
    acc.save(update_fields=['current_stock'])
    txn = AccessoryTransaction.objects.create(
        accessory=acc,
        accessory_code=acc.code or '',
        accessory_name=acc.name or '',
        operation=op,
        amount=amt,
        model=model_item if getattr(model_item, 'pk', None) else None,
        model_code_ref=model_code or '',
        notes=notes,
        unit_price_snapshot=acc.price_per_unit or 0,
        timestamp=timezone.now().strftime('%Y-%m-%d %H:%M'),
    )
    return {'old_stock': old_stock, 'new_stock': new_stock, 'delta': delta, 'txn': txn}


def remediate_anomaly_ignore(event_id: int, *, profile, resolution_note: str = '', request=None) -> MaterialAnomalyEvent:
    resolver_name = _profile_display_name(profile)
    note = str(resolution_note or '').strip()

    with suppress_anomaly_recording():
        with transaction.atomic():
            event = MaterialAnomalyEvent.objects.select_for_update(of=('self',)).get(pk=event_id)
            if event.status != 'open':
                raise ValueError('تمت معالجة هذا الحدث مسبقاً ولا يمكن تعديله مرة أخرى.')

            event.status = 'ignored'
            event.resolved_by_name = resolver_name[:200]
            event.resolved_at = timezone.now()
            event.resolution_note = note
            event.save(update_fields=['status', 'resolved_by_name', 'resolved_at', 'resolution_note'])
            _close_anomaly_notifications(event.pk)

            log_action(
                request,
                section='رقابة الخامات والانحرافات',
                action_type='material_anomaly_ignore',
                target_name=event.model_code_snapshot or event.material_name_snapshot or f'#{event.pk}',
                details=(
                    f'اعتماد / تجاهل انحراف خامات #{event.pk} '
                    f'({MATERIAL_ANOMALY_TYPE_LABELS.get(event.anomaly_type, event.anomaly_type)})'
                    + (f' — ملاحظة: {note}' if note else '')
                ),
                changes=[
                    {'field': 'status', 'label': 'الحالة', 'old': 'مفتوح', 'new': 'معتمد / متجاهل'},
                    *(
                        [{'field': 'resolution_note', 'label': 'ملاحظة المراجع', 'old': '—', 'new': note}]
                        if note
                        else []
                    ),
                ],
                user=profile,
                include_sudo=True,
            )

    # Single approval does NOT change warehouse stock balances -> bump ONLY 'notifications' (never '/api/state/').
    bump_cache_version('notifications')
    return event


def remediate_anomalies_bulk_approve(
    *,
    profile,
    anomaly_ids=None,
    anomaly_type: str = '',
    search: str = '',
    include_critical: bool = True,
    resolution_note: str = '',
    request=None,
) -> dict:
    """
    Atomically approves all matching open MaterialAnomalyEvent rows with select_for_update(of=('self',)),
    closes their AppNotifications in bulk, writes ONE concise AuditLog (include_sudo=True),
    and bumps ONLY 'notifications' cache version (ZERO /api/state/ cache bust!).
    """
    resolver_name = _profile_display_name(profile)
    note = str(resolution_note or '').strip() or 'اعتماد جماعي بعد المراجعة'
    now = timezone.now()

    with suppress_anomaly_recording():
        with transaction.atomic():
            qs = MaterialAnomalyEvent.objects.select_for_update(of=('self',)).filter(status='open')

            if anomaly_ids is not None:
                clean_ids = []
                for raw_id in anomaly_ids:
                    try:
                        clean_ids.append(int(raw_id))
                    except (TypeError, ValueError):
                        continue
                if not clean_ids:
                    return {
                        'approved_count': 0,
                        'approved_ids': [],
                    }
                qs = qs.filter(pk__in=clean_ids)

            clean_type = str(anomaly_type or '').strip()
            if clean_type and clean_type != 'all':
                qs = qs.filter(anomaly_type=clean_type)

            clean_search = str(search or '').strip()
            if clean_search:
                qs = qs.filter(
                    Q(model_code_snapshot__icontains=clean_search)
                    | Q(model_name_snapshot__icontains=clean_search)
                    | Q(material_name_snapshot__icontains=clean_search)
                    | Q(actor_name__icontains=clean_search)
                    | Q(resolution_note__icontains=clean_search)
                    | Q(resolved_by_name__icontains=clean_search)
                )

            if not include_critical:
                qs = qs.exclude(severity='critical')

            locked_events = list(qs.order_by('id'))
            approved_ids = [ev.pk for ev in locked_events]
            if not approved_ids:
                return {
                    'approved_count': 0,
                    'approved_ids': [],
                }

            MaterialAnomalyEvent.objects.filter(pk__in=approved_ids, status='open').update(
                status='ignored',
                resolved_by_name=resolver_name[:200],
                resolved_at=now,
                resolution_note=note,
            )

            notif_keys = [f'material-anomaly-{eid}' for eid in approved_ids]
            AppNotification.objects.filter(notification_key__in=notif_keys).update(
                is_read=True,
                is_dismissed=True,
            )

            log_action(
                request,
                section='رقابة الخامات والانحرافات',
                action_type='material_anomaly_ignore',
                target_name=f'اعتماد جماعي ({len(approved_ids)} بند)',
                details=(
                    f'اعتماد جماعي لعدد {len(approved_ids)} من أحداث رقابة الخامات والانحرافات'
                    + (f' — ملاحظة: {note}' if note else '')
                ),
                changes=[
                    {
                        'field': 'approved_count',
                        'label': 'عدد البنود المعتمدة',
                        'old': '0',
                        'new': str(len(approved_ids)),
                    },
                    {
                        'field': 'resolution_note',
                        'label': 'ملاحظة المراجع',
                        'old': '—',
                        'new': note,
                    },
                ],
                user=profile,
                include_sudo=True,
            )

    # Strictly bump ONLY 'notifications' — never bust '/api/state/' ETag cache!
    bump_cache_version('notifications')
    return {
        'approved_count': len(approved_ids),
        'approved_ids': approved_ids,
    }


def promote_accessory_to_consumable_and_approve(
    event_id: int,
    *,
    profile,
    resolution_note: str = '',
    request=None,
) -> dict:
    """
    Promotes the accessory linked to `event_id` to `is_general_consumable=True` AND atomically
    approves this event plus all open unlinked-withdrawal anomalies for that accessory.
    """
    resolver_name = _profile_display_name(profile)
    note = str(resolution_note or '').strip() or 'تعيين كصنف استهلاكي عام + اعتماد'
    now = timezone.now()

    with suppress_anomaly_recording():
        with transaction.atomic():
            event = MaterialAnomalyEvent.objects.select_for_update(of=('self',)).get(pk=event_id)
            if event.material_type != 'accessory':
                raise ValueError('هذا الإجراء متاح فقط لأحداث أصناف الإكسسوارات.')

            before = event.before_payload if isinstance(event.before_payload, dict) else {}
            after = event.after_payload if isinstance(event.after_payload, dict) else {}
            acc_ref = after.get('accessory_id') or before.get('accessory_id') or event.material_id_snapshot
            acc_pk = _extract_int_id(acc_ref)
            if acc_pk is not None:
                acc = Accessory.objects.select_for_update(of=('self',)).filter(pk=acc_pk).first()
            else:
                acc = Accessory.objects.select_for_update(of=('self',)).filter(client_id=str(acc_ref)).first()
            if acc is None:
                raise ValueError('صنف الإكسسوار المرتبط غير موجود في قاعدة البيانات.')

            was_consumable = bool(acc.is_general_consumable)
            if not was_consumable:
                acc.is_general_consumable = True
                acc.save(update_fields=['is_general_consumable'])

            # Approve this event + all open unlinked withdrawal anomalies on this accessory
            acc_id_candidates = [str(acc.pk)]
            if acc.client_id:
                acc_id_candidates.append(str(acc.client_id))

            candidate_events = list(
                MaterialAnomalyEvent.objects.select_for_update(of=('self',))
                .filter(
                    status='open',
                    material_type='accessory',
                    anomaly_type=ANOMALY_TYPE_MANUAL_STOCK_ADJUSTMENT,
                    model_item__isnull=True,
                )
                .filter(
                    Q(pk=event.pk) | Q(material_id_snapshot__in=acc_id_candidates)
                )
                .order_by('id')
            )

            approved_ids = []
            for cand in candidate_events:
                if cand.pk == event.pk:
                    approved_ids.append(cand.pk)
                    continue
                c_after = cand.after_payload if isinstance(cand.after_payload, dict) else {}
                c_before = cand.before_payload if isinstance(cand.before_payload, dict) else {}
                c_action = str(c_after.get('action') or c_before.get('action') or '').strip().lower()
                if c_action == 'deduct':
                    approved_ids.append(cand.pk)

            if approved_ids:
                MaterialAnomalyEvent.objects.filter(pk__in=approved_ids, status='open').update(
                    status='ignored',
                    resolved_by_name=resolver_name[:200],
                    resolved_at=now,
                    resolution_note=note,
                )
                notif_keys = [f'material-anomaly-{eid}' for eid in approved_ids]
                AppNotification.objects.filter(notification_key__in=notif_keys).update(
                    is_read=True,
                    is_dismissed=True,
                )

            acc_label = f'{acc.name} ({acc.code})' if acc.code else acc.name
            log_action(
                request,
                section='رقابة الخامات والانحرافات',
                action_type='material_anomaly_ignore',
                target_name=acc_label,
                details=(
                    f'تعيين الصنف ({acc_label}) كصنف استهلاكي عام واعتماد {len(approved_ids)} حدث انحراف مفتوح'
                ),
                changes=[
                    {
                        'field': 'is_general_consumable',
                        'label': 'صنف استهلاكي عام',
                        'old': 'نعم' if was_consumable else 'لا',
                        'new': 'نعم',
                    },
                    {
                        'field': 'approved_count',
                        'label': 'عدد البنود المعتمدة',
                        'old': '0',
                        'new': str(len(approved_ids)),
                    },
                ],
                user=profile,
                include_sudo=True,
            )

    # Accessory.is_general_consumable changed -> bump both 'notifications' and 'state'
    bump_cache_version('notifications', 'state')
    return {
        'accessory_pk': acc.pk,
        'accessory_ext_id': acc.client_id or str(acc.pk),
        'accessory_name': acc.name,
        'is_general_consumable': True,
        'approved_count': len(approved_ids),
        'approved_ids': approved_ids,
    }


def remediate_anomaly_revert(event_id: int, *, profile, resolution_note: str = '', request=None) -> MaterialAnomalyEvent:
    resolver_name = _profile_display_name(profile)
    note = str(resolution_note or '').strip()

    with suppress_anomaly_recording():
        with transaction.atomic():
            event = MaterialAnomalyEvent.objects.select_for_update(of=('self',)).get(pk=event_id)
            if event.status != 'open':
                raise ValueError('تمت معالجة هذا الحدث مسبقاً ولا يمكن التراجع عنه مرة أخرى.')

            before = event.before_payload if isinstance(event.before_payload, dict) else {}
            after = event.after_payload if isinstance(event.after_payload, dict) else {}
            target_kind = str(before.get('target_kind') or after.get('target_kind') or '').strip()
            action_kind = str(after.get('action') or before.get('action') or 'update').strip()
            model_item = None
            if event.model_item_id:
                model_item = ModelItem.objects.select_for_update(of=('self',)).filter(pk=event.model_item_id).first()

            reconcile_changes = []
            remediation_label = f'تراجع رقابة الخامات عن حدث #{event.pk} بواسطة {resolver_name}'
            if note:
                remediation_label += f' | {note}'

            if target_kind == 'model_requirement':
                from .services_fabric_ledger import get_model_color_fabric_ledger

                req_id = before.get('requirement_id') or after.get('requirement_id')
                before_qty = _to_dec(before.get('weight_kg'), Decimal('0'), places=3)
                after_qty = _to_dec(after.get('weight_kg'), Decimal('0'), places=3)
                before_color_id = before.get('color_id')
                after_color_id = after.get('color_id') or before_color_id
                had_stock_delta_applied = bool(after.get('stock_delta_applied'))
                recorded_stock_delta = _to_dec(event.stock_delta, Decimal('0'), places=3)

                if action_kind == 'create':
                    req = ModelRequirement.objects.select_for_update(of=('self',)).filter(pk=req_id).first() if req_id else None
                    color = FabricColor.objects.select_for_update(of=('self',)).filter(pk=after_color_id).first() if after_color_id else None
                    if color is None:
                        raise ValueError('تعذر العثور على لون القماش المرتبط لتنفيذ التراجع.')
                    cur_qty = _to_dec(req.planned_quantity, Decimal('0'), places=3) if req else after_qty
                    if model_item is not None:
                        ledger = get_model_color_fabric_ledger(model_item, color.pk)
                        other_reqs = ModelRequirement.objects.filter(model=model_item, color=color)
                        if req is not None:
                            other_reqs = other_reqs.exclude(pk=req.pk)
                        other_planned = sum(
                            (_to_dec(r.planned_quantity, Decimal('0'), places=3) for r in other_reqs),
                            Decimal('0'),
                        )
                        if other_planned + Decimal('0.0005') < ledger['actual_cut_kg']:
                            raise ValueError(
                                f'لا يمكن إلغاء متطلب القماش لأنه تم قص {_fmt_num(ledger["actual_cut_kg"])} كجم فعلياً في الفرشات.'
                            )
                        if not other_reqs.exists() and ledger['has_cutting_spreads']:
                            raise ValueError('لا يمكن إلغاء لون قماش عليه فرشات قص مسجلة بالفعل.')
                    if had_stock_delta_applied and cur_qty == after_qty:
                        refund_delta = -recorded_stock_delta
                    else:
                        refund_delta = cur_qty
                    adj = _apply_fabric_stock_adjustment(
                        color=color,
                        stock_delta=refund_delta,
                        model_item=model_item,
                        model_code=event.model_code_snapshot,
                        notes=f'{remediation_label} (إلغاء إضافة متطلب قماش واسترداد {_fmt_num(refund_delta)})',
                    )
                    if req is not None:
                        req.delete()
                    reconcile_changes.append({
                        'field': 'warehouse_stock',
                        'label': f'رصيد المخزن ({event.material_name_snapshot})',
                        'old': _fmt_num(adj['old_stock']),
                        'new': _fmt_num(adj['new_stock']),
                    })
                elif action_kind == 'delete':
                    if model_item is None:
                        raise ValueError('تعذر استعادة متطلب القماش لأن الموديل لم يعد موجوداً.')
                    color = FabricColor.objects.select_for_update(of=('self',)).filter(pk=before_color_id).first() if before_color_id else None
                    if color is None:
                        raise ValueError('تعذر العثور على لون القماش الأصلي لاستعادة المتطلب.')
                    deduct_delta = (-recorded_stock_delta) if had_stock_delta_applied else (-before_qty)
                    adj = _apply_fabric_stock_adjustment(
                        color=color,
                        stock_delta=deduct_delta,
                        model_item=model_item,
                        model_code=event.model_code_snapshot,
                        notes=f'{remediation_label} (استعادة متطلب قماش محذوف وتسوية {_fmt_num(abs(deduct_delta))})',
                    )
                    ModelRequirement.objects.create(
                        model=model_item,
                        color=color,
                        part_name=str(before.get('part_name') or ''),
                        planned_quantity=float(before_qty),
                        unit_price_snapshot=color.price_per_unit or 0,
                    )
                    reconcile_changes.append({
                        'field': 'warehouse_stock',
                        'label': f'رصيد المخزن ({event.material_name_snapshot})',
                        'old': _fmt_num(adj['old_stock']),
                        'new': _fmt_num(adj['new_stock']),
                    })
                else:
                    # update
                    req = ModelRequirement.objects.select_for_update(of=('self',)).filter(pk=req_id).first() if req_id else None
                    if req is None:
                        raise ValueError('تعذر العثور على متطلب القماش لتنفيذ التراجع.')
                    cur_qty = _to_dec(req.planned_quantity, Decimal('0'), places=3)
                    cur_color_id = req.color_id
                    color_pks = sorted({int(pk) for pk in (cur_color_id, before_color_id) if pk})
                    locked_colors = {
                        c.pk: c
                        for c in FabricColor.objects.select_for_update(of=('self',)).filter(pk__in=color_pks).order_by('pk')
                    }
                    if before_color_id and int(before_color_id) != int(cur_color_id):
                        if model_item is not None:
                            cur_ledger = get_model_color_fabric_ledger(model_item, cur_color_id)
                            other_cur_planned = sum(
                                (
                                    _to_dec(r.planned_quantity, Decimal('0'), places=3)
                                    for r in ModelRequirement.objects.filter(model=model_item, color_id=cur_color_id).exclude(pk=req.pk)
                                ),
                                Decimal('0'),
                            )
                            if other_cur_planned + Decimal('0.0005') < cur_ledger['actual_cut_kg']:
                                raise ValueError(
                                    f'لا يمكن التراجع عن تغيير اللون لأنه تم قص {_fmt_num(cur_ledger["actual_cut_kg"])} كجم فعلياً على اللون الحالي.'
                                )
                        if cur_color_id in locked_colors and cur_qty > 0:
                            adj1 = _apply_fabric_stock_adjustment(
                                color=locked_colors[cur_color_id],
                                stock_delta=cur_qty,
                                model_item=model_item,
                                model_code=event.model_code_snapshot,
                                notes=f'{remediation_label} (إرجاع كمية اللون المعدّل {_fmt_num(cur_qty)})',
                            )
                            reconcile_changes.append({
                                'field': f'stock_{cur_color_id}',
                                'label': f'رصيد المخزن ({locked_colors[cur_color_id].color_code})',
                                'old': _fmt_num(adj1['old_stock']),
                                'new': _fmt_num(adj1['new_stock']),
                            })
                        if int(before_color_id) in locked_colors and before_qty > 0:
                            adj2 = _apply_fabric_stock_adjustment(
                                color=locked_colors[int(before_color_id)],
                                stock_delta=-before_qty,
                                model_item=model_item,
                                model_code=event.model_code_snapshot,
                                notes=f'{remediation_label} (استعادة اللون الأصلي وخصم {_fmt_num(before_qty)})',
                            )
                            reconcile_changes.append({
                                'field': f'stock_{before_color_id}',
                                'label': f'رصيد المخزن ({locked_colors[int(before_color_id)].color_code})',
                                'old': _fmt_num(adj2['old_stock']),
                                'new': _fmt_num(adj2['new_stock']),
                            })
                        req.color_id = int(before_color_id)
                        req.planned_quantity = float(before_qty)
                        req.save(update_fields=['color_id', 'planned_quantity'])
                    else:
                        color = locked_colors.get(cur_color_id)
                        if color is None:
                            raise ValueError('تعذر العثور على لون القماش لتسوية المخزن.')
                        ledger = (
                            get_model_color_fabric_ledger(model_item, color.pk)
                            if model_item is not None
                            else None
                        )
                        other_planned = (
                            sum(
                                (
                                    _to_dec(r.planned_quantity, Decimal('0'), places=3)
                                    for r in ModelRequirement.objects.filter(model=model_item, color_id=color.pk).exclude(pk=req.pk)
                                ),
                                Decimal('0'),
                            )
                            if model_item is not None
                            else Decimal('0')
                        )
                        target_total_planned = (other_planned + before_qty).quantize(Decimal('0.001'))
                        if ledger and before_qty < cur_qty and target_total_planned + Decimal('0.0005') < ledger['actual_cut_kg']:
                            raise ValueError(
                                f'لا يمكن التراجع إلى {_fmt_num(before_qty)} كجم لأنه تم قص '
                                f'{_fmt_num(ledger["actual_cut_kg"])} كجم فعلياً في الفرشات.'
                            )
                        # Undo exact applied stock delta if requirement hasn't drifted since the event,
                        # preventing double-adjustment or phantom refunds.
                        if had_stock_delta_applied and cur_qty == after_qty:
                            stock_adj = -recorded_stock_delta
                        else:
                            stock_adj = cur_qty - before_qty
                            if stock_adj > 0 and ledger is not None:
                                safe_cap = max(
                                    Decimal('0'),
                                    ledger['actual_net_issued_kg'] - max(target_total_planned, ledger['actual_cut_kg']),
                                ).quantize(Decimal('0.001'))
                                stock_adj = min(stock_adj, safe_cap)
                        adj = _apply_fabric_stock_adjustment(
                            color=color,
                            stock_delta=stock_adj,
                            model_item=model_item,
                            model_code=event.model_code_snapshot,
                            notes=f'{remediation_label} (إعادة كمية القماش من {_fmt_num(cur_qty)} إلى {_fmt_num(before_qty)})',
                        )
                        req.planned_quantity = float(before_qty)
                        req.save(update_fields=['planned_quantity'])
                        reconcile_changes.append({
                            'field': 'planned_quantity',
                            'label': 'كمية القماش على الموديل',
                            'old': _fmt_num(cur_qty),
                            'new': _fmt_num(before_qty),
                        })
                        reconcile_changes.append({
                            'field': 'warehouse_stock',
                            'label': f'رصيد المخزن ({event.material_name_snapshot})',
                            'old': _fmt_num(adj['old_stock']),
                            'new': _fmt_num(adj['new_stock']),
                        })
                sync_reserved_quantities()

            elif target_kind == 'model_accessory':
                macc_id = before.get('model_accessory_id') or after.get('model_accessory_id')
                before_qty = _to_dec(before.get('issued_qty', before.get('planned_quantity')), Decimal('0'), places=3)
                before_planned = _to_dec(before.get('planned_quantity', before_qty), Decimal('0'), places=3)
                before_is_issued = bool(before.get('is_issued', False))
                before_acc_ref = before.get('accessory_id')
                after_acc_ref = after.get('accessory_id') or before_acc_ref

                if action_kind == 'create':
                    m_acc = ModelAccessory.objects.select_for_update(of=('self',)).filter(pk=macc_id).first() if macc_id else None
                    if m_acc is not None:
                        if m_acc.is_issued and m_acc.accessory_id_ref:
                            wh_obj = resolve_by_id(Accessory, m_acc.accessory_id_ref)
                            if wh_obj is not None:
                                locked_acc = Accessory.objects.select_for_update(of=('self',)).get(pk=wh_obj.pk)
                                refund_amt = _to_dec(m_acc.issued_quantity or m_acc.planned_quantity, Decimal('0'), places=3)
                                adj = _apply_accessory_stock_adjustment(
                                    acc=locked_acc,
                                    stock_delta=refund_amt,
                                    model_item=model_item,
                                    model_code=event.model_code_snapshot,
                                    notes=f'{remediation_label} (إلغاء إضافة إكسسوار واسترداد {_fmt_num(refund_amt)})',
                                )
                                reconcile_changes.append({
                                    'field': 'warehouse_stock',
                                    'label': f'رصيد المخزن ({locked_acc.name})',
                                    'old': _fmt_num(adj['old_stock']),
                                    'new': _fmt_num(adj['new_stock']),
                                })
                        m_acc.delete()
                elif action_kind == 'delete':
                    if model_item is None:
                        raise ValueError('تعذر استعادة الإكسسوار لأن الموديل لم يعد موجوداً.')
                    wh_obj = resolve_by_id(Accessory, before_acc_ref) if before_acc_ref else None
                    if before_is_issued and wh_obj is not None and before_qty > 0:
                        locked_acc = Accessory.objects.select_for_update(of=('self',)).get(pk=wh_obj.pk)
                        adj = _apply_accessory_stock_adjustment(
                            acc=locked_acc,
                            stock_delta=-before_qty,
                            model_item=model_item,
                            model_code=event.model_code_snapshot,
                            notes=f'{remediation_label} (استعادة إكسسوار محذوف وخصم {_fmt_num(before_qty)})',
                        )
                        reconcile_changes.append({
                            'field': 'warehouse_stock',
                            'label': f'رصيد المخزن ({locked_acc.name})',
                            'old': _fmt_num(adj['old_stock']),
                            'new': _fmt_num(adj['new_stock']),
                        })
                    ModelAccessory.objects.create(
                        model=model_item,
                        accessory_id_ref=str(before_acc_ref) if before_acc_ref else None,
                        accessory_code=str(before.get('accessory_code') or ''),
                        accessory_name=str(before.get('accessory_name') or event.material_name_snapshot or 'إكسسوار'),
                        target_type=str(before.get('target_type') or 'shirt'),
                        piece_consumption=_to_dec(before.get('piece_consumption'), Decimal('1'), places=3),
                        planned_quantity=before_planned,
                        unit=str(before.get('unit') or 'قطعة'),
                        is_issued=before_is_issued,
                        issued_quantity=before_qty if before_is_issued else Decimal('0'),
                    )
                else:
                    # update
                    m_acc = ModelAccessory.objects.select_for_update(of=('self',)).filter(pk=macc_id).first() if macc_id else None
                    if m_acc is None:
                        raise ValueError('تعذر العثور على سجل إكسسوار الموديل لتنفيذ التراجع.')
                    cur_is_issued = bool(m_acc.is_issued)
                    cur_issued = _to_dec(m_acc.issued_quantity, Decimal('0'), places=3) if cur_is_issued else Decimal('0')
                    cur_acc_wh = resolve_by_id(Accessory, m_acc.accessory_id_ref) if m_acc.accessory_id_ref else None
                    before_acc_wh = resolve_by_id(Accessory, before_acc_ref) if before_acc_ref else cur_acc_wh
                    cur_pk = cur_acc_wh.pk if cur_acc_wh else None
                    old_pk = before_acc_wh.pk if before_acc_wh else None
                    lock_pks = sorted({pk for pk in (cur_pk, old_pk) if pk})
                    locked_accs = {
                        a.pk: a
                        for a in Accessory.objects.select_for_update(of=('self',)).filter(pk__in=lock_pks).order_by('pk')
                    }
                    if cur_pk != old_pk:
                        if cur_pk in locked_accs and cur_is_issued and cur_issued > 0:
                            adj1 = _apply_accessory_stock_adjustment(
                                acc=locked_accs[cur_pk],
                                stock_delta=cur_issued,
                                model_item=model_item,
                                model_code=event.model_code_snapshot,
                                notes=f'{remediation_label} (إرجاع الصنف المعدّل {_fmt_num(cur_issued)})',
                            )
                            reconcile_changes.append({
                                'field': f'acc_stock_{cur_pk}',
                                'label': f'رصيد المخزن ({locked_accs[cur_pk].name})',
                                'old': _fmt_num(adj1['old_stock']),
                                'new': _fmt_num(adj1['new_stock']),
                            })
                        if old_pk in locked_accs and before_is_issued and before_qty > 0:
                            adj2 = _apply_accessory_stock_adjustment(
                                acc=locked_accs[old_pk],
                                stock_delta=-before_qty,
                                model_item=model_item,
                                model_code=event.model_code_snapshot,
                                notes=f'{remediation_label} (استعادة الصنف الأصلي وخصم {_fmt_num(before_qty)})',
                            )
                            reconcile_changes.append({
                                'field': f'acc_stock_{old_pk}',
                                'label': f'رصيد المخزن ({locked_accs[old_pk].name})',
                                'old': _fmt_num(adj2['old_stock']),
                                'new': _fmt_num(adj2['new_stock']),
                            })
                    elif cur_pk in locked_accs and (cur_is_issued or before_is_issued):
                        target_issued = before_qty if before_is_issued else Decimal('0')
                        stock_adj = cur_issued - target_issued
                        adj = _apply_accessory_stock_adjustment(
                            acc=locked_accs[cur_pk],
                            stock_delta=stock_adj,
                            model_item=model_item,
                            model_code=event.model_code_snapshot,
                            notes=f'{remediation_label} (إعادة كمية الإكسسوار من {_fmt_num(cur_issued)} إلى {_fmt_num(target_issued)})',
                        )
                        reconcile_changes.append({
                            'field': 'warehouse_stock',
                            'label': f'رصيد المخزن ({locked_accs[cur_pk].name})',
                            'old': _fmt_num(adj['old_stock']),
                            'new': _fmt_num(adj['new_stock']),
                        })

                    if before_acc_ref is not None:
                        m_acc.accessory_id_ref = str(before_acc_ref)
                    if before.get('accessory_name'):
                        m_acc.accessory_name = str(before['accessory_name'])
                    if before.get('accessory_code') is not None:
                        m_acc.accessory_code = str(before['accessory_code'])
                    m_acc.planned_quantity = before_planned
                    m_acc.is_issued = before_is_issued
                    m_acc.issued_quantity = before_qty if before_is_issued else Decimal('0')
                    m_acc.save(update_fields=[
                        'accessory_id_ref', 'accessory_name', 'accessory_code',
                        'planned_quantity', 'is_issued', 'issued_quantity',
                    ])
                    reconcile_changes.append({
                        'field': 'planned_quantity',
                        'label': 'كمية الإكسسوار على الموديل',
                        'old': _fmt_num(after.get('issued_qty', after.get('planned_quantity', 0))),
                        'new': _fmt_num(before_planned),
                    })
                sync_reserved_quantities()

            elif target_kind == 'fabric_color':
                color_id = before.get('color_id') or after.get('color_id') or event.material_id_snapshot
                color_obj = resolve_by_id(FabricColor, color_id)
                if color_obj is None:
                    raise ValueError('تعذر العثور على لون القماش لتنفيذ التراجع.')
                locked_color = FabricColor.objects.select_for_update(of=('self',)).get(pk=color_obj.pk)
                # Undo the exact recorded stock delta
                undo_delta = -_to_dec(event.stock_delta, Decimal('0'), places=3)
                adj = _apply_fabric_stock_adjustment(
                    color=locked_color,
                    stock_delta=undo_delta,
                    model_item=model_item,
                    model_code=event.model_code_snapshot,
                    notes=f'{remediation_label} (عكس تعديل يدوي لرصيد المخزن)',
                )
                reconcile_changes.append({
                    'field': 'warehouse_stock',
                    'label': f'رصيد المخزن ({event.material_name_snapshot})',
                    'old': _fmt_num(adj['old_stock']),
                    'new': _fmt_num(adj['new_stock']),
                })

            elif target_kind == 'accessory':
                acc_id = before.get('accessory_id') or after.get('accessory_id') or event.material_id_snapshot
                acc_obj = resolve_by_id(Accessory, acc_id)
                if acc_obj is None:
                    raise ValueError('تعذر العثور على صنف الإكسسوار لتنفيذ التراجع.')
                locked_acc = Accessory.objects.select_for_update(of=('self',)).get(pk=acc_obj.pk)
                undo_delta = -_to_dec(event.stock_delta, Decimal('0'), places=3)
                adj = _apply_accessory_stock_adjustment(
                    acc=locked_acc,
                    stock_delta=undo_delta,
                    model_item=model_item,
                    model_code=event.model_code_snapshot,
                    notes=f'{remediation_label} (عكس تعديل يدوي لرصيد المخزن)',
                )
                reconcile_changes.append({
                    'field': 'warehouse_stock',
                    'label': f'رصيد المخزن ({locked_acc.name})',
                    'old': _fmt_num(adj['old_stock']),
                    'new': _fmt_num(adj['new_stock']),
                })

            elif target_kind == 'cutting_record':
                rec_id = before.get('cutting_record_id') or after.get('cutting_record_id')
                if action_kind == 'delete':
                    if model_item is None:
                        raise ValueError('تعذر استعادة فرشة القص لأن الموديل لم يعد موجوداً.')
                    CuttingRecord.objects.create(
                        model=model_item,
                        spread_number=int(before.get('spread_number') or 1),
                        part_type=str(before.get('part_type') or 'shirt'),
                        fabric_color=str(before.get('fabric_color') or ''),
                        layers_count=int(before.get('layers_count') or 0),
                        pieces_per_layer=int(before.get('pieces_per_layer') or 0),
                        layer_weight=float(_to_dec(before.get('layer_weight'), Decimal('0'), places=3)),
                        pieces_count=int(before.get('pieces_count') or 0),
                        spreader_name=str(before.get('spreader_name') or ''),
                        cutter_name=str(before.get('cutter_name') or ''),
                        notes=str(before.get('notes') or ''),
                    )
                    recompute_model_part_totals(model_item)
                else:
                    rec = CuttingRecord.objects.select_for_update(of=('self',)).filter(pk=rec_id).first() if rec_id else None
                    if rec is None:
                        raise ValueError('تعذر العثور على فرشة القص لتنفيذ التراجع.')
                    old_w = _to_dec(rec.layer_weight, Decimal('0'), places=3)
                    new_w = _to_dec(before.get('layer_weight'), Decimal('0'), places=3)
                    rec.fabric_color = str(before.get('fabric_color', rec.fabric_color) or '')
                    rec.layers_count = int(before.get('layers_count', rec.layers_count) or 0)
                    rec.pieces_per_layer = int(before.get('pieces_per_layer', rec.pieces_per_layer) or 0)
                    rec.layer_weight = float(new_w)
                    rec.pieces_count = int(before.get('pieces_count', rec.pieces_count) or 0)
                    rec.save()
                    # Keep child CuttingSpreadLayer weights in sync so fabric ledger never reads stale values
                    child_layers = list(rec.color_layers.select_for_update(of=('self',)).all())
                    if child_layers:
                        rec.color_layers.all().update(layer_weight=float(new_w))
                        if len(child_layers) == 1:
                            only_lay = child_layers[0]
                            only_lay.layers_count = rec.layers_count
                            only_lay.layer_weight = float(new_w)
                            if rec.pieces_per_layer > 0:
                                only_lay.pieces_count = rec.layers_count * rec.pieces_per_layer
                            only_lay.save(update_fields=['layers_count', 'layer_weight', 'pieces_count'])
                    if model_item is not None:
                        recompute_model_part_totals(model_item)
                    reconcile_changes.append({
                        'field': 'layer_weight',
                        'label': 'وزن الفرشة',
                        'old': _fmt_num(old_w),
                        'new': _fmt_num(new_w),
                    })
            else:
                raise ValueError('هذا النوع من الانحرافات غير قابل للتراجع التلقائي؛ استخدم الاعتماد أو المعالجة اليدوية.')

            event.status = 'reverted'
            event.resolved_by_name = resolver_name[:200]
            event.resolved_at = timezone.now()
            event.resolution_note = note
            event.save(update_fields=['status', 'resolved_by_name', 'resolved_at', 'resolution_note'])
            _close_anomaly_notifications(event.pk)

            if model_item is not None:
                ModelTimeline.objects.create(
                    model=model_item,
                    stage=model_item.status,
                    title='رقابة الخامات: تراجع عن تعديل',
                    notes=remediation_label,
                    user=resolver_name,
                    timestamp_str=timezone.now().strftime('%Y-%m-%d %H:%M'),
                    details={'phase_type': 'material_anomaly_revert', 'anomaly_id': event.pk},
                )

            log_action(
                request,
                section='رقابة الخامات والانحرافات',
                action_type='material_anomaly_revert',
                target_name=event.model_code_snapshot or event.material_name_snapshot or f'#{event.pk}',
                details=remediation_label,
                changes=[
                    {'field': 'status', 'label': 'الحالة', 'old': 'مفتوح', 'new': 'تم التراجع'},
                    *reconcile_changes,
                ],
                user=profile,
                include_sudo=True,
            )


    bump_cache_version('notifications', 'state')
    return event


def remediate_anomaly_correct(
    event_id: int,
    *,
    corrected_value,
    profile,
    resolution_note: str = '',
    request=None,
) -> MaterialAnomalyEvent:
    if corrected_value is None or str(corrected_value).strip() == '':
        raise ValueError('يرجى إدخال القيمة الصحيحة للتصحيح اليدوي.')
    try:
        target_val = Decimal(str(corrected_value).strip())
        if not target_val.is_finite():
            raise InvalidOperation()
    except (InvalidOperation, TypeError, ValueError):
        raise ValueError('القيمة المصححة غير صالحة؛ يرجى إدخال رقم صحيح أو عشري.')
    if target_val < 0:
        raise ValueError('القيمة المصححة لا يمكن أن تكون سالبة.')
    target_val = target_val.quantize(Decimal('0.001'), rounding=ROUND_HALF_UP)

    resolver_name = _profile_display_name(profile)
    note = str(resolution_note or '').strip()

    with suppress_anomaly_recording():
        with transaction.atomic():
            event = MaterialAnomalyEvent.objects.select_for_update(of=('self',)).get(pk=event_id)
            if event.status != 'open':
                raise ValueError('تمت معالجة هذا الحدث مسبقاً ولا يمكن تصحيحه مرة أخرى.')

            before = event.before_payload if isinstance(event.before_payload, dict) else {}
            after = event.after_payload if isinstance(event.after_payload, dict) else {}
            target_kind = str(before.get('target_kind') or after.get('target_kind') or '').strip()
            model_item = None
            if event.model_item_id:
                model_item = ModelItem.objects.select_for_update(of=('self',)).filter(pk=event.model_item_id).first()

            reconcile_changes = []
            remediation_label = (
                f'تصحيح يدوي من رقابة الخامات للحدث #{event.pk} إلى {_fmt_num(target_val)} بواسطة {resolver_name}'
            )
            if note:
                remediation_label += f' | {note}'

            if target_kind == 'model_requirement':
                from .services_fabric_ledger import get_model_color_fabric_ledger

                req_id = after.get('requirement_id') or before.get('requirement_id')
                req = ModelRequirement.objects.select_for_update(of=('self',)).filter(pk=req_id).first() if req_id else None
                color_id = (req.color_id if req else None) or after.get('color_id') or before.get('color_id')
                color = FabricColor.objects.select_for_update(of=('self',)).filter(pk=color_id).first() if color_id else None
                if color is None:
                    raise ValueError('تعذر العثور على لون القماش لتسوية المخزن.')
                cur_qty = _to_dec(req.planned_quantity, Decimal('0'), places=3) if req else Decimal('0')
                ledger = (
                    get_model_color_fabric_ledger(model_item, color.pk)
                    if model_item is not None
                    else None
                )
                other_planned = (
                    sum(
                        (
                            _to_dec(r.planned_quantity, Decimal('0'), places=3)
                            for r in ModelRequirement.objects.filter(model=model_item, color_id=color.pk).exclude(
                                pk=req.pk if req is not None else -1
                            )
                        ),
                        Decimal('0'),
                    )
                    if model_item is not None
                    else Decimal('0')
                )
                target_total_planned = (other_planned + target_val).quantize(Decimal('0.001'))
                if ledger and target_val < cur_qty and target_total_planned + Decimal('0.0005') < ledger['actual_cut_kg']:
                    raise ValueError(
                        f'لا يمكن تصحيح وزن القماش إلى {_fmt_num(target_val)} كجم لأنه تم قص '
                        f'{_fmt_num(ledger["actual_cut_kg"])} كجم فعلياً في الفرشات.'
                    )
                # Increasing model consumption deducts from stock; decreasing refunds capped safely by ledger
                stock_adj = cur_qty - target_val
                if stock_adj > 0 and ledger is not None:
                    safe_cap = max(
                        Decimal('0'),
                        ledger['actual_net_issued_kg'] - max(target_total_planned, ledger['actual_cut_kg']),
                    ).quantize(Decimal('0.001'))
                    stock_adj = min(stock_adj, safe_cap)
                adj = _apply_fabric_stock_adjustment(
                    color=color,
                    stock_delta=stock_adj,
                    model_item=model_item,
                    model_code=event.model_code_snapshot,
                    notes=f'{remediation_label} (تعديل من {_fmt_num(cur_qty)} إلى {_fmt_num(target_val)})',
                )
                if req is not None:
                    req.planned_quantity = float(target_val)
                    req.save(update_fields=['planned_quantity'])
                elif model_item is not None and target_val > 0:
                    ModelRequirement.objects.create(
                        model=model_item,
                        color=color,
                        part_name=str(before.get('part_name') or after.get('part_name') or ''),
                        planned_quantity=float(target_val),
                        unit_price_snapshot=color.price_per_unit or 0,
                    )
                reconcile_changes.extend([
                    {'field': 'planned_quantity', 'label': 'كمية القماش على الموديل', 'old': _fmt_num(cur_qty), 'new': _fmt_num(target_val)},
                    {'field': 'warehouse_stock', 'label': f'رصيد المخزن ({event.material_name_snapshot})', 'old': _fmt_num(adj['old_stock']), 'new': _fmt_num(adj['new_stock'])},
                ])
                sync_reserved_quantities()

            elif target_kind == 'model_accessory':
                macc_id = after.get('model_accessory_id') or before.get('model_accessory_id')
                m_acc = ModelAccessory.objects.select_for_update(of=('self',)).filter(pk=macc_id).first() if macc_id else None
                acc_ref = (m_acc.accessory_id_ref if m_acc else None) or after.get('accessory_id') or before.get('accessory_id')
                acc_wh = resolve_by_id(Accessory, acc_ref) if acc_ref else None
                should_reconcile_stock = bool(
                    (m_acc.is_issued if m_acc else False)
                    or before.get('is_issued')
                    or after.get('is_issued')
                )
                cur_qty = (
                    _to_dec(m_acc.issued_quantity if m_acc.is_issued else m_acc.planned_quantity, Decimal('0'), places=3)
                    if m_acc
                    else Decimal('0')
                )
                if should_reconcile_stock and acc_wh is not None:
                    locked_acc = Accessory.objects.select_for_update(of=('self',)).get(pk=acc_wh.pk)
                    stock_adj = cur_qty - target_val
                    adj = _apply_accessory_stock_adjustment(
                        acc=locked_acc,
                        stock_delta=stock_adj,
                        model_item=model_item,
                        model_code=event.model_code_snapshot,
                        notes=f'{remediation_label} (تعديل من {_fmt_num(cur_qty)} إلى {_fmt_num(target_val)})',
                    )
                    reconcile_changes.append({
                        'field': 'warehouse_stock',
                        'label': f'رصيد المخزن ({locked_acc.name})',
                        'old': _fmt_num(adj['old_stock']),
                        'new': _fmt_num(adj['new_stock']),
                    })
                if m_acc is not None:
                    m_acc.planned_quantity = target_val
                    if should_reconcile_stock:
                        m_acc.issued_quantity = target_val
                        m_acc.is_issued = target_val > 0
                    m_acc.save(update_fields=['planned_quantity', 'issued_quantity', 'is_issued'])
                elif model_item is not None and target_val > 0:
                    ModelAccessory.objects.create(
                        model=model_item,
                        accessory_id_ref=str(acc_ref) if acc_ref else None,
                        accessory_code=str(before.get('accessory_code') or after.get('accessory_code') or ''),
                        accessory_name=str(before.get('accessory_name') or after.get('accessory_name') or event.material_name_snapshot or 'إكسسوار'),
                        target_type=str(before.get('target_type') or after.get('target_type') or 'shirt'),
                        piece_consumption=_to_dec(before.get('piece_consumption'), Decimal('1'), places=3),
                        planned_quantity=target_val,
                        unit=str(before.get('unit') or after.get('unit') or 'قطعة'),
                        is_issued=should_reconcile_stock and target_val > 0,
                        issued_quantity=target_val if should_reconcile_stock else Decimal('0'),
                    )
                reconcile_changes.append({
                    'field': 'planned_quantity',
                    'label': 'كمية الإكسسوار على الموديل',
                    'old': _fmt_num(cur_qty),
                    'new': _fmt_num(target_val),
                })
                sync_reserved_quantities()

            elif target_kind == 'fabric_color':
                color_id = after.get('color_id') or before.get('color_id') or event.material_id_snapshot
                color_obj = resolve_by_id(FabricColor, color_id)
                if color_obj is None:
                    raise ValueError('تعذر العثور على لون القماش لتطبيق التصحيح اليدوي.')
                locked_color = FabricColor.objects.select_for_update(of=('self',)).get(pk=color_obj.pk)
                cur_stock = _to_dec(locked_color.quantity, Decimal('0'), places=3)
                stock_adj = target_val - cur_stock
                adj = _apply_fabric_stock_adjustment(
                    color=locked_color,
                    stock_delta=stock_adj,
                    model_item=model_item,
                    model_code=event.model_code_snapshot,
                    notes=f'{remediation_label} (ضبط الرصيد من {_fmt_num(cur_stock)} إلى {_fmt_num(target_val)})',
                )
                reconcile_changes.append({
                    'field': 'warehouse_stock',
                    'label': f'رصيد المخزن ({event.material_name_snapshot})',
                    'old': _fmt_num(adj['old_stock']),
                    'new': _fmt_num(adj['new_stock']),
                })

            elif target_kind == 'accessory':
                acc_id = after.get('accessory_id') or before.get('accessory_id') or event.material_id_snapshot
                acc_obj = resolve_by_id(Accessory, acc_id)
                if acc_obj is None:
                    raise ValueError('تعذر العثور على صنف الإكسسوار لتطبيق التصحيح اليدوي.')
                locked_acc = Accessory.objects.select_for_update(of=('self',)).get(pk=acc_obj.pk)
                cur_stock = _to_dec(locked_acc.current_stock, Decimal('0'), places=3)
                stock_adj = target_val - cur_stock
                adj = _apply_accessory_stock_adjustment(
                    acc=locked_acc,
                    stock_delta=stock_adj,
                    model_item=model_item,
                    model_code=event.model_code_snapshot,
                    notes=f'{remediation_label} (ضبط الرصيد من {_fmt_num(cur_stock)} إلى {_fmt_num(target_val)})',
                )
                reconcile_changes.append({
                    'field': 'warehouse_stock',
                    'label': f'رصيد المخزن ({locked_acc.name})',
                    'old': _fmt_num(adj['old_stock']),
                    'new': _fmt_num(adj['new_stock']),
                })

            elif target_kind == 'cutting_record':
                rec_id = after.get('cutting_record_id') or before.get('cutting_record_id')
                rec = CuttingRecord.objects.select_for_update(of=('self',)).filter(pk=rec_id).first() if rec_id else None
                if rec is None:
                    raise ValueError('تعذر العثور على فرشة القص لتطبيق التصحيح اليدوي.')
                old_w = _to_dec(rec.layer_weight, Decimal('0'), places=3)
                rec.layer_weight = float(target_val)
                rec.save(update_fields=['layer_weight'])
                rec.color_layers.all().update(layer_weight=float(target_val))
                reconcile_changes.append({
                    'field': 'layer_weight',
                    'label': 'وزن الفرشة',
                    'old': _fmt_num(old_w),
                    'new': _fmt_num(target_val),
                })
            else:
                raise ValueError('هذا النوع من الانحرافات غير قابل للتصحيح الرقمي التلقائي.')

            event.status = 'corrected'
            event.corrected_value = target_val
            event.resolved_by_name = resolver_name[:200]
            event.resolved_at = timezone.now()
            event.resolution_note = note
            event.save(
                update_fields=['status', 'corrected_value', 'resolved_by_name', 'resolved_at', 'resolution_note']
            )
            _close_anomaly_notifications(event.pk)

            if model_item is not None:
                ModelTimeline.objects.create(
                    model=model_item,
                    stage=model_item.status,
                    title='رقابة الخامات: تصحيح يدوي',
                    notes=remediation_label,
                    user=resolver_name,
                    timestamp_str=timezone.now().strftime('%Y-%m-%d %H:%M'),
                    details={
                        'phase_type': 'material_anomaly_correct',
                        'anomaly_id': event.pk,
                        'corrected_value': float(target_val),
                    },
                )

            log_action(
                request,
                section='رقابة الخامات والانحرافات',
                action_type='material_anomaly_correct',
                target_name=event.model_code_snapshot or event.material_name_snapshot or f'#{event.pk}',
                details=remediation_label,
                changes=[
                    {'field': 'status', 'label': 'الحالة', 'old': 'مفتوح', 'new': 'تم التصحيح يدوياً'},
                    {'field': 'corrected_value', 'label': 'القيمة المصححة', 'old': '—', 'new': _fmt_num(target_val)},
                    *reconcile_changes,
                ],
                user=profile,
                include_sudo=True,
            )


    bump_cache_version('notifications', 'state')
    return event
