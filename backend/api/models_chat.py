import logging
import time
from datetime import timedelta

from django.core.exceptions import ValidationError
from django.db import models
from django.utils import timezone

from .models_auth import UserProfile
from .storage_r2 import delete_chat_media_object

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Chat System Constants
# ---------------------------------------------------------------------------
CHAT_CONVERSATION_TYPE_DIRECT = 'direct'
CHAT_CONVERSATION_TYPE_GROUP = 'group'
CHAT_CONVERSATION_TYPE_CHOICES = [
    (CHAT_CONVERSATION_TYPE_DIRECT, 'محادثة مباشرة'),
    (CHAT_CONVERSATION_TYPE_GROUP, 'جروب'),
]

CHAT_MESSAGE_TYPE_TEXT = 'text'
CHAT_MESSAGE_TYPE_IMAGE = 'image'
CHAT_MESSAGE_TYPE_VOICE = 'voice'
CHAT_MESSAGE_TYPE_MODEL_CARD = 'model_card'
CHAT_MESSAGE_TYPE_CHOICES = [
    (CHAT_MESSAGE_TYPE_TEXT, 'نص'),
    (CHAT_MESSAGE_TYPE_IMAGE, 'صورة'),
    (CHAT_MESSAGE_TYPE_VOICE, 'رسالة صوتية'),
    (CHAT_MESSAGE_TYPE_MODEL_CARD, 'كارت موديل'),
]

CHAT_ALLOWED_REACTION_EMOJIS = ('👍', '✅', '👀')

CHAT_TYPING_MODE_IDLE = ''
CHAT_TYPING_MODE_TYPING = 'typing'
CHAT_TYPING_MODE_RECORDING = 'recording'
CHAT_TYPING_MODE_CHOICES = [
    (CHAT_TYPING_MODE_IDLE, 'خامل'),
    (CHAT_TYPING_MODE_TYPING, 'يكتب الآن'),
    (CHAT_TYPING_MODE_RECORDING, 'يسجّل ريكورد'),
]

CHAT_MAX_VOICE_DURATION_SECONDS = 120
CHAT_SENDER_DELETE_WINDOW_HOURS = 2
CHAT_SOFT_DELETE_RETENTION_HOURS = 48
CHAT_RING_COOLDOWN_SECONDS = 30
CHAT_RING_EXPIRY_SECONDS = 35
CHAT_ONLINE_WINDOW_SECONDS = 60
CHAT_TYPING_WINDOW_SECONDS = 6
CHAT_DELETED_PLACEHOLDER = 'تم حذف هذه الرسالة'

# ---------------------------------------------------------------------------
# Chat System Bot (بوت التنبيهات التلقائي داخل جروبات الشات)
# ---------------------------------------------------------------------------
CHAT_SYSTEM_BOT_KEY = 'system-bot'
CHAT_SYSTEM_BOT_NAME = '🤖 بوت المصنع'

CHAT_BOT_TOPIC_SHORTAGES = 'shortages'
CHAT_BOT_TOPIC_LOW_STOCK = 'low_stock'
CHAT_BOT_TOPIC_STAGE_READY = 'stage_ready'

CHAT_BOT_ALERT_TOPICS = (
    CHAT_BOT_TOPIC_SHORTAGES,
    CHAT_BOT_TOPIC_LOW_STOCK,
    CHAT_BOT_TOPIC_STAGE_READY,
)

CHAT_BOT_ALERT_TOPIC_LABELS = {
    CHAT_BOT_TOPIC_SHORTAGES: 'العجوزات (الفرز والدست)',
    CHAT_BOT_TOPIC_LOW_STOCK: 'نواقص الخامات (قماش وإكسسوارات)',
    CHAT_BOT_TOPIC_STAGE_READY: 'جاهزية وانتقال المراحل',
}

_LAST_PURGE_MONO = 0.0


def chat_user_key(profile) -> str:
    """Returns canonical user key matching frontend User.id (`client_id` or `str(pk)`)."""
    if profile is None:
        return ''
    client_id = getattr(profile, 'client_id', None)
    if client_id:
        return str(client_id).strip()
    pk = getattr(profile, 'pk', None)
    if pk is not None:
        return str(pk)
    username = getattr(profile, 'username', None)
    return str(username or '').strip()


