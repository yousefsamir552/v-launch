import {
  LayoutDashboard,
  ListTodo,
  BarChart3,
  FileText,
  ClipboardCheck,
  LayoutGrid,
  Package,
  Layers,
  Sparkles,
  PackageOpen,
  Boxes,
  ShoppingCart,
  Factory,
  Palette,
  Scissors,
  Activity,
  Search,
  Printer,
  Shirt,
  Flame,
  PackageCheck,
  Camera,
  Calculator,
  Users,
  MessageSquare,
  Bell,
  RotateCcw,
  Settings,
  type LucideIcon
} from 'lucide-react';

export interface CustomIconDefinition {
  key: string;
  label: string;
  fallback: LucideIcon;
}

export interface CustomIconCategoryGroup {
  id: string;
  title: string;
  subtitle: string;
  icons: CustomIconDefinition[];
}

export const CUSTOM_ICON_CATEGORIES: CustomIconCategoryGroup[] = [
  {
    id: 'general',
    title: 'التنقل العام',
    subtitle: 'الشاشات الرئيسية ولوحات المتابعة والتقارير',
    icons: [
      { key: 'dashboard', label: 'الرئيسية', fallback: LayoutDashboard },
      { key: 'tasks', label: 'قائمة المهام', fallback: ListTodo },
      { key: 'reports', label: 'التقارير والإحصائيات', fallback: BarChart3 },
      { key: 'unified_cards', label: 'بطاقة الموديل الشاملة', fallback: FileText },
      { key: 'readiness', label: 'جاهزية الموديلات', fallback: ClipboardCheck },
      { key: 'nav_cards', label: 'صفحة كروت التنقل', fallback: LayoutGrid }
    ]
  },
  {
    id: 'warehouses',
    title: 'المخازن',
    subtitle: 'مخازن الخامات والأقمشة والإكسسوارات والإنتاج التام',
    icons: [
      { key: 'warehouses', label: 'قسم المخازن (المجموعة)', fallback: Package },
      { key: 'fabric_warehouse', label: 'مخزن القماش', fallback: Layers },
      { key: 'accessories_warehouse', label: 'مخزن الإكسسوارات', fallback: Sparkles },
      { key: 'packaging_materials', label: 'خامات التشغيل والأمبالاج', fallback: PackageOpen },
      { key: 'finished_goods', label: 'مخزن الإنتاج التام', fallback: Boxes },
      { key: 'production_warehouse', label: 'أرشيف مخزن الإنتاج', fallback: Boxes },
      { key: 'purchase_requests', label: 'طلبات الشراء', fallback: ShoppingCart }
    ]
  },
  {
    id: 'manufacturing',
    title: 'التصنيع',
    subtitle: 'مراحل خط الإنتاج من التصميم حتى الدست',
    icons: [
      { key: 'production', label: 'التصنيع (القائمة الرئيسية)', fallback: Factory },
      { key: 'design', label: 'التصميم', fallback: Palette },
      { key: 'cutting', label: 'القص', fallback: Scissors },
      { key: 'production_control', label: 'متابعة الإنتاج (المجموعة)', fallback: Activity },
      { key: 'qc', label: 'قسم الفرز', fallback: Search },
      { key: 'printing', label: 'قسم الطباعة', fallback: Printer },
      { key: 'sewing', label: 'قسم المكن', fallback: Shirt },
      { key: 'finishing_group', label: 'التشطيب والتغليف (المجموعة)', fallback: Boxes },
      { key: 'finishing', label: 'التشطيب', fallback: Sparkles },
      { key: 'ironing', label: 'المكواة', fallback: Flame },
      { key: 'packing', label: 'التعبئة والتغليف', fallback: Package },
      { key: 'dozens', label: 'الدست', fallback: PackageCheck },
      { key: 'secondary_requirements', label: 'المتطلبات الثانوية للموديلات', fallback: Camera }
    ]
  },
  {
    id: 'admin_tools',
    title: 'الإدارة والأدوات',
    subtitle: 'الحسابات، الموارد البشرية، أدوات التواصل والإعدادات',
    icons: [
      { key: 'accounting', label: 'الحسابات', fallback: Calculator },
      { key: 'hr', label: 'الموارد البشرية (HR)', fallback: Users },
      { key: 'chat', label: 'المحادثات الداخلية', fallback: MessageSquare },
      { key: 'notifications', label: 'التنبيهات والإشعارات', fallback: Bell },
      { key: 'search', label: 'البحث السريع (Cmd+K)', fallback: Search },
      { key: 'rollback', label: 'سجل المراحل والتراجع', fallback: RotateCcw },
      { key: 'settings', label: 'الإعدادات', fallback: Settings }
    ]
  }
];

/** تحويل معرف التبويب أو المجموعة في شريط التنقل إلى مفتاح الأيقونة المعتمد. */
export function navTabToIconKey(tabId: string): string {
  switch (tabId) {
    case 'warehouse':
      return 'fabric_warehouse';
    case 'warehouses_group':
      return 'warehouses';
    case 'production_control_group':
      return 'production_control';
    case 'readiness_group':
      return 'readiness';
    case 'unified_model_cards':
      return 'unified_cards';
    case 'model_secondary_requirements':
      return 'secondary_requirements';
    case 'model_history_undo':
      return 'rollback';
    case 'readiness_print':
      return 'printing';
    case 'readiness_sewing':
      return 'sewing';
    case 'readiness_finishing':
      return 'finishing';
    case 'readiness_ironing':
      return 'ironing';
    case 'readiness_packaging':
      return 'packing';
    case 'readiness_dest':
      return 'dozens';
    case 'accounting_customers':
    case 'accounting_invoices':
    case 'accounting_payments':
    case 'accounting_cheques':
    case 'accounting_discounts':
    case 'accounting_seasons':
    case 'model_costing':
      return 'accounting';
    case 'hr_employees':
    case 'hr_attendance':
    case 'hr_loans':
    case 'hr_payroll':
    case 'hr_reports':
      return 'hr';
    default:
      return tabId;
  }
}
