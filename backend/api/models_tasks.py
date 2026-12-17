from django.core.exceptions import ValidationError
from django.db import models

from .models_auth import UserProfile
from .models_production import ModelItem, ModelRoutingStep


TASK_URGENCY_URGENT = 'urgent'
TASK_URGENCY_DEADLINE = 'deadline'
TASK_URGENCY_NOT_URGENT = 'not_urgent'

TASK_URGENCY_CHOICES = [
    (TASK_URGENCY_URGENT, 'عاجل — نفس اليوم / ASAP'),
    (TASK_URGENCY_DEADLINE, 'بتاريخ محدد'),
    (TASK_URGENCY_NOT_URGENT, 'غير عاجل — بدون موعد'),
]
TASK_URGENCY_KEYS = [key for key, _ in TASK_URGENCY_CHOICES]
TASK_URGENCY_LABELS = dict(TASK_URGENCY_CHOICES)

TASK_STATUS_OPEN = 'open'
TASK_STATUS_IN_PROGRESS = 'in_progress'
TASK_STATUS_PENDING_APPROVAL = 'pending_approval'
TASK_STATUS_COMPLETED = 'completed'
TASK_STATUS_CANCELLED = 'cancelled'

TASK_STATUS_CHOICES = [
    (TASK_STATUS_OPEN, 'مفتوحة'),
    (TASK_STATUS_IN_PROGRESS, 'قيد التنفيذ'),
    (TASK_STATUS_PENDING_APPROVAL, 'بانتظار موافقة المدير'),
    (TASK_STATUS_COMPLETED, 'مكتملة'),
    (TASK_STATUS_CANCELLED, 'ملغاة'),
]
TASK_STATUS_KEYS = [key for key, _ in TASK_STATUS_CHOICES]
TASK_STATUS_LABELS = dict(TASK_STATUS_CHOICES)

TASK_BLOCKING_STATUSES = (
    TASK_STATUS_OPEN,
    TASK_STATUS_IN_PROGRESS,
    TASK_STATUS_PENDING_APPROVAL,
)

TASK_CLOSED_MODE_ASSIGNEE = 'assignee'
TASK_CLOSED_MODE_DELEGATOR = 'delegator'
TASK_CLOSED_MODE_ADMIN = 'admin'

TASK_MAX_VOICE_DURATION_SECONDS = 120


def task_user_key(profile) -> str:
    """Returns canonical user key matching frontend User.id (`client_id` or `str(pk)` or `username`)."""
    if profile is None:
        return ''
    if getattr(profile, 'is_sudo', False) or str(getattr(profile, 'username', '') or '').lower() == 'sudo':
        client_id = getattr(profile, 'client_id', None)
        return str(client_id).strip() if client_id else 'user-sudo'
    client_id = getattr(profile, 'client_id', None)
    if client_id:
        return str(client_id).strip()
    pk = getattr(profile, 'pk', None)
    if pk is not None:
        return str(pk)
    username = getattr(profile, 'username', None)
    return str(username or '').strip()


class PersonalTask(models.Model):
    """مهمة شخصية خاصة بالكامل بالمستخدم المسجّل (سواء مستخدم عادي أو Sudo)."""

    owner_key = models.CharField(
        max_length=120,
        db_index=True,
        verbose_name='معرف المالك',
    )
    title = models.CharField(max_length=255, verbose_name='عنوان المهمة')
    notes = models.TextField(blank=True, default='', verbose_name='ملاحظات')
    due_at = models.DateTimeField(null=True, blank=True, db_index=True, verbose_name='تاريخ/وقت التذكير')
    reminded_at = models.DateTimeField(null=True, blank=True, db_index=True, verbose_name='وقت إرسال التذكير')
    is_completed = models.BooleanField(default=False, db_index=True, verbose_name='مكتملة')
    completed_at = models.DateTimeField(null=True, blank=True, verbose_name='وقت الإتمام')
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['is_completed', 'due_at', '-created_at', '-id']
        verbose_name = 'مهمة شخصية'
        verbose_name_plural = 'المهام الشخصية'

    def __str__(self):
        return f'{self.title} ({self.owner_key})'


