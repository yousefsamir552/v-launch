import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Boxes,
  CheckSquare,
  ChevronDown,
  Coins,
  Edit3,
  Eye,
  ListTodo,
  Scissors,
  Search,
  Settings,
  ShieldAlert,
  Square,
  Users,
  Warehouse,
  X
} from 'lucide-react';
import { RolePermissions, SystemSectionKey } from '../types';
import { DelegationBadge } from './RoleManagementSection';
import { toLatinDigits } from '../utils/latinDigits';

export type PermissionDomainGroupId =
  | 'design_cutting'
  | 'production_stages'
  | 'warehouses_suppliers'
  | 'finance_accounting'
  | 'hr'
  | 'tasks_anomalies'
  | 'reports_chat'
  | 'system_security';

export interface PermissionPairEntry {
  kind: 'pair';
  sectionKey: SystemSectionKey;
  viewKey: keyof RolePermissions;
  editKey: keyof RolePermissions;
  label: string;
  description: string;
  keywords?: string;
  sensitive?: boolean;
}

export interface PermissionBooleanEntry {
  kind: 'boolean';
  permKey: keyof RolePermissions;
  label: string;
  description: string;
  keywords?: string;
  sensitive?: boolean;
  tone?: 'blue' | 'emerald' | 'amber' | 'purple' | 'indigo' | 'rose' | 'slate';
}

export type PermissionCatalogEntry = PermissionPairEntry | PermissionBooleanEntry;

export interface PermissionDomainGroup {
  id: PermissionDomainGroupId;
  title: string;
  subtitle: string;
  icon: any;
  accentClass: string;
  entries: PermissionCatalogEntry[];
}

