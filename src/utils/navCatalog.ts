import {
  LayoutDashboard,
  Layers,
  Sparkles,
  PackageOpen,
  Boxes,
  ShoppingCart,
  Palette,
  Scissors,
  Search,
  Printer,
  Shirt,
  Flame,
  Package,
  PackageCheck,
  FileText,
  BarChart3,
  Users,
  Clock,
  Scale,
  Wallet,
  Settings,
  History,
  RotateCcw,
  Camera,
  UserCheck,
  Receipt,
  ListTodo,
  TrendingUp,
  Factory,
  Activity,
  ClipboardCheck,
  Calculator,
  CalendarRange,
  CreditCard,
  Banknote,
  BadgePercent,
  Folder
} from 'lucide-react';
import {
  CardsLayoutConfig,
  CardsLayoutGroup,
  CardsLayoutItem,
  HRSectionKey,
  ReadinessStageKey,
  SystemSectionKey
} from '../types';

export interface CanonicalNavGroupMeta {
  id: string;
  title: string;
  icon: any;
  iconColor: string;
  iconBg: string;
  order: number;
  aliases?: string[];
}

export const CANONICAL_NAV_GROUPS: CanonicalNavGroupMeta[] = [
  {
    id: 'grp-core',
    title: 'الرئيسية',
    icon: LayoutDashboard,
    iconColor: 'text-indigo-600 dark:text-[#8ab4f8]',
    iconBg: 'bg-indigo-50 dark:bg-[#28292c]',
    order: 0,
    aliases: ['الرئيسية']
  },
  {
    id: 'grp-production',
    title: 'التصنيع',
    icon: Factory,
    iconColor: 'text-indigo-600 dark:text-[#8ab4f8]',
    iconBg: 'bg-indigo-50 dark:bg-[#28292c]',
    order: 1,
    aliases: ['التصنيع', 'التصنيع ومتابعة الإنتاج']
  },
  {
    id: 'grp-production-control',
    title: 'متابعة الإنتاج',
    icon: Activity,
    iconColor: 'text-teal-600 dark:text-teal-400',
    iconBg: 'bg-teal-50 dark:bg-teal-950/40',
    order: 2,
    aliases: ['متابعة الإنتاج']
  },
  {
    id: 'grp-finishing',
    title: 'التشطيب والتغليف',
    icon: Boxes,
    iconColor: 'text-orange-600 dark:text-orange-400',
    iconBg: 'bg-orange-50 dark:bg-orange-950/40',
    order: 3,
    aliases: ['التشطيب والتغليف']
  },
  {
    id: 'grp-readiness',
    title: 'جاهزية الموديلات',
    icon: ClipboardCheck,
    iconColor: 'text-emerald-600 dark:text-emerald-400',
    iconBg: 'bg-emerald-50 dark:bg-emerald-950/40',
    order: 4,
    aliases: ['جاهزية الموديلات']
  },
  {
    id: 'grp-warehouses',
    title: 'قسم المخازن',
    icon: Package,
    iconColor: 'text-blue-600 dark:text-blue-400',
    iconBg: 'bg-blue-50 dark:bg-blue-950/40',
    order: 5,
    aliases: ['قسم المخازن', 'المخازن']
  },
  {
    id: 'grp-accounting',
    title: 'الحسابات',
    icon: Calculator,
    iconColor: 'text-emerald-600 dark:text-emerald-400',
    iconBg: 'bg-emerald-50 dark:bg-emerald-950/40',
    order: 6,
    aliases: ['الحسابات']
  },
  {
    id: 'grp-hr',
    title: 'الموارد البشرية (HR)',
    icon: Users,
    iconColor: 'text-purple-600 dark:text-purple-400',
    iconBg: 'bg-purple-50 dark:bg-purple-950/40',
    order: 7,
    aliases: ['الموارد البشرية (HR)', 'الموارد البشرية']
  },
  {
    id: 'grp-admin',
    title: 'الإدارة والإعدادات',
    icon: Settings,
    iconColor: 'text-slate-700 dark:text-[#c4c7c5]',
    iconBg: 'bg-slate-100 dark:bg-[#28292c]',
    order: 8,
    aliases: ['الإدارة والإعدادات', 'الإعدادات', 'الإعدادات العامة']
  }
];

const CANONICAL_GROUP_BY_ID = new Map<string, CanonicalNavGroupMeta>(
  CANONICAL_NAV_GROUPS.map((g) => [g.id, g])
);

export function getCanonicalNavGroupMeta(
  groupId: string,
  groupTitle?: string
): CanonicalNavGroupMeta {
  const byId = CANONICAL_GROUP_BY_ID.get(groupId);
  if (byId) return byId;
  const normalizedTitle = String(groupTitle || '').trim();
  if (normalizedTitle) {
    const byAlias = CANONICAL_NAV_GROUPS.find(
      (g) => g.title === normalizedTitle || g.aliases?.includes(normalizedTitle)
    );
    if (byAlias) return byAlias;
  }
  return {
    id: groupId,
    title: normalizedTitle || 'مجموعة مخصصة',
    icon: Folder,
    iconColor: 'text-indigo-600 dark:text-[#8ab4f8]',
    iconBg: 'bg-indigo-50 dark:bg-[#28292c]',
    order: 50
  };
}

