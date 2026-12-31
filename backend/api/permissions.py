from rest_framework import permissions
from .models import (
    UserProfile,
    HR_PERM_KEYS,
    READINESS_PERM_KEYS,
    PREVIOUS_MODELS_PERM_KEY,
    MODEL_STAGE_ROLLBACK_PERM_KEY,
    MODEL_SECONDARY_REQUIREMENTS_PERM_KEY,
    DOZENS_PACKING_PERM_KEY,
    FINISHED_GOODS_WAREHOUSE_PERM_KEY,
    MANAGE_FINISHED_GOODS_PRICES_PERM_KEY,
    ACCOUNTING_CUSTOMERS_PERM_KEY,
    ACCOUNTING_INVOICES_PERM_KEY,
    ACCOUNTING_CANCEL_INVOICE_PERM_KEY,
    ACCOUNTING_PERM_KEYS,
    EXECUTIVE_DASHBOARD_PERM_KEY,
    VIEW_MODEL_COSTING_PROFITABILITY_PERM_KEY,
    TASKS_PERSONAL_PERM_KEY,
    TASKS_AUTOMATED_PERM_KEY,
    TASKS_DELEGATED_PERM_KEY,
    TASKS_DELEGATE_PERM_KEY,
    TASKS_REQUIRE_APPROVAL_PERM_KEY,
    TASKS_PERM_KEYS,
    MATERIAL_ANOMALY_ALERTS_PERM_KEY,
    MATERIAL_ANOMALY_RESOLVE_PERM_KEY,
    MATERIAL_ANOMALY_PERM_KEYS,
    CONFIRM_ACCESSORIES_READY_PERM_KEY,
    FABRIC_CYCLE_COUNT_PERM_KEY,
    ACCESSORY_CYCLE_COUNT_PERM_KEY,
    can_receive_notification,
)


def _unwrap_profile(profile):
    if profile is None:
        return None
    if hasattr(profile, 'user_profile'):
        return getattr(profile, 'user_profile', None)
    return profile


def _is_sudo_or_admin_profile(profile) -> bool:
    if profile is None:
        return False
    if getattr(profile, 'is_sudo', False) or str(getattr(profile, 'username', '') or '').lower() == 'sudo':
        return True
    has_perm = getattr(profile, 'has_perm', None)
    return bool(callable(has_perm) and has_perm('manage_permissions'))


def can_access_tasks_personal(profile) -> bool:
    """صلاحية المهام الشخصية (tasks_personal) — خاصة بالمستخدم المسجل فقط."""
    profile = _unwrap_profile(profile)
    if profile is None:
        return False
    if _is_sudo_or_admin_profile(profile):
        return True
    has_perm = getattr(profile, 'has_perm', None)
    return bool(callable(has_perm) and has_perm(TASKS_PERSONAL_PERM_KEY))


def can_access_tasks_automated(profile) -> bool:
    """صلاحية المهام التلقائية (tasks_automated) — يرثها تلقائياً من يملك executive_dashboard."""
    profile = _unwrap_profile(profile)
    if profile is None:
        return False
    if _is_sudo_or_admin_profile(profile):
        return True
    has_perm = getattr(profile, 'has_perm', None)
    if not callable(has_perm):
        return False
    return bool(has_perm(TASKS_AUTOMATED_PERM_KEY) or has_perm(EXECUTIVE_DASHBOARD_PERM_KEY))


def can_access_tasks_delegated(profile) -> bool:
    """صلاحية استقبال وعرض وإتمام المهام الموكلة للمستخدم (tasks_delegated)."""
    profile = _unwrap_profile(profile)
    if profile is None:
        return False
    if _is_sudo_or_admin_profile(profile):
        return True
    has_perm = getattr(profile, 'has_perm', None)
    return bool(callable(has_perm) and has_perm(TASKS_DELEGATED_PERM_KEY))


def can_delegate_tasks(profile) -> bool:
    """صلاحية توكيل المهام وإدارتها ووضع/فك إيقاف مراحل الموديلات (tasks_delegate)."""
    profile = _unwrap_profile(profile)
    if profile is None:
        return False
    if _is_sudo_or_admin_profile(profile):
        return True
    has_perm = getattr(profile, 'has_perm', None)
    return bool(callable(has_perm) and has_perm(TASKS_DELEGATE_PERM_KEY))


def can_require_task_approval(profile) -> bool:
    """صلاحية عليا لاشتراط اعتماد الموكِّل قبل إغلاق المهام الموكلة — مفعّلة افتراضياً للـ sudo فقط."""
    profile = _unwrap_profile(profile)
    if profile is None:
        return False
    if getattr(profile, 'is_sudo', False) or str(getattr(profile, 'username', '') or '').lower() == 'sudo':
        return True
    has_perm = getattr(profile, 'has_perm', None)
    return bool(callable(has_perm) and has_perm(TASKS_REQUIRE_APPROVAL_PERM_KEY))


