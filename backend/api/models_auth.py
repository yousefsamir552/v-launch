from django.db import models
from django.contrib.auth.hashers import make_password, check_password as django_check_password
from datetime import date, timedelta
from decimal import Decimal
import uuid

from .storage_r2 import guard_image_field


def generate_client_id(prefix: str) -> str:
    return f"{prefix}-{uuid.uuid4().hex[:10]}"


# ---------------------------------------------------------------------------
# Strict Hierarchical Ranks (الرتب الهرمية الصارمة والمخفية)
#   0 = Sudo (السيادة المطلقة) — محصورة حصرياً في حساب sudo.
#   1 = الإدارة العليا.
#   2 = الإدارة المتوسطة / الإشرافية.
#   3 = المستوى العام (الافتراضي).
#
# القاعدة الذهبية (Strict Less-Than Visibility):
#   كل رتبة ترى/تتحكم فقط في الرتب الأقل منها (الرقم الأكبر)،
#   ولا ترى نفس رتبتها ولا ما هو أعلى منها. الرتبة 3 (قاع الهرم) ترى
#   أقرانها فقط مع إخفاء تام لمفهوم الرتب عنها.
# ---------------------------------------------------------------------------
RANK_SUDO = 0
RANK_LEVEL_ONE = 1
RANK_LEVEL_TWO = 2
RANK_LEVEL_THREE = 3
DEFAULT_RANK_LEVEL = RANK_LEVEL_THREE

RANK_LEVEL_CHOICES = [
    (RANK_SUDO, 'السيادة المطلقة (Sudo)'),
    (RANK_LEVEL_ONE, 'المستوى الأول - إدارة عليا'),
    (RANK_LEVEL_TWO, 'المستوى الثاني - إشرافي'),
    (RANK_LEVEL_THREE, 'المستوى الثالث - عام'),
]
RANK_LEVEL_KEYS = [RANK_SUDO, RANK_LEVEL_ONE, RANK_LEVEL_TWO, RANK_LEVEL_THREE]

# مفاتيح صلاحيات الموارد البشرية المستقلة.
HR_PERM_KEYS = (
    'hr_jobs',
    'hr_employees',
    'hr_attendance',
    'hr_rules',
    'hr_loans',
    'hr_penalties',
    'hr_payroll',
    'hr_reports',
)

# مفاتيح صلاحيات «جاهزية الموديلات» المستقلة لكل مرحلة من المراحل الست.
READINESS_PERM_KEYS = (
    'readiness_print',
    'readiness_sewing',
    'readiness_finishing',
    'readiness_ironing',
    'readiness_packaging',
    'readiness_dest',
)

# صلاحية عرض الموديلات السابقة / المنتهية داخل أقسام الإنتاج.
PREVIOUS_MODELS_PERM_KEY = 'previous_models_view'

# صلاحية تخصيص شكل التنقل والواجهة (وضع الكروت، Accordion، ترتيب الكروت).
CUSTOMIZE_NAVIGATION_PERM_KEY = 'customize_navigation'

# صلاحية مستقلة لصفحة سجل المراحل والتراجع (History / Undo) للموديلات.
MODEL_STAGE_ROLLBACK_PERM_KEY = 'model_stage_rollback'

# صلاحية مستقلة لقسم المتطلبات الثانوية للموديلات (التصوير، ورق التصوير، الباركود، الكروت).
MODEL_SECONDARY_REQUIREMENTS_PERM_KEY = 'model_secondary_requirements'

# صلاحيات مستقلة لقسم الدست ومخزن الإنتاج التام وإدارة أسعاره.
DOZENS_PACKING_PERM_KEY = 'dozens_packing'
FINISHED_GOODS_WAREHOUSE_PERM_KEY = 'finished_goods_warehouse'
MANAGE_FINISHED_GOODS_PRICES_PERM_KEY = 'manage_finished_goods_prices'

# صلاحيات مستقلة لقسم الحسابات (مفعّلة افتراضياً لحساب sudo فقط).
ACCOUNTING_CUSTOMERS_PERM_KEY = 'accounting_customers'
ACCOUNTING_INVOICES_PERM_KEY = 'accounting_invoices'
ACCOUNTING_CANCEL_INVOICE_PERM_KEY = 'accounting_cancel_invoice'
ACCOUNTING_PERM_KEYS = (
    ACCOUNTING_CUSTOMERS_PERM_KEY,
    ACCOUNTING_INVOICES_PERM_KEY,
    ACCOUNTING_CANCEL_INVOICE_PERM_KEY,
)

# صلاحية مستقلة للوحة المتابعة الصباحية للإدارة (مفعّلة افتراضياً للـ sudo وقابلة للتخصيص من شاشة الأدوار).
EXECUTIVE_DASHBOARD_PERM_KEY = 'executive_dashboard'

# صلاحيات قائمة المهام الموحدة (5 صلاحيات دقيقة قابلة للتخصيص).
TASKS_PERSONAL_PERM_KEY = 'tasks_personal'
TASKS_AUTOMATED_PERM_KEY = 'tasks_automated'
TASKS_DELEGATED_PERM_KEY = 'tasks_delegated'
TASKS_DELEGATE_PERM_KEY = 'tasks_delegate'
TASKS_REQUIRE_APPROVAL_PERM_KEY = 'tasks_require_approval'
TASKS_PERM_KEYS = (
    TASKS_PERSONAL_PERM_KEY,
    TASKS_AUTOMATED_PERM_KEY,
    TASKS_DELEGATED_PERM_KEY,
    TASKS_DELEGATE_PERM_KEY,
    TASKS_REQUIRE_APPROVAL_PERM_KEY,
)

# صلاحية عليا مستقلة لتقرير التكلفة والربحية للموديلات (مفعّلة افتراضياً لحساب sudo فقط).
VIEW_MODEL_COSTING_PROFITABILITY_PERM_KEY = 'view_model_costing_profitability'

# صلاحيات رقابة الخامات والانحرافات (استلام الإشعارات والعرض + الاعتماد/التراجع/التصحيح).
MATERIAL_ANOMALY_ALERTS_PERM_KEY = 'material_anomaly_alerts'
MATERIAL_ANOMALY_RESOLVE_PERM_KEY = 'material_anomaly_resolve'
MATERIAL_ANOMALY_PERM_KEYS = (
    MATERIAL_ANOMALY_ALERTS_PERM_KEY,
    MATERIAL_ANOMALY_RESOLVE_PERM_KEY,
)

# صلاحية تأكيد جاهزية إكسسوارات الموديل للمكن (Manual Accessories Readiness Gate).
CONFIRM_ACCESSORIES_READY_PERM_KEY = 'confirm_accessories_ready'

# صلاحية إجراء واعتماد الجرد الفعلي وتسوية الميزان لمخزن القماش (Fabric Cycle Count).
FABRIC_CYCLE_COUNT_PERM_KEY = 'fabric_cycle_count'

# صلاحية إجراء واعتماد الجرد الفعلي لمخزن الإكسسوارات (Accessory Cycle Count).
ACCESSORY_CYCLE_COUNT_PERM_KEY = 'accessory_cycle_count'

