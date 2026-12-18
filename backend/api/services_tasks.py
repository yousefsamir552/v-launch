import logging
from django.db.models import Q
from django.utils import timezone
from rest_framework import status
from rest_framework.response import Response

from .models_auth import UserProfile
from .models_production import AppNotification, ModelItem, ModelRoutingPiece, ModelRoutingStep
from .models_tasks import (
    DelegatedTask,
    DelegatedTaskModelLink,
    PersonalTask,
    TASK_BLOCKING_STATUSES,
    TASK_STATUS_IN_PROGRESS,
    TASK_STATUS_LABELS,
    TASK_STATUS_OPEN,
    TASK_STATUS_PENDING_APPROVAL,
    TASK_URGENCY_DEADLINE,
    TASK_URGENCY_URGENT,
    task_user_key,
)

logger = logging.getLogger(__name__)

# أسماء المراحل بالعربية لرسائل بوابة توقيف الموديل (Legacy + Dynamic Routing)
STAGE_GATE_LABELS = {
    'design': 'التصميم',
    'cutting': 'القص',
    'qc_before_print': 'العد قبل الطباعة',
    'printing': 'المطابع والتطريز',
    'qc_after_print': 'العد بعد الطباعة',
    'sewing': 'المكن والخياطة',
    'qc_after_sewing': 'العد بعد المكن',
    'finishing': 'التشطيب',
    'ironing': 'المكواة',
    'packing': 'التعبئة والتغليف',
    'packaging': 'التعبئة والتغليف',
    'dozens': 'الدست',
    'dest': 'الدست',
}

LEGACY_STAGE_GATE_CODES = (
    'cutting',
    'printing',
    'sewing',
    'finishing',
    'ironing',
    'packing',
    'dozens',
)

_STAGE_ALIAS_GROUPS = (
    ('packing', 'packaging'),
    ('dozens', 'dest'),
)


def normalize_gate_stage_code(stage_code: str) -> str:
    raw = str(stage_code or '').strip().lower()
    if raw == 'packaging':
        return 'packing'
    if raw == 'dest':
        return 'dozens'
    return raw


def stage_code_aliases(stage_code: str) -> tuple:
    raw = str(stage_code or '').strip().lower()
    if not raw:
        return ()
    for group in _STAGE_ALIAS_GROUPS:
        if raw in group:
            return group
    return (raw,)


def stage_gate_label(stage_code: str) -> str:
    raw = str(stage_code or '').strip().lower()
    return STAGE_GATE_LABELS.get(raw, raw or 'مرحلة غير محددة')


def serialize_blocking_task(task: DelegatedTask) -> dict:
    step = getattr(task, 'blocked_routing_step', None)
    piece = getattr(step, 'piece', None) if step is not None else None
    step_label = ''
    if step is not None:
        base_label = step.label or stage_gate_label(step.stage_key)
        piece_name = piece.name if piece is not None else ''
        cycle_suffix = f' (دورة {step.cycle_number})' if int(step.cycle_number or 1) > 1 else ''
        step_label = f'{piece_name} — {base_label}{cycle_suffix}' if piece_name else f'{base_label}{cycle_suffix}'
    stage_code = task.blocked_stage_code or (step.stage_key if step is not None else '')
    stage_label = step_label or stage_gate_label(stage_code)
    return {
        'id': task.pk,
        'title': task.title,
        'status': task.status,
        'status_label': TASK_STATUS_LABELS.get(task.status, task.status),
        'urgency_mode': task.urgency_mode,
        'due_date': task.due_date.isoformat() if task.due_date else None,
        'assignee_key': task.assignee_key or '',
        'assignee_name': task.assignee_name or '',
        'assignees': list(task.assignees_meta or []),
        'created_by_key': task.created_by_key or '',
        'created_by_name': task.created_by_name or '',
        'closed_by_key': task.closed_by_key or '',
        'closed_by_name': task.closed_by_name or '',
        'closed_mode': task.closed_mode or '',
        'requires_manager_approval': bool(task.requires_manager_approval),
        'blocked_stage_code': stage_code,
        'blocked_stage_label': stage_gate_label(stage_code),
        'blocked_routing_step_id': task.blocked_routing_step_id,
        'blocked_routing_step_label': step_label,
        'display_gate_label': stage_label,
    }