def can_access_delegated_tasks_tab(profile) -> bool:
    """هل يمكن للمستخدم فتح تبويب المهام الموكلة (مستقبل أو موكِّل)؟"""
    return can_access_tasks_delegated(profile) or can_delegate_tasks(profile)


def can_access_any_tasks(profile) -> bool:
    """هل يملك المستخدم أي صلاحية من صلاحيات قائمة المهام الأربع؟"""
    return (
        can_access_tasks_personal(profile)
        or can_access_tasks_automated(profile)
        or can_access_tasks_delegated(profile)
        or can_delegate_tasks(profile)
    )


def can_access_executive_dashboard(profile) -> bool:
    """صلاحية لوحة المتابعة الصباحية / المهام التلقائية (executive_dashboard أو tasks_automated)."""
    return can_access_tasks_automated(profile)


def can_view_material_anomalies(profile) -> bool:
    """صلاحية عرض واستلام إشعارات رقابة الخامات والانحرافات (material_anomaly_alerts / resolve / manage_permissions / Sudo)."""
    profile = _unwrap_profile(profile)
    if profile is None:
        return False
    if _is_sudo_or_admin_profile(profile):
        return True
    has_perm = getattr(profile, 'has_perm', None)
    if not callable(has_perm):
        return False
    return bool(
        has_perm(MATERIAL_ANOMALY_ALERTS_PERM_KEY)
        or has_perm(MATERIAL_ANOMALY_RESOLVE_PERM_KEY)
    )


def can_resolve_material_anomalies(profile) -> bool:
    """صلاحية اعتماد/تجاهل أو التراجع أو التصحيح اليدوي لانحرافات الخامات (material_anomaly_resolve / manage_permissions / Sudo)."""
    profile = _unwrap_profile(profile)
    if profile is None:
        return False
    if _is_sudo_or_admin_profile(profile):
        return True
    has_perm = getattr(profile, 'has_perm', None)
    return bool(callable(has_perm) and has_perm(MATERIAL_ANOMALY_RESOLVE_PERM_KEY))


def can_confirm_accessories_ready(profile) -> bool:
    """صلاحية تأكيد جاهزية إكسسوارات الموديل للمكن (confirm_accessories_ready / manage_permissions / Sudo)."""
    profile = _unwrap_profile(profile)
    if profile is None:
        return False
    if _is_sudo_or_admin_profile(profile):
        return True
    has_perm = getattr(profile, 'has_perm', None)
    return bool(callable(has_perm) and has_perm(CONFIRM_ACCESSORIES_READY_PERM_KEY))


def can_perform_fabric_cycle_count(profile) -> bool:
    """صلاحية إجراء واعتماد الجرد الفعلي لمخزن القماش (fabric_cycle_count / manage_permissions / Sudo)."""
    profile = _unwrap_profile(profile)
    if profile is None:
        return False
    if _is_sudo_or_admin_profile(profile):
        return True
    has_perm = getattr(profile, 'has_perm', None)
    return bool(callable(has_perm) and has_perm(FABRIC_CYCLE_COUNT_PERM_KEY))


def can_perform_accessory_cycle_count(profile) -> bool:
    """صلاحية إجراء واعتماد الجرد الفعلي لمخزن الإكسسوارات (accessory_cycle_count / manage_permissions / Sudo)."""
    profile = _unwrap_profile(profile)
    if profile is None:
        return False
    if _is_sudo_or_admin_profile(profile):
        return True
    has_perm = getattr(profile, 'has_perm', None)
    return bool(callable(has_perm) and has_perm(ACCESSORY_CYCLE_COUNT_PERM_KEY))


def can_view_model_costing_profitability(profile) -> bool:
    """صلاحية عليا مستقلة لتقرير التكلفة والربحية للموديلات — مفعّلة افتراضياً للـ sudo فقط."""
    if profile is None:
        return False
    if hasattr(profile, 'user_profile'):
        profile = getattr(profile, 'user_profile', None)
        if profile is None:
            return False
    if getattr(profile, 'is_sudo', False) or str(getattr(profile, 'username', '') or '').lower() == 'sudo':
        return True
    has_perm = getattr(profile, 'has_perm', None)
    if not callable(has_perm):
        return False
    return bool(has_perm(VIEW_MODEL_COSTING_PROFITABILITY_PERM_KEY))


def user_has_hr_access(profile) -> bool:
    """هل يملك المستخدم صلاحية الموارد البشرية (أو sudo) لعرض معلّقات الـ HR؟"""
    if profile is None:
        return False
    if getattr(profile, 'is_sudo', False) or str(getattr(profile, 'username', '') or '').lower() == 'sudo':
        return True
    has_perm = getattr(profile, 'has_perm', None)
    if not callable(has_perm):
        return False
    if has_perm('can_manage_hr') or has_perm('manage_permissions'):
        return True
    return any(bool(has_perm(key)) for key in HR_PERM_KEYS)