# ---------------------------------------------------------------------------
# Granular Notification Subscriptions Catalog (14 keys in 4 Arabic categories)
# IMPORTANT: Strictly separate from the 87 / 87 RolePermissions security matrix!
# ---------------------------------------------------------------------------
NOTIFICATION_PERMISSION_CATEGORIES = (
    {
        'id': 'workshop_delays',
        'title': 'متابعة المواعيد والتأخيرات الخارجية',
        'items': (
            ('notif_delay_printing', 'مواعيد استلام وتأخيرات المطابع والتطريز (اليوم / غداً / متأخر)'),
            ('notif_delay_sewing', 'مواعيد استلام وتأخيرات ورش المكن والخياطة'),
            ('notif_delay_finishing', 'مواعيد استلام وتأخيرات ورش التشطيب'),
            ('notif_delay_ironing', 'مواعيد استلام وتأخيرات المكواة'),
            ('notif_delay_packaging', 'مواعيد استلام وتأخيرات التعبئة والتغليف والدَست'),
        ),
    },
    {
        'id': 'warehouse_stock',
        'title': 'تنبيهات المخازن ونقص الخامات',
        'items': (
            ('notif_stock_fabric', 'تنبيهات نقص أرصدة القماش وحد الأمان'),
            ('notif_stock_accessories', 'تنبيهات نقص الإكسسوارات وطلبات الشراء'),
            ('notif_stock_packaging', 'تنبيهات نقص خامات التعبئة والتغليف (أكياس / كرتون / شماعات)'),
        ),
    },
    {
        'id': 'daily_operations',
        'title': 'تنبيهات التشغيل اليومي والجاهزية',
        'items': (
            ('notif_daily_production_log', 'تذكير نسيان تسجيل إنتاج العمال اليومي (التشطيب / المكواة / التغليف)'),
            ('notif_stage_readiness', 'تنبيهات جاهزية الموديلات للمرحلة التالية وأذونات صرف الإكسسوارات'),
            ('notif_secondary_requirements', 'تنبيهات المتطلبات الثانوية للموديل (التصوير / الباركود / الكروت)'),
        ),
    },
    {
        'id': 'governance_tasks',
        'title': 'الرقابة الإدارية والمهام',
        'items': (
            ('notif_material_anomalies', 'تنبيهات رقابة الخامات والانحرافات وتعديلات المخزن'),
            ('notif_accessory_gate_override', 'تنبيهات تجاوز بوابة جاهزية الإكسسوارات قبل دخول المكن'),
            ('notif_delegated_tasks', 'إشعارات المهام الموكلة والمتابعة'),
        ),
    },
)

ALL_NOTIFICATION_PERMISSION_KEYS = tuple(
    key
    for category in NOTIFICATION_PERMISSION_CATEGORIES
    for key, _label in category['items']
)
NOTIFICATION_PERMISSION_KEY_SET = frozenset(ALL_NOTIFICATION_PERMISSION_KEYS)


def normalize_notification_permissions(raw) -> dict:
    """Normalizes a notification_permissions dict to the exact 14 canonical boolean keys (omitted -> False)."""
    src = raw if isinstance(raw, dict) else {}
    return {key: bool(src.get(key, False)) for key in ALL_NOTIFICATION_PERMISSION_KEYS}


def derive_default_notifications_from_role_perms(perms_dict) -> dict:
    """
    Derives sensible default notification subscriptions from a role's (or user's)
    existing section/governance permissions dictionary (used for one-time backfill and UI auto-sync).
    """
    p = perms_dict if isinstance(perms_dict, dict) else {}

    def _has(*keys) -> bool:
        for k in keys:
            val = p.get(k)
            if isinstance(val, str):
                if val in ('view', 'edit', 'true', 'True'):
                    return True
            elif bool(val):
                return True
        return False

    has_printing = _has('printing_view', 'printing_edit', 'printing', 'can_printing')
    has_sewing = _has('sewing_view', 'sewing_edit', 'sewing', 'can_sewing')
    has_assembly = _has(
        'assembly_packaging_view',
        'assembly_packaging_edit',
        'assembly_packaging',
        'can_assembly_packaging',
    )
    has_dozens = _has('dozens_packing')
    has_fabric = _has('fabric_warehouse_view', 'fabric_warehouse_edit', 'fabric_warehouse', 'can_fabric_warehouse')
    has_accessories = _has(
        'accessories_warehouse_view',
        'accessories_warehouse_edit',
        'accessories_warehouse',
        'can_accessories_warehouse',
        'purchase_requests_view',
        'purchase_requests_edit',
        'purchase_requests',
        'can_purchase_requests',
    )
    has_readiness = _has(
        'accessories_warehouse_view',
        'accessories_warehouse_edit',
        'accessories_warehouse',
        'can_accessories_warehouse',
        *READINESS_PERM_KEYS,
    )
    has_secondary = _has(
        MODEL_SECONDARY_REQUIREMENTS_PERM_KEY,
        'model_secondary_requirements_view',
        'model_secondary_requirements_edit',
    )
    has_manage = _has('manage_permissions')
    has_anomalies = has_manage or _has(
        MATERIAL_ANOMALY_ALERTS_PERM_KEY,
        MATERIAL_ANOMALY_RESOLVE_PERM_KEY,
    )
    has_gate = has_manage or _has(CONFIRM_ACCESSORIES_READY_PERM_KEY)
    has_tasks = has_manage or _has(*TASKS_PERM_KEYS)

    return {
        'notif_delay_printing': has_printing,
        'notif_delay_sewing': has_sewing,
        'notif_delay_finishing': has_assembly,
        'notif_delay_ironing': has_assembly,
        'notif_delay_packaging': has_assembly or has_dozens,
        'notif_stock_fabric': has_fabric,
        'notif_stock_accessories': has_accessories,
        'notif_stock_packaging': has_assembly,
        'notif_daily_production_log': has_assembly,
        'notif_stage_readiness': has_readiness,
        'notif_secondary_requirements': has_secondary,
        'notif_material_anomalies': has_anomalies,
        'notif_accessory_gate_override': has_gate,
        'notif_delegated_tasks': has_tasks,
    }


def can_receive_notification(profile, notif_key: str) -> bool:
    """
    Checks whether a UserProfile is subscribed to a specific notification channel key.
    - Sudo always receives all notification channels (while still respecting personal mute/snooze).
    - Unknown/empty keys fail closed (False).
    """
    if profile is None:
        return False
    if hasattr(profile, 'user_profile'):
        profile = getattr(profile, 'user_profile', None)
        if profile is None:
            return False
    if getattr(profile, 'is_sudo', False) or str(getattr(profile, 'username', '') or '').lower() == 'sudo':
        return True
    key = str(notif_key or '').strip()
    if not key or key not in NOTIFICATION_PERMISSION_KEY_SET:
        return False
    getter = getattr(profile, 'get_effective_notification_permissions', None)
    if callable(getter):
        return bool(getter().get(key, False))
    return False

# القيم الافتراضية لتفضيلات الواجهة والتنقل المحفوظة على حساب كل مستخدم.
DEFAULT_UI_PREFERENCES = {
    'nav_mode': 'sidebar',            # 'sidebar' | 'cards'
    'sidebar_collapsed': False,       # طي الشريط الجانبي لخط رفيع
    'accordion_mode': True,           # الافتراضي: فتح مجموعة واحدة فقط في المرة
    'cards_layout': None,             # None = الترتيب الافتراضي التلقائي للأقسام
    'settings_layout_mode': 'auto',   # 'auto' | 'sidebar_swap' | 'card_hub'
    'production_speed_monitors': [],  # مراقبات الإنتاج والسرعة المحفوظة للمستخدم
}