def make_direct_conversation_key(user_key_a: str, user_key_b: str) -> str:
    """Deterministic unique key for a direct conversation between two user keys."""
    pair = sorted([str(user_key_a).strip(), str(user_key_b).strip()])
    return f'direct:{pair[0]}::{pair[1]}'


class ChatConversation(models.Model):
    """محادثة مباشرة بين مستخدمين أو جروب تواصل داخلي داخل المصنع."""

    conversation_type = models.CharField(
        max_length=16,
        choices=CHAT_CONVERSATION_TYPE_CHOICES,
        default=CHAT_CONVERSATION_TYPE_DIRECT,
        db_index=True,
        verbose_name='نوع المحادثة',
    )
    title = models.CharField(
        max_length=150,
        blank=True,
        default='',
        verbose_name='اسم الجروب',
    )
    direct_key = models.CharField(
        max_length=180,
        blank=True,
        null=True,
        unique=True,
        verbose_name='المفتاح الفريد للمحادثة المباشرة',
    )
    created_by = models.ForeignKey(
        UserProfile,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='created_chat_conversations',
        verbose_name='منشئ المحادثة',
    )
    created_by_key = models.CharField(max_length=120, blank=True, default='')
    created_by_name = models.CharField(max_length=150, blank=True, default='')
    auto_alert_topics = models.JSONField(
        default=list,
        blank=True,
        verbose_name='مواضيع تنبيهات بوت المصنع التلقائية',
    )
    last_message_at = models.DateTimeField(null=True, blank=True, db_index=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True, db_index=True)

    class Meta:
        ordering = ['-last_message_at', '-updated_at', '-id']
        verbose_name = 'محادثة شات'
        verbose_name_plural = 'محادثات الشات'

    def __str__(self):
        if self.conversation_type == CHAT_CONVERSATION_TYPE_GROUP:
            return f'جروب: {self.title or self.pk}'
        return f'محادثة مباشرة #{self.pk}'


class ChatMembership(models.Model):
    """عضوية مستخدم داخل محادثة أو جروب مع تتبع آخر وقت قراءة لحساب غير المقروء."""

    conversation = models.ForeignKey(
        ChatConversation,
        on_delete=models.CASCADE,
        related_name='memberships',
        verbose_name='المحادثة',
    )
    user = models.ForeignKey(
        UserProfile,
        null=True,
        blank=True,
        on_delete=models.CASCADE,
        related_name='chat_memberships',
        verbose_name='المستخدم',
    )
    user_key = models.CharField(max_length=120, db_index=True, verbose_name='معرف المستخدم')
    user_name = models.CharField(max_length=150, blank=True, default='', verbose_name='اسم المستخدم')
    is_admin = models.BooleanField(default=False, verbose_name='مشرف الجروب')
    is_muted = models.BooleanField(default=False, verbose_name='كتم صوت المحادثة')
    joined_at = models.DateTimeField(auto_now_add=True)
    last_read_at = models.DateTimeField(null=True, blank=True, verbose_name='آخر وقت قراءة')

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=['conversation', 'user_key'],
                name='uniq_chat_membership_conv_user_key',
            ),
        ]
        ordering = ['joined_at', 'id']
        verbose_name = 'عضوية محادثة'
        verbose_name_plural = 'عضويات المحادثات'

    def __str__(self):
        return f'{self.user_name or self.user_key} @ #{self.conversation_id}'