class CanAccessExecutiveDashboard(permissions.BasePermission):
    """يتحقق من صلاحية لوحة المتابعة الصباحية / المهام التلقائية (executive_dashboard / tasks_automated)."""
    message = 'ليس لديك صلاحية الوصول إلى المهام التلقائية (لوحة المتابعة الصباحية).'

    def has_permission(self, request, view):
        profile = resolve_profile_from_request(request)
        if profile is None:
            return False
        request.user_profile = profile
        return can_access_executive_dashboard(profile)


class CanAccessTasksPersonal(permissions.BasePermission):
    """يتحقق من صلاحية المهام الشخصية (tasks_personal)."""
    message = 'ليس لديك صلاحية الوصول إلى المهام الشخصية.'

    def has_permission(self, request, view):
        profile = resolve_profile_from_request(request)
        if profile is None:
            return False
        request.user_profile = profile
        return can_access_tasks_personal(profile)


class CanAccessDelegatedTasks(permissions.BasePermission):
    """يتحقق من صلاحية استقبال أو توكيل المهام الموكلة (tasks_delegated / tasks_delegate)."""
    message = 'ليس لديك صلاحية الوصول إلى المهام الموكلة.'

    def has_permission(self, request, view):
        profile = resolve_profile_from_request(request)
        if profile is None:
            return False
        request.user_profile = profile
        return can_access_delegated_tasks_tab(profile)


class CanDelegateTasks(permissions.BasePermission):
    """يتحقق من صلاحية توكيل وإدارة المهام الموكلة (tasks_delegate)."""
    message = 'ليس لديك صلاحية توكيل المهام وإدارتها.'

    def has_permission(self, request, view):
        profile = resolve_profile_from_request(request)
        if profile is None:
            return False
        request.user_profile = profile
        return can_delegate_tasks(profile)


class CanRequireTaskApproval(permissions.BasePermission):
    """يتحقق من الصلاحية العليا لاشتراط اعتماد الموكِّل قبل إغلاق المهام الموكلة (tasks_require_approval)."""
    message = 'ليس لديك صلاحية اشتراط اعتماد الموكِّل قبل إغلاق المهمة (مخصصة للإدارة العليا).'

    def has_permission(self, request, view):
        profile = resolve_profile_from_request(request)
        if profile is None:
            return False
        request.user_profile = profile
        return can_require_task_approval(profile)


class CanAccessAnyTasks(permissions.BasePermission):
    """يتحقق من امتلاك أي صلاحية من صلاحيات قائمة المهام."""
    message = 'ليس لديك صلاحية الوصول إلى قائمة المهام.'

    def has_permission(self, request, view):
        profile = resolve_profile_from_request(request)
        if profile is None:
            return False
        request.user_profile = profile
        return can_access_any_tasks(profile)


class CanViewMaterialAnomalies(permissions.BasePermission):
    """يتحقق من صلاحية عرض واستلام إشعارات رقابة الخامات والانحرافات."""
    message = 'ليس لديك صلاحية الوصول إلى شاشة رقابة الخامات والانحرافات.'

    def has_permission(self, request, view):
        profile = resolve_profile_from_request(request)
        if profile is None:
            return False
        request.user_profile = profile
        return can_view_material_anomalies(profile)


class CanResolveMaterialAnomalies(permissions.BasePermission):
    """يتحقق من صلاحية اعتماد وتصحيح انحرافات الخامات."""
    message = 'ليس لديك صلاحية اعتماد أو تصحيح انحرافات الخامات (material_anomaly_resolve).'

    def has_permission(self, request, view):
        profile = resolve_profile_from_request(request)
        if profile is None:
            return False
        request.user_profile = profile
        return can_resolve_material_anomalies(profile)


class CanConfirmAccessoriesReady(permissions.BasePermission):
    """يتحقق من صلاحية تأكيد جاهزية إكسسوارات الموديل للمكن (confirm_accessories_ready)."""
    message = 'ليس لديك صلاحية تأكيد جاهزية إكسسوارات الموديل للمكن (confirm_accessories_ready).'

    def has_permission(self, request, view):
        profile = resolve_profile_from_request(request)
        if profile is None:
            return False
        request.user_profile = profile
        return can_confirm_accessories_ready(profile)


class CanPerformFabricCycleCount(permissions.BasePermission):
    """يتحقق من صلاحية إجراء واعتماد الجرد الفعلي لمخزن القماش (fabric_cycle_count)."""
    message = 'ليس لديك صلاحية إجراء أو عرض الجرد الفعلي لمخزن القماش (fabric_cycle_count).'

    def has_permission(self, request, view):
        profile = resolve_profile_from_request(request)
        if profile is None:
            return False
        request.user_profile = profile
        return can_perform_fabric_cycle_count(profile)


class CanPerformAccessoryCycleCount(permissions.BasePermission):
    """يتحقق من صلاحية إجراء واعتماد الجرد الفعلي لمخزن الإكسسوارات (accessory_cycle_count)."""
    message = 'ليس لديك صلاحية إجراء أو عرض الجرد الفعلي لمخزن الإكسسوارات (accessory_cycle_count).'

    def has_permission(self, request, view):
        profile = resolve_profile_from_request(request)
        if profile is None:
            return False
        request.user_profile = profile
        return can_perform_accessory_cycle_count(profile)