_VALID_SPEED_DEPARTMENTS = frozenset({
    'cutting', 'printing', 'sewing', 'finishing', 'ironing', 'packaging', 'dozens',
})
_VALID_SPEED_UNITS = frozenset({'piece', 'set', 'model', 'dozen'})
_VALID_SPEED_PERIODS = frozenset({'today', '7d', '14d', '30d', '90d', 'this_month', 'custom'})
_VALID_SPEED_GRANULARITIES = frozenset({'daily', 'weekly', 'monthly'})


def normalize_production_speed_monitors(raw) -> list:
    """تطبيع قائمة مراقبات الإنتاج والسرعة المحفوظة داخل ui_preferences بأمان."""
    if not isinstance(raw, list):
        return []
    cleaned = []
    seen_ids = set()
    for idx, item in enumerate(raw[:50]):
        if not isinstance(item, dict):
            continue
        mon_id = str(item.get('id') or '').strip()[:80]
        if not mon_id or mon_id in seen_ids:
            mon_id = f'mon-{idx + 1}'
            while mon_id in seen_ids:
                mon_id = f'{mon_id}x'
        seen_ids.add(mon_id)

        dept = str(item.get('department') or 'cutting').strip().lower()
        if dept == 'packing':
            dept = 'packaging'
        elif dept == 'dest':
            dept = 'dozens'
        if dept not in _VALID_SPEED_DEPARTMENTS:
            dept = 'cutting'

        unit = str(item.get('unit') or 'piece').strip().lower()
        unit_aliases = {'pieces': 'piece', 'sets': 'set', 'models': 'model', 'dozens': 'dozen'}
        unit = unit_aliases.get(unit, unit)
        if unit not in _VALID_SPEED_UNITS:
            unit = 'piece'

        period = str(item.get('period') or '30d').strip().lower()
        if period not in _VALID_SPEED_PERIODS:
            period = '30d'

        granularity = str(item.get('granularity') or 'daily').strip().lower()
        if granularity not in _VALID_SPEED_GRANULARITIES:
            granularity = 'daily'

        name = str(item.get('name') or '').strip()[:120]
        brand = str(item.get('brand') or '').strip()[:150]
        custom_from = str(item.get('custom_date_from') or '').strip()[:10]
        custom_to = str(item.get('custom_date_to') or '').strip()[:10]

        raw_workers = item.get('workers')
        workers = []
        if isinstance(raw_workers, list):
            for w in raw_workers[:50]:
                ws = str(w or '').strip()[:160]
                if ws and ws not in workers:
                    workers.append(ws)

        raw_tasks = item.get('stage_tasks')
        stage_tasks = []
        if isinstance(raw_tasks, list):
            for t in raw_tasks[:30]:
                ts = str(t or '').strip()[:160]
                if ts and ts not in stage_tasks:
                    stage_tasks.append(ts)

        cleaned.append({
            'id': mon_id,
            'name': name,
            'department': dept,
            'unit': unit,
            'period': period,
            'granularity': granularity,
            'brand': brand,
            'workers': workers,
            'stage_tasks': stage_tasks,
            'custom_date_from': custom_from if period == 'custom' else '',
            'custom_date_to': custom_to if period == 'custom' else '',
        })
    return cleaned


def normalize_ui_preferences(raw) -> dict:
    """إرجاع قاموس تفضيلات التنقل والواجهة موحداً مع القيم الافتراضية الآمنة."""
    data = raw if isinstance(raw, dict) else {}
    nav_mode = data.get('nav_mode')
    if nav_mode not in ('sidebar', 'cards'):
        nav_mode = DEFAULT_UI_PREFERENCES['nav_mode']
    sidebar_collapsed = bool(data.get('sidebar_collapsed', DEFAULT_UI_PREFERENCES['sidebar_collapsed']))
    if 'accordion_mode' in data and data['accordion_mode'] is not None:
        accordion_mode = bool(data['accordion_mode'])
    else:
        accordion_mode = DEFAULT_UI_PREFERENCES['accordion_mode']
    cards_layout = data.get('cards_layout')
    if not isinstance(cards_layout, dict):
        cards_layout = None
    settings_layout_mode = data.get('settings_layout_mode')
    if settings_layout_mode not in ('auto', 'sidebar_swap', 'card_hub'):
        settings_layout_mode = DEFAULT_UI_PREFERENCES['settings_layout_mode']
    production_speed_monitors = normalize_production_speed_monitors(
        data.get('production_speed_monitors')
    )
    return {
        'nav_mode': nav_mode,
        'sidebar_collapsed': sidebar_collapsed,
        'accordion_mode': accordion_mode,
        'cards_layout': cards_layout,
        'settings_layout_mode': settings_layout_mode,
        'production_speed_monitors': production_speed_monitors,
    }

# صلاحيات قراءة/تعديل المرتب الشهري — مطابقة لواجهة canAccessHRSection('payroll')
# في الفرونت إند (hr_payroll أو can_manage_hr أو manage_permissions) مع تجاوز sudo.
SALARY_PERMISSION_KEYS = ('hr_payroll', 'can_manage_hr', 'manage_permissions')


def coerce_rank_level(value, default: int = DEFAULT_RANK_LEVEL) -> int:
    """إرجاع رتبة صحيحة ضمن 0/1/2/3 أو القيمة الافتراضية."""
    try:
        rank = int(value)
    except (TypeError, ValueError):
        return default
    return rank if rank in RANK_LEVEL_KEYS else default


def visible_rank_levels(viewer_rank) -> set:
    """الرتب المسموح للناظر برؤيتها/التحكم فيها وفق قاعدة Strict Less-Than."""
    viewer_rank = coerce_rank_level(viewer_rank)
    if viewer_rank == RANK_SUDO:
        return {RANK_SUDO, RANK_LEVEL_ONE, RANK_LEVEL_TWO, RANK_LEVEL_THREE}
    if viewer_rank == RANK_LEVEL_THREE:
        # قاع الهرم: يرى أقرانه فقط دون إدراك لوجود نظام رتب.
        return {RANK_LEVEL_THREE}
    return {rank for rank in (RANK_LEVEL_TWO, RANK_LEVEL_THREE) if rank > viewer_rank}


def grantable_rank_levels(viewer_rank) -> list:
    """الرتب المسموح للناظر بمنحها لمستخدم/دور/موظف عند الإنشاء أو التعديل."""
    viewer_rank = coerce_rank_level(viewer_rank)
    if viewer_rank == RANK_SUDO:
        return [RANK_LEVEL_ONE, RANK_LEVEL_TWO, RANK_LEVEL_THREE]
    if viewer_rank == RANK_LEVEL_ONE:
        return [RANK_LEVEL_TWO, RANK_LEVEL_THREE]
    return [RANK_LEVEL_THREE]


def can_manage_rank(viewer_rank, target_rank) -> bool:
    """هل يملك الناظر صلاحية التحكم (عرض/تعديل/حذف) في هدف بهذه الرتبة؟"""
    return coerce_rank_level(target_rank) in visible_rank_levels(viewer_rank)