export interface NavSectionDef {
  id: string;
  label: string;
  subtitle: string;
  defaultGroupId: string;
  defaultGroupTitle: string;
  defaultGroupIcon?: any;
  canonicalOrder?: number;
  icon: any;
  iconColor: string;
  iconBg: string;
  borderHover: string;
  alertCount?: number;
}

export interface NavPermissionCheckers {
  isSudo: boolean;
  hasPermission: (
    module: SystemSectionKey | 'warehouse' | 'design' | 'cutting' | 'qc' | 'reports',
    requireEdit?: boolean
  ) => boolean;
  hasAssemblyPackagingAccess: (requireEdit?: boolean) => boolean;
  canAccessReadinessStage: (stage: ReadinessStageKey) => boolean;
  canManageHR: () => boolean;
  canAccessHRSection: (section: HRSectionKey) => boolean;
  canAccessSettings: () => boolean;
  canViewAuditLogs: () => boolean;
  canRollbackModelStage?: () => boolean;
  canAccessModelSecondaryRequirements?: () => boolean;
  canAccessDozensPacking?: () => boolean;
  canAccessFinishedGoodsWarehouse?: () => boolean;
  canAccessAccountingCustomers?: () => boolean;
  canAccessAccountingInvoices?: () => boolean;
  canAccessAccounting?: () => boolean;
  canAccessExecutiveDashboard?: () => boolean;
  canAccessTasksHub?: () => boolean;
  canViewModelCostingProfitability?: () => boolean;
  purchaseAlertCount?: number;
  chequeAlertCount?: number;
}