class ModelStageBlockedError(Exception):
    """يُرفع عند محاولة تشغيل أو نقل موديل موقوف عند مرحلة بسبب مهمة موكلة معلقة."""

    def __init__(self, message: str, blocking_tasks: list):
        super().__init__(message)
        self.message = message
        self.blocking_tasks = blocking_tasks


def stage_blocked_response(exc: ModelStageBlockedError) -> Response:
    return Response(
        {
            'detail': exc.message,
            'error': exc.message,
            'code': 'model_stage_blocked',
            'blocking_tasks': exc.blocking_tasks,
        },
        status=status.HTTP_409_CONFLICT,
    )


def get_active_blocking_tasks(
    model_item,
    stage_code=None,
    routing_step_id=None,
    *,
    routing_piece_id=None,
    routing_group_id=None,
):
    """
    يرجع قائمة المهام الموكلة النشطة التي توقف الموديل عند المرحلة أو خطوة خط السير المحددة.
    - لا يستخدم select_for_update() لتجنب تعارض PostgreSQL مع العلاقات القابلة للـ NULL.
    - إذا كانت المهمة pending_approval تبقى مُوقِفة للموديل حتى يعتمدها المدير أو يُفك الإيقاف اضطرارياً.
    """
    if model_item is None:
        return []
    model_pk = model_item.pk if isinstance(model_item, ModelItem) else int(model_item)

    linked_task_ids = DelegatedTaskModelLink.objects.filter(model_item_id=model_pk).values('task_id')
    qs = (
        DelegatedTask.objects.filter(
            Q(linked_model_id=model_pk) | Q(pk__in=linked_task_ids),
            blocks_model_progression=True,
            gate_overridden_at__isnull=True,
            status__in=TASK_BLOCKING_STATUSES,
        )
        .select_related('blocked_routing_step', 'blocked_routing_step__piece')
        .order_by('-created_at', '-id')
    )

    if stage_code is None and routing_step_id is None:
        return list(qs)

    aliases = stage_code_aliases(stage_code) if stage_code else ()
    if routing_step_id is not None:
        # إذا عُرفت خطوة خط السير بدقة: نتحقق من البوابة الموضوعة على هذه الخطوة تحديداً،
        # وكذلك أي بوابة عامة على نفس المرحلة (بدون خطوة محددة).
        step_aliases = set(aliases)
        if not step_aliases:
            step_obj = ModelRoutingStep.objects.filter(pk=routing_step_id).only('stage_key').first()
            if step_obj and step_obj.stage_key:
                step_aliases.update(stage_code_aliases(step_obj.stage_key))
        cond = Q(blocked_routing_step_id=routing_step_id)
        if step_aliases:
            cond |= Q(blocked_routing_step__isnull=True, blocked_stage_code__in=tuple(step_aliases))
        return list(qs.filter(cond).distinct())

    # إذا لم تُمرّر routing_step_id صراحة ولكن لدينا piece أو group لموديل Dynamic Routing:
    if (routing_piece_id is not None or routing_group_id is not None) and aliases:
        piece_qs = ModelRoutingPiece.objects.filter(model_item_id=model_pk)
        if routing_piece_id is not None:
            piece_qs = piece_qs.filter(pk=routing_piece_id)
        elif routing_group_id is not None:
            piece_qs = piece_qs.filter(group_id=routing_group_id)
        pieces = list(piece_qs.only('id', 'current_step_index'))
        if pieces:
            step_ids = list(
                ModelRoutingStep.objects.filter(
                    piece_id__in=[p.pk for p in pieces],
                    stage_key__in=aliases,
                ).values_list('id', flat=True)
            )
            cond = Q(blocked_routing_step__isnull=True, blocked_stage_code__in=aliases)
            if step_ids:
                cond |= Q(blocked_routing_step_id__in=step_ids)
            return list(qs.filter(cond).distinct())

    # الوضع التقليدي (Legacy) أو المراحل الشاملة للموديل بالكامل (التشطيب/المكواة/التعبئة/الدست):
    if aliases:
        cond = Q(blocked_stage_code__in=aliases) | Q(blocked_routing_step__stage_key__in=aliases)
        return list(qs.filter(cond).distinct())

    return list(qs)


