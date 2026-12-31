from django.db.models.signals import post_delete, post_save, pre_save
from django.dispatch import receiver
from .cache_version import bump_cache_version
from .models import ModelItem, ModelTimeline
from .models_tasks import DelegatedTask

# Models that never affect cached /api/state/, /api/notifications/, /api/tasks/summary/, or /api/chat/.
_IGNORED_CACHE_MODELS = frozenset({
    'WebPushConfig',
    'WebPushSubscription',
    'ChatTypingStatus',
    'UserPresence',
    'UserNotificationPreference',
    'FabricCycleCountItem',
    'AccessoryCycleCountItem',
    'InvoiceItem',
    'SalesReturnItem',
    'DozenProductionLog',
    'AuditLog',
    'ReportVelocityMonitor',
})

# Chat-only models (any Chat* model also matches via prefix check).
_CHAT_ONLY_MODELS = frozenset({
    'ChatConversation',
    'ChatMembership',
    'ChatMessage',
    'ChatMessageReaction',
    'ChatMessageAck',
    'ChatSavedMessage',
    'ChatRing',
})

# Notification state models (never bust global /api/state/ or /api/chat/).
_NOTIFICATION_ONLY_MODELS = frozenset({
    'AppNotification',
    'DismissedNotificationKey',
    'FinishingDailyProductionEntry',
    'AssemblyDailyProductionEntry',
    'MaterialAnomalyEvent',
})

# Non-state operational models (PersonalTask, HR, Accounting, Finished Goods, Cycle Count Session).
_TASKS_AND_NOTIFICATIONS_MODELS = frozenset({
    'PersonalTask',
    'HRJobTitle',
    'HREmployee',
    'HRAttendanceSettings',
    'HRAttendanceRecord',
    'HRUnmatchedAttendancePunch',
    'HRPenalty',
    'HRLoan',
    'HRBonusPlan',
    'HRDirectBonus',
    'HRPayrollSnapshot',
    'Customer',
    'CustomerPayment',
    'PaymentCollectionBatch',
    'Invoice',
    'SalesReturnInvoice',
    'CustomerAdjustment',
    'FinishedGoodsStock',
    'FabricCycleCountSession',
    'AccessoryCycleCountSession',
})


def _bump_scoped_cache_for_model(sender, instance, *, is_delete: bool = False):
    model_name = sender.__name__
    if model_name in _IGNORED_CACHE_MODELS:
        return
    if model_name == 'GlobalSettings':
        bump_cache_version('branding', 'state', 'notifications', 'tasks', 'chat')
        return
    if model_name == 'CustomUiIcon':
        bump_cache_version('custom_icons')
        return
    if model_name in _CHAT_ONLY_MODELS or model_name.startswith('Chat'):
        bump_cache_version('chat')
        return
    if model_name == 'InternalMessage':
        bump_cache_version('state')
        return
    if model_name in _NOTIFICATION_ONLY_MODELS:
        bump_cache_version('notifications')
        return
    if model_name == 'DelegatedTask':
        if getattr(instance, '_skip_state_cache_bump', False):
            bump_cache_version('tasks', 'notifications')
            return
        blocks_now = bool(getattr(instance, 'blocks_model_progression', False))
        blocks_prev = bool(getattr(instance, '_prev_blocks_model_progression', False))
        if blocks_now or blocks_prev:
            bump_cache_version('state', 'tasks', 'notifications')
        else:
            bump_cache_version('tasks', 'notifications')
        return
    if model_name == 'DelegatedTaskModelLink':
        task_obj = getattr(instance, 'task', None)
        blocks_linked = bool(
            task_obj is not None
            and (
                getattr(task_obj, 'blocks_model_progression', False)
                or getattr(task_obj, '_prev_blocks_model_progression', False)
            )
        )
        if blocks_linked:
            bump_cache_version('state', 'tasks', 'notifications')
        else:
            bump_cache_version('tasks', 'notifications')
        return
    if model_name == 'DelegatedTaskAssignee':
        bump_cache_version('tasks', 'notifications')
        return
    if model_name in _TASKS_AND_NOTIFICATIONS_MODELS:
        bump_cache_version('tasks', 'notifications')
        return
    bump_cache_version('state', 'notifications', 'tasks')


@receiver(pre_save, sender=DelegatedTask)
def track_delegated_task_stage_gate_change(sender, instance, **kwargs):
    instance._prev_blocks_model_progression = False
    if instance.pk:
        try:
            prev_flag = (
                DelegatedTask.objects.filter(pk=instance.pk)
                .values_list('blocks_model_progression', flat=True)
                .first()
            )
            instance._prev_blocks_model_progression = bool(prev_flag)
        except Exception:
            instance._prev_blocks_model_progression = False


def _is_ignored_system_setting(sender, instance) -> bool:
    if sender.__name__ != 'SystemSetting':
        return False
    return str(getattr(instance, 'key', '') or '').startswith('backup_ticket:')


@receiver(post_save)
def invalidate_cache_on_api_save(sender, instance, **kwargs):
    meta = getattr(sender, '_meta', None)
    if meta is None or meta.app_label != 'api':
        return
    if sender.__name__ in _IGNORED_CACHE_MODELS or _is_ignored_system_setting(sender, instance):
        return
    # Avoid busting /api/state/ on lightweight last_seen-only updates.
    update_fields = kwargs.get('update_fields')
    if sender.__name__ == 'UserProfile' and update_fields:
        fields_set = set(update_fields)
        if fields_set.issubset({'last_seen', 'last_active'}):
            return
    _bump_scoped_cache_for_model(sender, instance, is_delete=False)


@receiver(post_delete)
def invalidate_cache_on_api_delete(sender, instance, **kwargs):
    meta = getattr(sender, '_meta', None)
    if meta is None or meta.app_label != 'api':
        return
    if sender.__name__ in _IGNORED_CACHE_MODELS or _is_ignored_system_setting(sender, instance):
        return
    _bump_scoped_cache_for_model(sender, instance, is_delete=True)


@receiver(pre_save, sender=ModelItem)
def track_model_status_change(sender, instance, **kwargs):
    if kwargs.get('raw') or getattr(instance, '_skip_timeline_signal', False):
        return
    if instance.pk:
        try:
            previous = ModelItem.objects.get(pk=instance.pk)
            if previous.status != instance.status:
                instance._status_changed = (previous.status, instance.status)
        except ModelItem.DoesNotExist:
            pass


@receiver(post_save, sender=ModelItem)
def log_model_timeline(sender, instance, created, **kwargs):
    if kwargs.get('raw') or getattr(instance, '_skip_timeline_signal', False):
        return
    if created:
        ModelTimeline.objects.create(
            model=instance,
            stage=instance.status,
            title="إنشاء الموديل الجديد",
            notes=f"تم إنشاء الموديل بالعدد المستهدف للقص: {instance.target_cut_quantity} قطعة",
            user="مسؤول التصميم"
        )
    elif hasattr(instance, '_status_changed'):
        old_status, new_status = instance._status_changed
        ModelTimeline.objects.create(
            model=instance,
            stage=new_status,
            title=f"تحويل إلى {new_status}",
            notes=f"انتقال الموديل من مرحلة [{old_status}] إلى مرحلة [{new_status}]",
            user="النظام"
        )
