import hmac
import mimetypes
from datetime import datetime, time
from django.conf import settings
from django.core.exceptions import ValidationError
from django.db import transaction
from django.db.models import Count, Q
from django.http import FileResponse, Http404, HttpResponse
from django.utils import timezone
from django.utils.dateparse import parse_date, parse_datetime
from rest_framework import status, viewsets
from rest_framework.decorators import action
from rest_framework.parsers import FormParser, MultiPartParser
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView

from .audit_utils import log_action
from .models_auth import UserProfile
from .models_production import ModelItem, ModelRoutingStep, ModelTimeline
from .models_tasks import (
    DelegatedTask,
    DelegatedTaskAssignee,
    DelegatedTaskModelLink,
    PersonalTask,
    TASK_BLOCKING_STATUSES,
    TASK_CLOSED_MODE_ADMIN,
    TASK_CLOSED_MODE_ASSIGNEE,
    TASK_CLOSED_MODE_DELEGATOR,
    TASK_MAX_VOICE_DURATION_SECONDS,
    TASK_STATUS_CANCELLED,
    TASK_STATUS_COMPLETED,
    TASK_STATUS_IN_PROGRESS,
    TASK_STATUS_LABELS,
    TASK_STATUS_OPEN,
    TASK_STATUS_PENDING_APPROVAL,
    TASK_URGENCY_DEADLINE,
    TASK_URGENCY_KEYS,
    TASK_URGENCY_LABELS,
    TASK_URGENCY_NOT_URGENT,
    TASK_URGENCY_URGENT,
    task_user_key,
)
from .permissions import (
    CanAccessAnyTasks,
    CanAccessDelegatedTasks,
    CanAccessTasksPersonal,
    IsAuthenticatedProfile,
    can_access_tasks_automated,
    can_access_tasks_delegated,
    can_access_tasks_personal,
    can_delegate_tasks,
    can_require_task_approval,
)
from .serializers import get_ext_id, resolve_by_id
from .services import ensure_initial_seed, ensure_schema_columns
from .services_push import send_push_to_owner
from .services_tasks import (
    STAGE_GATE_LABELS,
    create_task_notification,
    normalize_gate_stage_code,
    process_personal_task_reminders,
    process_task_escalations,
    stage_gate_label,
)
from .cache_version import (
    attach_etag,
    build_etag,
    bump_cache_version,
    etag_matches,
    get_cache_version,
    not_modified_response,
)
from .storage_r2 import (
    clean_public_image_url,
    generate_thumbnail,
    is_valid_task_media_url,
    is_valid_task_storage_key,
    resolve_local_chat_media_path,
    thumb_url_for_image_url,
    upload_task_media_file,
)
from .views_common import (
    is_sudo_profile,
    parse_bool_flag,
    resolve_request_user_profile,
    safe_actor_name,
    safe_actor_profile,
)


def _parse_optional_datetime(raw):
    if raw in (None, ''):
        return None
    text = str(raw).strip()
    dt = parse_datetime(text)
    if dt is None:
        d_only = parse_date(text)
        if d_only is not None:
            dt = datetime.combine(d_only, time(9, 0))
    if dt is None:
        raise ValueError('صيغة التاريخ/الوقت غير صالحة.')
    if timezone.is_naive(dt):
        dt = timezone.make_aware(dt, timezone.get_current_timezone())
    return dt


def _parse_optional_date(raw):
    if raw in (None, ''):
        return None
    if hasattr(raw, 'year') and hasattr(raw, 'month') and hasattr(raw, 'day') and not hasattr(raw, 'hour'):
        return raw
    parsed = parse_date(str(raw).strip()[:10])
    if parsed is None:
        raise ValueError('صيغة تاريخ الاستحقاق غير صالحة (YYYY-MM-DD).')
    return parsed


def _resolve_assignee(raw_value):
    if raw_value in (None, ''):
        return None
    raw_str = str(raw_value).strip()
    user = resolve_by_id(UserProfile, raw_str)
    if user is None:
        user = UserProfile.objects.filter(username__iexact=raw_str).first()
    if user is None and raw_str == 'user-sudo':
        user = UserProfile.objects.filter(Q(is_sudo=True) | Q(username__iexact='sudo')).first()
    return user


def _serialize_personal_task(task: PersonalTask) -> dict:
    return {
        'id': task.pk,
        'owner_key': task.owner_key,
        'title': task.title,
        'notes': task.notes or '',
        'due_at': task.due_at.isoformat() if task.due_at else None,
        'reminded_at': task.reminded_at.isoformat() if task.reminded_at else None,
        'is_completed': bool(task.is_completed),
        'completed_at': task.completed_at.isoformat() if task.completed_at else None,
        'created_at': task.created_at.isoformat() if task.created_at else None,
        'updated_at': task.updated_at.isoformat() if task.updated_at else None,
    }


def _build_assignee_meta(user_obj: UserProfile) -> dict:
    return {
        'id': get_ext_id(user_obj),
        'key': task_user_key(user_obj),
        'username': user_obj.username or '',
        'real_name': safe_actor_name(user_obj, fallback=user_obj.username),
        'role': user_obj.role_title or (user_obj.role.name if user_obj.role_id and user_obj.role else ''),
        'avatar': user_obj.avatar or '',
    }


def _collect_task_assignees(task: DelegatedTask):
    """Returns (assignee_ids, assignees_list, acknowledged_by_list) without N+1 queries."""
    prefetched = getattr(task, '_prefetched_objects_cache', None) or {}
    if 'task_assignees' in prefetched:
        rows = list(prefetched['task_assignees'])
    else:
        rows = list(task.task_assignees.select_related('user', 'user__role').all())

    ack_by_key = {}
    acknowledged_by = []
    for row in rows:
        ack_iso = row.acknowledged_at.isoformat() if row.acknowledged_at else None
        if row.user_key:
            ack_by_key[row.user_key] = ack_iso
        if ack_iso:
            acknowledged_by.append({
                'key': row.user_key,
                'name': row.user_name or (safe_actor_name(row.user) if row.user_id and row.user else row.user_key),
                'acknowledged_at': ack_iso,
            })

    meta_by_key = {}
    ordered_meta = []
    if isinstance(task.assignees_meta, list) and task.assignees_meta:
        for item in task.assignees_meta:
            if not isinstance(item, dict):
                continue
            k = str(item.get('key') or '').strip()
            if not k or k in meta_by_key:
                continue
            entry = {
                'id': str(item.get('id') or k),
                'key': k,
                'username': str(item.get('username') or ''),
                'real_name': str(item.get('real_name') or ''),
                'role': str(item.get('role') or ''),
                'avatar': str(item.get('avatar') or ''),
                'acknowledged_at': ack_by_key.get(k),
            }
            meta_by_key[k] = entry
            ordered_meta.append(entry)

    # Merge any rows present in DelegatedTaskAssignee not yet in assignees_meta
    for row in rows:
        k = str(row.user_key or '').strip()
        if not k or k in meta_by_key:
            continue
        u = row.user
        entry = {
            'id': get_ext_id(u) if u is not None else k,
            'key': k,
            'username': u.username if u is not None else '',
            'real_name': row.user_name or (safe_actor_name(u, fallback=u.username) if u is not None else k),
            'role': (u.role_title or (u.role.name if u.role_id and u.role else '')) if u is not None else '',
            'avatar': (u.avatar or '') if u is not None else '',
            'acknowledged_at': ack_by_key.get(k),
        }
        meta_by_key[k] = entry
        ordered_meta.append(entry)

    # Legacy fallback when task was created directly in DB without junction rows
    if not ordered_meta and (task.assignee_key or task.assignee_id):
        u = getattr(task, 'assignee', None)
        k = (task.assignee_key or (task_user_key(u) if u is not None else '')).strip()
        if k:
            ack_iso = task.acknowledged_at.isoformat() if task.acknowledged_at else None
            entry = {
                'id': get_ext_id(u) if u is not None else k,
                'key': k,
                'username': u.username if u is not None else '',
                'real_name': task.assignee_name or (safe_actor_name(u, fallback=u.username) if u is not None else k),
                'role': (u.role_title or (u.role.name if u.role_id and u.role else '')) if u is not None else '',
                'avatar': (u.avatar or '') if u is not None else '',
                'acknowledged_at': ack_iso,
            }
            ordered_meta.append(entry)
            if ack_iso and not acknowledged_by:
                acknowledged_by.append({
                    'key': k,
                    'name': entry['real_name'],
                    'acknowledged_at': ack_iso,
                })

    assignee_ids = [a['id'] for a in ordered_meta if a.get('id')]
    return assignee_ids, ordered_meta, acknowledged_by


def _collect_task_linked_models(task: DelegatedTask):
    """Returns (linked_model_ids, linked_models_list, model_objects) without N+1 queries."""
    prefetched = getattr(task, '_prefetched_objects_cache', None) or {}
    if 'model_links' in prefetched:
        links = list(prefetched['model_links'])
    else:
        links = list(task.model_links.select_related('model_item', 'model_item__factory').all())

    seen_pks = set()
    model_objs = []
    for lnk in links:
        m = getattr(lnk, 'model_item', None)
        if m is not None and not getattr(m, 'is_deleted', False) and m.pk not in seen_pks:
            seen_pks.add(m.pk)
            model_objs.append(m)

    primary = getattr(task, 'linked_model', None)
    if primary is not None and not getattr(primary, 'is_deleted', False) and primary.pk not in seen_pks:
        seen_pks.add(primary.pk)
        model_objs.insert(0, primary)

    serialized_models = []
    for m in model_objs:
        factory_obj = getattr(m, 'factory', None)
        clean_img = clean_public_image_url(m.image)
        serialized_models.append({
            'id': get_ext_id(m),
            'pk': m.pk,
            'model_code': m.model_code or '',
            'model_type': m.model_type or '',
            'factory_name': factory_obj.name if factory_obj is not None else '',
            'status': m.status or '',
            'image': clean_img,
            'image_thumb': thumb_url_for_image_url(clean_img),
            'routing_mode': m.routing_mode or 'legacy',
        })
    linked_model_ids = [item['id'] for item in serialized_models]
    return linked_model_ids, serialized_models, model_objs