def rank_visibility_label(viewer_rank, target_rank) -> str:
    """تسمية الرتبة نسبياً حسب رتبة الناظر لإخفاء الهرم الأعلى.

    الرتبة 3 لا يظهر لها أي مسمى (نظام الرتب مخفي بالكامل).
    """
    viewer_rank = coerce_rank_level(viewer_rank)
    target_rank = coerce_rank_level(target_rank)
    if viewer_rank == RANK_SUDO:
        return dict(RANK_LEVEL_CHOICES).get(target_rank, '')
    if viewer_rank == RANK_LEVEL_ONE:
        if target_rank == RANK_LEVEL_ONE:
            return 'المستوى الأعلى / إدارة عليا'
        return {
            RANK_LEVEL_TWO: 'مستوى إشرافي/متقدم',
            RANK_LEVEL_THREE: 'مستوى عام',
        }.get(target_rank, '')
    if viewer_rank == RANK_LEVEL_TWO:
        if target_rank == RANK_LEVEL_TWO:
            return 'مستوى إداري متقدم'
        return {RANK_LEVEL_THREE: 'المستوى العام'}.get(target_rank, '')
    # الرتبة 3: إخفاء كامل لمفهوم الرتب.
    return ''


class SystemSetting(models.Model):
    """
    Stores system-wide flags (such as initial_seed_v1) so initial demo data
    is seeded only once and deleted accounts/records are never recreated.
    """
    key = models.CharField(max_length=100, unique=True, verbose_name="المفتاح")
    value = models.JSONField(default=dict, blank=True, verbose_name="القيمة")
    updated_at = models.DateTimeField(auto_now=True)

    def __str__(self):
        return self.key


class GlobalSettings(models.Model):
    """
    Stores dynamic global site settings (Header site name, Logo, Footer copyright,
    ready-made WhatsApp/Internal message templates, and default sewing print instructions).
    """
    site_name = models.CharField(
        max_length=200,
        default="نظام إدارة المصنع",
        verbose_name="اسم الموقع (في الهيدر)"
    )
    logo = models.TextField(
        blank=True,
        default="🏭",
        verbose_name="شعار الموقع (رابط صورة أو رمز)"
    )
    company_name = models.CharField(
        max_length=120,
        default="Joneer",
        verbose_name="اسم المصنع / النظام"
    )
    company_subtitle = models.CharField(
        max_length=160,
        blank=True,
        default="",
        verbose_name="الوصف المختصر للمصنع"
    )
    company_logo = models.TextField(
        blank=True,
        default="",
        verbose_name="مفتاح شعار المصنع (الوضع الفاتح والمطبوعات) على R2"
    )
    company_logo_dark = models.TextField(
        blank=True,
        default="",
        verbose_name="مفتاح شعار المصنع (الوضع الداكن) على R2"
    )
    company_phone = models.CharField(
        max_length=60,
        blank=True,
        default="",
        verbose_name="رقم هاتف المصنع"
    )
    company_address = models.CharField(
        max_length=240,
        blank=True,
        default="",
        verbose_name="عنوان المصنع"
    )
    footer_title = models.CharField(
        max_length=255,
        default="🏭 نظام إدارة المصنع المتكامل - مصانع الملابس الجاهزة (ERP v2.0)",
        verbose_name="عنوان الفوتر"
    )
    copyright_text = models.CharField(
        max_length=255,
        default="تم التطوير لدعم دورة الإنتاج الشاملة والصلاحيات المتقدمة © 2026",
        verbose_name="جملة حقوق الملكية (في الفوتر)"
    )
    whatsapp_supplier_template = models.TextField(
        default=(
            "السلام عليكم ورحمة الله، مطلوب طلبية توريد عاجلة لمصنعنا:\n"
            "- الصنف / الخامة: {item_name}\n"
            "- الكود / اللون: {code}\n"
            "- الكمية المطلوبة: {quantity} {unit}\n"
            "- الرصيد الحالي بالمخزن: {available} {unit}\n"
            "برجاء التأكيد وتحديد موعد الشحن. شكراً لكم."
        ),
        verbose_name="نص رسالة الواتساب الجاهزة للموردين"
    )
    default_sewing_instructions = models.TextField(
        default=(
            "تم التأكد من أعداد الإكسسوارات ومطابقتها للمواصفات الفنية وعينة الاعتماد قبل التسليم للورشة.\n"
            "يرجى الالتزام التام بمقاسات القص والتشطيب النظيف وموعد الاستلام المتوقع."
        ),
        verbose_name="التعليمات والملاحظات الافتراضية في طباعة المكن"
    )
    internal_message_templates = models.JSONField(
        default=list,
        blank=True,
        verbose_name="نصوص الرسائل الداخلية الجاهزة"
    )
    # تارجتات الأقسام المستخدمة في تقرير الإنتاج والسرعة.
    # الشكل: {"cutting": {"daily": 1200, "monthly": 26000}, "printing": {...}, ...}
    department_targets = models.JSONField(
        default=dict,
        blank=True,
        verbose_name="تارجتات الأقسام (يومي / شهري)"
    )
    fabric_alert_threshold = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        default=Decimal('25.00'),
        verbose_name="حد التنبيه الأدنى لمخزن القماش"
    )
    cheque_alert_days_before = models.PositiveSmallIntegerField(
        default=5,
        verbose_name="أيام التنبيه قبل استحقاق الشيك"
    )
    ai_enabled = models.BooleanField(
        default=True,
        verbose_name="تفعيل ميزات الذكاء الاصطناعي"
    )
    ai_model = models.CharField(
        max_length=100,
        default='gemini-2.5-flash-lite',
        verbose_name="موديل الذكاء الاصطناعي"
    )
    updated_by = models.CharField(
        max_length=150,
        blank=True,
        default="",
        verbose_name="آخر تعديل بواسطة"
    )
    updated_at = models.DateTimeField(auto_now=True)

    @classmethod
    def get_solo(cls):
        obj = cls.objects.first()
        if not obj:
            obj = cls.objects.create(
                internal_message_templates=[
                    "يرجى سرعة مراجعة واعتماد الموديل المحول لقسمكم.",
                    "تم الانتهاء من المرحلة الحالية وجارٍ تسليم القطع للقسم التالي.",
                    "تنبيه: يوجد نقص في بعض المستلزمات، يرجى المراجعة العاجلة."
                ]
            )
        return obj

    def save(self, *args, **kwargs):
        # الصور تُخزَّن على R2 كمفاتيح/روابط فقط (لا Base64 داخل قاعدة البيانات).
        guard_image_field(self, 'logo', 'شعار الموقع')
        guard_image_field(self, 'company_logo', 'شعار المصنع')
        guard_image_field(self, 'company_logo_dark', 'شعار المصنع (الوضع الداكن)')
        super().save(*args, **kwargs)

    def __str__(self):
        return self.company_name or self.site_name


class CustomUiIcon(models.Model):
    """
    أيقونات SVG مخصصة (مصممة بـ Illustrator) لكل زر أو قسم في واجهة الموقع،
    تُحفظ بعد التعقيم الكامل على الخادم (XSS/XXE-safe) مع دعم التكيّف مع الوضع الليلي والنهاري.
    """
    icon_key = models.CharField(
        max_length=80,
        unique=True,
        db_index=True,
        verbose_name='مفتاح الأيقونة',
    )
    svg_content = models.TextField(verbose_name='محتوى SVG المعقّم')
    use_current_color = models.BooleanField(
        default=True,
        verbose_name='تكييف اللون تلقائياً مع الثيم (currentColor)',
    )
    updated_by_name = models.CharField(
        max_length=150,
        blank=True,
        default='',
        verbose_name='آخر تعديل بواسطة',
    )
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['icon_key']
        verbose_name = 'أيقونة واجهة مخصصة (SVG)'
        verbose_name_plural = 'أيقونات الواجهة المخصصة (SVG)'

    def __str__(self):
        return f'CustomUiIcon({self.icon_key})'