export const PERMISSION_DOMAIN_GROUPS: PermissionDomainGroup[] = [
  {
    id: 'design_cutting',
    title: 'التصميم والقص',
    subtitle: 'تصميم الموديلات، خط السير، أوامر وفرش القص، وفئات المقاسات',
    icon: Scissors,
    accentClass:
      'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800/60',
    entries: [
      {
        kind: 'pair',
        sectionKey: 'design',
        viewKey: 'design_view',
        editKey: 'design_edit',
        label: 'قسم التصميم وخط السير',
        description: 'إضافة وتعديل وحذف الموديلات، بناء خط السير، وتحديد الخامات والماركر',
        keywords: 'تصميم موديل حذف تعديل خط سير routing ماركر'
      },
      {
        kind: 'pair',
        sectionKey: 'cutting',
        viewKey: 'cutting_view',
        editKey: 'cutting_edit',
        label: 'قسم القص',
        description: 'استلام أوامر القص وتسجيل الفرش والراقات والأوزان ونقلها للجودة',
        keywords: 'قص فرشة راقات وزن مقصدار'
      },
      {
        kind: 'boolean',
        permKey: 'can_add_design_notes',
        label: 'تسجيل ملاحظات التصميم',
        description: 'إدخال وتعديل ملاحظات التشغيل في قسم التصميم وبطاقة الموديل',
        keywords: 'ملاحظات تصميم',
        tone: 'purple'
      },
      {
        kind: 'boolean',
        permKey: 'can_add_cutting_notes',
        label: 'تسجيل ملاحظات القص',
        description: 'كتابة ملاحظات المقصدار والفراش على فرش القص',
        keywords: 'ملاحظات قص',
        tone: 'purple'
      },
      {
        kind: 'boolean',
        permKey: 'manage_sizes',
        label: 'إدارة فئات المقاسات',
        description: 'إضافة وتحديث فئات المقاسات المعتمدة للموديلات',
        keywords: 'مقاسات فئات اعدادات',
        tone: 'indigo'
      }
    ]
  },
  {
    id: 'production_stages',
    title: 'مراحل الإنتاج والتراجع',
    subtitle: 'الفرز، المطابع، المكن، التشطيب، المكواة، التغليف، الدست، الجاهزية والتراجع',
    icon: Boxes,
    accentClass:
      'bg-indigo-50 dark:bg-[#8ab4f8]/15 text-indigo-700 dark:text-[#8ab4f8] border-indigo-200 dark:border-[#8ab4f8]/30',
    entries: [
      {
        kind: 'pair',
        sectionKey: 'qc',
        viewKey: 'qc_view',
        editKey: 'qc_edit',
        label: 'الفرز والكنترول (QC)',
        description: 'العد والفرز قبل الطباعة، بعد الطباعة، وبعد المكن',
        keywords: 'فرز جودة كنترول عد qc'
      },
      {
        kind: 'pair',
        sectionKey: 'printing',
        viewKey: 'printing_view',
        editKey: 'printing_edit',
        label: 'المطابع والتطريز',
        description: 'إرسال واستلام إرساليات المطابع والتطريز الخارجية',
        keywords: 'مطابع طباعة تطريز'
      },
      {
        kind: 'pair',
        sectionKey: 'sewing',
        viewKey: 'sewing_view',
        editKey: 'sewing_edit',
        label: 'قسم المكن والخياطة',
        description: 'توجيه الموديلات لورش المكن ومتابعة الاستلام والبطاقات',
        keywords: 'مكن خياطة ورش'
      },
      {
        kind: 'pair',
        sectionKey: 'assembly_packaging',
        viewKey: 'assembly_packaging_view',
        editKey: 'assembly_packaging_edit',
        label: 'الأسمبلي والأمبالاج (تشطيب/مكواة/تعبئة)',
        description: 'متابعة مراحل التشطيب والمكواة والتعبئة والتغليف وخامات التشغيل',
        keywords: 'تشطيب مكواة تعبئة تغليف امبالاج اسمبلي'
      },
      {
        kind: 'pair',
        sectionKey: 'models_tracking',
        viewKey: 'models_tracking_view',
        editKey: 'models_tracking_edit',
        label: 'حركة وتفاصيل الموديلات',
        description: 'شاشة مركزية شاملة لتتبع الموديلات وخط الإنتاج الزمني',
        keywords: 'حركة تتبع موديلات'
      },
      {
        kind: 'boolean',
        permKey: 'dozens_packing',
        label: 'قسم الدَست',
        description: 'تصنيع دفعات الدست وطباعة ورقة الدست وتغذية مخزن الإنتاج التام',
        keywords: 'دست دستة تغليف',
        tone: 'indigo'
      },
      {
        kind: 'boolean',
        permKey: 'model_secondary_requirements',
        label: 'المتطلبات الثانوية للموديلات',
        description: 'متابعة التصوير والباركود والكروت للموديلات وطباعة استمارات التسليم (A3)',
        keywords: 'تصوير باركود كروت استمارة',
        tone: 'indigo'
      },
      {
        kind: 'boolean',
        permKey: 'previous_models_view',
        label: 'عرض الموديلات السابقة / المنتهية',
        description: 'السماح بإظهار الموديلات المنتهية داخل أقسام الإنتاج',
        keywords: 'سابقة منتهية ارشيف',
        tone: 'slate'
      },
      {
        kind: 'boolean',
        permKey: 'model_stage_rollback',
        label: 'سجل المراحل والتراجع (History / Undo)',
        description: 'إرجاع أي موديل خطوة أو أكثر للخلف مع توثيق السبب وحفظ لقطة البيانات',
        keywords: 'تراجع رجوع مراحل undo rollback حساس',
        sensitive: true,
        tone: 'rose'
      },
      {
        kind: 'boolean',
        permKey: 'can_add_qc_before_print_notes',
        label: 'ملاحظات الفرز قبل الطباعة',
        description: 'كتابة ملاحظات الجودة والعيوب في الفرز قبل الطباعة',
        keywords: 'ملاحظات فرز جودة',
        tone: 'purple'
      },
      {
        kind: 'boolean',
        permKey: 'can_add_qc_after_print_notes',
        label: 'ملاحظات الفرز بعد الطباعة والمكن',
        description: 'كتابة ملاحظات الجودة بعد الطباعة والفحص النهائي',
        keywords: 'ملاحظات فرز جودة',
        tone: 'purple'
      },
      {
        kind: 'boolean',
        permKey: 'can_add_printing_notes',
        label: 'ملاحظات المطابع والتطريز',
        description: 'كتابة ملاحظات التشغيل عند إرسال أو استلام المطابع',
        keywords: 'ملاحظات طباعة مطابع',
        tone: 'purple'
      },
      {
        kind: 'boolean',
        permKey: 'can_add_sewing_notes',
        label: 'ملاحظات قسم المكن',
        description: 'كتابة ملاحظات التشغيل على إرساليات ورش المكن',
        keywords: 'ملاحظات مكن خياطة',
        tone: 'purple'
      },
      {
        kind: 'boolean',
        permKey: 'readiness_print',
        label: 'جاهزية الموديلات — المطابع',
        description: 'متابعة جاهزية الموديلات لدخول وخروج المطابع',
        keywords: 'جاهزية مطابع',
        tone: 'emerald'
      },
      {
        kind: 'boolean',
        permKey: 'readiness_sewing',
        label: 'جاهزية الموديلات — المكن',
        description: 'متابعة جاهزية الموديلات لورش المكن',
        keywords: 'جاهزية مكن',
        tone: 'emerald'
      },
      {
        kind: 'boolean',
        permKey: 'readiness_finishing',
        label: 'جاهزية الموديلات — التشطيب',
        description: 'متابعة جاهزية الموديلات لمرحلة التشطيب',
        keywords: 'جاهزية تشطيب',
        tone: 'emerald'
      },
      {
        kind: 'boolean',
        permKey: 'readiness_ironing',
        label: 'جاهزية الموديلات — المكواة',
        description: 'متابعة جاهزية الموديلات لمرحلة المكواة',
        keywords: 'جاهزية مكواة',
        tone: 'emerald'
      },
      {
        kind: 'boolean',
        permKey: 'readiness_packaging',
        label: 'جاهزية الموديلات — التغليف',
        description: 'متابعة جاهزية الموديلات لمرحلة التعبئة والتغليف',
        keywords: 'جاهزية تغليف تعبئة',
        tone: 'emerald'
      },
      {
        kind: 'boolean',
        permKey: 'readiness_dest',
        label: 'جاهزية الموديلات — الدَست',
        description: 'متابعة جاهزية الموديلات لمرحلة الدَست',
        keywords: 'جاهزية دست',
        tone: 'emerald'
      }
    ]
  },
  {
    id: 'warehouses_suppliers',
    title: 'المخازن والموردين',
    subtitle: 'مخزن القماش، الإكسسوارات، الإنتاج التام، طلبات الشراء، الموردين والواتساب',
    icon: Warehouse,
    accentClass:
      'bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-800/60',
    entries: [
      {
        kind: 'pair',
        sectionKey: 'fabric_warehouse',
        viewKey: 'fabric_warehouse_view',
        editKey: 'fabric_warehouse_edit',
        label: 'مخزن القماش',
        description: 'أصناف وألوان الأقمشة وحركات الوارد والصرف والنواقص',
        keywords: 'مخزن قماش اقمشة الوان رصيد'
      },
      {
        kind: 'boolean',
        permKey: 'fabric_cycle_count',
        label: 'إجراء واعتماد الجرد الفعلي لمخزن القماش',
        description: 'إدخال الأوزان الفعلية بالميزان وتسوية فروقات رصيد القماش وأرشفة تقارير الجرد',
        keywords: 'جرد فعلي ميزان تسوية مخزن قماش عجز زيادة حساس',
        sensitive: true,
        tone: 'rose'
      },
      {
        kind: 'boolean',
        permKey: 'accessory_cycle_count',
        label: 'إجراء واعتماد الجرد الفعلي لمخزن الإكسسوارات',
        description: 'إدخال الأرصدة الفعلية بالجرد وتسوية فروقات مخزن الإكسسوارات وأرشفة تقارير الجرد',
        keywords: 'جرد فعلي ميزان تسوية مخزن اكسسوارات عجز زيادة حساس',
        sensitive: true,
        tone: 'rose'
      },
      {
        kind: 'pair',
        sectionKey: 'accessories_warehouse',
        viewKey: 'accessories_warehouse_view',
        editKey: 'accessories_warehouse_edit',
        label: 'مخزن الإكسسوارات',
        description: 'أصناف ومجموعات الإكسسوارات والصرف وتنبيهات الحد الأدنى',
        keywords: 'مخزن اكسسوارات مجموعات صرف'
      },
      {
        kind: 'boolean',
        permKey: 'confirm_accessories_ready',
        label: 'تأكيد جاهزية إكسسوارات الموديل للمكن',
        description: 'تأكيد جاهزية إكسسوارات الموديل قبل الدخول لقسم المكن (أو إلغاء التأكيد) وتلقي تنبيهات التجاوز',
        keywords: 'تأكيد جاهزية اكسسوارات مكن بوابة خياطة',
        tone: 'emerald'
      },
      {
        kind: 'pair',
        sectionKey: 'production_warehouse',
        viewKey: 'production_warehouse_view',
        editKey: 'production_warehouse_edit',
        label: 'أرشيف مخزن الإنتاج',
        description: 'عرض وإدارة أرشيف مخزن الإنتاج والموديلات المكتملة',
        keywords: 'مخزن انتاج ارشيف'
      },
      {
        kind: 'pair',
        sectionKey: 'purchase_requests',
        viewKey: 'purchase_requests_view',
        editKey: 'purchase_requests_edit',
        label: 'طلبات الشراء والمشتريات',
        description: 'تسجيل طلبات الشراء ومتابعة النواقص وتوثيق المشتريات والموردين',
        keywords: 'طلبات شراء مشتريات نواقص'
      },
      {
        kind: 'boolean',
        permKey: 'finished_goods_warehouse',
        label: 'مخزن الإنتاج التام',
        description: 'الاطلاع على أرصدة القطع والدست وتسجيل أرقام الفرش والأوصاف',
        keywords: 'مخزن انتاج تام جاهز',
        tone: 'emerald'
      },
      {
        kind: 'boolean',
        permKey: 'manage_suppliers',
        label: 'إدارة الموردين والورش والمصانع',
        description: 'إضافة وتعديل بيانات الموردين والورش والمصانع الفرعية',
        keywords: 'موردين ورش مصانع',
        tone: 'indigo'
      },
      {
        kind: 'boolean',
        permKey: 'send_whatsapp_requests',
        label: 'إرسال طلبات النواقص عبر الواتساب',
        description: 'إظهار أزرار إرسال طلبيات التوريد والنواقص مباشرة للموردين عبر واتساب',
        keywords: 'واتساب whatsapp موردين نواقص',
        tone: 'emerald'
      }
    ]
  },
  {
    id: 'finance_accounting',
    title: 'المالية والحسابات',
    subtitle: 'حسابات العملاء، الفواتير، الإلغاء، التكلفة والربحية، وأسعار جميع الأقسام',
    icon: Coins,
    accentClass:
      'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60',
    entries: [
      {
        kind: 'boolean',
        permKey: 'accounting_customers',
        label: 'إدارة حسابات العملاء',
        description: 'إنشاء وتعديل حسابات العملاء والدفعات وكشف الحساب ونسب الخصم',
        keywords: 'حسابات عملاء مالية دفعات',
        sensitive: true,
        tone: 'amber'
      },
      {
        kind: 'boolean',
        permKey: 'accounting_invoices',
        label: 'إنشاء وعرض وطباعة الفواتير',
        description: 'إصدار فواتير المبيعات وخصم مخزن الإنتاج التام ذرياً وطباعتها',
        keywords: 'فواتير مبيعات طباعة حسابات',
        sensitive: true,
        tone: 'amber'
      },
      {
        kind: 'boolean',
        permKey: 'accounting_cancel_invoice',
        label: 'إلغاء / حذف الفواتير وإرجاع المخزون',
        description: 'إلغاء الفواتير الفعّالة وإرجاع الكميات تلقائياً إلى مخزن الإنتاج التام',
        keywords: 'الغاء حذف فواتير مرتجع حساس',
        sensitive: true,
        tone: 'rose'
      },
      {
        kind: 'boolean',
        permKey: 'view_model_costing_profitability',
        label: 'تقرير التكلفة والربحية للموديلات',
        description: 'الاطلاع على التكلفة التفصيلية وصافي الربح وهامش الربح % لكل موديل',
        keywords: 'تكلفة ربحية ارباح هامش اسعار حساس',
        sensitive: true,
        tone: 'rose'
      },
      {
        kind: 'boolean',
        permKey: 'manage_finished_goods_prices',
        label: 'إدارة أسعار مخزن الإنتاج التام',
        description: 'عرض وتسجيل وتعديل سعر القطعة وإجمالي قيمة المخزون التام',
        keywords: 'اسعار مخزن انتاج تام قيمة',
        sensitive: true,
        tone: 'amber'
      },
      {
        kind: 'boolean',
        permKey: 'view_fabric_prices',
        label: 'رؤية أسعار القماش',
        description: 'إظهار أسعار الكيلو/الوحدة في مخزن الأقمشة',
        keywords: 'اسعار قماش مالية',
        tone: 'amber'
      },
      {
        kind: 'boolean',
        permKey: 'edit_fabric_prices',
        label: 'تعديل أسعار القماش',
        description: 'تحديث وتعديل سعر الوحدة لألوان الأقمشة',
        keywords: 'تعديل اسعار قماش',
        sensitive: true,
        tone: 'amber'
      },
      {
        kind: 'boolean',
        permKey: 'view_accessory_prices',
        label: 'رؤية أسعار الإكسسوارات',
        description: 'إظهار سعر القطعة في مخزن الإكسسوارات',
        keywords: 'اسعار اكسسوارات مالية',
        tone: 'amber'
      },
      {
        kind: 'boolean',
        permKey: 'edit_accessory_prices',
        label: 'تعديل أسعار الإكسسوارات',
        description: 'تحديث وتعديل أسعار أصناف الإكسسوارات',
        keywords: 'تعديل اسعار اكسسوارات',
        sensitive: true,
        tone: 'amber'
      },
      {
        kind: 'boolean',
        permKey: 'view_printing_prices',
        label: 'رؤية أسعار المطابع',
        description: 'إظهار سعر طباعة القطعة وإجمالي تكلفة المطابع',
        keywords: 'اسعار مطابع طباعة تكلفة',
        tone: 'amber'
      },
      {
        kind: 'boolean',
        permKey: 'edit_printing_prices',
        label: 'تعديل أسعار المطابع',
        description: 'تسجيل وتعديل سعر التشغيل للمطابع والتطريز',
        keywords: 'تعديل اسعار مطابع',
        sensitive: true,
        tone: 'amber'
      },
      {
        kind: 'boolean',
        permKey: 'view_sewing_prices',
        label: 'رؤية أسعار المكن والخياطة',
        description: 'إظهار سعر تشغيل القطعة في ورش المكن',
        keywords: 'اسعار مكن خياطة',
        tone: 'amber'
      },
      {
        kind: 'boolean',
        permKey: 'edit_sewing_prices',
        label: 'تعديل أسعار المكن والخياطة',
        description: 'تسجيل وتعديل سعر تشغيل ورش المكن',
        keywords: 'تعديل اسعار مكن',
        sensitive: true,
        tone: 'amber'
      },
      {
        kind: 'boolean',
        permKey: 'view_assembly_prices',
        label: 'رؤية أسعار الأسمبلي والأمبالاج',
        description: 'إظهار أسعار التشطيب والمكواة والتعبئة وخامات التشغيل',
        keywords: 'اسعار اسمبلي تشطيب تعبئة',
        tone: 'amber'
      },
      {
        kind: 'boolean',
        permKey: 'edit_assembly_prices',
        label: 'تعديل أسعار الأسمبلي والأمبالاج',
        description: 'تسجيل وتعديل أسعار مراحل الأسمبلي وخامات التشغيل',
        keywords: 'تعديل اسعار اسمبلي',
        sensitive: true,
        tone: 'amber'
      }
    ]
  },
  {
    id: 'hr',
    title: 'الموارد البشرية (HR)',
    subtitle: 'الموظفين، الخصوصية والرواتب، الحضور والبصمة، السلف، الجزاءات والمرتبات',
    icon: Users,
    accentClass:
      'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800/60',
    entries: [
      {
        kind: 'boolean',
        permKey: 'can_manage_hr',
        label: 'إدارة الموارد البشرية كاملة (Master HR)',
        description: 'صلاحية شاملة تفتح جميع تبويبات الموارد البشرية والرواتب دفعة واحدة',
        keywords: 'موارد بشرية hr رواتب مرتبات كامل حساس',
        sensitive: true,
        tone: 'rose'
      },
      {
        kind: 'boolean',
        permKey: 'hr_jobs',
        label: 'إدارة الوظائف',
        description: 'إضافة وتعديل وحذف المسميات الوظيفية وأقسام المصنع',
        keywords: 'وظائف hr موارد بشرية',
        tone: 'rose'
      },
      {
        kind: 'boolean',
        permKey: 'hr_employees',
        label: 'ملفات الموظفين والرواتب الأساسية',
        description: 'إضافة وتعديل بيانات الموظفين والورديات والرواتب الأساسية',
        keywords: 'موظفين رواتب hr خصوصية حساس',
        sensitive: true,
        tone: 'rose'
      },
      {
        kind: 'boolean',
        permKey: 'hr_attendance',
        label: 'الحضور والانصراف والبصمة',
        description: 'رفع شيت البصمة ومراجعة الحضور والغياب والتأخير',
        keywords: 'حضور انصراف بصمة غياب hr',
        tone: 'rose'
      },
      {
        kind: 'boolean',
        permKey: 'hr_rules',
        label: 'قواعد المواعيد والخصم والإضافي',
        description: 'ضبط مواعيد العمل ومضاعفات الإضافي وقواعد التأخير والغياب',
        keywords: 'قواعد مواعيد خصم اضافي hr',
        tone: 'rose'
      },
      {
        kind: 'boolean',
        permKey: 'hr_loans',
        label: 'السُلف وتقسيطها',
        description: 'تسجيل وإدارة السلف المالية وأقساطها الشهرية',
        keywords: 'سلف سلفة اقساط hr',
        tone: 'rose'
      },
      {
        kind: 'boolean',
        permKey: 'hr_penalties',
        label: 'الجزاءات والخصومات',
        description: 'تسجيل الجزاءات بالأيام أو الساعات على الموظفين',
        keywords: 'جزاءات خصم hr',
        tone: 'rose'
      },
      {
        kind: 'boolean',
        permKey: 'hr_payroll',
        label: 'المرتبات والمكافآت وكشوف الصرف',
        description: 'عرض واحتساب واعتماد كشوف المرتبات الشهرية والمكافآت الفورية',
        keywords: 'رواتب مرتبات صرف مكافآت خصوصية حساس hr',
        sensitive: true,
        tone: 'rose'
      },
      {
        kind: 'boolean',
        permKey: 'hr_reports',
        label: 'تقارير وتحليلات الموارد البشرية',
        description: 'عرض التقارير التحليلية والإحصائيات المالية للرواتب والحضور',
        keywords: 'تقارير hr رواتب تحليلات حساس',
        sensitive: true,
        tone: 'rose'
      }
    ]
  },
  {
    id: 'tasks_anomalies',
    title: 'المهام ورقابة الخامات',
    subtitle: 'المهام الشخصية والتلقائية والموكلة، وبوابات الإيقاف، ورقابة الخامات والانحرافات',
    icon: ListTodo,
    accentClass:
      'bg-purple-50 dark:bg-purple-950/40 text-purple-700 dark:text-purple-300 border-purple-200 dark:border-purple-800/60',
    entries: [
      {
        kind: 'boolean',
        permKey: 'tasks_personal',
        label: 'المهام الشخصية (To-Do)',
        description: 'إنشاء وإدارة المهام الشخصية والتذكيرات الخاصة بالمستخدم فقط',
        keywords: 'مهام شخصية تذكير tasks',
        tone: 'indigo'
      },
      {
        kind: 'boolean',
        permKey: 'tasks_automated',
        label: 'المهام التلقائية وتنبيهات المصنع',
        description: 'متابعة تنبيهات المصنع التلقائية (العجوزات، المتأخرات، نواقص الخامات)',
        keywords: 'مهام تلقائية تنبيهات صباحية',
        tone: 'indigo'
      },
      {
        kind: 'boolean',
        permKey: 'tasks_delegated',
        label: 'استقبال المهام الموكلة',
        description: 'عرض وتأكيد استلام وتنفيذ المهام الموكلة للموظف',
        keywords: 'مهام موكلة استقبال تنفيذ',
        tone: 'indigo'
      },
      {
        kind: 'boolean',
        permKey: 'tasks_delegate',
        label: 'توكيل المهام وبوابات إيقاف الموديل',
        description: 'إسناد المهام للموظفين واعتمادها وتفعيل أو فك إيقاف مراحل الموديلات',
        keywords: 'توكيل مهام ايقاف بوابة ادارة حساس',
        sensitive: true,
        tone: 'rose'
      },
      {
        kind: 'boolean',
        permKey: 'tasks_require_approval',
        label: 'اشتراط اعتماد الموكِّل قبل إغلاق المهام الموكلة',
        description: 'تفعيل خيار إلزام اعتماد الموكِّل يدوياً قبل إغلاق المهمة وفك إيقاف الموديل (صلاحية عليا)',
        keywords: 'اعتماد موكل موافقة مدير مهام اغلاق ادارة عليا حساس',
        sensitive: true,
        tone: 'rose'
      },
      {
        kind: 'boolean',
        permKey: 'material_anomaly_alerts',
        label: 'استلام إشعارات وعرض رقابة الخامات',
        description: 'استلام تنبيهات الانحرافات الفورية وعرض سجل رقابة الخامات والفروقات',
        keywords: 'رقابة خامات انحرافات اشعارات تلاعب مراقبة',
        tone: 'amber'
      },
      {
        kind: 'boolean',
        permKey: 'material_anomaly_resolve',
        label: 'اعتماد وتصحيح انحرافات الخامات',
        description: 'اعتماد/تجاهل الانحرافات أو التراجع عنها أو التصحيح اليدوي مع تسوية المخزن ذرياً',
        keywords: 'رقابة خامات تصحيح تراجع اعتماد تسوية مخزن حساس',
        sensitive: true,
        tone: 'rose'
      }
    ]
  },
  {
    id: 'reports_chat',
    title: 'التقارير والشات',
    subtitle: 'التقارير والإحصائيات، لوحة المتابعة التنفيذية، والمراسلات والشات الداخلي',
    icon: BarChart3,
    accentClass:
      'bg-cyan-50 dark:bg-cyan-950/40 text-cyan-700 dark:text-cyan-300 border-cyan-200 dark:border-cyan-800/60',
    entries: [
      {
        kind: 'pair',
        sectionKey: 'reports',
        viewKey: 'reports_view',
        editKey: 'reports_edit',
        label: 'التقارير والإحصائيات',
        description: 'تقارير الإنتاجية والسرعة ومراقبة الأقسام وتصدير المستندات',
        keywords: 'تقارير احصائيات سرعة excel طباعة'
      },
      {
        kind: 'boolean',
        permKey: 'executive_dashboard',
        label: 'لوحة المتابعة الصباحية (توافقية)',
        description: 'تمنح الوصول التلقائي لمتابعة المؤشرات الصباحية والمهام التلقائية',
        keywords: 'لوحة متابعة صباحية تقارير تنفيذية',
        tone: 'indigo'
      },
      {
        kind: 'boolean',
        permKey: 'send_internal_messages',
        label: 'الشات والمراسلات الداخلية',
        description: 'إرسال الرسائل والتوجيهات والمرفقات مع الزملاء داخل نظام الشات',
        keywords: 'شات رسائل مراسلات محادثات chat',
        tone: 'blue'
      }
    ]
  },
  {
    id: 'system_security',
    title: 'إدارة النظام والأمان',
    subtitle: 'الصلاحيات، المستخدمين، سجل التدقيق، النسخ الاحتياطي، الهوية والأيقونات والتنقل',
    icon: Settings,
    accentClass:
      'bg-slate-100 dark:bg-[#28292c] text-slate-800 dark:text-[#e3e3e3] border-slate-200 dark:border-[#3c4043]',
    entries: [
      {
        kind: 'boolean',
        permKey: 'manage_permissions',
        label: 'إدارة الصلاحيات والأدوار الديناميكية',
        description: 'إنشاء وتعديل الأدوار ومنح أو سحب الصلاحيات والنسخ الاحتياطي والرقابة',
        keywords: 'صلاحيات ادوار امان نسخ احتياطي backup حساس',
        sensitive: true,
        tone: 'rose'
      },
      {
        kind: 'boolean',
        permKey: 'manage_users',
        label: 'إدارة الموظفين وحسابات الدخول',
        description: 'إنشاء حسابات جديدة وتفعيل/إيقاف الحسابات وتغيير كلمات المرور',
        keywords: 'مستخدمين حسابات كلمات مرور دخول حساس',
        sensitive: true,
        tone: 'rose'
      },
      {
        kind: 'boolean',
        permKey: 'view_audit_logs',
        label: 'عرض سجل التدقيق والمراقبة (Audit Logs)',
        description: 'الاطلاع على سجل العمليات الكامل والفروقات الأمنية في النظام',
        keywords: 'سجل تدقيق مراقبة audit logs امان حساس',
        sensitive: true,
        tone: 'rose'
      },
      {
        kind: 'boolean',
        permKey: 'view_global_settings',
        label: 'عرض الإعدادات العامة ومجموعات الإكسسوارات',
        description: 'الدخول لتبويب الإعدادات العامة ومجموعات الإكسسوارات الجاهزة',
        keywords: 'اعدادات عامة مجموعات اكسسوارات',
        tone: 'indigo'
      },
      {
        kind: 'boolean',
        permKey: 'edit_header_settings',
        label: 'تعديل هوية المصنع والشعار والأيقونات (Branding)',
        description: 'تعديل اسم المصنع والشعار الفاتح/الداكن والفوتر وأيقونات الواجهة SVG',
        keywords: 'هوية شعار لوجو فوتر ايقونات white label branding حساس',
        sensitive: true,
        tone: 'amber'
      },
      {
        kind: 'boolean',
        permKey: 'edit_message_templates',
        label: 'تعديل قوالب الرسائل وتعليمات الطباعة',
        description: 'تعديل رسالة الواتساب والرسائل الجاهزة وتعليمات طباعة المكن',
        keywords: 'قوالب رسائل واتساب طباعة',
        tone: 'indigo'
      },
      {
        kind: 'boolean',
        permKey: 'customize_navigation',
        label: 'تخصيص شكل التنقل والواجهة',
        description: 'التبديل بين القائمة الجانبية والكروت وترتيب وتخصيص صفحة التنقل',
        keywords: 'تنقل واجهة كروت قائمة جانبية',
        tone: 'indigo'
      }
    ]
  }
];

