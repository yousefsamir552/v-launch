from django.db.models.signals import post_delete, post_save, pre_save
from django.dispatch import receiver
from .cache_version import bump_cache_version
from .models import ModelItem, ModelTimeline

_IGNORED_CACHE_MODELS = frozenset({
    'WebPushSubscription',
    'ChatTypingStatus',
})


@receiver(post_save)
def invalidate_cache_on_api_save(sender, instance, **kwargs):
    meta = getattr(sender, '_meta', None)
    if meta is None or meta.app_label != 'api':
        return
    if sender.__name__ in _IGNORED_CACHE_MODELS:
        return
    # Avoid busting /api/state/ on lightweight last_seen-only updates.
    update_fields = kwargs.get('update_fields')
    if sender.__name__ == 'UserProfile' and update_fields:
        fields_set = set(update_fields)
        if fields_set.issubset({'last_seen', 'last_active'}):
            return
    if sender.__name__ == 'GlobalSettings':
        bump_cache_version('branding', 'state', 'notifications', 'tasks', 'chat')
        return
    bump_cache_version('state', 'notifications', 'tasks', 'chat')


@receiver(post_delete)
def invalidate_cache_on_api_delete(sender, instance, **kwargs):
    meta = getattr(sender, '_meta', None)
    if meta is None or meta.app_label != 'api':
        return
    if sender.__name__ in _IGNORED_CACHE_MODELS:
        return
    if sender.__name__ == 'GlobalSettings':
        bump_cache_version('branding', 'state', 'notifications', 'tasks', 'chat')
        return
    bump_cache_version('state', 'notifications', 'tasks', 'chat')


@receiver(pre_save, sender=ModelItem)
def track_model_status_change(sender, instance, **kwargs):
    if getattr(instance, '_skip_timeline_signal', False):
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
    if getattr(instance, '_skip_timeline_signal', False):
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