class AIUsageLog(models.Model):
    """
    سجل خفيف لمتابعة استخدام خدمة الذكاء الاصطناعي (Gemini AI) من حيث
    الميزة، الموديل، زمن الاستجابة، استهلاك التوكنز، ونسبة النجاح.
    """
    feature = models.CharField(
        max_length=80,
        db_index=True,
        verbose_name='الميزة',
    )
    model_name = models.CharField(
        max_length=100,
        verbose_name='اسم الموديل',
    )
    user = models.ForeignKey(
        'UserProfile',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='ai_usage_logs',
        verbose_name='المستخدم',
    )
    success = models.BooleanField(
        default=False,
        db_index=True,
        verbose_name='ناجح',
    )
    latency_ms = models.IntegerField(
        default=0,
        verbose_name='زمن الاستجابة (مللي ثانية)',
    )
    input_tokens = models.IntegerField(
        default=0,
        verbose_name='توكنز الإدخال',
    )
    output_tokens = models.IntegerField(
        default=0,
        verbose_name='توكنز الإخراج',
    )
    error_code = models.CharField(
        max_length=80,
        blank=True,
        default='',
        verbose_name='كود الخطأ',
    )
    created_at = models.DateTimeField(
        auto_now_add=True,
        db_index=True,
        verbose_name='تاريخ الإنشاء',
    )

    class Meta:
        ordering = ['-created_at']
        indexes = [
            models.Index(fields=['created_at', 'success']),
        ]
        verbose_name = 'سجل استخدام الذكاء الاصطناعي'
        verbose_name_plural = 'سجلات استخدام الذكاء الاصطناعي'

    def __str__(self):
        status_label = 'OK' if self.success else (self.error_code or 'ERR')
        return f'AIUsageLog({self.feature}, {self.model_name}, {status_label}, {self.latency_ms}ms)'


# مفاتيح صلاحية "الأسمبلي والأمبالاج" المعتمدة: المفتاح الحالي + البدائل القديمة/الفرعية.
# تُستخدم لتوحيد أي دور محفوظ بمفتاح قديم (assembly / packaging) أو بصلاحية فرعية
# حتى لا تختفي الشاشة عن الحسابات المحفوظة مسبقاً.
ASSEMBLY_ACCESS_KEYS = (
    'assembly_packaging',
    'assembly',
    'packaging',
    'finishing',
    'ironing',
    'dest',
    'materials',
)


def normalize_assembly_permissions(perms: dict) -> dict:
    """Fold legacy/alternate assembly permission keys into the canonical key."""
    if not isinstance(perms, dict):
        return perms
    view = bool(perms.get('assembly_packaging_view'))
    edit = bool(perms.get('assembly_packaging_edit'))
    for key in ASSEMBLY_ACCESS_KEYS:
        view = view or bool(perms.get('{}_view'.format(key)))
        edit = edit or bool(perms.get('{}_edit'.format(key)))
    perms['assembly_packaging_view'] = bool(view or edit)
    perms['assembly_packaging_edit'] = bool(edit)
    return perms


# ---------------------------------------------------------------------------
# ترحيل صلاحيات المطابع القديمة (تكاليف) إلى الاسم المعتمد (أسعار) مع الحفاظ
# على توافقية البيانات المحفوظة في permissions_json / custom_permissions.
# ---------------------------------------------------------------------------
FINANCIAL_PERMISSION_ALIASES = {
    'view_printing_costs': 'view_printing_prices',
    'edit_printing_costs': 'edit_printing_prices',
    'can_view_printing_costs': 'view_printing_prices',
    'can_edit_printing_costs': 'edit_printing_prices',
}

FINANCIAL_PERMISSION_REVERSE = {
    'view_printing_prices': ('view_printing_costs',),
    'edit_printing_prices': ('edit_printing_costs',),
}


def canonical_permission_key(perm_name):
    """Return the canonical (new) name for a legacy printing-costs permission."""
    if not isinstance(perm_name, str):
        return perm_name
    return FINANCIAL_PERMISSION_ALIASES.get(perm_name, perm_name)


def normalize_financial_permissions(perms: dict) -> dict:
    """Fold legacy ``*_printing_costs`` keys into the canonical ``*_printing_prices``."""
    if not isinstance(perms, dict):
        return perms
    for legacy, canonical in FINANCIAL_PERMISSION_ALIASES.items():
        if legacy in perms and canonical not in perms:
            perms[canonical] = perms[legacy]
    return perms