class CanViewModelCostingProfitability(permissions.BasePermission):
    """يتحقق من الصلاحية العليا لتقرير التكلفة والربحية للموديلات (view_model_costing_profitability)."""
    message = 'ليس لديك الصلاحية العليا للاطلاع على تقرير التكلفة والربحية للموديلات.'

    def has_permission(self, request, view):
        profile = resolve_profile_from_request(request)
        if profile is None:
            return False
        request.user_profile = profile
        return can_view_model_costing_profitability(profile)


def user_has_accounting_access(user) -> bool:
    """
    دالة مساعدة مركزية لصلاحية الوصول لقسم الحسابات وتفاصيل سجلاته في AuditLog:
    تُرجع True فقط لحساب sudo أو من يملك إحدى صلاحيات قسم الحسابات المستقلة.
    """
    if user is None:
        return False
    # دعم تمرير request أو UserProfile بأمان.
    if hasattr(user, 'user_profile'):
        user = getattr(user, 'user_profile', None)
        if user is None:
            return False
    if getattr(user, 'is_sudo', False) or str(getattr(user, 'username', '') or '').lower() == 'sudo':
        return True
    has_perm = getattr(user, 'has_perm', None)
    if not callable(has_perm):
        return False
    return any(bool(has_perm(key)) for key in ACCOUNTING_PERM_KEYS)


def can_access_accounting_customers(profile) -> bool:
    """صلاحية إدارة حسابات العملاء (accounting_customers) — مفعّلة افتراضياً للـ sudo فقط."""
    if profile is None:
        return False
    if getattr(profile, 'is_sudo', False) or str(getattr(profile, 'username', '') or '').lower() == 'sudo':
        return True
    return bool(profile.has_perm(ACCOUNTING_CUSTOMERS_PERM_KEY))


def can_access_accounting_invoices(profile) -> bool:
    """صلاحية إنشاء وعرض وطباعة الفواتير (accounting_invoices) — مفعّلة افتراضياً للـ sudo فقط."""
    if profile is None:
        return False
    if getattr(profile, 'is_sudo', False) or str(getattr(profile, 'username', '') or '').lower() == 'sudo':
        return True
    return bool(profile.has_perm(ACCOUNTING_INVOICES_PERM_KEY))


def can_cancel_accounting_invoice(profile) -> bool:
    """صلاحية إلغاء الفواتير وإرجاع المخزون التام (accounting_cancel_invoice) — مفعّلة افتراضياً للـ sudo فقط."""
    if profile is None:
        return False
    if getattr(profile, 'is_sudo', False) or str(getattr(profile, 'username', '') or '').lower() == 'sudo':
        return True
    return bool(profile.has_perm(ACCOUNTING_CANCEL_INVOICE_PERM_KEY))


def can_manage_accounting_admin(profile) -> bool:
    """
    صلاحية الإدارة العليا لقسم الحسابات:
    تقفيل/إدارة المواسم، تعديل إعداد أيام تنبيه الشيكات، وحذف الأسماء من القائمة السوداء.
    متاحة لمن يملك `accounting_cancel_invoice` أو `manage_permissions` أو `sudo`.
    """
    profile = _unwrap_profile(profile)
    if profile is None:
        return False
    if _is_sudo_or_admin_profile(profile):
        return True
    return can_cancel_accounting_invoice(profile)


class CanAccessAccounting(permissions.BasePermission):
    """يتحقق من امتلاك أي صلاحية من صلاحيات قسم الحسابات (عملاء / فواتير / إلغاء أو sudo)."""
    message = 'ليس لديك صلاحية الوصول إلى قسم الحسابات.'

    def has_permission(self, request, view):
        profile = resolve_profile_from_request(request)
        if profile is None:
            return False
        request.user_profile = profile
        return user_has_accounting_access(profile)


class CanAccessAccountingCustomers(permissions.BasePermission):
    """يتحقق من صلاحية إدارة حسابات العملاء (accounting_customers)."""
    message = 'ليس لديك صلاحية الوصول إلى حسابات العملاء.'

    def has_permission(self, request, view):
        profile = resolve_profile_from_request(request)
        if profile is None:
            return False
        request.user_profile = profile
        return can_access_accounting_customers(profile)


class CanAccessAccountingInvoices(permissions.BasePermission):
    """يتحقق من صلاحية إنشاء وعرض وطباعة الفواتير (accounting_invoices)."""
    message = 'ليس لديك صلاحية الوصول إلى قسم الفواتير.'

    def has_permission(self, request, view):
        profile = resolve_profile_from_request(request)
        if profile is None:
            return False
        request.user_profile = profile
        return can_access_accounting_invoices(profile)


class CanCancelAccountingInvoice(permissions.BasePermission):
    """يتحقق من صلاحية إلغاء الفواتير وإرجاع المخزون التام (accounting_cancel_invoice)."""
    message = 'ليس لديك صلاحية إلغاء الفواتير.'

    def has_permission(self, request, view):
        profile = resolve_profile_from_request(request)
        if profile is None:
            return False
        request.user_profile = profile
        return can_cancel_accounting_invoice(profile)