export function getAuthorizedNavSections(perms: NavPermissionCheckers): NavSectionDef[] {
  const {
    isSudo,
    hasPermission,
    hasAssemblyPackagingAccess,
    canAccessReadinessStage,
    canManageHR,
    canAccessHRSection,
    canAccessSettings,
    canViewAuditLogs,
    canRollbackModelStage,
    canAccessModelSecondaryRequirements,
    canAccessDozensPacking,
    canAccessFinishedGoodsWarehouse,
    canAccessAccountingCustomers,
    canAccessAccountingInvoices,
    canAccessAccounting,
    canAccessExecutiveDashboard,
    canAccessTasksHub,
    canViewModelCostingProfitability,
    purchaseAlertCount = 0,
    chequeAlertCount = 0
  } = perms;

  const hrAllowed = canManageHR();

  const all: Array<NavSectionDef & { isVisible: boolean }> = [
    // الرئيسية
    {
      id: 'tasks',
      label: 'قائمة المهام',
      subtitle: 'المهام الموكلة، التنبيهات التلقائية للمصنع، وقائمة المهام الشخصية',
      defaultGroupId: 'grp-core',
      defaultGroupTitle: 'الرئيسية',
      icon: ListTodo,
      iconColor: 'text-indigo-600 dark:text-[#8ab4f8]',
      iconBg: 'bg-indigo-50',
      borderHover: 'hover:border-indigo-400 dark:hover:border-[#8ab4f8]',
      isVisible: Boolean(canAccessTasksHub ? canAccessTasksHub() : canAccessExecutiveDashboard?.())
    },
    {
      id: 'dashboard',
      label: 'الرئيسية',
      subtitle: 'لوحة المتابعة السريعة وملخص حالة المصنع',
      defaultGroupId: 'grp-core',
      defaultGroupTitle: 'الرئيسية',
      icon: LayoutDashboard,
      iconColor: 'text-slate-700 dark:text-[#c4c7c5]',
      iconBg: 'bg-slate-100',
      borderHover: 'hover:border-slate-400 dark:hover:border-[#8ab4f8]',
      isVisible: true
    },

    // التصنيع
    {
      id: 'design',
      label: 'التصميم',
      subtitle: 'إنشاء الموديلات وخطط القماش والإكسسوارات',
      defaultGroupId: 'grp-production',
      defaultGroupTitle: 'التصنيع',
      icon: Palette,
      iconColor: 'text-slate-800 dark:text-[#e3e3e3]',
      iconBg: 'bg-slate-100',
      borderHover: 'hover:border-slate-400 dark:hover:border-[#8ab4f8]',
      isVisible: hasPermission('design')
    },
    {
      id: 'cutting',
      label: 'القص',
      subtitle: 'تسجيل الفرشات والألوان وكميات القص الفعلية',
      defaultGroupId: 'grp-production',
      defaultGroupTitle: 'التصنيع',
      icon: Scissors,
      iconColor: 'text-rose-600 dark:text-rose-400',
      iconBg: 'bg-rose-50',
      borderHover: 'hover:border-rose-400 dark:hover:border-rose-400/70',
      isVisible: hasPermission('cutting')
    },
    {
      id: 'model_secondary_requirements',
      label: 'المتطلبات الثانوية للموديلات',
      subtitle: 'التصوير، الباركود، والكروت لكل موديل',
      defaultGroupId: 'grp-production',
      defaultGroupTitle: 'التصنيع',
      icon: Camera,
      iconColor: 'text-indigo-600 dark:text-[#8ab4f8]',
      iconBg: 'bg-indigo-50',
      borderHover: 'hover:border-indigo-400 dark:hover:border-[#8ab4f8]',
      isVisible: Boolean(canAccessModelSecondaryRequirements?.())
    },
    {
      id: 'unified_model_cards',
      label: 'بطاقة الموديل الشاملة',
      subtitle: 'عرض تفصيلي موحّد لمراحل وحركة كل موديل',
      defaultGroupId: 'grp-production',
      defaultGroupTitle: 'التصنيع',
      icon: FileText,
      iconColor: 'text-violet-600 dark:text-violet-400',
      iconBg: 'bg-violet-50',
      borderHover: 'hover:border-violet-400 dark:hover:border-violet-400/70',
      isVisible: hasPermission('models_tracking') || hasPermission('reports') || isSudo
    },
    {
      id: 'reports',
      label: 'التقارير والإحصائيات',
      subtitle: 'تقارير الأداء والإنتاج والسرعة والتكاليف',
      defaultGroupId: 'grp-production',
      defaultGroupTitle: 'التصنيع',
      icon: BarChart3,
      iconColor: 'text-amber-600 dark:text-amber-400',
      iconBg: 'bg-amber-50',
      borderHover: 'hover:border-amber-400 dark:hover:border-amber-400/70',
      isVisible: hasPermission('reports') || isSudo
    },

    // متابعة الإنتاج
    {
      id: 'qc',
      label: 'قسم الفرز',
      subtitle: 'العد والفرز قبل الطباعة وبعد الطباعة وبعد المكن',
      defaultGroupId: 'grp-production-control',
      defaultGroupTitle: 'متابعة الإنتاج',
      icon: Search,
      iconColor: 'text-purple-600 dark:text-purple-400',
      iconBg: 'bg-purple-50',
      borderHover: 'hover:border-purple-400 dark:hover:border-purple-400/70',
      isVisible: hasPermission('qc')
    },
    {
      id: 'printing',
      label: 'قسم الطباعة',
      subtitle: 'إرسال واستلام تشغيلات المطابع والتطريز',
      defaultGroupId: 'grp-production-control',
      defaultGroupTitle: 'متابعة الإنتاج',
      icon: Printer,
      iconColor: 'text-teal-600 dark:text-teal-400',
      iconBg: 'bg-teal-50',
      borderHover: 'hover:border-teal-400 dark:hover:border-teal-400/70',
      isVisible: hasPermission('printing') || hasPermission('reports')
    },
    {
      id: 'sewing',
      label: 'قسم المكن',
      subtitle: 'تشغيل ورش المكن والخياطة والاستلام الجزئي والكلي',
      defaultGroupId: 'grp-production-control',
      defaultGroupTitle: 'متابعة الإنتاج',
      icon: Shirt,
      iconColor: 'text-emerald-600 dark:text-emerald-400',
      iconBg: 'bg-emerald-50',
      borderHover: 'hover:border-emerald-400 dark:hover:border-emerald-400/70',
      isVisible: hasPermission('sewing')
    },

    // التشطيب والتغليف (4 صفحات مستقلة: التشطيب، المكواة، التعبئة والتغليف، الدست)
    {
      id: 'finishing',
      label: 'التشطيب',
      subtitle: 'تسجيل دخول وخروج قطع الموديلات من ورش التشطيب',
      defaultGroupId: 'grp-finishing',
      defaultGroupTitle: 'التشطيب والتغليف',
      icon: Sparkles,
      iconColor: 'text-purple-600 dark:text-purple-400',
      iconBg: 'bg-purple-50',
      borderHover: 'hover:border-purple-400 dark:hover:border-purple-400/70',
      isVisible: hasAssemblyPackagingAccess()
    },
    {
      id: 'ironing',
      label: 'المكواة',
      subtitle: 'متابعة دخول واستلام قطع الموديلات من قسم المكواة',
      defaultGroupId: 'grp-finishing',
      defaultGroupTitle: 'التشطيب والتغليف',
      icon: Flame,
      iconColor: 'text-rose-600 dark:text-rose-400',
      iconBg: 'bg-rose-50',
      borderHover: 'hover:border-rose-400 dark:hover:border-rose-400/70',
      isVisible: hasAssemblyPackagingAccess()
    },
    {
      id: 'packing',
      label: 'التعبئة والتغليف',
      subtitle: 'تعبئة وتغليف الموديلات وخصم خامات التشغيل تلقائياً',
      defaultGroupId: 'grp-finishing',
      defaultGroupTitle: 'التشطيب والتغليف',
      icon: Package,
      iconColor: 'text-emerald-600 dark:text-emerald-400',
      iconBg: 'bg-emerald-50',
      borderHover: 'hover:border-emerald-400 dark:hover:border-emerald-400/70',
      isVisible: hasAssemblyPackagingAccess()
    },
    {
      id: 'dozens',
      label: 'الدست',
      subtitle: 'تصنيع الدست وطباعة ورقة الدست وتغذية مخزن الإنتاج التام',
      defaultGroupId: 'grp-finishing',
      defaultGroupTitle: 'التشطيب والتغليف',
      icon: PackageCheck,
      iconColor: 'text-indigo-600 dark:text-[#8ab4f8]',
      iconBg: 'bg-indigo-50',
      borderHover: 'hover:border-indigo-400 dark:hover:border-[#8ab4f8]',
      isVisible: Boolean(canAccessDozensPacking?.())
    },

    // جاهزية الموديلات
    {
      id: 'readiness_print',
      label: 'جاهزية المطابع',
      subtitle: 'متابعة جاهزية الموديلات لمرحلة المطابع',
      defaultGroupId: 'grp-readiness',
      defaultGroupTitle: 'جاهزية الموديلات',
      icon: Printer,
      iconColor: 'text-teal-600 dark:text-teal-400',
      iconBg: 'bg-teal-50',
      borderHover: 'hover:border-teal-400 dark:hover:border-teal-400/70',
      isVisible: canAccessReadinessStage('print')
    },
    {
      id: 'readiness_sewing',
      label: 'جاهزية المكن',
      subtitle: 'متابعة جاهزية الموديلات لمرحلة المكن',
      defaultGroupId: 'grp-readiness',
      defaultGroupTitle: 'جاهزية الموديلات',
      icon: Shirt,
      iconColor: 'text-emerald-600 dark:text-emerald-400',
      iconBg: 'bg-emerald-50',
      borderHover: 'hover:border-emerald-400 dark:hover:border-emerald-400/70',
      isVisible: canAccessReadinessStage('sewing')
    },
    {
      id: 'readiness_finishing',
      label: 'جاهزية التشطيب',
      subtitle: 'متابعة جاهزية الموديلات لمرحلة التشطيب',
      defaultGroupId: 'grp-readiness',
      defaultGroupTitle: 'جاهزية الموديلات',
      icon: Sparkles,
      iconColor: 'text-purple-600 dark:text-purple-400',
      iconBg: 'bg-purple-50',
      borderHover: 'hover:border-purple-400 dark:hover:border-purple-400/70',
      isVisible: canAccessReadinessStage('finishing')
    },
    {
      id: 'readiness_ironing',
      label: 'جاهزية المكواة',
      subtitle: 'متابعة جاهزية الموديلات لمرحلة المكواة',
      defaultGroupId: 'grp-readiness',
      defaultGroupTitle: 'جاهزية الموديلات',
      icon: Flame,
      iconColor: 'text-rose-600 dark:text-rose-400',
      iconBg: 'bg-rose-50',
      borderHover: 'hover:border-rose-400 dark:hover:border-rose-400/70',
      isVisible: canAccessReadinessStage('ironing')
    },
    {
      id: 'readiness_packaging',
      label: 'جاهزية التغليف',
      subtitle: 'متابعة جاهزية الموديلات لمرحلة التغليف',
      defaultGroupId: 'grp-readiness',
      defaultGroupTitle: 'جاهزية الموديلات',
      icon: Package,
      iconColor: 'text-orange-600 dark:text-orange-400',
      iconBg: 'bg-orange-50',
      borderHover: 'hover:border-orange-400 dark:hover:border-orange-400/70',
      isVisible: canAccessReadinessStage('packaging')
    },
    {
      id: 'readiness_dest',
      label: 'جاهزية الدَست',
      subtitle: 'متابعة جاهزية الموديلات لمرحلة الدَست',
      defaultGroupId: 'grp-readiness',
      defaultGroupTitle: 'جاهزية الموديلات',
      icon: PackageCheck,
      iconColor: 'text-indigo-600 dark:text-[#8ab4f8]',
      iconBg: 'bg-indigo-50',
      borderHover: 'hover:border-indigo-400 dark:hover:border-[#8ab4f8]',
      isVisible: canAccessReadinessStage('dest')
    },

    // قسم المخازن
    {
      id: 'warehouse',
      label: 'مخزن القماش',
      subtitle: 'الأصناف والألوان والأرصدة وحركات الوارد والصادر',
      defaultGroupId: 'grp-warehouses',
      defaultGroupTitle: 'قسم المخازن',
      icon: Layers,
      iconColor: 'text-blue-600 dark:text-blue-400',
      iconBg: 'bg-blue-50',
      borderHover: 'hover:border-blue-400 dark:hover:border-blue-400/70',
      isVisible: hasPermission('fabric_warehouse')
    },
    {
      id: 'accessories_warehouse',
      label: 'مخزن الإكسسوارات',
      subtitle: 'الإكسسوارات والمستلزمات والمحجوز والنواقص',
      defaultGroupId: 'grp-warehouses',
      defaultGroupTitle: 'قسم المخازن',
      icon: Sparkles,
      iconColor: 'text-pink-600 dark:text-pink-400',
      iconBg: 'bg-pink-50',
      borderHover: 'hover:border-pink-400 dark:hover:border-pink-400/70',
      isVisible: hasPermission('accessories_warehouse')
    },
    {
      id: 'packaging_materials',
      label: 'خامات التشغيل والأمبالاج',
      subtitle: 'الأكياس والكرتون والشماعات وخامات التعبئة',
      defaultGroupId: 'grp-warehouses',
      defaultGroupTitle: 'قسم المخازن',
      icon: PackageOpen,
      iconColor: 'text-orange-600 dark:text-orange-400',
      iconBg: 'bg-orange-50',
      borderHover: 'hover:border-orange-400 dark:hover:border-orange-400/70',
      isVisible: hasAssemblyPackagingAccess()
    },
    {
      id: 'finished_goods',
      label: 'مخزن الإنتاج التام',
      subtitle: 'أرصدة الإنتاج التام بالقطع والدست وأسعار القطع وأرقام الفَرَش',
      defaultGroupId: 'grp-warehouses',
      defaultGroupTitle: 'قسم المخازن',
      icon: Boxes,
      iconColor: 'text-emerald-600 dark:text-emerald-400',
      iconBg: 'bg-emerald-50',
      borderHover: 'hover:border-emerald-400 dark:hover:border-emerald-400/70',
      isVisible: Boolean(canAccessFinishedGoodsWarehouse?.())
    },
    {
      id: 'production_warehouse',
      label: 'أرشيف مخزن الإنتاج',
      subtitle: 'الأرشيف العام للموديلات المكتملة وجرد الأطقم',
      defaultGroupId: 'grp-warehouses',
      defaultGroupTitle: 'قسم المخازن',
      icon: Boxes,
      iconColor: 'text-indigo-600 dark:text-[#8ab4f8]',
      iconBg: 'bg-indigo-50',
      borderHover: 'hover:border-indigo-400 dark:hover:border-[#8ab4f8]',
      isVisible: hasPermission('production_warehouse')
    },
    {
      id: 'purchase_requests',
      label: 'طلبات الشراء',
      subtitle: 'طلبات النواقص والمشتريات ومتابعة الموردين',
      defaultGroupId: 'grp-warehouses',
      defaultGroupTitle: 'قسم المخازن',
      icon: ShoppingCart,
      iconColor: 'text-amber-600 dark:text-amber-400',
      iconBg: 'bg-amber-50',
      borderHover: 'hover:border-amber-400 dark:hover:border-amber-400/70',
      alertCount: purchaseAlertCount,
      isVisible: hasPermission('purchase_requests')
    },

    // الحسابات
    {
      id: 'accounting_customers',
      label: 'حسابات العملاء',
      subtitle: 'إدارة العملاء ونسب الخصم وإجمالي الفواتير لكل عميل',
      defaultGroupId: 'grp-accounting',
      defaultGroupTitle: 'الحسابات',
      icon: UserCheck,
      iconColor: 'text-emerald-600 dark:text-emerald-400',
      iconBg: 'bg-emerald-50',
      borderHover: 'hover:border-emerald-400 dark:hover:border-emerald-400/70',
      isVisible: Boolean(canAccessAccountingCustomers?.())
    },
    {
      id: 'accounting_invoices',
      label: 'الفواتير',
      subtitle: 'إنشاء فواتير المبيعات بالكيبورد السريع وخصم المخزن التام وطباعة الفواتير',
      defaultGroupId: 'grp-accounting',
      defaultGroupTitle: 'الحسابات',
      icon: Receipt,
      iconColor: 'text-emerald-700 dark:text-emerald-400',
      iconBg: 'bg-emerald-50',
      borderHover: 'hover:border-emerald-400 dark:hover:border-emerald-400/70',
      isVisible: Boolean(canAccessAccountingInvoices?.())
    },
    {
      id: 'accounting_payments',
      label: 'الدفعات والتحصيلات',
      subtitle: 'تسجيل دفعات وتحصيلات جماعية سريعة للمحصّل وسجل الدفعات وكشوف التحصيل',
      defaultGroupId: 'grp-accounting',
      defaultGroupTitle: 'الحسابات',
      icon: Banknote,
      iconColor: 'text-emerald-600 dark:text-emerald-400',
      iconBg: 'bg-emerald-50',
      borderHover: 'hover:border-emerald-400 dark:hover:border-emerald-400/70',
      isVisible: Boolean(
        canAccessAccounting
          ? canAccessAccounting()
          : canAccessAccountingCustomers?.() || canAccessAccountingInvoices?.()
      )
    },
    {
      id: 'accounting_cheques',
      label: 'الشيكات',
      subtitle: 'محفظة الشيكات، التظهير، تنبيهات الاستحقاق، الشيكات المرتدة وقائمة التحذير',
      defaultGroupId: 'grp-accounting',
      defaultGroupTitle: 'الحسابات',
      icon: CreditCard,
      iconColor: 'text-emerald-600 dark:text-emerald-400',
      iconBg: 'bg-emerald-50',
      borderHover: 'hover:border-emerald-400 dark:hover:border-emerald-400/70',
      alertCount: chequeAlertCount,
      isVisible: Boolean(
        canAccessAccounting
          ? canAccessAccounting()
          : canAccessAccountingCustomers?.() || canAccessAccountingInvoices?.()
      )
    },
    {
      id: 'accounting_discounts',
      label: 'الخصومات والتسويات',
      subtitle: 'حاسبة المحاكاة What-If، إشعارات الخصم بأثر رجعي، كسر الموسم وجرد الموديلات، والعيديات الموسمية',
      defaultGroupId: 'grp-accounting',
      defaultGroupTitle: 'الحسابات',
      icon: BadgePercent,
      iconColor: 'text-emerald-600 dark:text-emerald-400',
      iconBg: 'bg-emerald-50',
      borderHover: 'hover:border-emerald-400 dark:hover:border-emerald-400/70',
      isVisible: Boolean(
        canAccessAccounting
          ? canAccessAccounting()
          : canAccessAccountingCustomers?.() || canAccessAccountingInvoices?.()
      )
    },
    {
      id: 'accounting_seasons',
      label: 'المواسم وتقفيل الأرصدة',
      subtitle: 'إدارة المواسم المالية وتقفيل المواسم وأرشفتها وترحيل أرصدة العملاء',
      defaultGroupId: 'grp-accounting',
      defaultGroupTitle: 'الحسابات',
      icon: CalendarRange,
      iconColor: 'text-emerald-600 dark:text-emerald-400',
      iconBg: 'bg-emerald-50',
      borderHover: 'hover:border-emerald-400 dark:hover:border-emerald-400/70',
      isVisible: Boolean(
        canAccessAccounting
          ? canAccessAccounting()
          : canAccessAccountingCustomers?.() || canAccessAccountingInvoices?.()
      )
    },
    {
      id: 'model_costing',
      label: 'تقرير التكلفة والربحية',
      subtitle: 'تحليل تكلفة القماش والإكسسوار والطباعة والمكن وهامش الربح لكل موديل (صلاحية عليا)',
      defaultGroupId: 'grp-accounting',
      defaultGroupTitle: 'الحسابات',
      icon: TrendingUp,
      iconColor: 'text-amber-700 dark:text-amber-400',
      iconBg: 'bg-amber-50',
      borderHover: 'hover:border-amber-400 dark:hover:border-amber-400/70',
      isVisible: Boolean(canViewModelCostingProfitability?.())
    },

    // الموارد البشرية
    {
      id: 'hr_employees',
      label: 'الموظفين والوظائف',
      subtitle: 'ملفات موظفي المصنع والمسميات الوظيفية',
      defaultGroupId: 'grp-hr',
      defaultGroupTitle: 'الموارد البشرية (HR)',
      icon: Users,
      iconColor: 'text-purple-600 dark:text-purple-400',
      iconBg: 'bg-purple-50',
      borderHover: 'hover:border-purple-400 dark:hover:border-purple-400/70',
      isVisible: hrAllowed && (canAccessHRSection('employees') || canAccessHRSection('jobs'))
    },
    {
      id: 'hr_attendance',
      label: 'الحضور والانصراف',
      subtitle: 'متابعة البصمة والحضور وقواعد المواعيد',
      defaultGroupId: 'grp-hr',
      defaultGroupTitle: 'الموارد البشرية (HR)',
      icon: Clock,
      iconColor: 'text-purple-600 dark:text-purple-400',
      iconBg: 'bg-purple-50',
      borderHover: 'hover:border-purple-400 dark:hover:border-purple-400/70',
      isVisible: hrAllowed && (canAccessHRSection('attendance') || canAccessHRSection('rules'))
    },
    {
      id: 'hr_loans',
      label: 'السُلف والجزاءات',
      subtitle: 'إدارة السلف المالية والجزاءات والخصومات',
      defaultGroupId: 'grp-hr',
      defaultGroupTitle: 'الموارد البشرية (HR)',
      icon: Scale,
      iconColor: 'text-purple-600 dark:text-purple-400',
      iconBg: 'bg-purple-50',
      borderHover: 'hover:border-purple-400 dark:hover:border-purple-400/70',
      isVisible: hrAllowed && (canAccessHRSection('loans') || canAccessHRSection('penalties'))
    },
    {
      id: 'hr_payroll',
      label: 'المرتبات',
      subtitle: 'احتساب ومراجعة وصرف كشوف المرتبات الشهرية',
      defaultGroupId: 'grp-hr',
      defaultGroupTitle: 'الموارد البشرية (HR)',
      icon: Wallet,
      iconColor: 'text-purple-600 dark:text-purple-400',
      iconBg: 'bg-purple-50',
      borderHover: 'hover:border-purple-400 dark:hover:border-purple-400/70',
      isVisible: hrAllowed && canAccessHRSection('payroll')
    },
    {
      id: 'hr_reports',
      label: 'تقارير الموارد البشرية',
      subtitle: 'ملخصات الحضور والأداء والتقارير الشهرية',
      defaultGroupId: 'grp-hr',
      defaultGroupTitle: 'الموارد البشرية (HR)',
      icon: BarChart3,
      iconColor: 'text-purple-600 dark:text-purple-400',
      iconBg: 'bg-purple-50',
      borderHover: 'hover:border-purple-400 dark:hover:border-purple-400/70',
      isVisible: hrAllowed && (canAccessHRSection('reports') || canAccessHRSection('payroll'))
    },

    // الإدارة والإعدادات
    {
      id: 'settings',
      label: 'الإعدادات',
      subtitle: 'المستخدمون، الصلاحيات، الإعدادات العامة وتخصيص الواجهة',
      defaultGroupId: 'grp-admin',
      defaultGroupTitle: 'الإدارة والإعدادات',
      icon: Settings,
      iconColor: 'text-slate-700 dark:text-[#c4c7c5]',
      iconBg: 'bg-slate-100',
      borderHover: 'hover:border-slate-400 dark:hover:border-[#8ab4f8]',
      isVisible: canAccessSettings()
    },
    {
      id: 'logs',
      label: 'سجل التدقيق',
      subtitle: 'متابعة سجل العمليات والتعديلات داخل النظام',
      defaultGroupId: 'grp-admin',
      defaultGroupTitle: 'الإدارة والإعدادات',
      icon: History,
      iconColor: 'text-slate-700 dark:text-[#c4c7c5]',
      iconBg: 'bg-slate-100',
      borderHover: 'hover:border-slate-400 dark:hover:border-[#8ab4f8]',
      isVisible: canViewAuditLogs()
    },
    {
      id: 'model_history_undo',
      label: 'سجل المراحل والتراجع',
      subtitle: 'إرجاع الموديلات للمراحل السابقة (Ctrl+Z) ومراجعة سجل التراجعات الدائم',
      defaultGroupId: 'grp-admin',
      defaultGroupTitle: 'الإدارة والإعدادات',
      icon: RotateCcw,
      iconColor: 'text-rose-600 dark:text-rose-400',
      iconBg: 'bg-rose-50',
      borderHover: 'hover:border-rose-400 dark:hover:border-rose-400/70',
      isVisible: Boolean(canRollbackModelStage?.())
    }
  ];

  return all
    .filter((item) => item.isVisible)
    .map(({ isVisible: _v, ...rest }, idx) => ({
      ...rest,
      defaultGroupIcon: CANONICAL_GROUP_BY_ID.get(rest.defaultGroupId)?.icon,
      canonicalOrder: idx
    }));
}