class Role(models.Model):
    """
    Dynamic Role model - completely customizable without hardcoded limitations.
    Any permission (including managing permissions, global settings, and section notes)
    can be granted to any role or user.
    """
    client_id = models.CharField(max_length=100, blank=True, null=True, db_index=True, verbose_name="المعرف")
    name = models.CharField(max_length=100, unique=True, verbose_name="اسم الدور")
    description = models.TextField(blank=True, null=True, verbose_name="الوصف")
    permissions_json = models.JSONField(default=dict, blank=True, verbose_name="صلاحيات العرض والتعديل التفصيلية")
    notification_permissions = models.JSONField(default=dict, blank=True, verbose_name="صلاحيات الإشعارات")
    # الصلاحيات التي يحق لحاملي هذا الدور تفويضها/منحها للغير (فارغة = كل الصلاحيات شخصية فقط).
    delegatable_permissions = models.JSONField(
        default=list,
        blank=True,
        verbose_name="الصلاحيات القابلة للتفويض",
    )
    rank_level = models.IntegerField(
        default=DEFAULT_RANK_LEVEL,
        choices=RANK_LEVEL_CHOICES,
        db_index=True,
        verbose_name="الرتبة الهرمية",
    )

    # Section Permissions
    can_fabric_warehouse = models.BooleanField(default=False, verbose_name="مخزن القماش")
    can_accessories_warehouse = models.BooleanField(default=False, verbose_name="مخزن الإكسسوارات")
    can_production_warehouse = models.BooleanField(default=False, verbose_name="مخزن الإنتاج")
    can_purchase_requests = models.BooleanField(default=False, verbose_name="طلبات الشراء")
    can_design = models.BooleanField(default=False, verbose_name="التصميم")
    can_cutting = models.BooleanField(default=False, verbose_name="القص")
    can_printing = models.BooleanField(default=False, verbose_name="المطابع والتطريز")
    can_qc = models.BooleanField(default=False, verbose_name="الفرز والكنترول")
    can_sewing = models.BooleanField(default=False, verbose_name="قسم المكن")
    can_assembly_packaging = models.BooleanField(default=False, verbose_name="الأسمبلي والأمبالاج")
    can_models_tracking = models.BooleanField(default=False, verbose_name="حركة وتفاصيل الموديلات")
    can_reports = models.BooleanField(default=False, verbose_name="التقارير والإحصائيات")

    # Financial Permissions
    can_view_fabric_prices = models.BooleanField(default=False, verbose_name="رؤية أسعار القماش")
    can_edit_fabric_prices = models.BooleanField(default=False, verbose_name="تعديل أسعار القماش")
    can_view_accessory_prices = models.BooleanField(default=False, verbose_name="رؤية أسعار الإكسسوارات")
    can_edit_accessory_prices = models.BooleanField(default=False, verbose_name="تعديل أسعار الإكسسوارات")
    can_view_printing_prices = models.BooleanField(default=False, verbose_name="رؤية أسعار المطابع")
    can_edit_printing_prices = models.BooleanField(default=False, verbose_name="تعديل أسعار المطابع")
    can_view_sewing_prices = models.BooleanField(default=False, verbose_name="رؤية أسعار المكن والخياطة")
    can_edit_sewing_prices = models.BooleanField(default=False, verbose_name="تعديل أسعار المكن والخياطة")
    can_view_assembly_prices = models.BooleanField(default=False, verbose_name="رؤية أسعار الأسمبلي والأمبالاج وخامات التشغيل")
    can_edit_assembly_prices = models.BooleanField(default=False, verbose_name="تعديل أسعار الأسمبلي والأمبالاج وخامات التشغيل")

    # Sensitive & Communication Permissions
    can_send_whatsapp = models.BooleanField(default=False, verbose_name="إرسال طلبات النواقص عبر الواتساب")
    can_send_messages = models.BooleanField(default=False, verbose_name="إرسال الرسائل والمراسلات الداخلية")
    accessory_cycle_count = models.BooleanField(
        default=False,
        verbose_name="إجراء واعتماد الجرد الفعلي لمخزن الإكسسوارات",
    )
    tasks_require_approval = models.BooleanField(
        default=False,
        verbose_name="اشتراط اعتماد الموكِّل قبل إغلاق المهام الموكلة",
    )

    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    def get_permissions_dict(self) -> dict:
        base = {
            'fabric_warehouse_view': bool(self.can_fabric_warehouse),
            'fabric_warehouse_edit': bool(self.can_fabric_warehouse),
            'accessories_warehouse_view': bool(self.can_accessories_warehouse),
            'accessories_warehouse_edit': bool(self.can_accessories_warehouse),
            'production_warehouse_view': bool(self.can_production_warehouse),
            'production_warehouse_edit': bool(self.can_production_warehouse),
            'purchase_requests_view': bool(self.can_purchase_requests),
            'purchase_requests_edit': bool(self.can_purchase_requests),
            'design_view': bool(self.can_design),
            'design_edit': bool(self.can_design),
            'cutting_view': bool(self.can_cutting),
            'cutting_edit': bool(self.can_cutting),
            'qc_view': bool(self.can_qc),
            'qc_edit': bool(self.can_qc),
            'printing_view': bool(self.can_printing),
            'printing_edit': bool(self.can_printing),
            'sewing_view': bool(self.can_sewing),
            'sewing_edit': bool(self.can_sewing),
            'assembly_packaging_view': bool(self.can_assembly_packaging),
            'assembly_packaging_edit': bool(self.can_assembly_packaging),
            'models_tracking_view': bool(self.can_models_tracking),
            'models_tracking_edit': bool(self.can_models_tracking),
            'reports_view': bool(self.can_reports),
            'reports_edit': bool(self.can_reports),
            'view_fabric_prices': bool(self.can_view_fabric_prices),
            'edit_fabric_prices': bool(self.can_edit_fabric_prices),
            'view_accessory_prices': bool(self.can_view_accessory_prices),
            'edit_accessory_prices': bool(self.can_edit_accessory_prices),
            'view_printing_prices': bool(self.can_view_printing_prices),
            'edit_printing_prices': bool(self.can_edit_printing_prices),
            'view_sewing_prices': bool(self.can_view_sewing_prices),
            'edit_sewing_prices': bool(self.can_edit_sewing_prices),
            'view_assembly_prices': bool(self.can_view_assembly_prices),
            'edit_assembly_prices': bool(self.can_edit_assembly_prices),
            'send_whatsapp_requests': bool(self.can_send_whatsapp),
            'send_internal_messages': bool(self.can_send_messages),
            # Dynamic administrative permissions (Task 2)
            'manage_permissions': False,
            'manage_users': False,
            'manage_suppliers': False,
            'manage_sizes': False,
            'view_audit_logs': False,
            # Human Resources section permission (master fallback)
            'can_manage_hr': False,
            # Granular per-tab HR permissions
            'hr_jobs': False,
            'hr_employees': False,
            'hr_attendance': False,
            'hr_rules': False,
            'hr_loans': False,
            'hr_penalties': False,
            'hr_payroll': False,
            'hr_reports': False,
            # Global site settings permissions (Task 3)
            'view_global_settings': False,
            'edit_header_settings': False,
            'edit_message_templates': False,
            # Department notes permissions (Task 4)
            'can_add_design_notes': False,
            'can_add_cutting_notes': False,
            'can_add_qc_before_print_notes': False,
            'can_add_qc_after_print_notes': False,
            'can_add_sewing_notes': False,
            'can_add_printing_notes': False,
            # Granular Model Readiness permissions (جاهزية الموديلات — 6 مراحل مستقلة)
            'readiness_print': False,
            'readiness_sewing': False,
            'readiness_finishing': False,
            'readiness_ironing': False,
            'readiness_packaging': False,
            'readiness_dest': False,
            # Dedicated permission for viewing previous / completed models inside sections
            'previous_models_view': False,
            # Dedicated permission for customizing navigation & UI layout
            'customize_navigation': False,
            # Dedicated permission for model stage history / undo rollback (sudo by default)
            'model_stage_rollback': False,
            # Dedicated permission for Model Secondary Requirements (photography, photo paper, barcode, cards)
            'model_secondary_requirements': False,
            # Dedicated permissions for Dozens Packing & Finished Goods Warehouse
            'dozens_packing': False,
            'finished_goods_warehouse': False,
            'manage_finished_goods_prices': False,
            # Dedicated permissions for Accounting Section (enabled by default for sudo only)
            'accounting_customers': False,
            'accounting_invoices': False,
            'accounting_cancel_invoice': False,
            # Executive Morning Dashboard & High-Privilege Model Costing/Profitability Report
            'executive_dashboard': False,
            'view_model_costing_profitability': False,
            # Unified Tasks Hub (قائمة المهام — 5 صلاحيات دقيقة)
            'tasks_personal': False,
            'tasks_automated': False,
            'tasks_delegated': False,
            'tasks_delegate': False,
            'tasks_require_approval': bool(self.tasks_require_approval),
            # Material Anomaly & Tampering Monitor (رقابة الخامات والانحرافات)
            'material_anomaly_alerts': False,
            'material_anomaly_resolve': False,
            # Manual Accessories Readiness Confirmation (تأكيد جاهزية إكسسوارات الموديل للمكن)
            'confirm_accessories_ready': False,
            # Periodic Physical Fabric Cycle Count / Scale Stocktake (الجرد الفعلي لمخزن القماش)
            'fabric_cycle_count': False,
            # Periodic Physical Accessories Cycle Count (الجرد الفعلي لمخزن الإكسسوارات)
            'accessory_cycle_count': bool(self.accessory_cycle_count),
        }
        if isinstance(self.permissions_json, dict) and self.permissions_json:
            base.update(self.permissions_json)
        # توافقية تلقائية: من يملك لوحة المتابعة الصباحية (executive_dashboard) يرث tasks_automated تلقائياً.
        if base.get('executive_dashboard') and not base.get('tasks_automated'):
            base['tasks_automated'] = True
        return normalize_financial_permissions(normalize_assembly_permissions(base))

    def get_notification_permissions_dict(self) -> dict:
        """
        Returns the resolved 14-key notification subscription map for this Role.
        If `notification_permissions` has explicit keys saved, uses them (omitted keys -> False);
        if empty (`{}` or `None`, e.g. legacy/uninitialized role), derives defaults from role permissions.
        """
        raw = self.notification_permissions
        if isinstance(raw, dict) and any(k in NOTIFICATION_PERMISSION_KEY_SET for k in raw):
            return normalize_notification_permissions(raw)
        return derive_default_notifications_from_role_perms(self.get_permissions_dict())

    def sync_booleans_from_permissions(self, perms: dict):
        if not isinstance(perms, dict):
            return
        merged = self.get_permissions_dict()
        merged.update(perms)
        merged = normalize_financial_permissions(normalize_assembly_permissions(merged))
        self.permissions_json = merged
        self.can_fabric_warehouse = bool(merged.get('fabric_warehouse_view') or merged.get('fabric_warehouse_edit'))
        self.can_accessories_warehouse = bool(merged.get('accessories_warehouse_view') or merged.get('accessories_warehouse_edit'))
        self.can_production_warehouse = bool(merged.get('production_warehouse_view') or merged.get('production_warehouse_edit'))
        self.can_purchase_requests = bool(merged.get('purchase_requests_view') or merged.get('purchase_requests_edit'))
        self.can_design = bool(merged.get('design_view') or merged.get('design_edit'))
        self.can_cutting = bool(merged.get('cutting_view') or merged.get('cutting_edit'))
        self.can_qc = bool(merged.get('qc_view') or merged.get('qc_edit'))
        self.can_printing = bool(merged.get('printing_view') or merged.get('printing_edit'))
        self.can_sewing = bool(merged.get('sewing_view') or merged.get('sewing_edit'))
        self.can_assembly_packaging = bool(merged.get('assembly_packaging_view') or merged.get('assembly_packaging_edit'))
        self.can_models_tracking = bool(merged.get('models_tracking_view') or merged.get('models_tracking_edit'))
        self.can_reports = bool(merged.get('reports_view') or merged.get('reports_edit'))
        self.can_view_fabric_prices = bool(merged.get('view_fabric_prices'))
        self.can_edit_fabric_prices = bool(merged.get('edit_fabric_prices'))
        self.can_view_accessory_prices = bool(merged.get('view_accessory_prices'))
        self.can_edit_accessory_prices = bool(merged.get('edit_accessory_prices'))
        self.can_view_printing_prices = bool(merged.get('view_printing_prices'))
        self.can_edit_printing_prices = bool(merged.get('edit_printing_prices'))
        self.can_view_sewing_prices = bool(merged.get('view_sewing_prices'))
        self.can_edit_sewing_prices = bool(merged.get('edit_sewing_prices'))
        self.can_view_assembly_prices = bool(merged.get('view_assembly_prices'))
        self.can_edit_assembly_prices = bool(merged.get('edit_assembly_prices'))
        self.can_send_whatsapp = bool(merged.get('send_whatsapp_requests'))
        self.can_send_messages = bool(merged.get('send_internal_messages'))
        self.accessory_cycle_count = bool(merged.get('accessory_cycle_count'))
        self.tasks_require_approval = bool(merged.get('tasks_require_approval'))

    def save(self, *args, **kwargs):
        if not self.client_id:
            self.client_id = generate_client_id('role')
        # الرتبة 0 (Sudo) محصورة حصرياً في حساب sudo ولا تُمنح لأي دور.
        if self.rank_level == RANK_SUDO or self.rank_level not in RANK_LEVEL_KEYS:
            self.rank_level = DEFAULT_RANK_LEVEL
        if isinstance(self.permissions_json, dict) and self.permissions_json:
            self.sync_booleans_from_permissions(self.permissions_json)
        super().save(*args, **kwargs)

    def __str__(self):
        return self.name