def assert_model_not_blocked_for_stage(
    model_item,
    stage_code,
    routing_step_id=None,
    *,
    routing_piece_id=None,
    routing_group_id=None,
):
    """
    يتحقق من عدم وجود مهمة موكلة توقف الموديل عند المرحلة/الخطوة المطلوبة.
    عند وجود إيقاف نشط يرفع ModelStageBlockedError برسالة عربية واضحة وقائمة المهام المُوقِفة.
    """
    blocking = get_active_blocking_tasks(
        model_item,
        stage_code=stage_code,
        routing_step_id=routing_step_id,
        routing_piece_id=routing_piece_id,
        routing_group_id=routing_group_id,
    )
    if not blocking:
        return

    serialized = [serialize_blocking_task(t) for t in blocking]
    first = serialized[0]
    gate_label = first['display_gate_label'] or stage_gate_label(stage_code)
    assignee_name = first['assignee_name'] or 'الموظف'
    creator_name = first['created_by_name'] or 'الإدارة'

    msg = (
        f"الموديل متوقف مؤقتاً عند مرحلة [{gate_label}] بسبب مهمة معلقة: "
        f"[{first['title']}] — موكلة لـ [{assignee_name}] بطلب من [{creator_name}]"
    )
    if first['status'] == TASK_STATUS_PENDING_APPROVAL:
        msg += ' (بانتظار موافقة المدير لفك الإيقاف)'
    if len(serialized) > 1:
        msg += f' (+{len(serialized) - 1} مهام أخرى معلقة)'

    raise ModelStageBlockedError(msg, blocking_tasks=serialized)


def _resolve_profile_for_notification(profile_obj, user_key: str = ''):
    if isinstance(profile_obj, UserProfile) and profile_obj.pk:
        return profile_obj
    clean_key = str(user_key or '').strip()
    if not clean_key:
        return None
    if clean_key == 'user-sudo' or clean_key.lower() == 'sudo':
        return UserProfile.objects.filter(Q(is_sudo=True) | Q(username__iexact='sudo')).first()
    found = UserProfile.objects.filter(client_id=clean_key).first()
    if found:
        return found
    if clean_key.isdigit():
        return UserProfile.objects.filter(pk=int(clean_key)).first()
    return UserProfile.objects.filter(username__iexact=clean_key).first()


def create_task_notification(
    target_profile,
    target_key: str = '',
    *,
    notification_key: str,
    title: str,
    message: str,
    urgency: str = 'today',
    model_item=None,
    target_name: str = '',
    expected_date=None,
):
    """ينشئ/يحدّث تنبيهاً داخلياً (AppNotification) مرتبطاً بقائمة المهام بأمان لكل المستخدمين و Sudo."""
    recipient = _resolve_profile_for_notification(target_profile, target_key)
    if recipient is None:
        return None
    if urgency not in ('critical', 'overdue', 'today', 'tomorrow'):
        urgency = 'today'
    try:
        from .models_push import DismissedNotificationKey
        clean_key = str(notification_key)[:255]
        notif, _ = AppNotification.objects.update_or_create(
            user=recipient,
            notification_key=clean_key,
            defaults={
                'title': str(title or '')[:255],
                'message': str(message or ''),
                'urgency': urgency,
                'stage': 'tasks',
                'model': model_item if isinstance(model_item, ModelItem) else None,
                'target_name': str(target_name or '')[:200],
                'expected_date': expected_date,
                'is_read': False,
                'is_dismissed': False,
                'snoozed_until': None,
            },
        )
        owner_k = task_user_key(recipient)
        if owner_k and clean_key:
            DismissedNotificationKey.objects.filter(
                owner_key=owner_k,
                notification_key=clean_key,
            ).delete()
        return notif
    except Exception:
        logger.warning('Failed to create task notification (key=%s)', notification_key, exc_info=True)
        return None