/** بناء التخطيط الافتراضي المرتب بمجموعات للأقسام المصرح بها للمستخدم فقط. */
export function buildDefaultCardsLayout(authorizedSections: NavSectionDef[]): CardsLayoutConfig {
  const groupMap = new Map<string, CardsLayoutGroup>();
  for (const sec of authorizedSections) {
    let grp = groupMap.get(sec.defaultGroupId);
    if (!grp) {
      grp = {
        id: sec.defaultGroupId,
        title: sec.defaultGroupTitle,
        items: []
      };
      groupMap.set(sec.defaultGroupId, grp);
    }
    grp.items.push({
      kind: 'card',
      id: `card-${sec.id}`,
      tabId: sec.id
    });
  }
  return {
    version: 2,
    groups: Array.from(groupMap.values())
  };
}

/**
 * Checks whether a group represents the Admin/General Settings bucket where the
 * legacy reconciler erroneously dumped newly introduced sections.
 */
function isAdminOrFallbackGroup(grpId: string, grpTitle: string): boolean {
  const id = grpId.trim().toLowerCase();
  const title = grpTitle.trim();
  if (
    id === 'grp-admin' ||
    id === 'grp-general' ||
    id === 'system' ||
    id === 'settings' ||
    id === 'grp-settings'
  ) {
    return true;
  }
  return (
    title === 'الإدارة والإعدادات' ||
    title === 'الإعدادات العامة' ||
    title === 'الإعدادات' ||
    title === 'الأقسام العامة' ||
    title.includes('الإعدادات العامة')
  );
}