class UserProfile(models.Model):
    client_id = models.CharField(max_length=100, blank=True, null=True, db_index=True, verbose_name="المعرف")
    username = models.CharField(max_length=150, unique=True, verbose_name="اسم المستخدم")
    password_hash = models.CharField(max_length=255, default='', blank=True, verbose_name="كلمة المرور المشفرة")
    real_name = models.CharField(max_length=200, verbose_name="الاسم الحقيقي")
    phone = models.CharField(max_length=50, blank=True, null=True, verbose_name="رقم الهاتف")
    avatar = models.TextField(blank=True, default='', verbose_name="الصورة الشخصية")
    ui_preferences = models.JSONField(default=dict, blank=True, verbose_name="تفضيلات الواجهة والتنقل")
    role = models.ForeignKey(Role, on_delete=models.SET_NULL, null=True, blank=True, related_name="users")
    role_title = models.CharField(max_length=150, blank=True, null=True, verbose_name="مسمى الدور الوظيفي")
    is_sudo = models.BooleanField(default=False, verbose_name="حساب الطوارئ المطلق Sudo")
    rank_level = models.IntegerField(
        default=DEFAULT_RANK_LEVEL,
        choices=RANK_LEVEL_CHOICES,
        db_index=True,
        verbose_name="الرتبة الهرمية",
    )
    is_active = models.BooleanField(default=True, verbose_name="نشط")
    custom_permissions = models.JSONField(default=dict, blank=True, verbose_name="تخصيص صلاحيات إضافية")
    custom_notification_permissions = models.JSONField(
        null=True,
        blank=True,
        verbose_name="تخصيص الإشعارات للموظف",
    )
    # الصلاحيات التي يحق لهذا المستخدم منحها/توريثها لغيره (فارغة = كل صلاحياته شخصية فقط).
    delegatable_permissions = models.JSONField(
        default=list,
        blank=True,
        verbose_name="الصلاحيات القابلة للتفويض (يمكن منحها للغير)",
    )
    # تتبع من أنشأ الحساب (لمنع الهروب من العقوبة عند إيقاف المدير).
    created_by = models.ForeignKey(
        'self',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='created_users',
        verbose_name="أنشأه",
    )
    created_by_name = models.CharField(
        max_length=200,
        blank=True,
        null=True,
        verbose_name="اسم من أنشأ الحساب",
    )
    last_active = models.DateTimeField(blank=True, null=True, verbose_name="آخر ظهور")
    last_seen = models.DateTimeField(blank=True, null=True, verbose_name="آخر تواجد (Online)")
    auth_token = models.CharField(max_length=128, blank=True, null=True, db_index=True, verbose_name="رمز الجلسة")

    def set_password(self, raw_password: str):
        if raw_password:
            self.password_hash = make_password(raw_password)

    def check_password(self, raw_password: str) -> bool:
        if not raw_password:
            return False
        if not self.password_hash:
            return False
        # Support both hashed passwords and legacy plain-text passwords
        if self.password_hash.startswith('pbkdf2_') or self.password_hash.startswith('argon2') or self.password_hash.startswith('bcrypt'):
            return django_check_password(raw_password, self.password_hash)
        if self.password_hash == raw_password:
            self.set_password(raw_password)
            self.save(update_fields=['password_hash'])
            return True
        return False

    def has_perm(self, perm_name: str) -> bool:
        if self.is_sudo or self.username.lower() == 'sudo':
            return True
        # ترحيل أسماء صلاحيات المطابع القديمة (تكاليف → أسعار).
        perm_name = canonical_permission_key(perm_name)
        legacy_aliases = FINANCIAL_PERMISSION_REVERSE.get(perm_name, ())
        if isinstance(self.custom_permissions, dict):
            for key in (perm_name,) + tuple(legacy_aliases):
                if key in self.custom_permissions:
                    val = self.custom_permissions[key]
                    if isinstance(val, str):
                        return val in ('view', 'edit', 'true', 'True')
                    return bool(val)
        # "الأسمبلي والأمبالاج": اقبل أيضاً المفاتيح القديمة/الفرعية المخزنة في تخصيص المستخدم
        # (assembly / packaging / finishing / ironing / dest / materials) حتى لا تتعطل الحسابات المحفوظة.
        if perm_name in ('assembly_packaging_view', 'assembly_packaging_edit') and isinstance(self.custom_permissions, dict):
            want_edit = perm_name.endswith('_edit')
            suffix = 'edit' if want_edit else 'view'
            for key in ASSEMBLY_ACCESS_KEYS:
                suffixed = self.custom_permissions.get('{}_{}'.format(key, suffix))
                bare = self.custom_permissions.get(key)
                for val, from_bare in ((suffixed, False), (bare, True)):
                    if isinstance(val, str):
                        if want_edit and val == 'edit':
                            return True
                        if not want_edit and val in ('view', 'edit', 'true', 'True'):
                            return True
                    elif bool(val):
                        if not want_edit or not from_bare:
                            return True
        # Master HR permission (legacy/manage_permissions) grants every HR sub-tab permission.
        if perm_name in HR_PERM_KEYS and isinstance(self.custom_permissions, dict):
            if (self.custom_permissions.get('can_manage_hr')
                    or self.custom_permissions.get('manage_permissions')):
                return True
        if self.role:
            role_perms = self.role.get_permissions_dict()
            # Master HR permission grants every HR sub-tab permission.
            if perm_name in HR_PERM_KEYS and (
                role_perms.get('can_manage_hr') or role_perms.get('manage_permissions')
            ):
                return True
            if perm_name in role_perms:
                return bool(role_perms[perm_name])
            # Map legacy can_* names to new permission keys
            legacy_map = {
                'can_fabric_warehouse': 'fabric_warehouse_view',
                'can_accessories_warehouse': 'accessories_warehouse_view',
                'can_production_warehouse': 'production_warehouse_view',
                'can_purchase_requests': 'purchase_requests_view',
                'can_design': 'design_view',
                'can_cutting': 'cutting_view',
                'can_printing': 'printing_view',
                'can_qc': 'qc_view',
                'can_sewing': 'sewing_view',
                'can_assembly_packaging': 'assembly_packaging_view',
                'can_models_tracking': 'models_tracking_view',
                'can_reports': 'reports_view',
                'can_view_fabric_prices': 'view_fabric_prices',
                'can_edit_fabric_prices': 'edit_fabric_prices',
                'can_view_accessory_prices': 'view_accessory_prices',
                'can_edit_accessory_prices': 'edit_accessory_prices',
                'can_view_printing_costs': 'view_printing_prices',
                'can_edit_printing_costs': 'edit_printing_prices',
                'can_view_printing_prices': 'view_printing_prices',
                'can_edit_printing_prices': 'edit_printing_prices',
                'can_view_sewing_prices': 'view_sewing_prices',
                'can_edit_sewing_prices': 'edit_sewing_prices',
                'can_view_assembly_prices': 'view_assembly_prices',
                'can_edit_assembly_prices': 'edit_assembly_prices',
                'can_send_whatsapp': 'send_whatsapp_requests',
                'can_send_messages': 'send_internal_messages',
            }
            mapped = legacy_map.get(perm_name)
            if mapped and mapped in role_perms:
                return bool(role_perms[mapped])
            if hasattr(self.role, perm_name):
                return bool(getattr(self.role, perm_name))
        return False

    def is_sudo_account(self) -> bool:
        return bool(self.is_sudo or (self.username or '').lower() == 'sudo')

    def get_effective_notification_permissions(self) -> dict:
        """
        Resolves the effective 14-key notification subscriptions for this user:
        - Sudo: all 14 channels True.
        - Base: from `role.get_notification_permissions_dict()`, or derived from
          `custom_permissions` when no role is assigned (or merged with any extra custom_permissions
          when role has no explicit notification_permissions yet).
        - Overrides: any explicit boolean key in `custom_notification_permissions` overrides the base.
        """
        if self.is_sudo_account():
            return {key: True for key in ALL_NOTIFICATION_PERMISSION_KEYS}
        if self.role is not None:
            raw_role_notifs = getattr(self.role, 'notification_permissions', None)
            if isinstance(raw_role_notifs, dict) and any(k in NOTIFICATION_PERMISSION_KEY_SET for k in raw_role_notifs):
                base = normalize_notification_permissions(raw_role_notifs)
            else:
                # Legacy uninitialized role: combine role perms + custom_permissions for zero disruption.
                merged_perms = self.role.get_permissions_dict()
                if isinstance(self.custom_permissions, dict) and self.custom_permissions:
                    merged_perms.update(self.custom_permissions)
                base = derive_default_notifications_from_role_perms(merged_perms)
        else:
            base = derive_default_notifications_from_role_perms(self.custom_permissions or {})

        if isinstance(self.custom_notification_permissions, dict):
            for key, val in self.custom_notification_permissions.items():
                if key in NOTIFICATION_PERMISSION_KEY_SET and val is not None:
                    base[key] = bool(val)
        return base

    def get_effective_delegatable_permissions(self):
        """الصلاحيات التي يحق لهذا المستخدم منحها/توريثها للغير.

        - حساب sudo: يرجع ``None`` بمعنى "كل الصلاحيات مسموحة".
        - غير ذلك: اتحاد صلاحيات التفويض الشخصية + صلاحيات تفويض الدور المرتبط.
        """
        if self.is_sudo_account():
            return None
        keys = set()
        if isinstance(self.delegatable_permissions, (list, tuple, set)):
            keys.update(str(k) for k in self.delegatable_permissions if k)
        role = getattr(self, 'role', None)
        if role is not None and isinstance(getattr(role, 'delegatable_permissions', None), (list, tuple, set)):
            keys.update(str(k) for k in role.delegatable_permissions if k)
        return keys

    def can_delegate_perm(self, perm_name: str) -> bool:
        allowed = self.get_effective_delegatable_permissions()
        if allowed is None:
            return True
        return str(perm_name) in allowed

    def save(self, *args, **kwargs):
        if self.username.lower() == 'sudo':
            self.client_id = 'user-sudo'
            self.is_sudo = True
            self.is_active = True
        elif not self.client_id:
            self.client_id = generate_client_id('user')
        # الرتبة 0 (Sudo) محصورة حصرياً في حساب الطوارئ المطلق.
        if self.is_sudo or self.username.lower() == 'sudo':
            self.rank_level = RANK_SUDO
        elif self.rank_level == RANK_SUDO or self.rank_level not in RANK_LEVEL_KEYS:
            self.rank_level = DEFAULT_RANK_LEVEL
        if self.role and not self.role_title:
            self.role_title = self.role.name
        guard_image_field(self, 'avatar', 'الصورة الشخصية')
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.real_name} ({self.username})"