def process_personal_task_reminders(owner_key=None) -> dict:
    """
    محرك تذكيرات المهام الشخصية الآمن والمتكرر (Idempotent & Race-Safe):
    - يبحث عن المهام غير المكتملة التي حان موعدها (due_at <= now) ولم يُرسل تذكيرها بعد (reminded_at is None).
    - يحجز كل مهمة ذرياً عبر UPDATE ... WHERE reminded_at IS NULL لمنع أي إرسال مكرر تحت التزامن.
    - ينشئ تنبيه AppNotification للمستخدمين العاديين (عند وجود UserProfile مطابق) ويرسل إشعار
      Web Push حقيقي عبر send_push_to_owner لكل من المستخدمين العاديين و Sudo.
    """
    now = timezone.now()
    qs = PersonalTask.objects.filter(
        is_completed=False,
        due_at__isnull=False,
        due_at__lte=now,
        reminded_at__isnull=True,
    ).order_by('due_at', 'id')

    if owner_key is not None:
        clean_owner = str(owner_key).strip()
        if not clean_owner:
            return {'reminders_sent': 0, 'reminders': []}
        qs = qs.filter(owner_key=clean_owner)

    candidates = list(qs)
    fired = []

    for task in candidates:
        # حجز ذري يمنع إرسال أي تذكير مرتين حتى لو تزامن أكثر من تبويب أو طلب Cron.
        updated = PersonalTask.objects.filter(
            pk=task.pk,
            reminded_at__isnull=True,
            is_completed=False,
        ).update(reminded_at=now)
        if updated != 1:
            continue

        body_text = (task.notes or 'حان موعد مهمتك الشخصية').strip()
        due_local_date = (
            timezone.localtime(task.due_at).date()
            if task.due_at is not None
            else timezone.localdate(now)
        )
        notif_key = f'personal-task-{task.pk}'

        create_task_notification(
            None,
            task.owner_key,
            notification_key=notif_key,
            title=f'تذكير مهمة شخصية: {task.title}',
            message=body_text[:500],
            urgency='today',
            target_name='المهام الشخصية',
            expected_date=due_local_date,
        )

        try:
            from .services_push import send_push_to_owner
            send_push_to_owner(
                task.owner_key,
                title=f'تذكير: {task.title}',
                body=body_text[:160],
                url='/?tab=tasks&sub=personal',
                tag=f'personal-task-{task.id}',
                category='task',
                require_interaction=True,
            )
        except Exception:
            logger.warning(
                'Failed to dispatch personal task reminder push (task=%s)',
                task.pk,
                exc_info=True,
            )

        fired.append({
            'id': task.pk,
            'title': task.title,
            'notes': task.notes or '',
            'due_at': task.due_at.isoformat() if task.due_at else None,
            'reminded_at': now.isoformat(),
        })

    return {
        'reminders_sent': len(fired),
        'reminders': fired,
    }