/**
 * Items belonging canonically to production/operations groups that were added
 * after early saved snapshots and erroneously auto-dumped into Admin/Settings.
 */
const SELF_HEAL_OPERATIONS_TAB_IDS = new Set<string>([
  'finishing',
  'ironing',
  'packing',
  'dozens',
  'assembly_packaging',
  'model_secondary_requirements',
  'unified_model_cards',
  'finished_goods',
  'model_costing',
  'tasks',
  'accounting_customers',
  'accounting_invoices',
  'accounting_payments',
  'accounting_cheques',
  'accounting_discounts',
  'accounting_seasons'
]);

/**
 * Finds the best existing group in `groups` matching a canonical group ID or its aliases.
 */
function findMatchingCanonicalGroup(
  groups: CardsLayoutGroup[],
  canonicalGroupId: string
): CardsLayoutGroup | undefined {
  const exact = groups.find((g) => g.id === canonicalGroupId);
  if (exact) return exact;

  const meta = CANONICAL_GROUP_BY_ID.get(canonicalGroupId);
  if (!meta) return undefined;

  const titles = new Set<string>([meta.title, ...(meta.aliases || [])]);
  return groups.find((g) => titles.has(g.title.trim()));
}

/**
 * Inserts a newly created canonical group at its natural position relative to
 * neighboring canonical groups already present in `groups`, never dumping it
 * at the very end past `grp-admin` unless it IS `grp-admin`.
 */