class CanManageAccountingAdmin(permissions.BasePermission):
    """يتحقق من صلاحية الإدارة العليا للحسابات (تقفيل/إدارة المواسم، إعداد تنبيه الشيكات، حذف القائمة السوداء)."""
    message = 'هذه العملية الحساسة تتطلب صلاحية الإدارة العليا للحسابات.'

    def has_permission(self, request, view):
        profile = resolve_profile_from_request(request)
        if profile is None:
            return False
        request.user_profile = profile
        return can_manage_accounting_admin(profile)


class CanAccessAccountingCustomersOrAdmin(permissions.BasePermission):
    """يتحقق من صلاحية حسابات العملاء أو الإدارة العليا للحسابات (مثلاً معاينة تقفيل الموسم)."""
    message = 'ليس لديك صلاحية الاطلاع على معاينة أرصدة العملاء وتقفيل الموسم.'

    def has_permission(self, request, view):
        profile = resolve_profile_from_request(request)
        if profile is None:
            return False
        request.user_profile = profile
        return can_access_accounting_customers(profile) or can_manage_accounting_admin(profile)


def can_manage_factories(profile) -> bool:
    """هل يملك المستخدم صلاحية إنشاء/تعديل/حذف المصانع والبراندات؟"""
    if profile is None:
        return False
    if profile.is_sudo or (profile.username or '').lower() == 'sudo':
        return True
    return bool(
        profile.has_perm('manage_permissions')
        or profile.has_perm('edit_header_settings')
        or profile.has_perm('manage_suppliers')
    )


class CanManageFactories(permissions.BasePermission):
    """قراءة المصانع متاحة لكل المستخدمين المسجلين؛ التعديل محصور بالإدارة/الإعدادات."""
    message = 'ليس لديك صلاحية إدارة المصانع / البراندات.'

    def has_permission(self, request, view):
        profile = resolve_profile_from_request(request)
        if profile is None:
            return False
        request.user_profile = profile
        if request.method in permissions.SAFE_METHODS:
            return True
        return can_manage_factories(profile)


def can_access_dozens_packing(profile) -> bool:
    """صلاحية قسم الدست المستقلة (dozens_packing) — مفعّلة افتراضياً للـ sudo."""
    if profile is None:
        return False
    if profile.is_sudo or (profile.username or '').lower() == 'sudo':
        return True
    return bool(
        profile.has_perm(DOZENS_PACKING_PERM_KEY)
        or profile.has_perm('manage_permissions')
    )


class CanAccessDozensPacking(permissions.BasePermission):
    """يتحقق من صلاحية الوصول والتشغيل لقسم الدست (dozens_packing)."""
    message = 'ليس لديك صلاحية الوصول إلى قسم الدست.'

    def has_permission(self, request, view):
        profile = resolve_profile_from_request(request)
        if profile is None:
            return False
        request.user_profile = profile
        return can_access_dozens_packing(profile)


def can_access_finished_goods_warehouse(profile) -> bool:
    """صلاحية مخزن الإنتاج التام المستقلة (finished_goods_warehouse) — مفعّلة افتراضياً للـ sudo."""
    if profile is None:
        return False
    if profile.is_sudo or (profile.username or '').lower() == 'sudo':
        return True
    return bool(
        profile.has_perm(FINISHED_GOODS_WAREHOUSE_PERM_KEY)
        or profile.has_perm('manage_permissions')
    )


class CanAccessFinishedGoodsWarehouse(permissions.BasePermission):
    """يتحقق من صلاحية الوصول لمخزن الإنتاج التام (finished_goods_warehouse)."""
    message = 'ليس لديك صلاحية الوصول إلى مخزن الإنتاج التام.'

    def has_permission(self, request, view):
        profile = resolve_profile_from_request(request)
        if profile is None:
            return False
        request.user_profile = profile
        return can_access_finished_goods_warehouse(profile)


def can_manage_finished_goods_prices(profile) -> bool:
    """صلاحية تسجيل وتعديل أسعار القطع في مخزن الإنتاج التام."""
    if profile is None:
        return False
    if profile.is_sudo or (profile.username or '').lower() == 'sudo':
        return True
    return bool(
        profile.has_perm(MANAGE_FINISHED_GOODS_PRICES_PERM_KEY)
        or profile.has_perm('manage_permissions')
    )


def can_view_finished_goods_prices(profile) -> bool:
    """صلاحية عرض أسعار وإجمالي قيمة مخزن الإنتاج التام."""
    if profile is None:
        return False
    if can_manage_finished_goods_prices(profile):
        return True
    return bool(
        profile.has_perm('view_assembly_prices')
        or profile.has_perm('edit_assembly_prices')
    )