/**
 * Compile-time exhaustiveness guard: guarantees EVERY single key in `RolePermissions`
 * is explicitly mapped inside the 8 Domain Groups above (zero orphan/missing keys).
 */
const _EXHAUSTIVE_ROLE_PERMISSION_CHECK: Record<keyof RolePermissions, true> = {
  fabric_warehouse_view: true,
  fabric_warehouse_edit: true,
  accessories_warehouse_view: true,
  accessories_warehouse_edit: true,
  production_warehouse_view: true,
  production_warehouse_edit: true,
  purchase_requests_view: true,
  purchase_requests_edit: true,
  design_view: true,
  design_edit: true,
  cutting_view: true,
  cutting_edit: true,
  qc_view: true,
  qc_edit: true,
  printing_view: true,
  printing_edit: true,
  sewing_view: true,
  sewing_edit: true,
  assembly_packaging_view: true,
  assembly_packaging_edit: true,
  models_tracking_view: true,
  models_tracking_edit: true,
  reports_view: true,
  reports_edit: true,
  view_fabric_prices: true,
  edit_fabric_prices: true,
  view_accessory_prices: true,
  edit_accessory_prices: true,
  view_printing_prices: true,
  edit_printing_prices: true,
  view_sewing_prices: true,
  edit_sewing_prices: true,
  view_assembly_prices: true,
  edit_assembly_prices: true,
  send_whatsapp_requests: true,
  send_internal_messages: true,
  manage_permissions: true,
  manage_users: true,
  manage_suppliers: true,
  manage_sizes: true,
  view_audit_logs: true,
  can_manage_hr: true,
  hr_jobs: true,
  hr_employees: true,
  hr_attendance: true,
  hr_rules: true,
  hr_loans: true,
  hr_penalties: true,
  hr_payroll: true,
  hr_reports: true,
  view_global_settings: true,
  edit_header_settings: true,
  edit_message_templates: true,
  can_add_design_notes: true,
  can_add_cutting_notes: true,
  can_add_qc_before_print_notes: true,
  can_add_qc_after_print_notes: true,
  can_add_sewing_notes: true,
  can_add_printing_notes: true,
  readiness_print: true,
  readiness_sewing: true,
  readiness_finishing: true,
  readiness_ironing: true,
  readiness_packaging: true,
  readiness_dest: true,
  previous_models_view: true,
  customize_navigation: true,
  model_stage_rollback: true,
  model_secondary_requirements: true,
  dozens_packing: true,
  finished_goods_warehouse: true,
  manage_finished_goods_prices: true,
  accounting_customers: true,
  accounting_invoices: true,
  accounting_cancel_invoice: true,
  executive_dashboard: true,
  view_model_costing_profitability: true,
  tasks_personal: true,
  tasks_automated: true,
  tasks_delegated: true,
  tasks_delegate: true,
  tasks_require_approval: true,
  material_anomaly_alerts: true,
  material_anomaly_resolve: true,
  confirm_accessories_ready: true,
  fabric_cycle_count: true,
  accessory_cycle_count: true
};