class ChatMessage(models.Model):
    """رسالة داخل محادثة (نص، صورة، ريكورد صوتي) مع سياسة الحذف والـ Soft Delete لمدة 48 ساعة."""

    conversation = models.ForeignKey(
        ChatConversation,
        on_delete=models.CASCADE,
        related_name='messages',
        verbose_name='المحادثة',
    )
    sender = models.ForeignKey(
        UserProfile,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='sent_chat_messages',
        verbose_name='المرسل',
    )
    sender_key = models.CharField(max_length=120, db_index=True, verbose_name='معرف المرسل')
    sender_name = models.CharField(max_length=150, blank=True, default='', verbose_name='اسم المرسل')
    message_type = models.CharField(
        max_length=16,
        choices=CHAT_MESSAGE_TYPE_CHOICES,
        default=CHAT_MESSAGE_TYPE_TEXT,
        db_index=True,
        verbose_name='نوع الرسالة',
    )
    content = models.TextField(blank=True, default='', verbose_name='المحتوى النصي')
    media_url = models.TextField(blank=True, default='', verbose_name='رابط الوسائط')
    media_storage_key = models.CharField(
        max_length=255,
        blank=True,
        default='',
        verbose_name='مفتاح التخزين السحابي (R2)',
    )
    audio_duration_seconds = models.PositiveIntegerField(
        null=True,
        blank=True,
        verbose_name='مدة الريكورد بالثواني',
    )
    attached_model_id = models.CharField(
        max_length=120,
        blank=True,
        default='',
        db_index=True,
        verbose_name='معرف الموديل المرفق',
    )
    attached_model_snapshot = models.JSONField(
        null=True,
        blank=True,
        verbose_name='لقطة بيانات كارت الموديل',
    )
    reply_to = models.ForeignKey(
        'self',
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='replies',
        verbose_name='رد على رسالة',
    )
    is_forwarded = models.BooleanField(default=False, verbose_name='رسالة محوّلة')
    mentioned_user_keys = models.JSONField(
        default=list,
        blank=True,
        verbose_name='معرفات المستخدمين المذكورين',
    )
    mentions_all = models.BooleanField(default=False, db_index=True, verbose_name='منشن للكل')
    is_pinned = models.BooleanField(default=False, db_index=True, verbose_name='رسالة مثبتة')
    pinned_at = models.DateTimeField(null=True, blank=True, verbose_name='وقت التثبيت')
    pinned_by = models.ForeignKey(
        UserProfile,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='pinned_chat_messages',
        verbose_name='ثُبتت بواسطة',
    )
    pinned_by_key = models.CharField(max_length=120, blank=True, default='')
    pinned_by_name = models.CharField(max_length=150, blank=True, default='')
    require_ack = models.BooleanField(
        default=False,
        verbose_name='تتطلب تأكيد العلم والتنفيذ',
    )
    is_deleted = models.BooleanField(default=False, db_index=True, verbose_name='محذوفة (Soft Delete)')
    deleted_at = models.DateTimeField(null=True, blank=True, db_index=True, verbose_name='تاريخ الحذف')
    deleted_by = models.ForeignKey(
        UserProfile,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='deleted_chat_messages',
        verbose_name='حُذفت بواسطة',
    )
    deleted_by_key = models.CharField(max_length=120, blank=True, default='')
    deleted_by_name = models.CharField(max_length=150, blank=True, default='')
    purge_after = models.DateTimeField(
        null=True,
        blank=True,
        db_index=True,
        verbose_name='موعد المسح النهائي من القاعدة و R2',
    )
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        ordering = ['created_at', 'id']
        verbose_name = 'رسالة شات'
        verbose_name_plural = 'رسائل الشات'

    def clean(self):
        super().clean()
        if (
            self.audio_duration_seconds is not None
            and self.audio_duration_seconds > CHAT_MAX_VOICE_DURATION_SECONDS
        ):
            raise ValidationError({
                'audio_duration_seconds': (
                    f'الحد الأقصى للرسالة الصوتية هو {CHAT_MAX_VOICE_DURATION_SECONDS} ثانية (دقيقتين) فقط.'
                )
            })

    def save(self, *args, **kwargs):
        if (
            self.audio_duration_seconds is not None
            and int(self.audio_duration_seconds) > CHAT_MAX_VOICE_DURATION_SECONDS
        ):
            raise ValidationError(
                f'الحد الأقصى للرسالة الصوتية هو {CHAT_MAX_VOICE_DURATION_SECONDS} ثانية (دقيقتين) فقط.'
            )
        super().save(*args, **kwargs)

    def __str__(self):
        return f'#{self.pk} ({self.message_type}) by {self.sender_name or self.sender_key}'