def process_task_escalations() -> dict:
    """
    تصعيد تلقائي متكرر وآمن (Idempotent, No Spam) للمهام المتأخرة:
    - المهام العاجلة (urgent): إذا بقيت open أو in_progress في اليوم التالي لتاريخ الإنشاء
      و escalated_at is None -> ضبط escalated_at وإرسال تنبيه تصعيد للموكِّل.
    - المهام بتاريخ محدد (deadline): إذا بقيت open أو in_progress وتجاوز اليوم due_date
      و escalated_at is None -> ضبط escalated_at وإرسال تنبيه تصعيد للموكِّل.
    """
    now = timezone.now()
    today = timezone.localdate(now)

    candidates = list(
        DelegatedTask.objects.filter(
            status__in=(TASK_STATUS_OPEN, TASK_STATUS_IN_PROGRESS),
            escalated_at__isnull=True,
            urgency_mode__in=(TASK_URGENCY_URGENT, TASK_URGENCY_DEADLINE),
        )
        .select_related('created_by', 'linked_model')
        .order_by('id')
    )

    escalated_ids = []
    for task in candidates:
        should_escalate = False
        notif_title = ''
        notif_message = ''
        notif_date = today

        if task.urgency_mode == TASK_URGENCY_URGENT:
            created_local_date = timezone.localtime(task.created_at).date()
            if today > created_local_date:
                should_escalate = True
                assignee_label = task.assignee_name or 'الموظف'
                notif_title = f'🚨 تصعيد مهمة عاجلة: {task.title}'
                notif_message = (
                    f'تنبيه تصعيد: المهمة العاجلة [{task.title}] لم تُنفّذ في نفس اليوم بواسطة [{assignee_label}]'
                )
        elif task.urgency_mode == TASK_URGENCY_DEADLINE:
            if task.due_date is not None and today > task.due_date:
                should_escalate = True
                assignee_label = task.assignee_name or 'الموظف'
                notif_date = task.due_date
                notif_title = f'🚨 تصعيد انتهاء موعد مهمة: {task.title}'
                notif_message = (
                    f'تنبيه تصعيد: انتهى موعد المهمة [{task.title}] ولم يقم [{assignee_label}] بإتمامها'
                )

        if not should_escalate:
            continue

        # حجز ذري يمنع تكرار التنبيه عند تزامن الطلبات.
        updated = DelegatedTask.objects.filter(
            pk=task.pk,
            escalated_at__isnull=True,
        ).update(escalated_at=now)
        if updated != 1:
            continue

        escalated_ids.append(task.pk)
        esc_tag = f'task-escalation-{task.pk}-{today.isoformat()}'
        create_task_notification(
            task.created_by,
            task.created_by_key,
            notification_key=esc_tag,
            title=notif_title,
            message=notif_message,
            urgency='overdue',
            model_item=task.linked_model,
            target_name=task.assignee_name or '',
            expected_date=notif_date,
        )
        try:
            from .services_push import send_push_to_owner
            target_owner = task.created_by_key or (task_user_key(task.created_by) if task.created_by_id else '')
            if target_owner:
                send_push_to_owner(
                    target_owner,
                    title=notif_title,
                    body=notif_message,
                    url='/?tab=tasks',
                    tag=esc_tag,
                    category='task',
                    notification_channel='notif_delegated_tasks',
                    require_interaction=True,
                )
        except Exception:
            logger.warning('Failed to dispatch task escalation push (task=%s)', task.pk, exc_info=True)

    return {
        'escalated_count': len(escalated_ids),
        'escalated_ids': escalated_ids,
    }


def get_user_task_notifications(profile) -> list:
    """يرجع إشعارات المهام المحفوظة للمستخدم (AppNotification stage='tasks') لدمجها في جرس التنبيهات."""
    if profile is None:
        return []
    from .models_push import DismissedNotificationKey
    from .permissions import can_access_any_tasks, can_receive_notification
    if not can_access_any_tasks(profile):
        return []
    allow_delegated_notifs = can_receive_notification(profile, 'notif_delegated_tasks')
    now = timezone.now()
    owner_k = task_user_key(profile)
    dismissed_keys = set(
        DismissedNotificationKey.objects.filter(owner_key=owner_k).values_list('notification_key', flat=True)
    ) if owner_k else set()
    rows = (
        AppNotification.objects.filter(user=profile, stage='tasks', is_dismissed=False)
        .select_related('model')
        .order_by('-created_at', '-id')[:40]
    )
    out = []
    for row in rows:
        if row.is_read or row.is_dismissed:
            continue
        if row.snoozed_until and row.snoozed_until > now:
            continue
        notif_key = row.notification_key or f'task-notif-{row.pk}'
        if notif_key in dismissed_keys or str(row.pk) in dismissed_keys:
            continue
        is_personal_reminder = notif_key.startswith('personal-task-')
        if not is_personal_reminder and not allow_delegated_notifs:
            continue
        model_code = row.model.model_code if row.model else 'مهمة'
        model_ext_id = (row.model.client_id or str(row.model_id)) if row.model else ''
        out.append({
            'id': notif_key,
            'db_id': row.pk,
            'title': row.title,
            'message': row.message,
            'urgency': row.urgency or 'today',
            'stage': 'tasks',
            'kind': 'task',
            'permission_key': 'tasks',
            'notification_channel': '' if is_personal_reminder else 'notif_delegated_tasks',
            'model_code': model_code,
            'model_id': model_ext_id,
            'source_name': row.target_name or 'قائمة المهام',
            'target_name': row.target_name or 'قائمة المهام',
            'expected_date': row.expected_date.isoformat() if row.expected_date else (
                timezone.localtime(row.created_at).date().isoformat() if row.created_at else ''
            ),
            'days_diff': 0,
            'is_read': bool(row.is_read),
            'created_at': row.created_at.isoformat() if row.created_at else '',
        })
    return out