class DelegatedTask(models.Model):
    """مهمة موكلة من مدير/مشرف إلى موظف مع مرفقات R2 وتأكيد استلام وموافقة مدير وبوابة توقيف الموديل."""

    title = models.CharField(max_length=255, verbose_name='عنوان المهمة')
    description = models.TextField(blank=True, default='', verbose_name='التفاصيل')

    created_by = models.ForeignKey(
        UserProfile,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='created_delegated_tasks',
        verbose_name='الموكِّل (المنشئ)',
    )
    created_by_key = models.CharField(max_length=120, db_index=True, blank=True, default='', verbose_name='معرف الموكِّل')
    created_by_name = models.CharField(max_length=150, blank=True, default='', verbose_name='اسم الموكِّل')

    assignee = models.ForeignKey(
        UserProfile,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='assigned_delegated_tasks',
        verbose_name='الموظف الموكل إليه',
    )
    assignee_key = models.CharField(max_length=120, db_index=True, blank=True, default='', verbose_name='معرف الموظف')
    assignee_name = models.CharField(max_length=150, blank=True, default='', verbose_name='اسم الموظف')
    assignees_meta = models.JSONField(default=list, blank=True, verbose_name='بيانات الموظفين الموكل إليهم')

    urgency_mode = models.CharField(
        max_length=20,
        choices=TASK_URGENCY_CHOICES,
        default=TASK_URGENCY_NOT_URGENT,
        db_index=True,
        verbose_name='الأولوية / الموعد',
    )
    due_date = models.DateField(null=True, blank=True, db_index=True, verbose_name='تاريخ الاستحقاق')

    requires_ack = models.BooleanField(default=False, verbose_name='تتطلب تأكيد الاستلام')
    acknowledged_at = models.DateTimeField(null=True, blank=True, verbose_name='وقت تأكيد الاستلام')

    status = models.CharField(
        max_length=24,
        choices=TASK_STATUS_CHOICES,
        default=TASK_STATUS_OPEN,
        db_index=True,
        verbose_name='الحالة',
    )
    completion_note = models.TextField(blank=True, default='', verbose_name='ملاحظة التنفيذ')
    completed_at = models.DateTimeField(null=True, blank=True, verbose_name='وقت الإتمام')

    requires_manager_approval = models.BooleanField(
        default=False,
        verbose_name='تتطلب موافقة المدير للإغلاق وفك الإيقاف',
    )
    approved_by_name = models.CharField(max_length=150, blank=True, default='', verbose_name='اعتمدت بواسطة')
    approved_at = models.DateTimeField(null=True, blank=True, verbose_name='وقت الاعتماد')
    rejection_note = models.TextField(blank=True, default='', verbose_name='ملاحظة الإرجاع للتعديل')

    # Closure Attribution (من أغلق المهمة وبأي صفة: assignee | delegator | admin)
    closed_by_key = models.CharField(max_length=100, blank=True, default='', verbose_name='معرف من أغلق المهمة')
    closed_by_name = models.CharField(max_length=150, blank=True, default='', verbose_name='اسم من أغلق المهمة')
    closed_mode = models.CharField(max_length=30, blank=True, default='', verbose_name='طريقة الإغلاق')

    # Model Stage Gate Blocker (توقيف الموديل عند مرحلة أو خطوة خط سير)
    linked_model = models.ForeignKey(
        ModelItem,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='delegated_tasks',
        verbose_name='الموديل المرتبط',
    )
    blocks_model_progression = models.BooleanField(
        default=False,
        db_index=True,
        verbose_name='إيقاف تقدم الموديل لحين التنفيذ',
    )
    blocked_stage_code = models.CharField(
        max_length=40,
        blank=True,
        default='',
        db_index=True,
        verbose_name='كود المرحلة الموقوفة',
    )
    blocked_routing_step = models.ForeignKey(
        ModelRoutingStep,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='blocking_delegated_tasks',
        verbose_name='خطوة خط السير الموقوفة',
    )
    gate_overridden_at = models.DateTimeField(null=True, blank=True, verbose_name='وقت فك الإيقاف الاضطراري')
    gate_overridden_by = models.ForeignKey(
        UserProfile,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='overridden_task_gates',
        verbose_name='فك الإيقاف بواسطة',
    )
    gate_overridden_by_name = models.CharField(max_length=150, blank=True, default='', verbose_name='اسم فاكّ الإيقاف')
    gate_override_reason = models.TextField(blank=True, default='', verbose_name='سبب فك الإيقاف الاضطراري')

    # Attachments (Cloudflare R2 + safe local fallback)
    image_url = models.TextField(blank=True, default='', verbose_name='رابط الصورة المرفقة')
    image_key = models.CharField(max_length=255, blank=True, default='', verbose_name='مفتاح الصورة في R2')
    audio_url = models.TextField(blank=True, default='', verbose_name='رابط التسجيل الصوتي')
    audio_key = models.CharField(max_length=255, blank=True, default='', verbose_name='مفتاح الصوت في R2')
    audio_duration_sec = models.PositiveIntegerField(null=True, blank=True, verbose_name='مدة التسجيل الصوتي بالثواني')

    # Automated Escalation
    escalated_at = models.DateTimeField(null=True, blank=True, db_index=True, verbose_name='وقت التصعيد التلقائي')

    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['-created_at', '-id']
        verbose_name = 'مهمة موكلة'
        verbose_name_plural = 'المهام الموكلة'

    @property
    def is_gate_active(self) -> bool:
        has_linked = bool(self.linked_model_id)
        if not has_linked and self.pk:
            prefetched = getattr(self, '_prefetched_objects_cache', None) or {}
            if 'model_links' in prefetched:
                has_linked = len(prefetched['model_links']) > 0
            else:
                has_linked = self.model_links.exists()
        return bool(
            has_linked
            and self.blocks_model_progression
            and self.gate_overridden_at is None
            and self.status in TASK_BLOCKING_STATUSES
        )

    def save(self, *args, **kwargs):
        if (
            self.audio_duration_sec is not None
            and int(self.audio_duration_sec) > TASK_MAX_VOICE_DURATION_SECONDS
        ):
            raise ValidationError(
                f'الحد الأقصى للتسجيل الصوتي هو {TASK_MAX_VOICE_DURATION_SECONDS} ثانية (دقيقتين) فقط.'
            )
        super().save(*args, **kwargs)

    def __str__(self):
        return f'#{self.pk} {self.title} [{self.status}]'