class ChatRing(models.Model):
    """رنة / تنبيه فوري (Nudge / Ring) بين مستخدمين مع Cooldown 30 ثانية."""

    conversation = models.ForeignKey(
        ChatConversation,
        null=True,
        blank=True,
        on_delete=models.CASCADE,
        related_name='rings',
        verbose_name='المحادثة المرتبطة',
    )
    sender = models.ForeignKey(
        UserProfile,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='sent_chat_rings',
        verbose_name='المرسل',
    )
    sender_key = models.CharField(max_length=120, db_index=True)
    sender_name = models.CharField(max_length=150, blank=True, default='')
    target = models.ForeignKey(
        UserProfile,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='received_chat_rings',
        verbose_name='المستلم',
    )
    target_key = models.CharField(max_length=120, db_index=True)
    target_name = models.CharField(max_length=150, blank=True, default='')
    is_dismissed = models.BooleanField(default=False, db_index=True, verbose_name='تم الكتم/الإغلاق')
    dismissed_at = models.DateTimeField(null=True, blank=True)
    expires_at = models.DateTimeField(db_index=True, verbose_name='انتهاء صلاحية الرنة')
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        ordering = ['-created_at', '-id']
        verbose_name = 'رنة شات'
        verbose_name_plural = 'رنات الشات'

    def __str__(self):
        return f'Ring #{self.pk}: {self.sender_name} -> {self.target_name}'


class UserPresence(models.Model):
    """الحالة الحية للمستخدم (متصل / آخر ظهور / يكتب الآن / يسجل ريكورد)."""

    user_key = models.CharField(max_length=120, unique=True, db_index=True, verbose_name='معرف المستخدم')
    user_profile = models.OneToOneField(
        UserProfile,
        null=True,
        blank=True,
        on_delete=models.CASCADE,
        related_name='chat_presence',
        verbose_name='ملف المستخدم',
    )
    user_name = models.CharField(max_length=150, blank=True, default='')
    last_seen_at = models.DateTimeField(default=timezone.now, db_index=True, verbose_name='آخر ظهور')
    typing_conversation_id = models.PositiveBigIntegerField(
        null=True,
        blank=True,
        db_index=True,
        verbose_name='معرف المحادثة أثناء الكتابة/التسجيل',
    )
    typing_mode = models.CharField(
        max_length=16,
        choices=CHAT_TYPING_MODE_CHOICES,
        blank=True,
        default=CHAT_TYPING_MODE_IDLE,
        verbose_name='وضع النشاط',
    )
    typing_updated_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ['-last_seen_at']
        verbose_name = 'حالة اتصال مستخدم'
        verbose_name_plural = 'حالات اتصال المستخدمين'

    def __str__(self):
        return f'{self.user_name or self.user_key} ({self.last_seen_at})'


class ChatMessageReaction(models.Model):
    """ريأكشن سريع على رسالة شات (👍 / ✅ / 👀)."""

    message = models.ForeignKey(
        ChatMessage,
        on_delete=models.CASCADE,
        related_name='reactions',
        verbose_name='الرسالة',
    )
    user_key = models.CharField(max_length=120, db_index=True, verbose_name='معرف المستخدم')
    user_name = models.CharField(max_length=150, blank=True, default='', verbose_name='اسم المستخدم')
    emoji = models.CharField(max_length=16, verbose_name='الريأكشن')
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        unique_together = ('message', 'user_key', 'emoji')
        ordering = ['created_at', 'id']
        verbose_name = 'تفاعل على رسالة'
        verbose_name_plural = 'التفاعلات على الرسائل'

    def __str__(self):
        return f'{self.emoji} by {self.user_name or self.user_key} on #{self.message_id}'


class ChatMessageAck(models.Model):
    """تأكيد العلم والتنفيذ على رسائل التعليمات المهمة (بالاسم والوقت)."""

    message = models.ForeignKey(
        ChatMessage,
        on_delete=models.CASCADE,
        related_name='acks',
        verbose_name='الرسالة',
    )
    user_key = models.CharField(max_length=120, db_index=True, verbose_name='معرف المستخدم')
    user_name = models.CharField(max_length=150, blank=True, default='', verbose_name='اسم المستخدم')
    acknowledged_at = models.DateTimeField(auto_now_add=True, verbose_name='وقت التأكيد')

    class Meta:
        unique_together = ('message', 'user_key')
        ordering = ['acknowledged_at', 'id']
        verbose_name = 'تأكيد علم وتنفيذ'
        verbose_name_plural = 'تأكيدات العلم والتنفيذ'

    def __str__(self):
        return f'Ack by {self.user_name or self.user_key} on #{self.message_id}'