def _serialize_delegated_task(task: DelegatedTask) -> dict:
    linked_model_ids, linked_models, model_objs = _collect_task_linked_models(task)
    assignee_ids, assignees, acknowledged_by = _collect_task_assignees(task)

    model = getattr(task, 'linked_model', None) or (model_objs[0] if model_objs else None)
    step = getattr(task, 'blocked_routing_step', None)
    piece = getattr(step, 'piece', None) if step is not None else None

    step_label = ''
    if step is not None:
        base_lbl = step.label or stage_gate_label(step.stage_key)
        p_name = piece.name if piece is not None else ''
        cycle_sfx = f' (دورة {step.cycle_number})' if int(step.cycle_number or 1) > 1 else ''
        step_label = f'{p_name} — {base_lbl}{cycle_sfx}' if p_name else f'{base_lbl}{cycle_sfx}'

    stage_code = task.blocked_stage_code or (step.stage_key if step is not None else '')
    stage_label = stage_gate_label(stage_code) if stage_code else ''

    today = timezone.localdate()
    is_overdue = False
    if task.status in (TASK_STATUS_OPEN, TASK_STATUS_IN_PROGRESS):
        if task.urgency_mode == TASK_URGENCY_URGENT and task.created_at:
            is_overdue = today > timezone.localtime(task.created_at).date()
        elif task.urgency_mode == TASK_URGENCY_DEADLINE and task.due_date:
            is_overdue = today > task.due_date

    return {
        'id': task.pk,
        'title': task.title,
        'description': task.description or '',
        'created_by_id': get_ext_id(task.created_by) if task.created_by_id else None,
        'created_by_key': task.created_by_key or '',
        'created_by_name': task.created_by_name or '',
        'assignee_id': get_ext_id(task.assignee) if task.assignee_id else (assignee_ids[0] if assignee_ids else None),
        'assignee_key': task.assignee_key or '',
        'assignee_name': task.assignee_name or '',
        'assignee_ids': assignee_ids,
        'assignees': assignees,
        'acknowledged_by': acknowledged_by,
        'urgency_mode': task.urgency_mode,
        'urgency_label': TASK_URGENCY_LABELS.get(task.urgency_mode, task.urgency_mode),
        'due_date': task.due_date.isoformat() if task.due_date else None,
        'is_overdue': is_overdue,
        'requires_ack': bool(task.requires_ack),
        'acknowledged_at': task.acknowledged_at.isoformat() if task.acknowledged_at else None,
        'status': task.status,
        'status_label': TASK_STATUS_LABELS.get(task.status, task.status),
        'completion_note': task.completion_note or '',
        'completed_at': task.completed_at.isoformat() if task.completed_at else None,
        'requires_manager_approval': bool(task.requires_manager_approval),
        'approved_by_name': task.approved_by_name or '',
        'approved_at': task.approved_at.isoformat() if task.approved_at else None,
        'rejection_note': task.rejection_note or '',
        'closed_by_key': task.closed_by_key or '',
        'closed_by_name': task.closed_by_name or '',
        'closed_mode': task.closed_mode or '',
        'linked_model_id': get_ext_id(model) if model is not None else None,
        'linked_model_pk': model.pk if model is not None else None,
        'linked_model_code': model.model_code if model is not None else '',
        'linked_model_image': clean_public_image_url(model.image) if model is not None else '',
        'linked_model_image_thumb': thumb_url_for_image_url(model.image) if model is not None else '',
        'linked_model_routing_mode': (model.routing_mode or 'legacy') if model is not None else 'legacy',
        'linked_model_ids': linked_model_ids,
        'linked_models': linked_models,
        'blocks_model_progression': bool(task.blocks_model_progression),
        'blocked_stage_code': stage_code,
        'blocked_stage_label': stage_label,
        'blocked_routing_step_id': task.blocked_routing_step_id,
        'blocked_routing_step_label': step_label,
        'display_gate_label': step_label or stage_label,
        'is_gate_active': task.is_gate_active,
        'gate_overridden_at': task.gate_overridden_at.isoformat() if task.gate_overridden_at else None,
        'gate_overridden_by_name': task.gate_overridden_by_name or '',
        'gate_override_reason': task.gate_override_reason or '',
        'image_url': task.image_url or '',
        'image_key': task.image_key or '',
        'audio_url': task.audio_url or '',
        'audio_key': task.audio_key or '',
        'audio_duration_sec': task.audio_duration_sec,
        'escalated_at': task.escalated_at.isoformat() if task.escalated_at else None,
        'created_at': task.created_at.isoformat() if task.created_at else None,
        'updated_at': task.updated_at.isoformat() if task.updated_at else None,
    }


def _assigned_to_user_q(profile, my_key: str) -> Q:
    """فلتر غير مُضاعِف للصفوف (بدون JOIN) لكل المهام الموكلة للمستخدم (فردية أو مشتركة)."""
    assigned_pks = DelegatedTaskAssignee.objects.filter(
        Q(user_key=my_key) | Q(user_id=profile.pk)
    ).values('task_id')
    return Q(assignee_key=my_key) | Q(assignee_id=profile.pk) | Q(pk__in=assigned_pks)


def _linked_to_model_q(model_obj) -> Q:
    """فلتر غير مُضاعِف للصفوف (بدون JOIN) لكل المهام المرتبطة بالموديل (منفرد أو متعدد)."""
    linked_pks = DelegatedTaskModelLink.objects.filter(
        model_item=model_obj
    ).values('task_id')
    return Q(linked_model=model_obj) | Q(pk__in=linked_pks)


def _has_manage_permissions(profile) -> bool:
    if profile is None:
        return False
    has_perm = getattr(profile, 'has_perm', None)
    return bool(callable(has_perm) and has_perm('manage_permissions'))


def _is_task_creator(profile, task: DelegatedTask) -> bool:
    if profile is None:
        return False
    my_key = task_user_key(profile)
    return bool(
        (task.created_by_key and task.created_by_key == my_key)
        or (task.created_by_id and task.created_by_id == profile.pk)
    )


def _is_task_creator_or_sudo(profile, task: DelegatedTask) -> bool:
    if profile is None:
        return False
    if is_sudo_profile(profile) or _has_manage_permissions(profile):
        return True
    return _is_task_creator(profile, task)


def _is_task_assignee_or_sudo(profile, task: DelegatedTask) -> bool:
    if profile is None:
        return False
    if is_sudo_profile(profile):
        return True
    my_key = task_user_key(profile)
    if (task.assignee_key and task.assignee_key == my_key) or (
        task.assignee_id and task.assignee_id == profile.pk
    ):
        return True
    prefetched = getattr(task, '_prefetched_objects_cache', None) or {}
    if 'task_assignees' in prefetched:
        return any(
            (ta.user_key and ta.user_key == my_key)
            or (ta.user_id and ta.user_id == profile.pk)
            for ta in prefetched['task_assignees']
        )
    return task.task_assignees.filter(
        Q(user_key=my_key) | Q(user_id=profile.pk)
    ).exists()


def _notify_task_assignees(
    task: DelegatedTask,
    *,
    actor_key: str,
    notification_key: str,
    title: str,
    message: str,
    urgency: str = 'today',
    target_name: str = '',
    expected_date=None,
    require_interaction: bool = False,
):
    """يرسل إشعار AppNotification و Web Push لكل موظف موكل إليه المهمة (باستثناء المنفذ)."""
    targets = []
    seen_keys = set()
    prefetched = getattr(task, '_prefetched_objects_cache', None) or {}
    rows = (
        list(prefetched['task_assignees'])
        if 'task_assignees' in prefetched
        else list(task.task_assignees.select_related('user').all())
    )
    for row in rows:
        k = (row.user_key or (task_user_key(row.user) if row.user_id and row.user else '')).strip()
        if k and k not in seen_keys:
            seen_keys.add(k)
            targets.append((row.user, k))
    if not targets and (task.assignee_key or task.assignee_id):
        k = (task.assignee_key or (task_user_key(task.assignee) if task.assignee_id and task.assignee else '')).strip()
        if k:
            targets.append((task.assignee, k))

    for user_obj, user_key in targets:
        if user_key == actor_key:
            continue
        create_task_notification(
            user_obj,
            user_key,
            notification_key=notification_key,
            title=title,
            message=message,
            urgency=urgency,
            model_item=task.linked_model,
            target_name=target_name,
            expected_date=expected_date,
        )
        try:
            send_push_to_owner(
                user_key,
                title=title,
                body=message,
                url='/?tab=tasks',
                tag=notification_key,
                category='task',
                notification_channel='notif_delegated_tasks',
                require_interaction=require_interaction,
            )
        except Exception:
            pass


class TasksSummaryView(APIView):
    """GET /api/tasks/summary/ — عدادات قائمة المهام الموحدة مع تشغيل التصعيد التلقائي بأمان."""

    permission_classes = [CanAccessAnyTasks]

    def get(self, request):
        ensure_initial_seed()
        profile = getattr(request, 'user_profile', None) or resolve_request_user_profile(request)
        my_key = task_user_key(profile)

        # تصعيد تلقائي متكرر وآمن (Idempotent) + فحص تذكيرات المهام الشخصية للمستخدم الحالي
        process_task_escalations()

        has_personal = can_access_tasks_personal(profile)
        has_automated = can_access_tasks_automated(profile)
        has_delegated = can_access_tasks_delegated(profile)
        has_delegate = can_delegate_tasks(profile)
        has_require_approval = can_require_task_approval(profile)

        fired_personal_reminders = []
        if has_personal:
            try:
                rem_res = process_personal_task_reminders(owner_key=my_key)
                fired_personal_reminders = rem_res.get('reminders') or []
            except Exception:
                fired_personal_reminders = []

        # Conditional GET (ETag / 304 Not Modified) when no new personal reminder just fired.
        summary_etag = build_etag(
            'tasks-summary-v4',
            profile.pk if profile else 0,
            profile.role_id if profile else 0,
            int(has_personal),
            int(has_automated),
            int(has_delegated),
            int(has_delegate),
            int(has_require_approval),
            int(is_sudo_profile(profile)),
            get_cache_version('tasks', ttl_seconds=20),
            get_cache_version('state', ttl_seconds=20),
            timezone.localtime().strftime('%Y-%m-%d:%H:%M'),
            len(fired_personal_reminders),
        )
        if not fired_personal_reminders and etag_matches(request, summary_etag):
            return not_modified_response(summary_etag)

        personal_open = (
            PersonalTask.objects.filter(owner_key=my_key, is_completed=False).count()
            if has_personal
            else 0
        )

        assigned_open = 0
        delegated_by_me_open = 0
        pending_approval_count = 0
        if has_delegated or has_delegate:
            open_statuses = (TASK_STATUS_OPEN, TASK_STATUS_IN_PROGRESS)
            assigned_q = _assigned_to_user_q(profile, my_key)
            if has_delegate:
                if is_sudo_profile(profile) or _has_manage_permissions(profile):
                    agg = DelegatedTask.objects.aggregate(
                        assigned_open=Count('id', filter=assigned_q & Q(status__in=open_statuses)),
                        delegated_by_me_open=Count('id', filter=Q(status__in=TASK_BLOCKING_STATUSES)),
                        pending_approval=Count('id', filter=Q(status=TASK_STATUS_PENDING_APPROVAL)),
                    )
                else:
                    created_q = Q(created_by_key=my_key) | Q(created_by_id=profile.pk)
                    agg = DelegatedTask.objects.filter(assigned_q | created_q).aggregate(
                        assigned_open=Count('id', filter=assigned_q & Q(status__in=open_statuses)),
                        delegated_by_me_open=Count('id', filter=created_q & Q(status__in=TASK_BLOCKING_STATUSES)),
                        pending_approval=Count('id', filter=created_q & Q(status=TASK_STATUS_PENDING_APPROVAL)),
                    )
                assigned_open = int(agg.get('assigned_open') or 0)
                delegated_by_me_open = int(agg.get('delegated_by_me_open') or 0)
                pending_approval_count = int(agg.get('pending_approval') or 0)
            else:
                assigned_open = DelegatedTask.objects.filter(
                    assigned_q, status__in=open_statuses
                ).count()

        automated_open = 0
        if has_automated:
            from .views_executive import build_executive_dashboard_payload
            exec_payload = build_executive_dashboard_payload(request, profile)
            s = exec_payload.get('summary') or {}
            automated_open = (
                int(s.get('shortages_count', 0))
                + int(s.get('delayed_production_count', 0))
                + int(s.get('low_stock_count', 0))
                + int(s.get('hr_pending_count', 0))
            )

        delegated_attention = assigned_open + pending_approval_count
        actionable_open = personal_open + delegated_attention
        total_open = actionable_open + automated_open

        resp = Response({
            'permissions': {
                'tasks_personal': has_personal,
                'tasks_automated': has_automated,
                'tasks_delegated': has_delegated,
                'tasks_delegate': has_delegate,
                'tasks_require_approval': has_require_approval,
            },
            'personal_open_count': personal_open,
            'delegated_assigned_open_count': assigned_open,
            'delegated_by_me_open_count': delegated_by_me_open,
            'delegated_pending_approval_count': pending_approval_count,
            'delegated_open_count': delegated_attention,
            'actionable_open_count': actionable_open,
            'automated_open_count': automated_open,
            'total_open_count': total_open,
            'fired_personal_reminders': fired_personal_reminders,
        })
        return attach_etag(resp, summary_etag, cache_control='private, no-cache')