class DelegatedTaskAssignee(models.Model):
    """جدول ربط متعدد الموظفين للمهمة الموكلة المشتركة."""

    task = models.ForeignKey(
        DelegatedTask,
        on_delete=models.CASCADE,
        related_name='task_assignees',
        verbose_name='المهمة الموكلة',
    )
    user = models.ForeignKey(
        UserProfile,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='delegated_task_assignments',
        verbose_name='الموظف',
    )
    user_key = models.CharField(max_length=100, db_index=True, verbose_name='معرف الموظف')
    user_name = models.CharField(max_length=150, blank=True, default='', verbose_name='اسم الموظف')
    acknowledged_at = models.DateTimeField(null=True, blank=True, verbose_name='وقت تأكيد الاستلام')

    class Meta:
        unique_together = ('task', 'user_key')
        ordering = ['id']
        verbose_name = 'موظف موكل إليه مهمة'
        verbose_name_plural = 'الموظفون الموكل إليهم المهام'

    def __str__(self):
        return f'Task#{self.task_id} -> {self.user_name or self.user_key}'


class DelegatedTaskModelLink(models.Model):
    """جدول ربط متعدد الموديلات للمهمة الموكلة الواحدة."""

    task = models.ForeignKey(
        DelegatedTask,
        on_delete=models.CASCADE,
        related_name='model_links',
        verbose_name='المهمة الموكلة',
    )
    model_item = models.ForeignKey(
        ModelItem,
        on_delete=models.CASCADE,
        related_name='delegated_task_links',
        verbose_name='الموديل المرتبط',
    )
    sort_order = models.PositiveIntegerField(default=0, verbose_name='الترتيب')

    class Meta:
        unique_together = ('task', 'model_item')
        ordering = ['sort_order', 'id']
        verbose_name = 'ربط موديل بمهمة موكلة'
        verbose_name_plural = 'روابط الموديلات بالمهام الموكلة'

    def __str__(self):
        return f'Task#{self.task_id} <-> Model#{self.model_item_id}'