class ChatSavedMessage(models.Model):
    """الرسائل المحفوظة بنجمة ⭐ للمستخدم عبر جميع المحادثات."""

    user_key = models.CharField(max_length=120, db_index=True, verbose_name='معرف المستخدم')
    message = models.ForeignKey(
        ChatMessage,
        on_delete=models.CASCADE,
        related_name='saved_entries',
        verbose_name='الرسالة',
    )
    saved_at = models.DateTimeField(auto_now_add=True, db_index=True, verbose_name='وقت الحفظ')

    class Meta:
        unique_together = ('user_key', 'message')
        ordering = ['-saved_at', '-id']
        verbose_name = 'رسالة محفوظة'
        verbose_name_plural = 'الرسائل المحفوظة'

    def __str__(self):
        return f'Saved #{self.message_id} by {self.user_key}'


def is_media_storage_key_in_use(storage_key: str, exclude_message_id=None) -> bool:
    """
    يتحقق مما إذا كانت هناك رسالة أخرى في قاعدة البيانات ما زالت تشير إلى نفس
    `media_storage_key` (مثلاً بسبب تحويل الرسالة Forward دون إعادة الرفع على R2).
    """
    key = (storage_key or '').strip()
    if not key:
        return False
    qs = ChatMessage.objects.filter(media_storage_key=key)
    if exclude_message_id is not None:
        qs = qs.exclude(pk=exclude_message_id)
    return qs.exists()


def purge_expired_deleted_chat_messages(now=None) -> dict:
    """
    حذف نهائي لجميع الرسائل المحذوفة (Soft Delete) التي انتهت مهلة الـ 48 ساعة الخاصة بها
    مع تنظيف ملفات الصور والريكوردات المرتبطة بها من Cloudflare R2 بأمان
    ودون حذف أي ملف ما زال مستخدماً في رسالة أخرى (مثلاً بعد التحويل Forward).
    """
    cutoff = now or timezone.now()
    expired_qs = ChatMessage.objects.filter(
        is_deleted=True,
        purge_after__isnull=False,
        purge_after__lte=cutoff,
    )
    purged_count = 0
    media_deleted_count = 0

    for msg in list(expired_qs):
        storage_key = (msg.media_storage_key or '').strip()
        if storage_key and not is_media_storage_key_in_use(storage_key, exclude_message_id=msg.pk):
            try:
                if delete_chat_media_object(storage_key):
                    media_deleted_count += 1
            except Exception as exc:
                logger.warning('Error deleting expired chat media (key=%s): %s', storage_key, exc)
        msg.delete()
        purged_count += 1

    # تنظيف الرنات المنتهية القديمة (أقدم من 7 أيام) للحفاظ على خفة الجدول.
    try:
        ChatRing.objects.filter(expires_at__lte=cutoff - timedelta(days=7)).delete()
    except Exception:
        pass

    return {
        'purged_count': purged_count,
        'media_deleted_count': media_deleted_count,
    }


def maybe_purge_expired_deleted_chat_messages(interval_seconds: int = 900) -> dict:
    """تشغيل التنظيف التلقائي بشكل خفيف ومقيد زمنياً (افتراضياً كل 15 دقيقة داخل pulse)."""
    global _LAST_PURGE_MONO
    now_mono = time.monotonic()
    if _LAST_PURGE_MONO and (now_mono - _LAST_PURGE_MONO) < interval_seconds:
        return {'skipped': True, 'purged_count': 0, 'media_deleted_count': 0}
    _LAST_PURGE_MONO = now_mono
    try:
        result = purge_expired_deleted_chat_messages()
        result['skipped'] = False
        return result
    except Exception as exc:
        logger.warning('Throttled chat purge failed: %s', exc)
        return {'skipped': False, 'purged_count': 0, 'media_deleted_count': 0, 'error': str(exc)}
