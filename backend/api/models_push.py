from django.db import models

from .models_auth import UserProfile
from .models_tasks import task_user_key


SOUND_CRYSTAL_CHIME = 'crystal_chime'
SOUND_DOUBLE_PING = 'double_ping'
SOUND_SHARP_BELL = 'sharp_bell'
SOUND_URGENT_ALERT = 'urgent_alert'
SOUND_CLASSIC_RING = 'classic_ring'
SOUND_SILENT = 'silent'
SOUND_CUSTOM_SHORT = 'custom_short'
SOUND_CUSTOM_RING = 'custom_ring'

NOTIFICATION_SOUND_CHOICES = [
    (SOUND_CRYSTAL_CHIME, 'نغمة كريستال واضحة'),
    (SOUND_DOUBLE_PING, 'رنة مزدوجة سريعة'),
    (SOUND_SHARP_BELL, 'جرس تنبيه حاد'),
    (SOUND_URGENT_ALERT, 'تنبيه عاجل قوي'),
    (SOUND_CLASSIC_RING, 'رنة استدعاء طويلة'),
    (SOUND_SILENT, 'صامت (بدون صوت)'),
    (SOUND_CUSTOM_SHORT, 'نغمة إشعار مخصصة'),
    (SOUND_CUSTOM_RING, 'رنة استدعاء مخصصة'),
]
NOTIFICATION_SOUND_KEYS = [key for key, _ in NOTIFICATION_SOUND_CHOICES]
NOTIFICATION_SOUND_LABELS = dict(NOTIFICATION_SOUND_CHOICES)


def push_owner_key(profile_or_key) -> str:
    """
    يرجع المفتاح الموحّد لمالك اشتراك الإشعارات وتفضيلات الصوت مطابقاً لـ task_user_key()
    بحيث يعمل حساب Sudo وجميع المستخدمين العاديين بنفس الآلية دون أي استثناء.
    """
    if profile_or_key is None:
        return ''
    if isinstance(profile_or_key, str):
        clean = profile_or_key.strip()
        if not clean:
            return ''
        if clean.lower() == 'sudo':
            return 'user-sudo'
        return clean
    return task_user_key(profile_or_key)


class WebPushConfig(models.Model):
    """إعدادات مفاتيح VAPID الفردية (Singleton) المولّدة تلقائياً عند غياب متغيرات البيئة."""

    public_key = models.TextField(blank=True, default='', verbose_name='المفتاح العام VAPID')
    private_key = models.TextField(blank=True, default='', verbose_name='المفتاح الخاص VAPID')
    claims_email = models.CharField(
        max_length=255,
        default='mailto:admin@joneer.app',
        verbose_name='بريد مطالبات VAPID',
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name = 'إعدادات Web Push (VAPID)'
        verbose_name_plural = 'إعدادات Web Push (VAPID)'

    def __str__(self):
        return f'WebPushConfig #{self.pk} ({self.claims_email})'


class WebPushSubscription(models.Model):
    """اشتراك جهاز/متصفح لاستقبال إشعارات الدفع (Web Push) لكل مستخدم أو Sudo."""

    owner_key = models.CharField(
        max_length=120,
        db_index=True,
        verbose_name='معرف المالك',
    )
    user = models.ForeignKey(
        UserProfile,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='push_subscriptions',
        verbose_name='المستخدم',
    )
    endpoint = models.TextField(unique=True, verbose_name='رابط نقطة الإشعار')
    p256dh = models.CharField(max_length=255, verbose_name='مفتاح p256dh')
    auth = models.CharField(max_length=255, verbose_name='مفتاح auth')
    user_agent = models.CharField(
        max_length=255,
        blank=True,
        default='',
        verbose_name='المتصفح / الجهاز',
    )
    is_active = models.BooleanField(default=True, db_index=True, verbose_name='نشط')
    last_used_at = models.DateTimeField(null=True, blank=True, verbose_name='آخر استخدام')
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['-updated_at', '-id']
        verbose_name = 'اشتراك إشعارات الجهاز'
        verbose_name_plural = 'اشتراكات إشعارات الأجهزة'

    def __str__(self):
        return f'{self.owner_key} ({self.endpoint[:40]}...)'


class UserNotificationPreference(models.Model):
    """تفضيلات الأصوات وبانر الإشعارات وإشعارات الدفع لكل مستخدم أو Sudo."""

    owner_key = models.CharField(
        max_length=120,
        unique=True,
        verbose_name='معرف المالك',
    )
    chat_sound = models.CharField(
        max_length=40,
        choices=NOTIFICATION_SOUND_CHOICES,
        default=SOUND_DOUBLE_PING,
        verbose_name='نغمة الشات',
    )
    task_sound = models.CharField(
        max_length=40,
        choices=NOTIFICATION_SOUND_CHOICES,
        default=SOUND_CRYSTAL_CHIME,
        verbose_name='نغمة المهام والتنبيهات',
    )
    buzz_sound = models.CharField(
        max_length=40,
        choices=NOTIFICATION_SOUND_CHOICES,
        default=SOUND_CLASSIC_RING,
        verbose_name='نغمة رنة الاستدعاء (Buzz)',
    )
    volume = models.PositiveSmallIntegerField(default=85, verbose_name='مستوى الصوت (0-100)')
    show_in_app_toasts = models.BooleanField(
        default=True,
        verbose_name='إظهار بانر الإشعارات داخل الموقع',
    )
    push_enabled = models.BooleanField(
        default=True,
        verbose_name='تفعيل إشعارات الدفع',
    )
    include_automated_in_task_badge = models.BooleanField(
        default=False,
        verbose_name='تضمين المهام التلقائية في عدّاد الشريط الجانبي',
    )
    custom_short_sound_key = models.CharField(
        max_length=255,
        blank=True,
        default='',
        verbose_name='مفتاح ملف النغمة المخصصة (للشات والمهام)',
    )
    custom_short_sound_name = models.CharField(
        max_length=120,
        blank=True,
        default='',
        verbose_name='اسم ملف النغمة المخصصة',
    )
    custom_ring_sound_key = models.CharField(
        max_length=255,
        blank=True,
        default='',
        verbose_name='مفتاح ملف رنة الاستدعاء المخصصة (Buzz)',
    )
    custom_ring_sound_name = models.CharField(
        max_length=120,
        blank=True,
        default='',
        verbose_name='اسم ملف رنة الاستدعاء المخصصة',
    )
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name = 'تفضيلات الإشعارات والأصوات'
        verbose_name_plural = 'تفضيلات الإشعارات والأصوات'

    def __str__(self):
        return f'NotificationPref ({self.owner_key})'


class DismissedNotificationKey(models.Model):
    """مفاتيح التنبيهات التي أخفاها/مسحها المستخدم (أو Sudo) نهائياً حتى لا تعود بعد التحديث أو عبر الأجهزة."""

    owner_key = models.CharField(
        max_length=120,
        db_index=True,
        verbose_name='معرف المالك',
    )
    notification_key = models.CharField(
        max_length=255,
        db_index=True,
        verbose_name='مفتاح التنبيه',
    )
    dismissed_at = models.DateTimeField(auto_now_add=True, verbose_name='وقت المسح')

    class Meta:
        ordering = ['-dismissed_at', '-id']
        constraints = [
            models.UniqueConstraint(
                fields=['owner_key', 'notification_key'],
                name='uniq_dismissed_notif_owner_key',
            ),
        ]
        verbose_name = 'مفتاح تنبيه مخفي'
        verbose_name_plural = 'مفاتيح التنبيهات المخفية'

    def __str__(self):
        return f'{self.owner_key}: {self.notification_key}'