class TaskAssigneesView(APIView):
    """GET /api/tasks/assignees/ — قائمة موظفي المصنع النشطين لتوكيل المهام إليهم."""

    permission_classes = [CanAccessDelegatedTasks]

    def get(self, request):
        profile = getattr(request, 'user_profile', None) or resolve_request_user_profile(request)
        qs = UserProfile.objects.filter(is_active=True).select_related('role').order_by('real_name', 'username')
        if not is_sudo_profile(profile):
            qs = qs.exclude(is_sudo=True).exclude(username__iexact='sudo')
        items = [
            {
                'id': get_ext_id(u),
                'pk': u.pk,
                'user_key': task_user_key(u),
                'username': u.username,
                'real_name': u.real_name or u.username,
                'role_title': u.role_title or (u.role.name if u.role else ''),
                'avatar': u.avatar or '',
            }
            for u in qs
        ]
        return Response({'assignees': items})


class PersonalTaskViewSet(viewsets.ViewSet):
    """
    المهام الشخصية — خاصة بالكامل بالمستخدم المسجل (owner_key):
    - GET    /api/tasks/personal/
    - POST   /api/tasks/personal/
    - PATCH  /api/tasks/personal/<id>/
    - DELETE /api/tasks/personal/<id>/
    - POST   /api/tasks/personal/<id>/toggle/
    """

    permission_classes = [CanAccessTasksPersonal]

    def _owner_queryset(self, request):
        profile = getattr(request, 'user_profile', None) or resolve_request_user_profile(request)
        return PersonalTask.objects.filter(owner_key=task_user_key(profile))

    def _get_owned_object(self, request, pk):
        try:
            obj_id = int(pk)
        except (TypeError, ValueError):
            raise Http404
        obj = self._owner_queryset(request).filter(pk=obj_id).first()
        if obj is None:
            raise Http404
        return obj

    def list(self, request):
        ensure_schema_columns()
        profile = getattr(request, 'user_profile', None) or resolve_request_user_profile(request)
        my_key = task_user_key(profile)
        fired_reminders = []
        try:
            rem_res = process_personal_task_reminders(owner_key=my_key)
            fired_reminders = rem_res.get('reminders') or []
        except Exception:
            fired_reminders = []

        base_qs = self._owner_queryset(request)
        counts_agg = base_qs.aggregate(
            active_count=Count('id', filter=Q(is_completed=False)),
            completed_count=Count('id', filter=Q(is_completed=True)),
        )
        qs = base_qs
        status_filter = str(request.query_params.get('status') or '').strip().lower()
        if status_filter == 'active':
            qs = qs.filter(is_completed=False)
        elif status_filter == 'completed':
            qs = qs.filter(is_completed=True)
        items = [_serialize_personal_task(t) for t in qs]
        return Response({
            'results': items,
            'active_count': int(counts_agg.get('active_count') or 0),
            'completed_count': int(counts_agg.get('completed_count') or 0),
            'fired_reminders': fired_reminders,
        })

    def retrieve(self, request, pk=None):
        obj = self._get_owned_object(request, pk)
        return Response(_serialize_personal_task(obj))

    def create(self, request):
        profile = getattr(request, 'user_profile', None) or resolve_request_user_profile(request)
        data = request.data if isinstance(request.data, dict) else {}
        title = str(data.get('title') or '').strip()
        if not title:
            return Response({'detail': 'عنوان المهمة مطلوب.'}, status=status.HTTP_400_BAD_REQUEST)
        notes = str(data.get('notes') or '').strip()
        try:
            due_at = _parse_optional_datetime(data.get('due_at'))
        except ValueError as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        task = PersonalTask.objects.create(
            owner_key=task_user_key(profile),
            title=title[:255],
            notes=notes,
            due_at=due_at,
        )
        return Response(_serialize_personal_task(task), status=status.HTTP_201_CREATED)

    def partial_update(self, request, pk=None):
        return self._update_task(request, pk)

    def update(self, request, pk=None):
        return self._update_task(request, pk)

    def _update_task(self, request, pk):
        task = self._get_owned_object(request, pk)
        data = request.data if isinstance(request.data, dict) else {}

        if 'title' in data:
            title = str(data.get('title') or '').strip()
            if not title:
                return Response({'detail': 'عنوان المهمة لا يمكن أن يكون فارغاً.'}, status=status.HTTP_400_BAD_REQUEST)
            task.title = title[:255]
        if 'notes' in data:
            task.notes = str(data.get('notes') or '').strip()
        if 'due_at' in data:
            try:
                new_due_at = _parse_optional_datetime(data.get('due_at'))
            except ValueError as exc:
                return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
            if new_due_at != task.due_at:
                task.due_at = new_due_at
                # إعادة تسليح التذكير تلقائياً عند تغيير الموعد (مثل التأجيل لموعد مستقبلي جديد)
                task.reminded_at = None
        if 'is_completed' in data:
            completed = parse_bool_flag(data.get('is_completed'), default=False)
            task.is_completed = completed
            task.completed_at = timezone.now() if completed else None

        task.save()
        return Response(_serialize_personal_task(task))

    def destroy(self, request, pk=None):
        task = self._get_owned_object(request, pk)
        task.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=True, methods=['post'], url_path='toggle')
    def toggle(self, request, pk=None):
        task = self._get_owned_object(request, pk)
        task.is_completed = not bool(task.is_completed)
        task.completed_at = timezone.now() if task.is_completed else None
        task.save(update_fields=['is_completed', 'completed_at', 'updated_at'])
        return Response(_serialize_personal_task(task))