def can_access_model_secondary_requirements(profile, require_edit: bool = False) -> bool:
    """
    صلاحية قسم المتطلبات الثانوية للموديلات (التصوير / ورق التصوير / الباركود / الكروت):
    - مفعّلة لـ sudo والإدارة (`manage_permissions`)
    - ومفعّلة لمن يملك صلاحية `model_secondary_requirements`
    - كما تُمنح تلقائياً لمن يملك صلاحية الأسمبلي والإنتاج (`assembly_packaging_edit` للتعديل، أو `assembly_packaging_view`/`readiness_*` للعرض).
    """
    if profile is None:
        return False
    if profile.is_sudo or (profile.username or '').lower() == 'sudo':
        return True
    if profile.has_perm(MODEL_SECONDARY_REQUIREMENTS_PERM_KEY) or profile.has_perm('manage_permissions'):
        return True
    if require_edit:
        return bool(profile.has_perm('assembly_packaging_edit'))
    return bool(
        profile.has_perm('assembly_packaging_view')
        or profile.has_perm('assembly_packaging_edit')
        or profile.has_perm('models_tracking_view')
        or profile.has_perm('models_tracking_edit')
        or any(profile.has_perm(k) for k in READINESS_PERM_KEYS)
    )


class CanAccessModelSecondaryRequirements(permissions.BasePermission):
    """يتحقق من صلاحية الوصول والتعديل لقسم المتطلبات الثانوية للموديلات."""
    message = 'ليس لديك صلاحية الوصول إلى قسم المتطلبات الثانوية للموديلات.'

    def has_permission(self, request, view):
        profile = resolve_profile_from_request(request)
        if profile is None:
            return False
        request.user_profile = profile
        require_edit = request.method not in permissions.SAFE_METHODS
        return can_access_model_secondary_requirements(profile, require_edit=require_edit)


def can_rollback_model_stage(profile) -> bool:
    """
    صلاحية مستقلة لصفحة سجل المراحل والتراجع (History / Undo):
    تُفعّل افتراضياً للإدارة العليا (sudo) فقط أو لمن مُنح صلاحية model_stage_rollback صراحةً.
    """
    if profile is None:
        return False
    if profile.is_sudo or (profile.username or '').lower() == 'sudo':
        return True
    return bool(profile.has_perm(MODEL_STAGE_ROLLBACK_PERM_KEY))


class CanRollbackModelStage(permissions.BasePermission):
    """يتحقق من صلاحية سجل المراحل والتراجع (model_stage_rollback)."""
    message = 'ليس لديك صلاحية التراجع عن مراحل الموديلات (History / Undo).'

    def has_permission(self, request, view):
        profile = resolve_profile_from_request(request)
        if profile is None:
            return False
        request.user_profile = profile
        return can_rollback_model_stage(profile)


def can_view_previous_models(profile) -> bool:
    """
    هل يملك المستخدم صلاحية عرض الموديلات السابقة / المنتهية؟
    صلاحية القسم وحدها لا تمنح ذلك تلقائياً — يلزم previous_models_view أو manage_permissions أو sudo.
    """
    if profile is None:
        return False
    if profile.is_sudo or (profile.username or '').lower() == 'sudo':
        return True
    return bool(
        profile.has_perm(PREVIOUS_MODELS_PERM_KEY)
        or profile.has_perm('manage_permissions')
    )


class CanViewPreviousModels(permissions.BasePermission):
    """يتحقق من صلاحية عرض الموديلات السابقة / المنتهية (previous_models_view)."""
    message = 'ليس لديك صلاحية عرض الموديلات السابقة أو المنتهية.'

    def has_permission(self, request, view):
        profile = resolve_profile_from_request(request)
        if profile is None:
            return False
        request.user_profile = profile
        return can_view_previous_models(profile)


def resolve_profile_from_request(request):
    """
    Resolve the authenticated UserProfile from a Bearer token or X-Auth-Token.

    X-User-Username is intentionally NOT trusted here: it is client-controlled and
    using it as an identity source allowed full impersonation (including sudo).
    """
    profile = getattr(request, 'user_profile', None)
    if profile is not None:
        return profile

    token = ''
    auth_header = request.headers.get('Authorization', '')
    if auth_header.startswith('Bearer '):
        token = auth_header[7:].strip()
    if not token:
        token = request.headers.get('X-Auth-Token', '').strip()
    if not token:
        return None

    return UserProfile.objects.select_related('role').filter(
        auth_token=token, is_active=True
    ).first()


class IsAuthenticatedProfile(permissions.BasePermission):
    """Requires a valid session token (Bearer / X-Auth-Token). Fails closed."""
    message = 'مطلوب تسجيل الدخول للوصول إلى هذه البيانات.'

    def has_permission(self, request, view):
        profile = resolve_profile_from_request(request)
        if profile is None:
            return False
        request.user_profile = profile
        return True