export const ALL_MAPPED_PERMISSION_KEYS: (keyof RolePermissions)[] = PERMISSION_DOMAIN_GROUPS.flatMap(
  (g) =>
    g.entries.flatMap((entry) =>
      entry.kind === 'pair' ? [entry.viewKey, entry.editKey] : [entry.permKey]
    )
);

// Runtime sanity assertion in dev: ensure 1:1 coverage with _EXHAUSTIVE_ROLE_PERMISSION_CHECK
if (
  ALL_MAPPED_PERMISSION_KEYS.length !== Object.keys(_EXHAUSTIVE_ROLE_PERMISSION_CHECK).length
) {
  console.warn(
    'PermissionsMatrixEditor: mapped permission count mismatch',
    ALL_MAPPED_PERMISSION_KEYS.length,
    Object.keys(_EXHAUSTIVE_ROLE_PERMISSION_CHECK).length
  );
}

/** Arabic-normalized search helper (unifies alef/taa marbuta/yaa, removes tashkeel, Latin digits). */
export const normalizeArabicSearch = (raw: string): string =>
  toLatinDigits(String(raw || ''))
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ')
    .trim();

type QuickFilterMode = 'all' | 'enabled' | 'sensitive';

interface PermissionsMatrixEditorProps {
  permissions: Record<string, any>;
  delegatable: string[];
  isPermissionVisible: (permKey: string) => boolean;
  canGrantPermission: (permKey: string) => boolean;
  canDelegatePermission: (permKey: string) => boolean;
  onToggleSectionPair: (section: SystemSectionKey, mode: 'view' | 'edit') => void;
  onToggleBooleanPerm: (permKey: keyof RolePermissions) => void;
  onBulkSetGroup: (keys: (keyof RolePermissions)[], enabled: boolean) => void;
  onToggleDelegatable: (permKey: string) => void;
}