class DelegatedTaskViewSet(viewsets.ViewSet):
    """
    المهام الموكلة وبوابة توقيف الموديل عند مرحلة:
    - GET    /api/tasks/delegated/
    - POST   /api/tasks/delegated/
    - GET    /api/tasks/delegated/<id>/
    - PATCH  /api/tasks/delegated/<id>/
    - DELETE /api/tasks/delegated/<id>/
    - POST   /api/tasks/delegated/<id>/acknowledge/
    - POST   /api/tasks/delegated/<id>/complete/
    - POST   /api/tasks/delegated/<id>/approve/
    - POST   /api/tasks/delegated/<id>/close-by-delegator/
    - POST   /api/tasks/delegated/<id>/reject/
    - POST   /api/tasks/delegated/<id>/override-gate/
    """

    permission_classes = [CanAccessDelegatedTasks]

    def _base_qs(self):
        return (
            DelegatedTask.objects.select_related(
                'created_by',
                'assignee',
                'assignee__role',
                'linked_model',
                'linked_model__factory',
                'blocked_routing_step',
                'blocked_routing_step__piece',
                'gate_overridden_by',
            )
            .prefetch_related(
                'task_assignees',
                'task_assignees__user',
                'task_assignees__user__role',
                'model_links',
                'model_links__model_item',
                'model_links__model_item__factory',
            )
        )

    def _visible_qs(self, profile):
        qs = self._base_qs()
        if is_sudo_profile(profile) or _has_manage_permissions(profile):
            return qs
        my_key = task_user_key(profile)
        assigned_q = _assigned_to_user_q(profile, my_key)
        if can_delegate_tasks(profile):
            return qs.filter(
                Q(created_by_key=my_key)
                | Q(created_by_id=profile.pk)
                | assigned_q
            )
        return qs.filter(assigned_q)

    def _get_visible_task(self, request, pk):
        profile = getattr(request, 'user_profile', None) or resolve_request_user_profile(request)
        try:
            obj_id = int(pk)
        except (TypeError, ValueError):
            raise Http404
        task = self._visible_qs(profile).filter(pk=obj_id).first()
        if task is None:
            raise Http404
        return task

    def _sync_task_assignees(self, task: DelegatedTask, resolved_assignees: list):
        existing_ack = {
            row.user_key: row.acknowledged_at
            for row in DelegatedTaskAssignee.objects.filter(task=task)
        }
        desired_keys = []
        for u in resolved_assignees:
            ukey = task_user_key(u)
            desired_keys.append(ukey)
            DelegatedTaskAssignee.objects.update_or_create(
                task=task,
                user_key=ukey,
                defaults={
                    'user': u,
                    'user_name': safe_actor_name(u, fallback=u.username),
                    'acknowledged_at': existing_ack.get(ukey),
                },
            )
        DelegatedTaskAssignee.objects.filter(task=task).exclude(user_key__in=desired_keys).delete()

    def _sync_task_model_links(self, task: DelegatedTask, resolved_models: list):
        desired_pks = [m.pk for m in resolved_models]
        if desired_pks:
            DelegatedTaskModelLink.objects.filter(task=task).exclude(model_item_id__in=desired_pks).delete()
        else:
            DelegatedTaskModelLink.objects.filter(task=task).delete()
        for idx, m in enumerate(resolved_models):
            DelegatedTaskModelLink.objects.update_or_create(
                task=task,
                model_item=m,
                defaults={'sort_order': idx},
            )

    def _validate_and_apply_fields(self, data: dict, task: DelegatedTask, *, is_create: bool):
        """
        يتحقق من الحقول ويطبقها على DelegatedTask. يرفع ValueError برسالة عربية عند الخطأ.
        يرجع tuple: (resolved_assignees_or_None, resolved_models_or_None) لمزامنة الجداول الوسيطة بعد الحفظ.
        """
        if is_create or 'title' in data:
            title = str(data.get('title') or '').strip()
            if not title:
                raise ValueError('عنوان المهمة مطلوب.')
            task.title = title[:255]

        if is_create or 'description' in data:
            task.description = str(data.get('description') or '').strip()

        resolved_assignees = None
        if (
            is_create
            or 'assignee_ids' in data
            or 'assignee_id' in data
            or 'assignee' in data
            or 'assignee_key' in data
        ):
            raw_list = None
            if 'assignee_ids' in data and data.get('assignee_ids') is not None:
                raw_ids = data.get('assignee_ids')
                if isinstance(raw_ids, (list, tuple)):
                    raw_list = list(raw_ids)
                elif raw_ids != '':
                    raw_list = [raw_ids]
                else:
                    raw_list = []
            else:
                raw_single = (
                    data.get('assignee_id')
                    if 'assignee_id' in data
                    else (data.get('assignee') if 'assignee' in data else data.get('assignee_key'))
                )
                raw_list = [] if raw_single in (None, '') else [raw_single]

            if not raw_list:
                raise ValueError('يرجى اختيار الموظف المستهدف للمهمة.')

            resolved_assignees = []
            seen_keys = set()
            for raw_item in raw_list:
                u = _resolve_assignee(raw_item)
                if u is None:
                    raise ValueError('يرجى اختيار الموظف المستهدف للمهمة.')
                if not u.is_active:
                    raise ValueError(f'حساب الموظف ({u.real_name or u.username}) غير نشط حالياً.')
                ukey = task_user_key(u)
                if ukey not in seen_keys:
                    seen_keys.add(ukey)
                    resolved_assignees.append(u)

            first = resolved_assignees[0]
            names = [safe_actor_name(u, fallback=u.username) for u in resolved_assignees]
            task.assignee = first
            task.assignee_key = task_user_key(first)
            task.assignee_name = '، '.join(names)[:150]
            task.assignees_meta = [_build_assignee_meta(u) for u in resolved_assignees]

        old_urgency = task.urgency_mode
        old_due_date = task.due_date

        if is_create or 'urgency_mode' in data:
            urgency = str(data.get('urgency_mode') or TASK_URGENCY_NOT_URGENT).strip().lower()
            if urgency not in TASK_URGENCY_KEYS:
                raise ValueError('نوع الأولوية غير صالح (urgent | deadline | not_urgent).')
            task.urgency_mode = urgency

        if is_create or 'due_date' in data or 'urgency_mode' in data:
            if 'due_date' in data:
                task.due_date = _parse_optional_date(data.get('due_date'))
            if task.urgency_mode == TASK_URGENCY_DEADLINE and task.due_date is None:
                raise ValueError('يرجى تحديد تاريخ الاستحقاق للمهمة ذات الموعد المحدد.')
            if task.urgency_mode != TASK_URGENCY_DEADLINE and 'due_date' not in data:
                task.due_date = None

        # إعادة ضبط التصعيد إذا تم تمديد التاريخ لموعد مستقبلي أو تبديل نمط الأولوية
        if not is_create:
            today = timezone.localdate()
            if task.urgency_mode != old_urgency:
                task.escalated_at = None
            elif (
                task.urgency_mode == TASK_URGENCY_DEADLINE
                and task.due_date is not None
                and task.due_date != old_due_date
                and task.due_date >= today
            ):
                task.escalated_at = None

        if is_create or 'requires_ack' in data:
            task.requires_ack = parse_bool_flag(data.get('requires_ack'), default=False)

        if is_create or 'requires_manager_approval' in data:
            task.requires_manager_approval = parse_bool_flag(
                data.get('requires_manager_approval'), default=False
            )

        # ربط الموديلات (موديل واحد أو متعدد) وبوابة توقيف المرحلة
        resolved_models = None
        if is_create or 'linked_model_ids' in data or 'linked_model_id' in data or 'linked_model' in data:
            if 'linked_model_ids' in data and data.get('linked_model_ids') is not None:
                raw_mids = data.get('linked_model_ids')
                if isinstance(raw_mids, (list, tuple)):
                    raw_model_list = [x for x in raw_mids if x not in (None, '')]
                elif raw_mids != '':
                    raw_model_list = [raw_mids]
                else:
                    raw_model_list = []
            else:
                raw_model = (
                    data.get('linked_model_id')
                    if 'linked_model_id' in data
                    else data.get('linked_model')
                )
                raw_model_list = [] if raw_model in (None, '') else [raw_model]

            resolved_models = []
            seen_mpks = set()
            for raw_m in raw_model_list:
                model_obj = resolve_by_id(ModelItem, raw_m)
                if model_obj is None or model_obj.is_deleted:
                    raise ValueError('الموديل المحدد غير موجود.')
                if model_obj.pk not in seen_mpks:
                    seen_mpks.add(model_obj.pk)
                    resolved_models.append(model_obj)

            if not resolved_models:
                task.linked_model = None
                task.blocks_model_progression = False
                task.blocked_stage_code = ''
                task.blocked_routing_step = None
            else:
                old_primary_id = task.linked_model_id
                task.linked_model = resolved_models[0]
                if len(resolved_models) > 1:
                    # عند ربط أكثر من موديل: الإيقاف يكون على مستوى المرحلة العامة فقط.
                    task.blocked_routing_step = None
                elif old_primary_id and old_primary_id != resolved_models[0].pk:
                    task.blocked_routing_step = None

        # تحديد القائمة الفعلية للموديلات المرتبطة (سواء حُدّثت الآن أو قائمة مسبقاً)
        if resolved_models is not None:
            effective_models = resolved_models
        else:
            _, _, effective_models = _collect_task_linked_models(task) if task.pk else ([], [], [task.linked_model] if task.linked_model else [])

        if is_create or 'blocks_model_progression' in data:
            blocks = parse_bool_flag(data.get('blocks_model_progression'), default=False)
            if blocks and not effective_models:
                raise ValueError('لا يمكن تفعيل إيقاف الموديل دون ربط المهمة بموديل أولاً.')
            task.blocks_model_progression = blocks
            if not blocks:
                task.blocked_stage_code = ''
                task.blocked_routing_step = None

        if task.blocks_model_progression:
            if len(effective_models) > 1:
                task.blocked_routing_step = None
            elif is_create or 'blocked_routing_step_id' in data or 'blocked_routing_step' in data:
                raw_step = (
                    data.get('blocked_routing_step_id')
                    if 'blocked_routing_step_id' in data
                    else data.get('blocked_routing_step')
                )
                if raw_step in (None, ''):
                    task.blocked_routing_step = None
                else:
                    try:
                        step_pk = int(raw_step)
                    except (TypeError, ValueError):
                        raise ValueError('معرف خطوة خط السير غير صالح.')
                    step_obj = (
                        ModelRoutingStep.objects.select_related('piece')
                        .filter(pk=step_pk, piece__model_item=effective_models[0])
                        .first()
                    )
                    if step_obj is None:
                        raise ValueError('خطوة خط السير المحددة لا تنتمي لهذا الموديل.')
                    task.blocked_routing_step = step_obj
                    task.blocked_stage_code = step_obj.stage_key

            if is_create or 'blocked_stage_code' in data:
                raw_stage = str(data.get('blocked_stage_code') or '').strip().lower()
                if raw_stage:
                    norm_stage = normalize_gate_stage_code(raw_stage)
                    if norm_stage not in STAGE_GATE_LABELS:
                        raise ValueError(f'مرحلة الإيقاف غير صالحة: {raw_stage}')
                    task.blocked_stage_code = norm_stage

            if not task.blocked_stage_code and task.blocked_routing_step is not None:
                task.blocked_stage_code = task.blocked_routing_step.stage_key

            if not task.blocked_stage_code and task.blocked_routing_step is None:
                raise ValueError('يرجى تحديد المرحلة أو خطوة خط السير التي سيتوقف عندها الموديل.')

        # المرفقات (صورة + تسجيل صوتي على R2 أو محلي آمن)
        if is_create or 'image_url' in data or 'image_key' in data:
            img_url = str(data.get('image_url') or '').strip()
            img_key = str(data.get('image_key') or '').strip()
            if img_url and not is_valid_task_media_url(img_url):
                raise ValueError('رابط الصورة المرفقة غير صالح؛ يجب رفعه عبر خادم النظام.')
            if img_key and not is_valid_task_storage_key(img_key):
                raise ValueError('مفتاح الصورة المرفقة غير صالح.')
            task.image_url = img_url
            task.image_key = img_key

        if is_create or 'audio_url' in data or 'audio_key' in data or 'audio_duration_sec' in data:
            aud_url = str(data.get('audio_url') or '').strip()
            aud_key = str(data.get('audio_key') or '').strip()
            if aud_url and not is_valid_task_media_url(aud_url):
                raise ValueError('رابط التسجيل الصوتي غير صالح؛ يجب رفعه عبر خادم النظام.')
            if aud_key and not is_valid_task_storage_key(aud_key):
                raise ValueError('مفتاح التسجيل الصوتي غير صالح.')
            task.audio_url = aud_url
            task.audio_key = aud_key
            raw_dur = data.get('audio_duration_sec')
            if raw_dur in (None, ''):
                task.audio_duration_sec = None if not aud_url else task.audio_duration_sec
            else:
                try:
                    dur_int = int(round(float(raw_dur)))
                except (TypeError, ValueError):
                    raise ValueError('مدة التسجيل الصوتي غير صالحة.')
                if dur_int < 0 or dur_int > TASK_MAX_VOICE_DURATION_SECONDS:
                    raise ValueError(
                        f'الحد الأقصى للتسجيل الصوتي هو {TASK_MAX_VOICE_DURATION_SECONDS} ثانية (دقيقتين) فقط.'
                    )
                task.audio_duration_sec = dur_int

        return resolved_assignees, resolved_models

    def list(self, request):
        ensure_initial_seed()
        profile = getattr(request, 'user_profile', None) or resolve_request_user_profile(request)
        my_key = task_user_key(profile)

        # تشغيل التصعيد التلقائي المتكرر بأمان
        process_task_escalations()

        qs = self._visible_qs(profile)
        scope = str(request.query_params.get('scope') or 'all').strip().lower()
        model_filter = str(request.query_params.get('model_id') or '').strip()
        if model_filter:
            m = resolve_by_id(ModelItem, model_filter)
            if m:
                qs = qs.filter(_linked_to_model_q(m))
            else:
                qs = qs.none()

        is_sudo = is_sudo_profile(profile)
        is_admin = is_sudo or _has_manage_permissions(profile)
        can_del = can_delegate_tasks(profile)

        assigned_q = _assigned_to_user_q(profile, my_key)
        assigned_base = qs.filter(assigned_q)
        if is_admin:
            delegated_by_me_q = Q()
            delegated_by_me_base = qs
        elif can_del:
            delegated_by_me_q = Q(created_by_key=my_key) | Q(created_by_id=profile.pk)
            delegated_by_me_base = qs.filter(delegated_by_me_q)
        else:
            delegated_by_me_q = Q(pk__in=[])
            delegated_by_me_base = qs.none()

        active_statuses = (TASK_STATUS_OPEN, TASK_STATUS_IN_PROGRESS, TASK_STATUS_PENDING_APPROVAL)
        counts_agg = qs.aggregate(
            assigned_to_me=Count('id', filter=assigned_q & Q(status__in=active_statuses)),
            delegated_by_me=Count('id', filter=delegated_by_me_q & Q(status__in=active_statuses)) if can_del else Count('id', filter=Q(pk__in=[])),
            pending_approval=Count('id', filter=delegated_by_me_q & Q(status=TASK_STATUS_PENDING_APPROVAL)) if can_del else Count('id', filter=Q(pk__in=[])),
            completed=Count('id', filter=Q(status__in=(TASK_STATUS_COMPLETED, TASK_STATUS_CANCELLED))),
        )
        counts = {
            'assigned_to_me': int(counts_agg.get('assigned_to_me') or 0),
            'delegated_by_me': int(counts_agg.get('delegated_by_me') or 0) if can_del else 0,
            'pending_approval': int(counts_agg.get('pending_approval') or 0) if can_del else 0,
            'completed': int(counts_agg.get('completed') or 0),
        }

        if scope == 'assigned_to_me':
            filtered = assigned_base.filter(
                status__in=(TASK_STATUS_OPEN, TASK_STATUS_IN_PROGRESS, TASK_STATUS_PENDING_APPROVAL)
            )
        elif scope == 'delegated_by_me':
            if not can_del:
                filtered = qs.none()
            else:
                filtered = delegated_by_me_base.filter(
                    status__in=(TASK_STATUS_OPEN, TASK_STATUS_IN_PROGRESS, TASK_STATUS_PENDING_APPROVAL)
                )
        elif scope == 'pending_approval':
            if not can_del:
                filtered = qs.none()
            else:
                filtered = delegated_by_me_base.filter(status=TASK_STATUS_PENDING_APPROVAL)
        elif scope == 'completed':
            filtered = qs.filter(status__in=(TASK_STATUS_COMPLETED, TASK_STATUS_CANCELLED))
        else:
            filtered = qs

        return Response({
            'results': [_serialize_delegated_task(t) for t in filtered],
            'counts': counts,
        })

    def retrieve(self, request, pk=None):
        task = self._get_visible_task(request, pk)
        return Response(_serialize_delegated_task(task))

    def create(self, request):
        profile = getattr(request, 'user_profile', None) or resolve_request_user_profile(request)
        if not can_delegate_tasks(profile):
            return Response(
                {'detail': 'ليس لديك صلاحية توكيل المهام (tasks_delegate).'},
                status=status.HTTP_403_FORBIDDEN,
            )

        data = request.data if isinstance(request.data, dict) else {}
        if parse_bool_flag(data.get('requires_manager_approval'), default=False) and not can_require_task_approval(profile):
            return Response(
                {'detail': 'ليس لديك صلاحية اشتراط اعتماد الموكِّل قبل إغلاق المهمة (مخصصة للإدارة العليا).'},
                status=status.HTTP_403_FORBIDDEN,
            )

        actor_profile = safe_actor_profile(request)
        actor_name = safe_actor_name(profile)
        actor_key = task_user_key(profile)

        task = DelegatedTask(
            created_by=actor_profile,
            created_by_key=actor_key,
            created_by_name=actor_name,
            status=TASK_STATUS_OPEN,
        )
        try:
            with transaction.atomic():
                resolved_assignees, resolved_models = self._validate_and_apply_fields(data, task, is_create=True)
                task.save()
                if resolved_assignees is not None:
                    self._sync_task_assignees(task, resolved_assignees)
                if resolved_models is not None:
                    self._sync_task_model_links(task, resolved_models)
        except (ValueError, ValidationError) as exc:
            msg = ' — '.join(exc.messages) if hasattr(exc, 'messages') else str(exc)
            return Response({'detail': msg}, status=status.HTTP_400_BAD_REQUEST)

        task = self._base_qs().get(pk=task.pk)
        if task.blocks_model_progression:
            bump_cache_version('state', 'tasks', 'notifications')
        else:
            bump_cache_version('tasks', 'notifications')

        gate_note = ''
        if task.is_gate_active:
            _, linked_models_list, _ = _collect_task_linked_models(task)
            codes_str = '، '.join(m['model_code'] for m in linked_models_list if m.get('model_code'))
            if not codes_str and task.linked_model:
                codes_str = task.linked_model.model_code
            gate_note = f' | إيقاف الموديل ({codes_str}) عند مرحلة [{stage_gate_label(task.blocked_stage_code)}]'

        log_action(
            request,
            section='قائمة المهام',
            action_type='create',
            target_name=task.title,
            details=f'توكيل مهمة جديدة ({task.title}) إلى [{task.assignee_name}] — الأولوية: {TASK_URGENCY_LABELS.get(task.urgency_mode, task.urgency_mode)}{gate_note}',
            user=profile,
            include_sudo=True,
        )

        # إشعار داخلي + Web Push لكل الموظفين الموكل إليهم
        _notify_task_assignees(
            task,
            actor_key=actor_key,
            notification_key=f'task-assigned-{task.pk}',
            title=f'📋 مهمة جديدة موكلة لك: {task.title}',
            message=f'قام [{actor_name}] بتوكيل مهمة لك: [{task.title}]{gate_note}',
            urgency='overdue' if task.urgency_mode == TASK_URGENCY_URGENT else 'today',
            target_name=actor_name,
            expected_date=task.due_date,
            require_interaction=(task.urgency_mode == TASK_URGENCY_URGENT),
        )

        return Response(_serialize_delegated_task(task), status=status.HTTP_201_CREATED)

    def partial_update(self, request, pk=None):
        return self._update_delegated(request, pk)

    def update(self, request, pk=None):
        return self._update_delegated(request, pk)

    def _update_delegated(self, request, pk):
        profile = getattr(request, 'user_profile', None) or resolve_request_user_profile(request)
        if not (can_delegate_tasks(profile) or is_sudo_profile(profile) or _has_manage_permissions(profile)):
            return Response(
                {'detail': 'ليس لديك صلاحية تعديل المهام الموكلة.'},
                status=status.HTTP_403_FORBIDDEN,
            )
        task = self._get_visible_task(request, pk)
        if not _is_task_creator_or_sudo(profile, task):
            return Response(
                {'detail': 'يمكن لموكِّل المهمة فقط (أو مدير النظام) تعديل هذه المهمة.'},
                status=status.HTTP_403_FORBIDDEN,
            )
        if task.status in (TASK_STATUS_COMPLETED, TASK_STATUS_CANCELLED):
            return Response(
                {'detail': 'لا يمكن تعديل مهمة مكتملة أو ملغاة.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        data = request.data if isinstance(request.data, dict) else {}
        if 'requires_manager_approval' in data:
            want_approval = parse_bool_flag(data.get('requires_manager_approval'), default=False)
            if want_approval and not task.requires_manager_approval and not can_require_task_approval(profile):
                return Response(
                    {'detail': 'ليس لديك صلاحية اشتراط اعتماد الموكِّل قبل إغلاق المهمة (مخصصة للإدارة العليا).'},
                    status=status.HTTP_403_FORBIDDEN,
                )

        before = {
            'title': task.title,
            'urgency_mode': task.urgency_mode,
            'due_date': task.due_date.isoformat() if task.due_date else '',
            'blocks_model_progression': task.blocks_model_progression,
            'requires_manager_approval': task.requires_manager_approval,
        }
        try:
            with transaction.atomic():
                locked = DelegatedTask.objects.select_for_update(of=('self',)).get(pk=task.pk)
                resolved_assignees, resolved_models = self._validate_and_apply_fields(data, locked, is_create=False)
                locked.save()
                if resolved_assignees is not None:
                    self._sync_task_assignees(locked, resolved_assignees)
                if resolved_models is not None:
                    self._sync_task_model_links(locked, resolved_models)
        except (ValueError, ValidationError) as exc:
            msg = ' — '.join(exc.messages) if hasattr(exc, 'messages') else str(exc)
            return Response({'detail': msg}, status=status.HTTP_400_BAD_REQUEST)

        task = self._base_qs().get(pk=task.pk)
        was_blocking = bool(before['blocks_model_progression'])
        is_now_blocking = bool(task.blocks_model_progression)
        if was_blocking or is_now_blocking:
            bump_cache_version('state', 'tasks', 'notifications')
        else:
            bump_cache_version('tasks', 'notifications')
        after = {
            'title': task.title,
            'urgency_mode': task.urgency_mode,
            'due_date': task.due_date.isoformat() if task.due_date else '',
            'blocks_model_progression': task.blocks_model_progression,
            'requires_manager_approval': task.requires_manager_approval,
        }
        changes = []
        labels = {
            'title': 'العنوان',
            'urgency_mode': 'الأولوية / الموعد',
            'due_date': 'تاريخ الاستحقاق',
            'blocks_model_progression': 'إيقاف الموديل',
            'requires_manager_approval': 'يتطلب موافقة المدير',
        }
        for k, lbl in labels.items():
            if before[k] != after[k]:
                changes.append({
                    'field': k,
                    'label': lbl,
                    'old': str(before[k] or '—'),
                    'new': str(after[k] or '—'),
                })

        log_action(
            request,
            section='قائمة المهام',
            action_type='update',
            target_name=task.title,
            details=f'تعديل المهمة الموكلة ({task.title}) — الموظف: {task.assignee_name}',
            changes=changes,
            user=profile,
            include_sudo=True,
        )
        return Response(_serialize_delegated_task(task))

    def destroy(self, request, pk=None):
        profile = getattr(request, 'user_profile', None) or resolve_request_user_profile(request)
        if not (can_delegate_tasks(profile) or is_sudo_profile(profile) or _has_manage_permissions(profile)):
            return Response(
                {'detail': 'ليس لديك صلاحية حذف أو إلغاء المهام الموكلة.'},
                status=status.HTTP_403_FORBIDDEN,
            )
        task = self._get_visible_task(request, pk)
        if not _is_task_creator_or_sudo(profile, task):
            return Response(
                {'detail': 'يمكن لموكِّل المهمة فقط (أو مدير النظام) إلغاء هذه المهمة.'},
                status=status.HTTP_403_FORBIDDEN,
            )
        title = task.title
        was_blocking = bool(task.blocks_model_progression)
        with transaction.atomic():
            locked = DelegatedTask.objects.select_for_update(of=('self',)).get(pk=task.pk)
            was_blocking = was_blocking or bool(locked.blocks_model_progression)
            locked.status = TASK_STATUS_CANCELLED
            locked.blocks_model_progression = False
            locked.save(update_fields=['status', 'blocks_model_progression', 'updated_at'])

        task = self._base_qs().get(pk=task.pk)
        if was_blocking:
            bump_cache_version('state', 'tasks', 'notifications')
        else:
            bump_cache_version('tasks', 'notifications')
        log_action(
            request,
            section='قائمة المهام',
            action_type='delete',
            target_name=title,
            details=f'إلغاء المهمة الموكلة ({title}) وفك أي إيقاف مرتبط بها',
            user=profile,
            include_sudo=True,
        )
        return Response({'ok': True, 'task': _serialize_delegated_task(task)})

    @action(detail=True, methods=['post'], url_path='acknowledge')
    def acknowledge(self, request, pk=None):
        profile = getattr(request, 'user_profile', None) or resolve_request_user_profile(request)
        task = self._get_visible_task(request, pk)
        if not _is_task_assignee_or_sudo(profile, task):
            return Response(
                {'detail': 'تأكيد الاستلام مسموح فقط للموظف الموكلة إليه المهمة.'},
                status=status.HTTP_403_FORBIDDEN,
            )
        if task.status in (TASK_STATUS_COMPLETED, TASK_STATUS_CANCELLED):
            return Response(
                {'detail': 'لا يمكن تأكيد استلام مهمة مكتملة أو ملغاة.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        now = timezone.now()
        my_key = task_user_key(profile)
        with transaction.atomic():
            locked = DelegatedTask.objects.select_for_update(of=('self',)).get(pk=task.pk)
            if locked.acknowledged_at is None:
                locked.acknowledged_at = now
            if locked.status == TASK_STATUS_OPEN:
                locked.status = TASK_STATUS_IN_PROGRESS
            locked._skip_state_cache_bump = True
            locked.save(update_fields=['acknowledged_at', 'status', 'updated_at'])
            if my_key:
                DelegatedTaskAssignee.objects.filter(
                    task=locked,
                    user_key=my_key,
                    acknowledged_at__isnull=True,
                ).update(acknowledged_at=now)

        task = self._base_qs().get(pk=task.pk)
        bump_cache_version('tasks', 'notifications')
        log_action(
            request,
            section='قائمة المهام',
            action_type='status_change',
            target_name=task.title,
            details=f'تأكيد استلام وبدء تنفيذ المهمة ({task.title}) بواسطة [{safe_actor_name(profile)}]',
            user=profile,
            include_sudo=True,
        )
        return Response(_serialize_delegated_task(task))

    @action(detail=True, methods=['post'], url_path='complete')
    def complete(self, request, pk=None):
        profile = getattr(request, 'user_profile', None) or resolve_request_user_profile(request)
        task = self._get_visible_task(request, pk)
        is_sudo = is_sudo_profile(profile)
        if not _is_task_assignee_or_sudo(profile, task):
            return Response(
                {'detail': 'إتمام المهمة مسموح فقط للموظف الموكلة إليه المهمة.'},
                status=status.HTTP_403_FORBIDDEN,
            )
        if task.status in (TASK_STATUS_COMPLETED, TASK_STATUS_CANCELLED):
            return Response(
                {'detail': 'هذه المهمة مغلقة بالفعل.'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if task.status == TASK_STATUS_PENDING_APPROVAL and not is_sudo:
            return Response(
                {'detail': 'تم تسليم المهمة بالفعل وهي بانتظار موافقة المدير.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        data = request.data if isinstance(request.data, dict) else {}
        completion_note = str(data.get('completion_note') or data.get('note') or '').strip()
        now = timezone.now()
        actor_name = safe_actor_name(profile)
        actor_key = task_user_key(profile)

        with transaction.atomic():
            locked = DelegatedTask.objects.select_for_update(of=('self',)).get(pk=task.pk)
            old_status = locked.status
            if locked.acknowledged_at is None:
                locked.acknowledged_at = now
            if actor_key:
                DelegatedTaskAssignee.objects.filter(
                    task=locked,
                    user_key=actor_key,
                    acknowledged_at__isnull=True,
                ).update(acknowledged_at=now)

            locked.rejection_note = ''
            if is_sudo:
                # اختصار الإدارة العليا (Sudo): إغلاق فوري مباشر وتجاوز pending_approval وفك جميع الإيقافات
                if completion_note:
                    locked.completion_note = (
                        f'{locked.completion_note}\n{completion_note}'
                        if locked.completion_note
                        else completion_note
                    )
                locked.status = TASK_STATUS_COMPLETED
                locked.completed_at = locked.completed_at or now
                locked.approved_at = now
                locked.approved_by_name = 'الإدارة العليا'
                locked.closed_mode = TASK_CLOSED_MODE_ADMIN
                locked.closed_by_key = 'sudo'
                locked.closed_by_name = 'الإدارة العليا'
            else:
                locked.completion_note = completion_note
                locked.closed_by_key = actor_key
                locked.closed_by_name = actor_name
                locked.closed_mode = TASK_CLOSED_MODE_ASSIGNEE
                locked.completed_at = now
                if locked.requires_manager_approval:
                    locked.status = TASK_STATUS_PENDING_APPROVAL
                else:
                    locked.status = TASK_STATUS_COMPLETED

            locked.save(
                update_fields=[
                    'acknowledged_at',
                    'completion_note',
                    'rejection_note',
                    'status',
                    'completed_at',
                    'approved_at',
                    'approved_by_name',
                    'closed_mode',
                    'closed_by_key',
                    'closed_by_name',
                    'updated_at',
                ]
            )

        task = self._base_qs().get(pk=task.pk)
        if task.blocks_model_progression:
            bump_cache_version('state', 'tasks', 'notifications')
        else:
            bump_cache_version('tasks', 'notifications')
        log_action(
            request,
            section='قائمة المهام',
            action_type='status_change',
            target_name=task.title,
            details=(
                f'تسليم المهمة ({task.title}) بانتظار موافقة المدير بواسطة [{actor_name}]'
                if task.status == TASK_STATUS_PENDING_APPROVAL
                else f'إتمام وإغلاق المهمة ({task.title}) بواسطة [{"الإدارة العليا" if is_sudo else actor_name}]'
            ) + (f' — ملاحظة: {completion_note}' if completion_note else ''),
            changes=[{
                'field': 'status',
                'label': 'حالة المهمة',
                'old': TASK_STATUS_LABELS.get(old_status, old_status),
                'new': TASK_STATUS_LABELS.get(task.status, task.status),
            }],
            user=profile,
            include_sudo=True,
        )

        if task.status == TASK_STATUS_PENDING_APPROVAL:
            create_task_notification(
                task.created_by,
                task.created_by_key,
                notification_key=f'task-pending-approval-{task.pk}',
                title=f'⏳ مهمة بانتظار موافقتك: {task.title}',
                message=f'أنهى [{actor_name}] تنفيذ المهمة [{task.title}] وهي بانتظار موافقتك للإغلاق وفك الإيقاف.',
                urgency='today',
                model_item=task.linked_model,
                target_name=actor_name,
            )
            if task.created_by_key and task.created_by_key != actor_key:
                try:
                    send_push_to_owner(
                        task.created_by_key,
                        title=f'⏳ مهمة بانتظار موافقتك: {task.title}',
                        body=f'أنهى [{actor_name}] تنفيذ المهمة [{task.title}] وهي بانتظار موافقتك.',
                        url='/?tab=tasks',
                        tag=f'task-pending-approval-{task.pk}',
                        category='task',
                        notification_channel='notif_delegated_tasks',
                        require_interaction=False,
                    )
                except Exception:
                    pass
        elif task.created_by_key and task.created_by_key != actor_key:
            closer_lbl = 'الإدارة العليا' if is_sudo else actor_name
            try:
                send_push_to_owner(
                    task.created_by_key,
                    title=f'✅ تم إتمام المهمة: {task.title}',
                    body=f'أنهى [{closer_lbl}] تنفيذ المهمة [{task.title}].',
                    url='/?tab=tasks',
                    tag=f'task-completed-{task.pk}',
                    category='task',
                    notification_channel='notif_delegated_tasks',
                    require_interaction=False,
                )
            except Exception:
                pass

        return Response(_serialize_delegated_task(task))

    @action(detail=True, methods=['post'], url_path='approve')
    def approve(self, request, pk=None):
        profile = getattr(request, 'user_profile', None) or resolve_request_user_profile(request)
        is_sudo = is_sudo_profile(profile)
        if not (can_delegate_tasks(profile) or is_sudo or _has_manage_permissions(profile)):
            return Response(
                {'detail': 'ليس لديك صلاحية اعتماد المهام الموكلة.'},
                status=status.HTTP_403_FORBIDDEN,
            )
        task = self._get_visible_task(request, pk)
        if not _is_task_creator_or_sudo(profile, task):
            return Response(
                {'detail': 'الاعتماد مسموح فقط لموكِّل المهمة أو مدير النظام.'},
                status=status.HTTP_403_FORBIDDEN,
            )
        if task.status in (TASK_STATUS_COMPLETED, TASK_STATUS_CANCELLED):
            return Response(
                {'detail': 'هذه المهمة مغلقة بالفعل.'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if task.status != TASK_STATUS_PENDING_APPROVAL and not is_sudo:
            return Response(
                {'detail': 'لا يمكن اعتماد مهمة ليست في حالة «بانتظار موافقة المدير».'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        now = timezone.now()
        actor_name = safe_actor_name(profile)
        actor_key = task_user_key(profile)
        with transaction.atomic():
            locked = DelegatedTask.objects.select_for_update(of=('self',)).get(pk=task.pk)
            old_status = locked.status
            locked.status = TASK_STATUS_COMPLETED
            locked.approved_by_name = 'الإدارة العليا' if is_sudo else actor_name
            locked.approved_at = now
            locked.completed_at = locked.completed_at or now
            locked.rejection_note = ''
            if old_status == TASK_STATUS_PENDING_APPROVAL:
                # الحفاظ على نسبة التنفيذ للموظف الذي أتمّ المهمة
                locked.closed_mode = locked.closed_mode or TASK_CLOSED_MODE_ASSIGNEE
                locked.closed_by_key = locked.closed_by_key or locked.assignee_key
                locked.closed_by_name = locked.closed_by_name or locked.assignee_name
            else:
                # اعتماد وإغلاق مباشر من الإدارة العليا (Sudo)
                locked.closed_mode = TASK_CLOSED_MODE_ADMIN
                locked.closed_by_key = 'sudo'
                locked.closed_by_name = 'الإدارة العليا'
            locked.save(
                update_fields=[
                    'status',
                    'approved_by_name',
                    'approved_at',
                    'completed_at',
                    'rejection_note',
                    'closed_mode',
                    'closed_by_key',
                    'closed_by_name',
                    'updated_at',
                ]
            )

        task = self._base_qs().get(pk=task.pk)
        if task.blocks_model_progression:
            bump_cache_version('state', 'tasks', 'notifications')
        else:
            bump_cache_version('tasks', 'notifications')
        log_action(
            request,
            section='قائمة المهام',
            action_type='status_change',
            target_name=task.title,
            details=f'موافقة وإغلاق المهمة ({task.title}) وفك إيقاف الموديل بواسطة [{task.approved_by_name}]',
            changes=[{
                'field': 'status',
                'label': 'حالة المهمة',
                'old': TASK_STATUS_LABELS.get(old_status, old_status),
                'new': TASK_STATUS_LABELS[TASK_STATUS_COMPLETED],
            }],
            user=profile,
            include_sudo=True,
        )

        _notify_task_assignees(
            task,
            actor_key=actor_key,
            notification_key=f'task-approved-{task.pk}',
            title=f'✅ تمت الموافقة على المهمة: {task.title}',
            message=f'وافق [{task.approved_by_name}] على إتمام وإغلاق المهمة [{task.title}].',
            urgency='today',
            target_name=task.approved_by_name,
            require_interaction=False,
        )

        return Response(_serialize_delegated_task(task))

    @action(detail=True, methods=['post'], url_path='close-by-delegator')
    def close_by_delegator(self, request, pk=None):
        """POST /api/tasks/delegated/<id>/close-by-delegator/ — إغلاق المهمة من طرف الموكِّل أو الإدارة العليا فوراً."""
        profile = getattr(request, 'user_profile', None) or resolve_request_user_profile(request)
        task = self._get_visible_task(request, pk)
        if not _is_task_creator_or_sudo(profile, task):
            return Response(
                {'detail': 'إغلاق المهمة من طرف الموكِّل مسموح فقط لموكِّل المهمة أو الإدارة العليا.'},
                status=status.HTTP_403_FORBIDDEN,
            )
        if task.status in (TASK_STATUS_COMPLETED, TASK_STATUS_CANCELLED):
            return Response(
                {'detail': 'هذه المهمة مغلقة بالفعل.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        data = request.data if isinstance(request.data, dict) else {}
        note = str(data.get('completion_note') or data.get('note') or '').strip()
        now = timezone.now()
        is_sudo = is_sudo_profile(profile)
        actor_key = task_user_key(profile)
        actor_name = safe_actor_name(profile)
        is_creator = _is_task_creator(profile, task)

        with transaction.atomic():
            locked = DelegatedTask.objects.select_for_update(of=('self',)).get(pk=task.pk)
            old_status = locked.status
            locked.status = TASK_STATUS_COMPLETED
            locked.completed_at = locked.completed_at or now
            locked.approved_at = now
            locked.rejection_note = ''
            if is_creator and not is_sudo:
                locked.closed_mode = TASK_CLOSED_MODE_DELEGATOR
                locked.closed_by_key = actor_key
                locked.closed_by_name = actor_name
                locked.approved_by_name = actor_name
            else:
                locked.closed_mode = TASK_CLOSED_MODE_ADMIN
                locked.closed_by_key = 'sudo' if is_sudo else actor_key
                locked.closed_by_name = 'الإدارة العليا' if is_sudo else actor_name
                locked.approved_by_name = locked.closed_by_name

            if note:
                locked.completion_note = (
                    f'{locked.completion_note}\n{note}'
                    if locked.completion_note
                    else note
                )

            locked.save(
                update_fields=[
                    'status',
                    'completed_at',
                    'approved_at',
                    'approved_by_name',
                    'rejection_note',
                    'completion_note',
                    'closed_mode',
                    'closed_by_key',
                    'closed_by_name',
                    'updated_at',
                ]
            )

            # تسجيل حركة واضحة في السجل الزمني (ModelTimeline) لكل موديل مرتبط
            _, _, linked_model_objs = _collect_task_linked_models(task)
            role_phrase = 'الموكِّل' if locked.closed_mode == TASK_CLOSED_MODE_DELEGATOR else 'الإدارة العليا'
            stage_suffix = (
                f' وفك إيقاف مرحلة [{stage_gate_label(locked.blocked_stage_code)}]'
                if locked.blocks_model_progression
                else ''
            )
            timeline_title = f'إغلاق المهمة من طرف {role_phrase} ({locked.closed_by_name}){stage_suffix}'
            timeline_notes = f'المهمة: {locked.title}' + (f' — ملاحظة: {note}' if note else '')
            for m_obj in linked_model_objs:
                ModelTimeline.objects.create(
                    model=m_obj,
                    stage=m_obj.status or 'قائمة المهام',
                    title=timeline_title[:200],
                    notes=timeline_notes,
                    user=locked.closed_by_name,
                )

        task = self._base_qs().get(pk=task.pk)
        if task.blocks_model_progression:
            bump_cache_version('state', 'tasks', 'notifications')
        else:
            bump_cache_version('tasks', 'notifications')
        log_action(
            request,
            section='قائمة المهام',
            action_type='status_change',
            target_name=task.title,
            details=(
                f'إغلاق المهمة ({task.title}) من طرف '
                f'{"الموكِّل" if task.closed_mode == TASK_CLOSED_MODE_DELEGATOR else "الإدارة العليا"} '
                f'[{task.closed_by_name}] وفك أي إيقاف مرتبط بها'
                + (f' — ملاحظة: {note}' if note else '')
            ),
            changes=[{
                'field': 'status',
                'label': 'حالة المهمة',
                'old': TASK_STATUS_LABELS.get(old_status, old_status),
                'new': TASK_STATUS_LABELS[TASK_STATUS_COMPLETED],
            }],
            user=profile,
            include_sudo=True,
        )

        _notify_task_assignees(
            task,
            actor_key=actor_key,
            notification_key=f'task-closed-by-delegator-{task.pk}',
            title=f'✅ تم إغلاق المهمة من طرف الإدارة: {task.title}',
            message=f'أغلق [{task.closed_by_name}] المهمة [{task.title}] من طرفه.',
            urgency='today',
            target_name=task.closed_by_name,
            require_interaction=False,
        )

        return Response(_serialize_delegated_task(task))

    @action(detail=True, methods=['post'], url_path='reject')
    def reject(self, request, pk=None):
        profile = getattr(request, 'user_profile', None) or resolve_request_user_profile(request)
        if not (can_delegate_tasks(profile) or is_sudo_profile(profile) or _has_manage_permissions(profile)):
            return Response(
                {'detail': 'ليس لديك صلاحية إرجاع المهام للتعديل.'},
                status=status.HTTP_403_FORBIDDEN,
            )
        task = self._get_visible_task(request, pk)
        if not _is_task_creator_or_sudo(profile, task):
            return Response(
                {'detail': 'إرجاع المهمة للتعديل مسموح فقط لموكِّل المهمة أو مدير النظام.'},
                status=status.HTTP_403_FORBIDDEN,
            )
        if task.status != TASK_STATUS_PENDING_APPROVAL:
            return Response(
                {'detail': 'يمكن إرجاع المهام الموجودة في حالة «بانتظار موافقة المدير» فقط.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        data = request.data if isinstance(request.data, dict) else {}
        note = str(data.get('rejection_note') or data.get('note') or '').strip()
        actor_name = safe_actor_name(profile)
        actor_key = task_user_key(profile)

        with transaction.atomic():
            locked = DelegatedTask.objects.select_for_update(of=('self',)).get(pk=task.pk)
            locked.status = TASK_STATUS_IN_PROGRESS
            locked.rejection_note = note
            locked.completed_at = None
            locked.closed_by_key = ''
            locked.closed_by_name = ''
            locked.closed_mode = ''
            locked.save(
                update_fields=[
                    'status',
                    'rejection_note',
                    'completed_at',
                    'closed_by_key',
                    'closed_by_name',
                    'closed_mode',
                    'updated_at',
                ]
            )

        task = self._base_qs().get(pk=task.pk)
        if task.blocks_model_progression:
            bump_cache_version('state', 'tasks', 'notifications')
        else:
            bump_cache_version('tasks', 'notifications')
        log_action(
            request,
            section='قائمة المهام',
            action_type='status_change',
            target_name=task.title,
            details=f'إرجاع المهمة ({task.title}) للتعديل بواسطة [{actor_name}]' + (f' — السبب: {note}' if note else ''),
            changes=[{
                'field': 'status',
                'label': 'حالة المهمة',
                'old': TASK_STATUS_LABELS[TASK_STATUS_PENDING_APPROVAL],
                'new': TASK_STATUS_LABELS[TASK_STATUS_IN_PROGRESS],
            }],
            user=profile,
            include_sudo=True,
        )

        reject_tag = f'task-rejected-{task.pk}-{int(timezone.now().timestamp())}'
        _notify_task_assignees(
            task,
            actor_key=actor_key,
            notification_key=reject_tag,
            title=f'↩️ إرجاع مهمة للتعديل: {task.title}',
            message=f'أرجع [{actor_name}] المهمة [{task.title}] للتعديل' + (f': {note}' if note else '.'),
            urgency='overdue',
            target_name=actor_name,
            require_interaction=True,
        )

        return Response(_serialize_delegated_task(task))

    @action(detail=True, methods=['post'], url_path='override-gate')
    def override_gate(self, request, pk=None):
        profile = getattr(request, 'user_profile', None) or resolve_request_user_profile(request)
        if not (can_delegate_tasks(profile) or is_sudo_profile(profile) or _has_manage_permissions(profile)):
            return Response(
                {'detail': 'ليس لديك صلاحية فك إيقاف الموديل اضطرارياً.'},
                status=status.HTTP_403_FORBIDDEN,
            )
        task = self._get_visible_task(request, pk)
        if not _is_task_creator_or_sudo(profile, task):
            return Response(
                {'detail': 'فك الإيقاف الاضطراري مسموح فقط لموكِّل المهمة أو مدير النظام.'},
                status=status.HTTP_403_FORBIDDEN,
            )
        _, linked_models_list, _ = _collect_task_linked_models(task)
        if not task.blocks_model_progression or not linked_models_list:
            return Response(
                {'detail': 'هذه المهمة لا تحمل بوابة إيقاف نشطة على موديل.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        data = request.data if isinstance(request.data, dict) else {}
        reason = str(data.get('reason') or data.get('gate_override_reason') or '').strip()
        actor_profile = safe_actor_profile(request)
        actor_name = safe_actor_name(profile)
        now = timezone.now()

        with transaction.atomic():
            locked = DelegatedTask.objects.select_for_update(of=('self',)).get(pk=task.pk)
            locked.gate_overridden_at = now
            locked.gate_overridden_by = actor_profile
            locked.gate_overridden_by_name = actor_name
            locked.gate_override_reason = reason
            locked.save(
                update_fields=[
                    'gate_overridden_at',
                    'gate_overridden_by',
                    'gate_overridden_by_name',
                    'gate_override_reason',
                    'updated_at',
                ]
            )

        task = self._base_qs().get(pk=task.pk)
        bump_cache_version('state', 'tasks', 'notifications')
        model_code = '، '.join(m['model_code'] for m in linked_models_list if m.get('model_code'))
        stage_lbl = stage_gate_label(task.blocked_stage_code)
        log_action(
            request,
            section='قائمة المهام',
            action_type='status_change',
            target_name=f'{model_code} — {task.title}',
            details=(
                f'فك إيقاف اضطراري للموديل ({model_code}) عند مرحلة [{stage_lbl}] '
                f'للمهمة ({task.title}) بواسطة [{actor_name}]'
                + (f' — السبب: {reason}' if reason else '')
            ),
            changes=[{
                'field': 'gate_overridden_at',
                'label': 'حالة بوابة الإيقاف',
                'old': f'موقوف عند {stage_lbl}',
                'new': 'تم فك الإيقاف اضطرارياً',
            }],
            user=profile,
            include_sudo=True,
        )

        return Response(_serialize_delegated_task(task))


class TaskUploadMediaView(APIView):
    """POST /api/tasks/upload-media/ — رفع صورة أو تسجيل صوتي لمهمة موكلة إلى Cloudflare R2 (أو التخزين المحلي الآمن)."""

    permission_classes = [CanAccessDelegatedTasks]
    parser_classes = [MultiPartParser, FormParser]

    def post(self, request):
        profile = getattr(request, 'user_profile', None) or resolve_request_user_profile(request)
        if not can_delegate_tasks(profile):
            return Response(
                {'detail': 'ليس لديك صلاحية رفع مرفقات المهام الموكلة.'},
                status=status.HTTP_403_FORBIDDEN,
            )

        uploaded_file = (
            request.FILES.get('file')
            or request.FILES.get('media')
            or request.FILES.get('image')
            or request.FILES.get('audio')
            or request.FILES.get('voice')
        )
        if uploaded_file is None:
            return Response({'detail': 'يرجى إرفاق ملف صورة أو تسجيل صوتي.'}, status=status.HTTP_400_BAD_REQUEST)

        raw_type = str(request.data.get('media_type') or '').strip().lower()
        if not raw_type:
            ct = str(getattr(uploaded_file, 'content_type', '') or '').lower()
            raw_type = 'voice' if (ct.startswith('audio/') or 'webm' in ct or 'ogg' in ct) else 'image'
        if raw_type == 'audio':
            raw_type = 'voice'

        raw_duration = request.data.get('audio_duration_sec') or request.data.get('audio_duration_seconds')
        duration_val = None
        if raw_duration not in (None, ''):
            try:
                duration_val = int(round(float(raw_duration)))
            except (TypeError, ValueError):
                return Response({'detail': 'مدة التسجيل الصوتي غير صالحة.'}, status=status.HTTP_400_BAD_REQUEST)
            if duration_val < 0 or duration_val > TASK_MAX_VOICE_DURATION_SECONDS:
                return Response(
                    {'detail': f'الحد الأقصى للتسجيل الصوتي هو دقيقتين ({TASK_MAX_VOICE_DURATION_SECONDS} ثانية) فقط.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )

        try:
            uploaded = upload_task_media_file(uploaded_file, media_kind=raw_type)
        except ValidationError as exc:
            msg = ' — '.join(exc.messages) if hasattr(exc, 'messages') else str(exc)
            return Response({'detail': msg}, status=status.HTTP_400_BAD_REQUEST)

        if duration_val is not None:
            uploaded['audio_duration_sec'] = duration_val
        return Response(uploaded, status=status.HTTP_201_CREATED)


class TaskLocalMediaServeView(APIView):
    """GET /api/tasks/local-media/<key> — تقديم مرفقات المهام المحلية بمصادقة وفحص الصلاحية."""

    permission_classes = [IsAuthenticatedProfile]

    def get(self, request, key):
        profile = getattr(request, 'user_profile', None) or resolve_request_user_profile(request)
        clean_key = str(key or '').strip().lstrip('/')
        if not is_valid_task_storage_key(clean_key):
            raise Http404

        tasks_qs = DelegatedTask.objects.filter(Q(image_key=clean_key) | Q(audio_key=clean_key))
        if not is_sudo_profile(profile):
            my_key = task_user_key(profile)
            if tasks_qs.exists():
                allowed = tasks_qs.filter(
                    Q(created_by_key=my_key)
                    | Q(created_by_id=profile.pk)
                    | Q(assignee_key=my_key)
                    | Q(assignee_id=profile.pk)
                    | Q(task_assignees__user_key=my_key)
                    | Q(task_assignees__user_id=profile.pk)
                ).exists()
                if not allowed:
                    return Response(
                        {'detail': 'ليس لديك صلاحية الوصول إلى هذا المرفق.'},
                        status=status.HTTP_403_FORBIDDEN,
                    )
            else:
                # مرفق مرفوع مؤقتاً قبل حفظ المهمة (معاينة داخل نافذة التوكيل)
                if not can_delegate_tasks(profile):
                    return Response(
                        {'detail': 'ليس لديك صلاحية الوصول إلى هذا المرفق.'},
                        status=status.HTTP_403_FORBIDDEN,
                    )

        local_path = resolve_local_chat_media_path(clean_key, for_read=True)
        if local_path is None or not local_path.is_file():
            raise Http404
        variant = str(request.query_params.get('variant') or 'original').strip().lower()
        media_etag = build_etag('task-local-media-v1', clean_key, variant, local_path.stat().st_mtime_ns)
        if etag_matches(request, media_etag):
            return not_modified_response(media_etag, cache_control='private, max-age=86400')
        if variant == 'thumb' and clean_key.startswith('task_images/'):
            try:
                thumb_bytes, thumb_ct, _ = generate_thumbnail(local_path.read_bytes())
                resp = HttpResponse(thumb_bytes, content_type=thumb_ct)
                return attach_etag(resp, media_etag, cache_control='private, max-age=86400')
            except Exception:
                pass
        content_type, _ = mimetypes.guess_type(str(local_path))
        resp = FileResponse(open(local_path, 'rb'), content_type=content_type or 'application/octet-stream')
        return attach_etag(resp, media_etag, cache_control='private, max-age=86400')


class PersonalTaskCheckRemindersView(APIView):
    """
    GET / POST /api/tasks/personal/check-reminders/
    نقطة خفيفة للمتصفح المفتوح (كل 30 ثانية وعند التركيز) لفحص تذكيرات المهام الشخصية
    المستحقة للمستخدم الحالي (عادي أو Sudo) وإرجاع التذكيرات التي انطلقت للتو فقط.
    """

    permission_classes = [IsAuthenticatedProfile]

    def _run(self, request):
        ensure_schema_columns()
        profile = getattr(request, 'user_profile', None) or resolve_request_user_profile(request)
        if profile is None or not can_access_tasks_personal(profile):
            return Response({
                'ok': True,
                'reminders_sent': 0,
                'reminders': [],
                'checked_at': timezone.now().isoformat(),
            })
        res = process_personal_task_reminders(owner_key=task_user_key(profile))
        return Response({
            'ok': True,
            'reminders_sent': int(res.get('reminders_sent', 0)),
            'reminders': res.get('reminders') or [],
            'checked_at': timezone.now().isoformat(),
        })

    def get(self, request):
        return self._run(request)

    def post(self, request):
        return self._run(request)


def _extract_cron_secret(request) -> str:
    header_secret = str(
        request.headers.get('X-Cron-Secret')
        or request.META.get('HTTP_X_CRON_SECRET')
        or ''
    ).strip()
    if header_secret:
        return header_secret

    auth_header = str(
        request.headers.get('Authorization')
        or request.META.get('HTTP_AUTHORIZATION')
        or ''
    ).strip()
    if auth_header.lower().startswith('bearer '):
        bearer_token = auth_header[7:].strip()
        if bearer_token:
            return bearer_token

    query_token = str(request.query_params.get('token') or '').strip()
    if query_token:
        return query_token

    return ''


class TasksCronDispatchRemindersView(APIView):
    """
    GET / POST /api/tasks/cron/dispatch-reminders/
    نقطة Cron محمية لـ Render Keep-Alive وإرسال تذكيرات المهام الشخصية وتصعيدات المهام الموكلة
    حتى عندما يكون الموقع مغلقاً. محمية بمقارنة زمنية ثابتة (hmac.compare_digest) ضد settings.CRON_SECRET.
    """

    authentication_classes = []
    permission_classes = [AllowAny]

    def _dispatch(self, request):
        expected_secret = str(getattr(settings, 'CRON_SECRET', '') or '').strip()
        if not expected_secret:
            return Response(
                {'ok': False, 'detail': 'Cron dispatcher is not configured.'},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )

        provided_secret = _extract_cron_secret(request)
        if not provided_secret or not hmac.compare_digest(
            provided_secret.encode('utf-8'),
            expected_secret.encode('utf-8'),
        ):
            return Response(
                {'ok': False, 'detail': 'Forbidden.'},
                status=status.HTTP_403_FORBIDDEN,
            )

        ensure_schema_columns()
        reminders_res = process_personal_task_reminders()
        escalations_res = process_task_escalations()

        return Response(
            {
                'ok': True,
                'reminders_sent': int(reminders_res.get('reminders_sent', 0)),
                'escalations_sent': int(escalations_res.get('escalated_count', 0)),
                'checked_at': timezone.now().isoformat(),
            },
            status=status.HTTP_200_OK,
        )

    def get(self, request):
        return self._dispatch(request)

    def post(self, request):
        return self._dispatch(request)