# ---------------------------------------------------------------------------
# Per-tab HR permissions.
# A viewset declares ``required_hr_section = '<key>'`` to demand one specific
# HR permission. Viewsets without it accept ANY of the HR permissions.
# The legacy master permission 'can_manage_hr' (and 'manage_permissions')
# still grants every HR tab for backward compatibility.
# ---------------------------------------------------------------------------
HR_SECTION_PERM_MAP = {
    'jobs': 'hr_jobs',
    'employees': 'hr_employees',
    'attendance': 'hr_attendance',
    'rules': 'hr_rules',
    'loans': 'hr_loans',
    'penalties': 'hr_penalties',
    'payroll': 'hr_payroll',
    'reports': 'hr_reports',
}

# ---------------------------------------------------------------------------
# Per-stage Model Readiness permissions (جاهزية الموديلات — 6 مراحل مستقلة).
# ---------------------------------------------------------------------------
READINESS_STAGE_PERM_MAP = {
    'print': 'readiness_print',
    'sewing': 'readiness_sewing',
    'finishing': 'readiness_finishing',
    'ironing': 'readiness_ironing',
    'packaging': 'readiness_packaging',
    'dest': 'readiness_dest',
}


class CanAccessModelReadiness(permissions.BasePermission):
    """Enforces independent stage-level access to Model Readiness views."""

    def has_permission(self, request, view):
        profile = resolve_profile_from_request(request)
        if profile is None:
            return False
        request.user_profile = profile
        if profile.is_sudo or profile.username.lower() == 'sudo':
            return True
        required_stage = getattr(view, 'required_readiness_stage', None)
        if required_stage:
            perm_key = READINESS_STAGE_PERM_MAP.get(required_stage, required_stage)
            return profile.has_perm(perm_key)
        return any(profile.has_perm(key) for key in READINESS_PERM_KEYS)

class HasDynamicSectionPermission(permissions.BasePermission):
    """
    Enforces section access dynamically based on UserProfile and assigned Role.
    Sudo bypasses all checks.
    """
    section_perm_map = {
        'fabric': 'fabric_warehouse_view',
        'accessories': 'accessories_warehouse_view',
        'production_wh': 'production_warehouse_view',
        'purchase_requests': 'purchase_requests_view',
        'design': 'design_view',
        'cutting': 'cutting_view',
        'printing': 'printing_view',
        'qc': 'qc_view',
        'sewing': 'sewing_view',
        'assembly_packaging': 'assembly_packaging_view',
        'tracking': 'models_tracking_view',
        'reports': 'reports_view',
    }

    def has_permission(self, request, view):
        profile = resolve_profile_from_request(request)
        if profile is None:
            return False
        request.user_profile = profile

        if profile.is_sudo or profile.username.lower() == 'sudo':
            return True

        required_section = getattr(view, 'required_section', None)
        if not required_section:
            return True

        # Both reads and writes require the matching section permission. All
        # cross-section data the UI needs is delivered by /state/ (which applies
        # its own per-section filtering), so a section endpoint must never leak
        # its data to users who cannot open that section.
        perm_field = self.section_perm_map.get(required_section, required_section)
        edit_field = perm_field.replace('_view', '_edit')
        # القراءة: تكفي صلاحية العرض أو صلاحية التعديل (صلاحية التعديل تمنح
        # قراءة القسم أيضاً — نفس منطق الواجهة).
        if request.method in permissions.SAFE_METHODS:
            return profile.has_perm(perm_field) or profile.has_perm(edit_field)
        # أي طلب كتابة (POST / PUT / PATCH / DELETE) يتطلب صلاحية التعديل صراحةً.
        # صلاحية "رؤية فقط" لا تسمح بالإضافة أو التعديل أو الحذف.
        return profile.has_perm(edit_field)


class CanManageCatalog(permissions.BasePermission):
    """
    Shared catalog data (sizes / suppliers / workshops).

    Reads are available to every authenticated user because several screens
    (packaging, warehouses, sewing, print orders) display these lists. Writes
    require the management permission declared by the view in
    ``required_manage_perm`` (or the master 'manage_permissions' permission).
    """

    message = 'ليس لديك صلاحية تعديل بيانات الإعدادات الأساسية.'

    def has_permission(self, request, view):
        profile = resolve_profile_from_request(request)
        if profile is None:
            return False
        request.user_profile = profile

        if profile.is_sudo or profile.username.lower() == 'sudo':
            return True
        if request.method in permissions.SAFE_METHODS:
            return True

        manage_perm = getattr(view, 'required_manage_perm', None)
        if not manage_perm:
            return False
        return profile.has_perm(manage_perm) or profile.has_perm('manage_permissions')


def _is_sudo_profile(profile) -> bool:
    return bool(
        profile is not None
        and (
            getattr(profile, 'is_sudo', False)
            or str(getattr(profile, 'username', '') or '').lower() == 'sudo'
        )
    )


class CanViewFabricPrices(permissions.BasePermission):
    def has_permission(self, request, view):
        profile = resolve_profile_from_request(request)
        if not profile:
            return False
        request.user_profile = profile
        if _is_sudo_profile(profile):
            return True
        return bool(
            profile.has_perm('view_fabric_prices')
            or profile.has_perm('edit_fabric_prices')
        )