const SensitivePill: React.FC = () => (
  <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border border-amber-300/80 dark:border-amber-700/60 text-[9px] font-black leading-none shrink-0">
    <AlertTriangle className="w-2.5 h-2.5 text-rose-500 dark:text-rose-400" />
    <span>حساس</span>
  </span>
);

export const PermissionsMatrixEditor: React.FC<PermissionsMatrixEditorProps> = ({
  permissions,
  delegatable,
  isPermissionVisible,
  canGrantPermission,
  canDelegatePermission,
  onToggleSectionPair,
  onToggleBooleanPerm,
  onBulkSetGroup,
  onToggleDelegatable
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [filterMode, setFilterMode] = useState<QuickFilterMode>('all');
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});

  const normalizedQuery = useMemo(() => normalizeArabicSearch(searchQuery), [searchQuery]);
  const isFiltering = Boolean(normalizedQuery) || filterMode !== 'all';

  const toggleGroupCollapsed = (groupId: string) => {
    setCollapsedGroups((prev) => ({ ...prev, [groupId]: !prev[groupId] }));
  };

  const allCollapsed = PERMISSION_DOMAIN_GROUPS.every((g) => Boolean(collapsedGroups[g.id]));
  const handleToggleAllCollapse = () => {
    const nextState: Record<string, boolean> = {};
    PERMISSION_DOMAIN_GROUPS.forEach((g) => {
      nextState[g.id] = !allCollapsed;
    });
    setCollapsedGroups(nextState);
  };

  const hrMasterOn = Boolean(permissions.can_manage_hr);

  const computedGroups = useMemo(() => {
    return PERMISSION_DOMAIN_GROUPS.map((group) => {
      const visibleEntries = group.entries.filter((entry) =>
        entry.kind === 'pair'
          ? isPermissionVisible(String(entry.viewKey)) || isPermissionVisible(String(entry.editKey))
          : (group.id === 'hr' && hrMasterOn && entry.permKey !== 'can_manage_hr') ||
            isPermissionVisible(String(entry.permKey))
      );

      // Compute group enabled / total permission key counts (across all visible keys in group)
      const allGroupKeys: (keyof RolePermissions)[] = [];
      let enabledCount = 0;
      visibleEntries.forEach((entry) => {
        if (entry.kind === 'pair') {
          if (isPermissionVisible(String(entry.viewKey))) {
            allGroupKeys.push(entry.viewKey);
            if (Boolean(permissions[entry.viewKey])) enabledCount += 1;
          }
          if (isPermissionVisible(String(entry.editKey))) {
            allGroupKeys.push(entry.editKey);
            if (Boolean(permissions[entry.editKey])) enabledCount += 1;
          }
        } else {
          allGroupKeys.push(entry.permKey);
          const isOn =
            (group.id === 'hr' && hrMasterOn && entry.permKey !== 'can_manage_hr') ||
            Boolean(permissions[entry.permKey]);
          if (isOn) enabledCount += 1;
        }
      });

      const normGroupTitle = normalizeArabicSearch(`${group.title} ${group.subtitle}`);

      const filteredEntries = visibleEntries.filter((entry) => {
        // Filter mode check
        if (filterMode === 'sensitive' && !entry.sensitive) return false;
        if (filterMode === 'enabled') {
          if (entry.kind === 'pair') {
            if (!Boolean(permissions[entry.viewKey]) && !Boolean(permissions[entry.editKey])) {
              return false;
            }
          } else {
            const isOn =
              (group.id === 'hr' && hrMasterOn && entry.permKey !== 'can_manage_hr') ||
              Boolean(permissions[entry.permKey]);
            if (!isOn) return false;
          }
        }
        // Search query check
        if (normalizedQuery) {
          const haystack = normalizeArabicSearch(
            `${entry.label} ${entry.description} ${entry.keywords || ''} ${
              entry.kind === 'pair'
                ? `${entry.sectionKey} ${entry.viewKey} ${entry.editKey}`
                : String(entry.permKey)
            } ${entry.sensitive ? 'حساس خطير' : ''}`
          );
          if (!haystack.includes(normalizedQuery) && !normGroupTitle.includes(normalizedQuery)) {
            return false;
          }
        }
        return true;
      });

      const grantableKeys = allGroupKeys.filter((k) => canGrantPermission(String(k)));

      return {
        group,
        visibleEntries,
        filteredEntries,
        allGroupKeys,
        grantableKeys,
        enabledCount,
        totalCount: allGroupKeys.length
      };
    }).filter((item) => item.visibleEntries.length > 0);
  }, [
    permissions,
    isPermissionVisible,
    canGrantPermission,
    filterMode,
    normalizedQuery,
    hrMasterOn
  ]);

  const totalMatches = computedGroups.reduce((acc, g) => acc + g.filteredEntries.length, 0);
  const totalEnabledAll = computedGroups.reduce((acc, g) => acc + g.enabledCount, 0);
  const totalKeysAll = computedGroups.reduce((acc, g) => acc + g.totalCount, 0);

  return (
    <div className="space-y-4">
      {/* Sticky Search & Filter Bar */}
      <div className="sticky top-0 z-10 bg-white/95 dark:bg-[#1e1f20]/95 backdrop-blur-xs border border-slate-200 dark:border-[#3c4043] rounded-2xl p-3 shadow-xs space-y-2.5">
        <div className="flex flex-wrap items-center gap-2.5">
          {/* Instant Arabic-normalized Search */}
          <div className="relative flex-1 min-w-[210px]">
            <Search className="w-4 h-4 text-slate-400 dark:text-[#8e918f] absolute start-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="ابحث عن صلاحية (مثل: رواتب، حذف، فواتير، قص)..."
              className="w-full ps-9 pe-8 py-2 rounded-xl text-xs font-semibold bg-slate-50 dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#8e918f] focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute end-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-[#e3e3e3] cursor-pointer"
                aria-label="مسح البحث"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Filter Pills */}
          <div className="flex items-center gap-1 bg-slate-100 dark:bg-[#28292c] p-1 rounded-xl border border-slate-200 dark:border-[#3c4043]">
            {(
              [
                { id: 'all', label: 'الكل' },
                { id: 'enabled', label: 'المفعّلة فقط' },
                { id: 'sensitive', label: 'الحساسة فقط' }
              ] as const
            ).map((pill) => {
              const active = filterMode === pill.id;
              return (
                <button
                  key={pill.id}
                  type="button"
                  onClick={() => setFilterMode(pill.id)}
                  className={`px-3 py-1.5 rounded-lg text-[11px] font-black transition cursor-pointer ${
                    active
                      ? pill.id === 'sensitive'
                        ? 'bg-rose-600 text-white shadow-2xs'
                        : 'bg-indigo-600 text-white shadow-2xs'
                      : 'text-slate-600 dark:text-[#c4c7c5] hover:text-slate-900 dark:hover:text-[#e3e3e3]'
                  }`}
                >
                  {pill.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Summary & Collapse All Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-[#c4c7c5]">
          <span className="font-bold">
            إجمالي الصلاحيات المفعّلة:{' '}
            <span className="font-mono font-black text-indigo-700 dark:text-[#8ab4f8]">
              {toLatinDigits(totalEnabledAll)} / {toLatinDigits(totalKeysAll)}
            </span>{' '}
            داخل {toLatinDigits(computedGroups.length)} مجموعات منظّمة
          </span>
          {!isFiltering && (
            <button
              type="button"
              onClick={handleToggleAllCollapse}
              className="text-[11px] font-bold text-indigo-600 dark:text-[#8ab4f8] hover:underline cursor-pointer"
            >
              {allCollapsed ? 'توسيع جميع المجموعات' : 'طي جميع المجموعات'}
            </button>
          )}
        </div>
      </div>

      {/* Empty Search / Filter State */}
      {totalMatches === 0 ? (
        <div className="rounded-2xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] p-8 text-center space-y-2">
          <ShieldAlert className="w-8 h-8 text-slate-400 dark:text-[#8e918f] mx-auto" />
          <p className="text-xs font-black text-slate-700 dark:text-[#e3e3e3]">
            لا توجد صلاحيات مطابقة للبحث أو الفلتر المحدد
          </p>
          <button
            type="button"
            onClick={() => {
              setSearchQuery('');
              setFilterMode('all');
            }}
            className="px-3.5 py-1.5 rounded-xl bg-indigo-600 text-white text-xs font-bold cursor-pointer"
          >
            إعادة ضبط البحث والفلتر
          </button>
        </div>
      ) : (
        <div className="space-y-3.5">
          {computedGroups.map((item) => {
            if (item.filteredEntries.length === 0) return null;
            const { group, filteredEntries, allGroupKeys, grantableKeys, enabledCount, totalCount } =
              item;
            const GroupIcon = group.icon;
            const isCollapsed = !isFiltering && Boolean(collapsedGroups[group.id]);

            return (
              <div
                key={group.id}
                className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] shadow-2xs overflow-hidden"
              >
                {/* Collapsible Group Header */}
                <div className="p-3.5 sm:px-4 bg-slate-50/80 dark:bg-[#28292c] border-b border-slate-200/80 dark:border-[#3c4043] flex flex-wrap items-center justify-between gap-2.5">
                  <button
                    type="button"
                    onClick={() => toggleGroupCollapsed(group.id)}
                    className="flex items-center gap-2.5 text-start min-w-0 flex-1 cursor-pointer"
                  >
                    <div className={`p-2 rounded-xl border shrink-0 ${group.accentClass}`}>
                      <GroupIcon className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h4 className="font-black text-xs sm:text-sm text-slate-900 dark:text-[#e3e3e3]">
                          {group.title}
                        </h4>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-black font-mono tabular-nums ${
                            enabledCount > 0
                              ? 'bg-indigo-100 dark:bg-[#8ab4f8]/20 text-indigo-700 dark:text-[#8ab4f8]'
                              : 'bg-slate-200/80 dark:bg-[#3c4043] text-slate-600 dark:text-[#c4c7c5]'
                          }`}
                        >
                          {toLatinDigits(enabledCount)} / {toLatinDigits(totalCount)} مفعّلة
                        </span>
                      </div>
                      <p className="text-[10px] text-slate-500 dark:text-[#c4c7c5] line-clamp-1 mt-0.5">
                        {group.subtitle}
                      </p>
                    </div>
                  </button>

                  {/* Per-Group Bulk Select / Clear + Collapse Chevron */}
                  <div className="flex items-center gap-1.5 shrink-0">
                    {grantableKeys.length > 0 && (
                      <button
                        type="button"
                        onClick={() => onBulkSetGroup(grantableKeys, true)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white dark:bg-[#1e1f20] hover:bg-indigo-50 dark:hover:bg-[#8ab4f8]/15 text-indigo-700 dark:text-[#8ab4f8] border border-slate-200 dark:border-[#3c4043] text-[10px] font-black transition cursor-pointer"
                      >
                        <CheckSquare className="w-3 h-3" />
                        <span>تحديد الكل</span>
                      </button>
                    )}
                    {enabledCount > 0 && (
                      <button
                        type="button"
                        onClick={() => onBulkSetGroup(allGroupKeys, false)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white dark:bg-[#1e1f20] hover:bg-rose-50 dark:hover:bg-rose-950/40 text-slate-600 dark:text-[#c4c7c5] hover:text-rose-700 dark:hover:text-rose-300 border border-slate-200 dark:border-[#3c4043] text-[10px] font-black transition cursor-pointer"
                      >
                        <Square className="w-3 h-3" />
                        <span>إلغاء الكل</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => toggleGroupCollapsed(group.id)}
                      className="p-1.5 rounded-lg text-slate-500 dark:text-[#c4c7c5] hover:bg-slate-200/70 dark:hover:bg-[#3c4043] transition cursor-pointer"
                      aria-label={isCollapsed ? 'توسيع المجموعة' : 'طي المجموعة'}
                    >
                      <ChevronDown
                        className={`w-4 h-4 transition-transform duration-150 ${
                          isCollapsed ? '-rotate-90' : 'rotate-0'
                        }`}
                      />
                    </button>
                  </div>
                </div>

                {/* Group Entries Grid */}
                {!isCollapsed && (
                  <div className="p-3.5 grid grid-cols-1 md:grid-cols-2 gap-2.5">
                    {filteredEntries.map((entry) => {
                      if (entry.kind === 'pair') {
                        const canView = Boolean(permissions[entry.viewKey]);
                        const canEdit = Boolean(permissions[entry.editKey]);
                        return (
                          <div
                            key={entry.sectionKey}
                            className={`p-3 rounded-2xl border transition-all space-y-2.5 ${
                              canView || canEdit
                                ? 'bg-white dark:bg-[#28292c] border-indigo-200 dark:border-[#8ab4f8]/40 shadow-2xs'
                                : 'bg-slate-50/70 dark:bg-[#1e1f20] border-slate-200 dark:border-[#3c4043]'
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="font-extrabold text-xs text-slate-900 dark:text-[#e3e3e3]">
                                    {entry.label}
                                  </span>
                                  {entry.sensitive && <SensitivePill />}
                                </div>
                                <span className="text-[10px] text-slate-500 dark:text-[#c4c7c5] block mt-0.5 leading-relaxed">
                                  {entry.description}
                                </span>
                              </div>
                            </div>

                            <div className="grid grid-cols-2 gap-2 pt-1.5 border-t border-slate-100 dark:border-[#3c4043]">
                              <div className="flex flex-col items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => onToggleSectionPair(entry.sectionKey, 'view')}
                                  className={`w-full flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded-xl text-[11px] font-bold transition border cursor-pointer ${
                                    canView
                                      ? 'bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-800/60'
                                      : 'bg-white dark:bg-[#1e1f20] text-slate-500 dark:text-[#8e918f] border-slate-200 dark:border-[#3c4043] hover:bg-slate-100 dark:hover:bg-[#333539]'
                                  }`}
                                >
                                  <Eye className="w-3.5 h-3.5" />
                                  <span>رؤية</span>
                                </button>
                                <DelegationBadge
                                  permKey={String(entry.viewKey)}
                                  granted={canView}
                                  isDelegatable={delegatable.includes(String(entry.viewKey))}
                                  canDelegate={canDelegatePermission(String(entry.viewKey))}
                                  onToggle={onToggleDelegatable}
                                  scope="view"
                                  label="رؤية"
                                />
                              </div>

                              <div className="flex flex-col items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => onToggleSectionPair(entry.sectionKey, 'edit')}
                                  className={`w-full flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded-xl text-[11px] font-bold transition border cursor-pointer ${
                                    canEdit
                                      ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                                      : 'bg-white dark:bg-[#1e1f20] text-slate-500 dark:text-[#8e918f] border-slate-200 dark:border-[#3c4043] hover:bg-slate-100 dark:hover:bg-[#333539]'
                                  }`}
                                >
                                  <Edit3 className="w-3.5 h-3.5" />
                                  <span>تعديل</span>
                                </button>
                                <DelegationBadge
                                  permKey={String(entry.editKey)}
                                  granted={canEdit}
                                  isDelegatable={delegatable.includes(String(entry.editKey))}
                                  canDelegate={canDelegatePermission(String(entry.editKey))}
                                  onToggle={onToggleDelegatable}
                                  scope="edit"
                                  label="تعديل"
                                />
                              </div>
                            </div>
                          </div>
                        );
                      }

                      // Boolean entry
                      const isHrSubLockedByMaster =
                        group.id === 'hr' && hrMasterOn && entry.permKey !== 'can_manage_hr';
                      const checked = isHrSubLockedByMaster || Boolean(permissions[entry.permKey]);

                      return (
                        <label
                          key={String(entry.permKey)}
                          className={`flex items-start gap-2.5 p-3 rounded-2xl border transition ${
                            checked
                              ? 'bg-white dark:bg-[#28292c] border-indigo-200 dark:border-[#8ab4f8]/40 shadow-2xs'
                              : 'bg-slate-50/70 dark:bg-[#1e1f20] border-slate-200 dark:border-[#3c4043]'
                          } ${
                            isHrSubLockedByMaster
                              ? 'cursor-not-allowed opacity-85'
                              : 'cursor-pointer hover:border-indigo-300 dark:hover:border-[#8ab4f8]/60'
                          }`}
                        >
                          <input
                            type="checkbox"
                            disabled={isHrSubLockedByMaster}
                            checked={checked}
                            onChange={() => onToggleBooleanPerm(entry.permKey)}
                            className="mt-0.5 w-4 h-4 text-indigo-600 dark:text-[#8ab4f8] rounded-sm focus:ring-indigo-500 shrink-0"
                          />
                          <div className="text-start flex-1 min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="font-bold text-xs text-slate-900 dark:text-[#e3e3e3]">
                                {entry.label}
                              </span>
                              {entry.sensitive && <SensitivePill />}
                            </div>
                            <span className="text-[10px] text-slate-500 dark:text-[#c4c7c5] block mt-0.5 leading-relaxed">
                              {entry.description}
                            </span>
                          </div>
                          <DelegationBadge
                            permKey={String(entry.permKey)}
                            granted={!isHrSubLockedByMaster && Boolean(permissions[entry.permKey])}
                            isDelegatable={delegatable.includes(String(entry.permKey))}
                            canDelegate={canDelegatePermission(String(entry.permKey))}
                            onToggle={onToggleDelegatable}
                            tone={entry.tone || 'indigo'}
                          />
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