function insertCanonicalGroupAtNaturalPosition(
  groups: CardsLayoutGroup[],
  newGroup: CardsLayoutGroup
): void {
  const targetOrder = CANONICAL_GROUP_BY_ID.get(newGroup.id)?.order ?? 50;

  let insertIndex = groups.length;
  for (let i = 0; i < groups.length; i += 1) {
    const existingMeta = getCanonicalNavGroupMeta(groups[i].id, groups[i].title);
    if (existingMeta.order > targetOrder) {
      insertIndex = i;
      break;
    }
  }
  groups.splice(insertIndex, 0, newGroup);
}

/**
 * مطابقة ذكية للتخطيط المحفوظ مع الصلاحيات والهيكل الرسمي للمصنع:
 * 1) إزالة أي كارت قسم لم يعد مصرحاً به ومنع التكرار.
 * 2) إصلاح تلقائي (Self-Heal) لأي قسم إنتاج/تشطيب/عمليات تم إلقاؤه خطأً داخل «الإعدادات العامة».
 * 3) إدراج أي قسم جديد أو مصرح به تلقائياً داخل مجموعته الرسمية المطابقة، وإنشاء المجموعة
 *    الرسمية في موضعها الطبيعي إن لم تكن موجودة بعد — دون إلقاء أي عنصر في «الإعدادات العامة».
 */