class CanViewAccessoryPrices(permissions.BasePermission):
    def has_permission(self, request, view):
        profile = resolve_profile_from_request(request)
        if not profile:
            return False
        request.user_profile = profile
        if _is_sudo_profile(profile):
            return True
        return bool(
            profile.has_perm('view_accessory_prices')
            or profile.has_perm('edit_accessory_prices')
        )


class CanViewPrintingCosts(permissions.BasePermission):
    def has_permission(self, request, view):
        profile = resolve_profile_from_request(request)
        if not profile:
            return False
        request.user_profile = profile
        if _is_sudo_profile(profile):
            return True
        return bool(
            profile.has_perm('view_printing_prices')
            or profile.has_perm('edit_printing_prices')
        )


class CanViewSewingPrices(permissions.BasePermission):
    def has_permission(self, request, view):
        profile = resolve_profile_from_request(request)
        if not profile:
            return False
        request.user_profile = profile
        if _is_sudo_profile(profile):
            return True
        return bool(
            profile.has_perm('view_sewing_prices')
            or profile.has_perm('edit_sewing_prices')
        )


class CanViewAssemblyPrices(permissions.BasePermission):
    def has_permission(self, request, view):
        profile = resolve_profile_from_request(request)
        if not profile:
            return False
        request.user_profile = profile
        if _is_sudo_profile(profile):
            return True
        return bool(
            profile.has_perm('view_assembly_prices')
            or profile.has_perm('edit_assembly_prices')
        )


class CanSendWhatsApp(permissions.BasePermission):
    def has_permission(self, request, view):
        profile = resolve_profile_from_request(request)
        if not profile:
            return False
        request.user_profile = profile
        if _is_sudo_profile(profile):
            return True
        return bool(profile.has_perm('send_whatsapp_requests'))


class CanManageHR(permissions.BasePermission):
    """
    Enforces access to the Human Resources (HR) section.

    * If the view declares ``required_hr_section`` (jobs/employees/attendance/
      rules/loans/penalties/payroll), only that specific permission is accepted.
    * Otherwise ANY of the seven granular HR permissions is accepted.
    * The legacy master permissions 'can_manage_hr' and 'manage_permissions'
      grant every HR tab.

    Sudo users bypass the check (handled by has_perm). The profile is resolved
    from a Bearer token / X-Auth-Token only (never from X-User-Username).
    """

    def has_permission(self, request, view):
        profile = getattr(request, 'user_profile', None)
        if profile is None:
            profile = self._resolve_profile(request)
        if profile is None:
            # Fail closed: never grant HR access to an unauthenticated caller.
            return False

        if profile.is_sudo or profile.username.lower() == 'sudo':
            return True

        # Legacy master permissions grant every HR tab.
        if profile.has_perm('can_manage_hr') or profile.has_perm('manage_permissions'):
            return True

        required_section = getattr(view, 'required_hr_section', None)
        if required_section:
            # الـ views تعلن القسم بصيغة 'loans'/'penalties' بينما مفاتيح الصلاحيات
            # هي 'hr_loans'/'hr_penalties' — نوحّدها قبل أي مقارنة، وإلا صارت
            # قيود القراءة أدناه مجرد كود ميت لا يُنفَّذ أبداً.
            perm_key = HR_SECTION_PERM_MAP.get(required_section, required_section)
            if profile.has_perm(perm_key):
                return True
            # إجراء إعادة تطبيق القواعد يمكن استدعاؤه من شاشة "القواعد العامة" (hr_rules)
            # أو من شاشة "سجل الحضور" (hr_attendance).
            if getattr(view, 'action', None) == 'reapply_rules' and (
                profile.has_perm('hr_rules') or profile.has_perm('hr_attendance')
            ):
                return True
            # قراءة البيانات المساندة (وظائف/موظفين/إعدادات) متاحة لأي تبويب HR
            # حتى تعمل شاشات السلف/الجزاءات/المرتبات بشكل صحيح، لكن بيانات
            # السلف/الجزاءات المالية نفسها لا تُقرأ إلا من التبويبات المخوّلة بها.
            if request.method in permissions.SAFE_METHODS:
                if perm_key == 'hr_payroll':
                    # بيانات المرتبات والمكافآت الفورية سرية بالكامل ولا تُقرأ إلا بصلاحية hr_payroll صراحةً.
                    return False
                if perm_key == 'hr_loans':
                    return any(profile.has_perm(k) for k in ('hr_loans', 'hr_payroll', 'hr_reports'))
                if perm_key == 'hr_penalties':
                    return any(profile.has_perm(k) for k in ('hr_penalties', 'hr_loans', 'hr_payroll', 'hr_reports'))
                if any(profile.has_perm(key) for key in HR_PERM_KEYS):
                    return True
            return False

        return any(profile.has_perm(perm_key) for perm_key in HR_PERM_KEYS)

    @staticmethod
    def _resolve_profile(request):
        # Token-only resolution (X-User-Username is never trusted).
        return resolve_profile_from_request(request)