export function reconcileCardsLayout(
  saved: CardsLayoutConfig | null | undefined,
  authorizedSections: NavSectionDef[]
): CardsLayoutConfig {
  if (!saved || !Array.isArray(saved.groups) || saved.groups.length === 0) {
    return buildDefaultCardsLayout(authorizedSections);
  }

  const sectionById = new Map<string, NavSectionDef>(authorizedSections.map((s) => [s.id, s]));
  const isLegacyLayout = Number(saved.version || 1) < 2;
  const savedGroupIds = new Set<string>(
    saved.groups
      .filter((g): g is CardsLayoutGroup => Boolean(g && typeof g === 'object'))
      .map((g) => String(g.id || ''))
  );

  const placedTabIds = new Set<string>();
  const cleanedGroups: CardsLayoutGroup[] = [];

  for (const grp of saved.groups) {
    if (!grp || typeof grp !== 'object') continue;
    const grpId = String(grp.id || `grp-${cleanedGroups.length + 1}`);
    const grpTitle = String(grp.title || 'مجموعة بدون اسم').trim() || 'مجموعة بدون اسم';
    const grpIsAdminFallback = isAdminOrFallbackGroup(grpId, grpTitle);
    const rawItems = Array.isArray(grp.items) ? grp.items : [];
    const cleanedItems: CardsLayoutItem[] = [];

    for (const item of rawItems) {
      if (!item || typeof item !== 'object') continue;
      if (item.kind === 'card') {
        const tabId = String(item.tabId || '');
        const canonicalSec = sectionById.get(tabId);
        if (!canonicalSec || placedTabIds.has(tabId)) continue;

        // Automatic Self-Heal: lift misplaced non-admin items erroneously dumped into Admin/Settings
        if (grpIsAdminFallback && canonicalSec.defaultGroupId !== 'grp-admin') {
          const canonicalGroupMissing = !savedGroupIds.has(canonicalSec.defaultGroupId);
          if (isLegacyLayout || (SELF_HEAL_OPERATIONS_TAB_IDS.has(tabId) && canonicalGroupMissing)) {
            continue;
          }
        }

        placedTabIds.add(tabId);
        cleanedItems.push({
          kind: 'card',
          id: String(item.id || `card-${tabId}`),
          tabId
        });
      } else if (item.kind === 'spacer') {
        cleanedItems.push({
          kind: 'spacer',
          id: String(item.id || `spacer-${Math.random().toString(36).slice(2, 8)}`)
        });
      } else if (item.kind === 'divider') {
        cleanedItems.push({
          kind: 'divider',
          id: String(item.id || `divider-${Math.random().toString(36).slice(2, 8)}`),
          label: typeof item.label === 'string' ? item.label : ''
        });
      }
    }

    cleanedGroups.push({
      id: grpId,
      title: grpTitle,
      items: cleanedItems
    });
  }

  // Place every missing or self-healed section into its matching canonical group
  const missingSections = authorizedSections.filter((s) => !placedTabIds.has(s.id));
  if (missingSections.length > 0) {
    if (cleanedGroups.length === 0) {
      return buildDefaultCardsLayout(authorizedSections);
    }

    for (const sec of missingSections) {
      let targetGroup = findMatchingCanonicalGroup(cleanedGroups, sec.defaultGroupId);
      if (!targetGroup) {
        const meta = CANONICAL_GROUP_BY_ID.get(sec.defaultGroupId);
        targetGroup = {
          id: sec.defaultGroupId,
          title: meta?.title || sec.defaultGroupTitle,
          items: []
        };
        insertCanonicalGroupAtNaturalPosition(cleanedGroups, targetGroup);
      }
      targetGroup.items.push({
        kind: 'card',
        id: `card-${sec.id}`,
        tabId: sec.id
      });
      placedTabIds.add(sec.id);
    }
  }

  return {
    version: 2,
    groups: cleanedGroups
  };
}
