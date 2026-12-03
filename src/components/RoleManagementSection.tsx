import React, { useState } from 'react';
import { useApp } from '../context/AppContext';
import { useModalBackHandler } from '../utils/mobileBackNav';
import {
  CustomRole,
  RolePermissions,
  SystemSectionKey,
  HRSectionKey,
  ReadinessStageKey
} from '../types';
import {
  ShieldAlert,
  ShieldCheck,
  Plus,
  Edit2,
  Trash2,
  X,
  Check,
  Layers,
  Sparkles,
  Boxes,
  Palette,
  Scissors,
  Search,
  FileSpreadsheet,
  Printer,
  Shirt,
  Compass,
  Coins,
  MessageCircle,
  Send,
  Eye,
  Edit3,
  FileText,
  Settings,
  Globe,
  Users,
  Lock,
  KeyRound,
  ShoppingCart,
  CheckCircle2
} from 'lucide-react';

/**
 * زر تفويض صلاحية واحدة:
 * 🔒 = شخصية فقط (لا يمكن منحها للغير) | 🔑 = قابلة للتفويض والوراثة للغير.
 * لا يُعرض إلا للصلاحيات الممنوحة فعلاً، ويُعطَّل إذا كان المدير لا يملك حق تفويضها.
 *
 * التمييز البصري (لتفادي الخلط بين قفل الرؤية وقفل التعديل):
 * - صلاحيات الرؤية/المشاهدة  → أزرق فاتح (🔒) / أزرق صريح (🔑) + التسمية «رؤية».
 * - صلاحيات التعديل/الحفظ    → أخضر فاتح (🔒) / أخضر صريح (🔑) + التسمية «تعديل».
 * - باقي الصلاحيات المفردة    → لون القسم الخاص بها + التسمية «تفويض».
 */
export type DelegationScope = 'view' | 'edit' | 'other';

/** استنتاج نوع الصلاحية من مفتاحها حتى يظهر القفل باللون والنص المناسبين تلقائياً. */
export const inferDelegationScope = (permKey: string): DelegationScope => {
  const key = String(permKey || '').toLowerCase();
  if (key.endsWith('_view') || key.startsWith('view_')) return 'view';
  if (key.endsWith('_edit') || key.startsWith('edit_')) return 'edit';
  return 'other';
};

const DELEGATION_SCOPE_META: Record<
  DelegationScope,
  { shortLabel: string; subject: string; personalTitle: string; delegatableTitle: string }
> = {
  view: {
    shortLabel: 'رؤية',
    subject: 'الرؤية والمشاهدة',
    personalTitle:
      'تفويض الرؤية والمشاهدة: شخصية فقط (🔒) — اضغط للسماح بتفويض الرؤية للغير',
    delegatableTitle:
      'تفويض الرؤية والمشاهدة: مسموح بتوريثها للغير (🔑) — اضغط لجعل الرؤية شخصية فقط'
  },
  edit: {
    shortLabel: 'تعديل',
    subject: 'التعديل والحفظ',
    personalTitle:
      'تفويض التعديل والحفظ: شخصية فقط (🔒) — اضغط للسماح بتفويض التعديل للغير',
    delegatableTitle:
      'تفويض التعديل والحفظ: مسموح بتوريثها للغير (🔑) — اضغط لجعل التعديل شخصياً فقط'
  },
  other: {
    shortLabel: 'تفويض',
    subject: 'هذه الصلاحية',
    personalTitle: 'تفويض الصلاحية: شخصية فقط (🔒) — اضغط للسماح بتفويضها للغير',
    delegatableTitle:
      'تفويض الصلاحية: مسموح بتوريثها للغير (🔑) — اضغط لجعلها شخصية فقط'
  }
};

/** ستايل الحالتين لكل لون: شخصية (فاتحة) / قابلة للتفويض (صريحة). */
const DELEGATION_TONE_CLASSES: Record<string, { personal: string; delegatable: string }> = {
  blue: {
    personal: 'bg-blue-50 dark:bg-blue-950/40 border-blue-200 dark:border-blue-800/60 text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-950/70',
    delegatable:
      'bg-blue-600 border-blue-600 text-white hover:bg-blue-700 shadow-xs shadow-blue-500/30'
  },
  emerald: {
    personal: 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800/60 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-950/70',
    delegatable:
      'bg-emerald-600 border-emerald-600 text-white hover:bg-emerald-700 shadow-xs shadow-emerald-500/30'
  },
  amber: {
    personal: 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800/60 text-amber-700 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-950/70',
    delegatable:
      'bg-amber-600 border-amber-600 text-white hover:bg-amber-700 shadow-xs shadow-amber-500/30'
  },
  purple: {
    personal: 'bg-purple-50 dark:bg-purple-950/40 border-purple-200 dark:border-purple-800/60 text-purple-700 dark:text-purple-300 hover:bg-purple-100 dark:hover:bg-purple-950/70',
    delegatable:
      'bg-purple-600 border-purple-600 text-white hover:bg-purple-700 shadow-xs shadow-purple-500/30'
  },
  indigo: {
    personal: 'bg-indigo-50 dark:bg-indigo-950/40 border-indigo-200 dark:border-indigo-800/60 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-950/70',
    delegatable:
      'bg-indigo-600 border-indigo-600 text-white hover:bg-indigo-700 shadow-xs shadow-indigo-500/30'
  },
  rose: {
    personal: 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800/60 text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-950/70',
    delegatable:
      'bg-rose-600 border-rose-600 text-white hover:bg-rose-700 shadow-xs shadow-rose-500/30'
  },
  slate: {
    personal: 'bg-slate-50 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800',
    delegatable:
      'bg-indigo-600 border-indigo-600 text-white hover:bg-indigo-700 shadow-xs shadow-indigo-500/30'
  }
};

export const DelegationBadge: React.FC<{
  permKey: string;
  granted: boolean;
  isDelegatable: boolean;
  canDelegate: boolean;
  onToggle: (key: string) => void;
  /** لون القسم للصلاحيات المفردة (يُتجاهل لصلاحيات الرؤية/التعديل لضمان ثبات اللغة اللونية). */
  tone?: string;
  /** نوع الصلاحية؛ يُستنتج من permKey تلقائياً عند عدم تمريره. */
  scope?: DelegationScope;
  /** التسمية المختصرة داخل الزر؛ الافتراضي «رؤية» / «تعديل» / «تفويض». */
  label?: string;
  className?: string;
}> = ({
  permKey,
  granted,
  isDelegatable,
  canDelegate,
  onToggle,
  tone = 'slate',
  scope,
  label,
  className = ''
}) => {
  if (!granted) return null;

  const resolvedScope: DelegationScope = scope || inferDelegationScope(permKey);
  const meta = DELEGATION_SCOPE_META[resolvedScope];
  // الرؤية أزرق دائماً والتعديل أخضر دائماً، وباقي الصلاحيات تتبع لون قسمها.
  const resolvedTone =
    resolvedScope === 'view' ? 'blue' : resolvedScope === 'edit' ? 'emerald' : tone;
  const toneClasses = DELEGATION_TONE_CLASSES[resolvedTone] || DELEGATION_TONE_CLASSES.slate;

  const tooltip = !canDelegate
    ? `تفويض ${meta.subject}: لا تملك حق تفويضها — تبقى شخصية فقط على مستوى حسابك (🔒)`
    : isDelegatable
      ? meta.delegatableTitle
      : meta.personalTitle;

  return (
    <button
      type="button"
      title={tooltip}
      aria-label={tooltip}
      aria-pressed={isDelegatable}
      data-delegation-scope={resolvedScope}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!canDelegate) return;
        onToggle(permKey);
      }}
      aria-disabled={!canDelegate}
      tabIndex={canDelegate ? 0 : -1}
      className={`shrink-0 inline-flex items-center justify-center gap-1 px-2 py-1 rounded-lg border text-[10px] font-black leading-none transition ${
        canDelegate ? 'cursor-pointer' : 'cursor-not-allowed bg-slate-50 dark:bg-slate-800/70 border-slate-200 dark:border-slate-800 text-slate-400'
      } ${canDelegate ? (isDelegatable ? toneClasses.delegatable : toneClasses.personal) : ''} ${className}`}
    >
      {isDelegatable ? (
        <KeyRound className="w-3 h-3" aria-hidden="true" />
      ) : (
        <Lock className="w-3 h-3" aria-hidden="true" />
      )}
      <span>{label || meta.shortLabel}</span>
    </button>
  );
};

export const SYSTEM_SECTIONS: {
  key: SystemSectionKey;
  label: string;
  description: string;
  icon: any;
  color: string;
  bgColor: string;
}[] = [
  {
    key: 'fabric_warehouse',
    label: 'مخزن قماش',
    description: 'عرض أصناف وألوان الأقمشة وحركات الإضافة والصرف وتنبيهات النواقص',
    icon: Layers,
    color: 'text-blue-600 dark:text-blue-400',
    bgColor: 'bg-blue-50 dark:bg-blue-950/40 border-blue-200 dark:border-blue-800/60'
  },
  {
    key: 'accessories_warehouse',
    label: 'مخزن إكسسوارات',
    description: 'أصناف وموديلات الإكسسوارات (بادج، لعبة، ورد، دانتيل) والحد الأدنى للطلب',
    icon: Sparkles,
    color: 'text-pink-600 dark:text-pink-400',
    bgColor: 'bg-pink-50 dark:bg-pink-950/40 border-pink-200 dark:border-pink-800/60'
  },
  {
    key: 'production_warehouse',
    label: 'مخزن إنتاج',
    description: 'مخزن الإنتاج التام والموديلات الجاهزة للتسليم والتوزيع',
    icon: Boxes,
    color: 'text-indigo-600 dark:text-indigo-400',
    bgColor: 'bg-indigo-50 dark:bg-indigo-950/40 border-indigo-200 dark:border-indigo-800/60'
  },
  {
    key: 'purchase_requests',
    label: 'طلبات الشراء',
    description: 'تسجيل طلبات الشراء المستقلة، متابعة نواقص الإكسسوارات، وتوثيق المشتريات والأسعار والموردين',
    icon: ShoppingCart,
    color: 'text-amber-600 dark:text-amber-400',
    bgColor: 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800/60'
  },
  {
    key: 'design',
    label: 'قسم التصميم',
    description: 'إضافة الموديلات الجديدة وتلوينها وسحب الخامات والإكسسوارات والماركر',
    icon: Palette,
    color: 'text-amber-600 dark:text-amber-400',
    bgColor: 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800/60'
  },
  {
    key: 'cutting',
    label: 'قسم القص',
    description: 'استلام أوامر القص وتسجيل الراقات والفرش والأوزان ونقلها للجودة',
    icon: Scissors,
    color: 'text-rose-600 dark:text-rose-400',
    bgColor: 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800/60'
  },
  {
    key: 'qc',
    label: 'الفرز والكنترول',
    description: 'العد والفرز في مراحله الـ 3 (قبل الطباعة، بعد الطباعة، بعد المكن)',
    icon: Search,
    color: 'text-purple-600 dark:text-purple-400',
    bgColor: 'bg-purple-50 dark:bg-purple-950/40 border-purple-200 dark:border-purple-800/60'
  },
  {
    key: 'printing',
    label: 'المطابع والتطريز',
    description: 'إرسال واستلام شحنات المطابع الخارجية وتتبع حالات التشغيل',
    icon: Printer,
    color: 'text-teal-600 dark:text-teal-400',
    bgColor: 'bg-teal-50 dark:bg-teal-950/40 border-teal-200 dark:border-teal-800/60'
  },
  {
    key: 'sewing',
    label: 'قسم المكن',
    description: 'تشغيل الموديلات بعد عد الطباعة وطباعة بطاقات التشغيل المزدوجة',
    icon: Shirt,
    color: 'text-emerald-600 dark:text-emerald-400',
    bgColor: 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800/60'
  },
  {
    key: 'assembly_packaging',
    label: 'الأسمبلي والأمبالاج',
    description: 'متطلبات الأمبالاج (الصور والكروت) والتشطيب والمكواة والتعبئة والتغليف والدَست',
    icon: Boxes,
    color: 'text-orange-600 dark:text-orange-400',
    bgColor: 'bg-orange-50 dark:bg-orange-950/40 border-orange-200 dark:border-orange-800/60'
  },
  {
    key: 'models_tracking',
    label: 'حركة الموديلات',
    description: 'شاشة مركزية شاملة لكافة الموديلات والبحث وتتبع خط الإنتاج الزمني',
    icon: Compass,
    color: 'text-cyan-600 dark:text-cyan-400',
    bgColor: 'bg-cyan-50 dark:bg-cyan-950/40 border-cyan-200 dark:border-cyan-800/60'
  },
  {
    key: 'reports',
    label: 'التقارير والإحصائيات (Reports & Analytics)',
    description: 'مركز متابعة تقارير الإنتاجية المجمعة (القص، المطابع، الفرز، المكن) يومياً وأسبوعياً وشهرياً وطباعة المستندات الرسمية',
    icon: FileSpreadsheet,
    color: 'text-amber-600 dark:text-amber-400',
    bgColor: 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800/60'
  }
];

export const NOTES_PERMISSIONS_LIST: {
  key: keyof RolePermissions;
  label: string;
  description: string;
}[] = [
  {
    key: 'can_add_design_notes',
    label: 'صلاحية تسجيل ملاحظات التصميم',
    description: 'السماح بإدخال وتعديل الملاحظات في قسم التصميم وتفاصيل الموديل'
  },
  {
    key: 'can_add_cutting_notes',
    label: 'صلاحية تسجيل ملاحظات القص',
    description: 'السماح للمقصدار أو مسؤول القص بكتابة ملاحظات عند تسجيل الراقات'
  },
  {
    key: 'can_add_qc_before_print_notes',
    label: 'صلاحية تسجيل ملاحظات الفرز قبل الطباعة',
    description: 'السماح بكتابة ملاحظات الجودة والعيوب في مرحلة الفرز قبل الطباعة'
  },
  {
    key: 'can_add_qc_after_print_notes',
    label: 'صلاحية تسجيل ملاحظات الفرز بعد الطباعة والمكن',
    description: 'السماح بكتابة ملاحظات الجودة في مرحلة العد بعد الطباعة والعد النهائي'
  },
  {
    key: 'can_add_sewing_notes',
    label: 'صلاحية تسجيل ملاحظات قسم المكن',
    description: 'السماح بكتابة ملاحظات التشغيل عند إرسال أو استلام الموديلات من ورش المكن'
  },
  {
    key: 'can_add_printing_notes',
    label: 'صلاحية تسجيل ملاحظات المطابع والتطريز',
    description: 'السماح بكتابة ملاحظات التشغيل عند إرسال الموديلات للمطابع'
  }
];

export const ADMIN_AND_SETTINGS_PERMISSIONS_LIST: {
  key: keyof RolePermissions;
  label: string;
  description: string;
  badge?: string;
}[] = [
  {
    key: 'manage_permissions',
    label: 'إدارة الصلاحيات والأدوار الديناميكية',
    description: 'إعطاء أو سحب أي صلاحية لأي مستخدم أو دور وظيفي في النظام',
    badge: 'صلاحية عليا'
  },
  {
    key: 'manage_users',
    label: 'إدارة الموظفين والحسابات',
    description: 'إضافة مستخدمين جدد، تفعيل أو إيقاف الحسابات، وتغيير كلمات المرور'
  },
  {
    key: 'manage_suppliers',
    label: 'إدارة وإضافة الموردين',
    description: 'إضافة وتحديث بيانات الموردين وشركات الغزل ومستودعات الإكسسوار'
  },
  {
    key: 'manage_sizes',
    label: 'إدارة وإضافة فئات المقاسات',
    description: 'إضافة وتحديث فئات المقاسات المعتمدة للموديلات'
  },
  {
    key: 'view_audit_logs',
    label: 'عرض سجل المراقبة (Audit Logs)',
    description: 'الاطلاع على سجل العمليات والتحركات والتدقيق الأمني للنظام'
  },
  {
    key: 'view_global_settings',
    label: 'عرض صفحة إعدادات الموقع العامة',
    description: 'الدخول إلى تبويب الإعدادات العامة للموقع'
  },
  {
    key: 'edit_header_settings',
    label: 'صلاحية تعديل الهيدر والشعار والفوتر',
    description: 'تغيير اسم الموقع في الهيدر، رفع شعار الموقع (Logo)، وتعديل نص حقوق الملكية في الفوتر'
  },
  {
    key: 'edit_message_templates',
    label: 'صلاحية تعديل الرسائل الجاهزة وتعليمات طباعة المكن',
    description: 'تعديل نص رسالة الواتساب للموردين، الرسائل الداخلية الجاهزة، والنص الافتراضي لتعليمات طباعة المكن'
  },
  {
    key: 'previous_models_view',
    label: 'عرض الموديلات السابقة / المنتهية',
    description: 'السماح بتفعيل زر "الموديلات السابقة" لرؤية الموديلات التي انتهت من كل قسم (لا تُمنح تلقائياً مع صلاحية القسم)'
  },
  {
    key: 'customize_navigation',
    label: 'تخصيص شكل التنقل والواجهة',
    description: 'التبديل بين القائمة الجانبية ووضع كروت التنقل، التحكم بوضع المجموعة الواحدة (Accordion)، وترتيب وتخصيص صفحة الكروت',
    badge: 'واجهة وتنقل'
  },
  {
    key: 'model_stage_rollback',
    label: 'سجل المراحل والتراجع (History / Undo)',
    description: 'إرجاع أي موديل خطوة أو أكثر للخلف بأمان مع توثيق السبب وحفظ نسخة دائمة من البيانات المتراجع عنها (مفعّلة افتراضياً لـ sudo فقط)',
    badge: 'إدارة عليا'
  },
  {
    key: 'model_secondary_requirements',
    label: 'المتطلبات الثانوية للموديلات',
    description: 'إدارة ومتابعة التصوير وورق التصوير والباركود والكروت للموديلات بشكل مستقل (متاحة أيضاً للإدارة وقسم الأسمبلي)',
    badge: 'إنتاج وتجهيز'
  },
  {
    key: 'dozens_packing',
    label: 'قسم الدست',
    description: 'إدخال الموديلات لتصنيع الدست، طباعة ورقة الدست، تسجيل دفعات الدست وتغذية مخزن الإنتاج التام، والتنزيل المؤقت',
    badge: 'إنتاج وتغليف'
  },
  {
    key: 'finished_goods_warehouse',
    label: 'مخزن الإنتاج التام',
    description: 'الاطلاع على أرصدة مخزن الإنتاج التام بالقطع والدست، والبحث والفلترة، وتسجيل وتعديل أرقام الفرش والأوصاف',
    badge: 'مخازن'
  },
  {
    key: 'manage_finished_goods_prices',
    label: 'إدارة أسعار مخزن الإنتاج التام',
    description: 'عرض وتسجيل وتعديل سعر القطعة وإجمالي قيمة المخزون داخل مخزن الإنتاج التام',
    badge: 'مالية وأسعار'
  },
  {
    key: 'accounting_customers',
    label: 'إدارة حسابات العملاء (الحسابات)',
    description: 'إنشاء وتعديل حسابات العملاء وتحديد نسبة الخصم والاطلاع على إجمالي فواتير كل عميل (مفعّلة افتراضياً للـ sudo فقط)',
    badge: 'قسم الحسابات'
  },
  {
    key: 'accounting_invoices',
    label: 'إنشاء وعرض وطباعة الفواتير (الحسابات)',
    description: 'إنشاء فواتير المبيعات بالكيبورد السريع وخصم مخزن الإنتاج التام ذرياً وعرض وطباعة الفواتير (مفعّلة افتراضياً للـ sudo فقط)',
    badge: 'قسم الحسابات'
  },
  {
    key: 'accounting_cancel_invoice',
    label: 'إلغاء الفواتير وإرجاع المخزون التام (الحسابات)',
    description: 'إلغاء الفواتير الفعّالة مع توثيق السبب وإرجاع الكميات تلقائياً إلى مخزن الإنتاج التام (مفعّلة افتراضياً للـ sudo فقط)',
    badge: 'قسم الحسابات'
  },
  {
    key: 'tasks_personal',
    label: 'المهام الشخصية (قائمة المهام)',
    description: 'إنشاء وإدارة قائمة المهام الشخصية الخاصة بالمستخدم فقط (To-Do) مع التذكير',
    badge: 'قائمة المهام'
  },
  {
    key: 'tasks_automated',
    label: 'المهام التلقائية — تنبيهات المصنع (قائمة المهام)',
    description: 'عرض وإدارة التنبيهات التلقائية للمصنع (العجوزات، متأخرات المطابع والمكن، نواقص الخامات، معلّقات HR) مع التذكير والتجاهل والاستكمال',
    badge: 'قائمة المهام'
  },
  {
    key: 'tasks_delegated',
    label: 'استقبال المهام الموكلة (قائمة المهام)',
    description: 'عرض وتأكيد استلام وتنفيذ المهام الموكلة إلى الموظف من الإدارة أو المشرفين',
    badge: 'قائمة المهام'
  },
  {
    key: 'tasks_delegate',
    label: 'توكيل المهام وإدارتها وبوابات إيقاف الموديل (قائمة المهام)',
    description: 'توكيل مهام جديدة للموظفين بالمرفقات الصوتية والصور، تعديلها، اعتمادها، التصعيد، ووضع/فك إيقاف مراحل الموديلات',
    badge: 'إدارة عليا'
  },
  {
    key: 'executive_dashboard',
    label: 'لوحة المتابعة الصباحية (توافقية — تمنح المهام التلقائية)',
    description: 'صلاحية متوافقة مع الإصدار السابق وتمنح الوصول التلقائي لتبويب المهام التلقائية داخل قائمة المهام',
    badge: 'توافقية'
  },
  {
    key: 'view_model_costing_profitability',
    label: 'تقرير التكلفة والربحية للموديلات (صلاحية عليا)',
    description: 'الاطلاع على التكلفة التفصيلية لكل موديل (قماش، إكسسوار، طباعة، مكن، تغليف) وصافي الربح وهامش الربح % — مفعّلة افتراضياً لحساب Sudo فقط',
    badge: 'صلاحية عليا جداً'
  }
];

/** التبويبات المستقلة للموارد البشرية مع مفتاح الصلاحية الخاص بكل تبويب. */
export const HR_PERMISSIONS_LIST: {
  key: HRSectionKey;
  permKey: keyof RolePermissions;
  label: string;
  description: string;
}[] = [
  {
    key: 'jobs',
    permKey: 'hr_jobs',
    label: 'إدارة الوظائف',
    description: 'إضافة وتعديل وحذف وظائف المصنع وأقسامها'
  },
  {
    key: 'employees',
    permKey: 'hr_employees',
    label: 'ملفات الموظفين',
    description: 'إضافة وتعديل بيانات الموظفين والرواتب الأساسية'
  },
  {
    key: 'attendance',
    permKey: 'hr_attendance',
    label: 'الحضور والانصراف',
    description: 'رفع شيت البصمة ومتابعة سجل الحضور اليومي'
  },
  {
    key: 'rules',
    permKey: 'hr_rules',
    label: 'قواعد المواعيد والخصم',
    description: 'ضبط مواعيد العمل وقواعد التأخير والغياب'
  },
  {
    key: 'loans',
    permKey: 'hr_loans',
    label: 'السُلف',
    description: 'تسجيل السلف المالية للموظفين'
  },
  {
    key: 'penalties',
    permKey: 'hr_penalties',
    label: 'الجزاءات',
    description: 'تسجيل الجزاءات بالأيام أو الساعات'
  },
  {
    key: 'payroll',
    permKey: 'hr_payroll',
    label: 'المرتبات',
    description: 'احتساب وصرف المرتبات بعد الخصومات'
  },
  {
    key: 'reports',
    permKey: 'hr_reports',
    label: 'التقارير والتحليلات',
    description: 'عرض التقارير والتحليلات المجمعة للموارد البشرية'
  }
];

/** الصلاحيات الست المستقلة لشاشات «جاهزية الموديلات». */
export const READINESS_PERMISSIONS_LIST: {
  key: ReadinessStageKey;
  permKey: keyof RolePermissions;
  label: string;
  description: string;
}[] = [
  {
    key: 'print',
    permKey: 'readiness_print',
    label: 'جاهزية المطابع',
    description: 'متابعة الموديلات الجاهزة للدخول أو قيد التشغيل أو المنتهية من المطابع'
  },
  {
    key: 'sewing',
    permKey: 'readiness_sewing',
    label: 'جاهزية المكن',
    description: 'متابعة الموديلات الجاهزة للدخول أو قيد التشغيل أو المنتهية من المكن'
  },
  {
    key: 'finishing',
    permKey: 'readiness_finishing',
    label: 'جاهزية التشطيب',
    description: 'متابعة الموديلات الجاهزة للدخول أو قيد التشغيل أو المنتهية من التشطيب'
  },
  {
    key: 'ironing',
    permKey: 'readiness_ironing',
    label: 'جاهزية المكواة',
    description: 'متابعة الموديلات الجاهزة للدخول أو قيد التشغيل أو المنتهية من المكواة'
  },
  {
    key: 'packaging',
    permKey: 'readiness_packaging',
    label: 'جاهزية التغليف',
    description: 'متابعة الموديلات الجاهزة للدخول أو قيد التشغيل أو المنتهية من التغليف'
  },
  {
    key: 'dest',
    permKey: 'readiness_dest',
    label: 'جاهزية الدَست',
    description: 'متابعة الموديلات الجاهزة للدخول أو قيد التشغيل أو المنتهية من الدَست'
  }
];

export const DEFAULT_PERMISSIONS: RolePermissions = {
  fabric_warehouse_view: false,
  fabric_warehouse_edit: false,
  accessories_warehouse_view: false,
  accessories_warehouse_edit: false,
  production_warehouse_view: false,
  production_warehouse_edit: false,
  purchase_requests_view: false,
  purchase_requests_edit: false,
  design_view: false,
  design_edit: false,
  cutting_view: false,
  cutting_edit: false,
  qc_view: false,
  qc_edit: false,
  printing_view: false,
  printing_edit: false,
  sewing_view: false,
  sewing_edit: false,
  assembly_packaging_view: false,
  assembly_packaging_edit: false,
  models_tracking_view: false,
  models_tracking_edit: false,
  reports_view: false,
  reports_edit: false,

  // Financial & Sensitive Checkboxes (صلاحية مستقلة لكل قسم)
  view_fabric_prices: false,
  edit_fabric_prices: false,
  view_accessory_prices: false,
  edit_accessory_prices: false,
  view_printing_prices: false,
  edit_printing_prices: false,
  view_sewing_prices: false,
  edit_sewing_prices: false,
  view_assembly_prices: false,
  edit_assembly_prices: false,
  send_whatsapp_requests: false,
  send_internal_messages: false,

  // Administrative & Global Settings Permissions
  manage_permissions: false,
  manage_users: false,
  manage_suppliers: false,
  manage_sizes: false,
  view_audit_logs: false,
  can_manage_hr: false,
  hr_jobs: false,
  hr_employees: false,
  hr_attendance: false,
  hr_rules: false,
  hr_loans: false,
  hr_penalties: false,
  hr_payroll: false,
  hr_reports: false,
  view_global_settings: false,
  edit_header_settings: false,
  edit_message_templates: false,

  // Section Notes Permissions
  can_add_design_notes: false,
  can_add_cutting_notes: false,
  can_add_qc_before_print_notes: false,
  can_add_qc_after_print_notes: false,
  can_add_sewing_notes: false,
  can_add_printing_notes: false,
  readiness_print: false,
  readiness_sewing: false,
  readiness_finishing: false,
  readiness_ironing: false,
  readiness_packaging: false,
  readiness_dest: false,
  previous_models_view: false,
  customize_navigation: false,
  model_stage_rollback: false,
  model_secondary_requirements: false,
  dozens_packing: false,
  finished_goods_warehouse: false,
  manage_finished_goods_prices: false,
  accounting_customers: false,
  accounting_invoices: false,
  accounting_cancel_invoice: false,
  executive_dashboard: false,
  tasks_personal: true,
  tasks_automated: false,
  tasks_delegated: true,
  tasks_delegate: false,
  view_model_costing_profitability: false
};

export const RoleManagementSection: React.FC = () => {
  const {
    roles,
    users,
    addRole,
    updateRole,
    deleteRole,
    canManagePermissions,
    canDelegatePermission,
    hasSpecificPermission,
    visibleRankOptions,
    visibleRankLevels,
    currentUserRank,
    rankLabelFor
  } = useApp();
  const [modalOpen, setModalOpen] = useState(false);
  const [editingRole, setEditingRole] = useState<CustomRole | null>(null);

  useModalBackHandler(modalOpen, () => setModalOpen(false));

  // Form states
  const [roleName, setRoleName] = useState('');
  const [roleDescription, setRoleDescription] = useState('');
  const [permissions, setPermissions] = useState<RolePermissions>(DEFAULT_PERMISSIONS);
  // الصلاحيات التي يحق لحاملي الدور منحها/تفويضها للغير (فارغة = كلها شخصية فقط).
  const [delegatable, setDelegatable] = useState<string[]>([]);

  // تظهر الصلاحية للمدير إذا كان يملكها، أو كان الدور يملكها أصلاً (ليتمكن من سحبها).
  // منح صلاحية جديدة يتطلب أن يملكها المدير الفعلي (fail-closed من الواجهة أيضاً).
  const isPermissionVisible = (permKey: string): boolean =>
    hasSpecificPermission(permKey) || Boolean((permissions as any)[permKey]);

  // Permissions modal main section (4 sections) + role rank
  const rankOptions = visibleRankOptions();
  const [permSection, setPermSection] = useState<'manufacturing' | 'hr' | 'admin' | 'roles'>(
    'manufacturing'
  );
  const [roleRank, setRoleRank] = useState<number>(() =>
    Number(visibleRankOptions()[visibleRankOptions().length - 1]?.value ?? 3)
  );

  // ---------------------------------------------------------------------------
  // الرتب: لا تُعرض إلا المستويات الأقل من مستوى المستخدم الحالي (Strict Less-Than).
  // من لا يملك أكثر من خيار واحد (رتبة 2 / رتبة 3) يُثبت تلقائياً على المستوى العام
  // ولا يظهر له تبويب "الأدوار والرتب" ولا أي مسمى أو شارة للمستويات.
  // ---------------------------------------------------------------------------
  const visibleRanks = visibleRankLevels();
  const canGrantRanks = rankOptions.length > 1;
  const showRankSection = currentUserRank !== 3 && canGrantRanks;
  const normalizedRank = (value?: number): 0 | 1 | 2 | 3 => {
    const rank = Number(value ?? 3);
    return rank === 0 || rank === 1 || rank === 2 || rank === 3 ? rank : 3;
  };
  // كروت الأدوار المعروضة: المستويات المرئية فقط (دون إظهار رتبة الإدارة العليا أبداً).
  const rankSafeRoles = roles.filter((role) => {
    const roleRank = normalizedRank(role.rank_level);
    if (roleRank === 0) return false;
    return visibleRanks.includes(roleRank);
  });
  // تسمية المستوى نسبية للمستخدم الحالي، وفارغة تماماً لصاحب الرتبة 3.
  const roleRankLabel = (role: CustomRole): string =>
    currentUserRank === 3
      ? ''
      : rankLabelFor(normalizedRank(role.rank_level)) || role.rank_label || '';
  // المستخدمون الذين يحق للمستخدم الحالي رؤيتهم داخل بطاقات الأدوار.
  const isUserVisibleToViewer = (user: (typeof users)[number]): boolean => {
    if (user.username?.toLowerCase() === 'sudo' || user.is_sudo) return false;
    const userRank = normalizedRank(user.rank_level);
    if (userRank === 0) return false;
    if (currentUserRank === 0) return true;
    return visibleRanks.includes(userRank);
  };

  if (!canManagePermissions()) {
    return (
      <div className="p-8 text-center bg-rose-50 dark:bg-rose-950/40 rounded-3xl border border-rose-200 dark:border-rose-800/60">
        <ShieldAlert className="w-12 h-12 text-rose-600 dark:text-rose-400 mx-auto mb-3" />
        <h3 className="text-lg font-bold text-rose-900 dark:text-rose-200">منطقة مقيدة بالصلاحيات</h3>
        <p className="text-sm text-rose-700 dark:text-rose-300 mt-1">
          قسم "إدارة الصلاحيات" متاح للمستخدمين الحاصلين على صلاحية (إدارة الصلاحيات والأدوار الديناميكية).
        </p>
      </div>
    );
  }

  const openAddModal = () => {
    setEditingRole(null);
    setRoleName('');
    setRoleDescription('');
    setPermissions({ ...DEFAULT_PERMISSIONS });
    setDelegatable([]);
    setRoleRank(Number(visibleRankOptions()[visibleRankOptions().length - 1]?.value ?? 3));
    setPermSection('manufacturing');
    setModalOpen(true);
  };

  const openEditModal = (role: CustomRole) => {
    // حماية إضافية: لا يمكن فتح دور خارج نطاق رؤية المستخدم الحالي.
    if (!rankSafeRoles.some((visibleRole) => visibleRole.id === role.id)) return;
    setEditingRole(role);
    setRoleName(role.name);
    setRoleDescription(role.description || '');
    setPermissions({
      ...DEFAULT_PERMISSIONS,
      ...role.permissions
    });
    setDelegatable([...(role.delegatable_permissions || [])]);
    const allowedRanks = visibleRankOptions().map((opt) => Number(opt.value));
    const currentRank = normalizedRank(role.rank_level);
    setRoleRank(
      allowedRanks.includes(currentRank) ? currentRank : allowedRanks[allowedRanks.length - 1] ?? 3
    );
    setPermSection('manufacturing');
    setModalOpen(true);
  };

  // تفعيل/تعطيل تفويض صلاحية واحدة (🔑 ↔ 🔒).
  const toggleDelegatable = (permKey: string) => {
    setDelegatable((prev) =>
      prev.includes(permKey) ? prev.filter((key) => key !== permKey) : [...prev, permKey]
    );
  };

  const handleToggle = (section: SystemSectionKey, type: 'view' | 'edit') => {
    const viewKey = `${section}_view` as keyof RolePermissions;
    const editKey = `${section}_edit` as keyof RolePermissions;

    setPermissions((prev) => {
      const next = { ...prev };
      if (type === 'view') {
        const newVal = !next[viewKey];
        // لا يمكن منح صلاحية لا يملكها المدير الحالي.
        if (newVal && !hasSpecificPermission(String(viewKey))) return prev;
        (next as any)[viewKey] = newVal;
        if (!newVal) {
          (next as any)[editKey] = false;
        }
      } else {
        const newVal = !next[editKey];
        if (newVal && !hasSpecificPermission(String(editKey))) return prev;
        (next as any)[editKey] = newVal;
        if (newVal) {
          (next as any)[viewKey] = true;
        }
      }
      return next;
    });
  };

  const handleToggleBooleanPerm = (key: keyof RolePermissions) => {
    setPermissions((prev) => {
      const next = { ...prev };
      const currentVal = Boolean(next[key]);
      const newVal = !currentVal;
      // لا يمكن منح صلاحية لا يملكها المدير الحالي.
      if (newVal && !hasSpecificPermission(String(key))) return prev;
      (next as any)[key] = newVal;

      // Auto enable view when edit is enabled
      if (newVal && key === 'edit_fabric_prices') next.view_fabric_prices = true;
      if (newVal && key === 'edit_accessory_prices') next.view_accessory_prices = true;
      if (newVal && key === 'edit_printing_prices') next.view_printing_prices = true;
      if (newVal && key === 'edit_sewing_prices') next.view_sewing_prices = true;
      if (newVal && key === 'edit_assembly_prices') next.view_assembly_prices = true;
      if (newVal && (key === 'edit_header_settings' || key === 'edit_message_templates')) {
        next.view_global_settings = true;
      }

      // Auto disable edit when view is disabled
      if (!newVal && key === 'view_fabric_prices') next.edit_fabric_prices = false;
      if (!newVal && key === 'view_accessory_prices') next.edit_accessory_prices = false;
      if (!newVal && key === 'view_printing_prices') next.edit_printing_prices = false;
      if (!newVal && key === 'view_sewing_prices') next.edit_sewing_prices = false;
      if (!newVal && key === 'view_assembly_prices') next.edit_assembly_prices = false;

      return next;
    });
  };

  const applyPreset = (preset: 'all_full' | 'all_view' | 'warehouse_only' | 'production_only') => {
    setPermissions((prev) => {
      const next = { ...prev };
      if (preset === 'all_full') {
        SYSTEM_SECTIONS.forEach((s) => {
          (next as any)[`${s.key}_view`] = true;
          (next as any)[`${s.key}_edit`] = true;
        });
        next.view_fabric_prices = true;
        next.edit_fabric_prices = true;
        next.view_accessory_prices = true;
        next.edit_accessory_prices = true;
        next.view_printing_prices = true;
        next.edit_printing_prices = true;
        next.view_sewing_prices = true;
        next.edit_sewing_prices = true;
        next.view_assembly_prices = true;
        next.edit_assembly_prices = true;
        next.send_whatsapp_requests = true;
        next.send_internal_messages = true;
        next.manage_permissions = true;
        next.manage_users = true;
        next.manage_suppliers = true;
        next.manage_sizes = true;
        next.view_audit_logs = true;
        next.can_manage_hr = true;
        next.hr_jobs = true;
        next.hr_employees = true;
        next.hr_attendance = true;
        next.hr_rules = true;
        next.hr_loans = true;
        next.hr_penalties = true;
        next.hr_payroll = true;
        next.hr_reports = true;
        next.view_global_settings = true;
        next.edit_header_settings = true;
        next.edit_message_templates = true;
        next.can_add_design_notes = true;
        next.can_add_cutting_notes = true;
        next.can_add_qc_before_print_notes = true;
        next.can_add_qc_after_print_notes = true;
        next.can_add_sewing_notes = true;
        next.can_add_printing_notes = true;
        next.readiness_print = true;
        next.readiness_sewing = true;
        next.readiness_finishing = true;
        next.readiness_ironing = true;
        next.readiness_packaging = true;
        next.readiness_dest = true;
        next.previous_models_view = true;
        next.customize_navigation = true;
        next.model_stage_rollback = false;
        next.model_secondary_requirements = true;
        next.dozens_packing = true;
        next.finished_goods_warehouse = true;
        next.manage_finished_goods_prices = true;
        next.accounting_customers = false;
        next.accounting_invoices = false;
        next.accounting_cancel_invoice = false;
        next.executive_dashboard = false;
        next.tasks_personal = true;
        next.tasks_automated = true;
        next.tasks_delegated = true;
        next.tasks_delegate = true;
        next.view_model_costing_profitability = false;
      } else if (preset === 'all_view') {
        SYSTEM_SECTIONS.forEach((s) => {
          (next as any)[`${s.key}_view`] = true;
          (next as any)[`${s.key}_edit`] = false;
        });
        next.view_fabric_prices = false;
        next.edit_fabric_prices = false;
        next.view_accessory_prices = false;
        next.edit_accessory_prices = false;
        next.view_printing_prices = false;
        next.edit_printing_prices = false;
        next.view_sewing_prices = false;
        next.edit_sewing_prices = false;
        next.view_assembly_prices = false;
        next.edit_assembly_prices = false;
        next.send_whatsapp_requests = false;
        next.manage_permissions = false;
        next.manage_users = false;
        next.can_manage_hr = false;
        next.hr_jobs = false;
        next.hr_employees = false;
        next.hr_attendance = false;
        next.hr_rules = false;
        next.hr_loans = false;
        next.hr_penalties = false;
        next.hr_payroll = false;
        next.hr_reports = false;
        next.edit_header_settings = false;
        next.edit_message_templates = false;
        next.can_add_design_notes = false;
        next.can_add_cutting_notes = false;
        next.can_add_qc_before_print_notes = false;
        next.can_add_qc_after_print_notes = false;
        next.can_add_sewing_notes = false;
        next.can_add_printing_notes = false;
        next.readiness_print = true;
        next.readiness_sewing = true;
        next.readiness_finishing = true;
        next.readiness_ironing = true;
        next.readiness_packaging = true;
        next.readiness_dest = true;
        next.customize_navigation = false;
        next.model_stage_rollback = false;
        next.model_secondary_requirements = true;
        next.dozens_packing = false;
        next.finished_goods_warehouse = true;
        next.manage_finished_goods_prices = false;
      } else if (preset === 'warehouse_only') {
        SYSTEM_SECTIONS.forEach((s) => {
          const isWh = s.key.includes('warehouse') || s.key === 'purchase_requests';
          (next as any)[`${s.key}_view`] = isWh;
          (next as any)[`${s.key}_edit`] = isWh;
        });
        next.send_whatsapp_requests = true;
        next.manage_suppliers = true;
        next.finished_goods_warehouse = true;
      } else if (preset === 'production_only') {
        SYSTEM_SECTIONS.forEach((s) => {
          const isProd = ['design', 'cutting', 'qc', 'printing', 'sewing', 'models_tracking', 'reports'].includes(s.key);
          (next as any)[`${s.key}_view`] = isProd;
          (next as any)[`${s.key}_edit`] = isProd;
        });
        next.can_add_design_notes = true;
        next.can_add_cutting_notes = true;
        next.can_add_qc_before_print_notes = true;
        next.can_add_qc_after_print_notes = true;
        next.can_add_sewing_notes = true;
        next.can_add_printing_notes = true;
        next.readiness_print = true;
        next.readiness_sewing = true;
        next.readiness_finishing = true;
        next.readiness_ironing = true;
        next.readiness_packaging = true;
        next.readiness_dest = true;
        next.dozens_packing = true;
      }
      // لا يمنح النمط السريع أي صلاحية لا يملكها المدير أو لا يحق له تفويضها.
      Object.keys(next).forEach((key) => {
        const changed = (next as any)[key] !== (prev as any)[key];
        if (changed && (!hasSpecificPermission(key) || !canDelegatePermission(key))) {
          (next as any)[key] = (prev as any)[key];
        }
      });
      return next;
    });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!roleName.trim()) return;

    // الرتبة لا يمكن أن تكون مساوية أو أعلى من رتبة المستخدم الحالي:
    // يُسمح فقط بالرتب المتاحة له، وإلا يُثبت الدور على المستوى العام (3).
    const allowedRanks = visibleRankOptions().map((opt) => Number(opt.value));
    const safeRank = allowedRanks.includes(Number(roleRank))
      ? Number(roleRank)
      : Number(allowedRanks[allowedRanks.length - 1] ?? 3);

    // لا يُحفظ في قائمة التفويض إلا ما يملكه الدور فعلاً (المفاتيح المعطلة تُستبعد).
    const delegatablePayload = Array.from(
      new Set(delegatable.filter((key) => Boolean((permissions as any)[key])))
    );

    if (editingRole) {
      updateRole(editingRole.id, {
        name: roleName.trim(),
        description: roleDescription.trim(),
        permissions,
        delegatable_permissions: delegatablePayload,
        rank_level: safeRank
      });
    } else {
      addRole({
        name: roleName.trim(),
        description: roleDescription.trim(),
        permissions,
        delegatable_permissions: delegatablePayload,
        rank_level: safeRank
      });
    }

    setModalOpen(false);
  };

  return (
    <div className="space-y-6">
      {/* Top Header */}
      <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 border border-slate-200/80 dark:border-slate-800 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-6 h-6 text-indigo-600 dark:text-indigo-400" />
            <h3 className="text-xl font-black text-slate-900 dark:text-slate-100 tracking-tight">
              إدارة الصلاحيات والأدوار الديناميكية (Dynamic Permissions)
            </h3>
          </div>
          <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-1">
            نظام صلاحيات ديناميكي بالكامل: تحديد صلاحيات الأقسام، ملاحظات كل مرحلة، الإعدادات العامة، الأسعار، وإدارة الصلاحيات لأي دور أو مستخدم.
          </p>
        </div>

        <button
          onClick={openAddModal}
          className="flex items-center justify-center gap-2 px-5 py-2.5 rounded-full bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs shadow-sm transition self-start sm:self-auto cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          <span>+ إضافة دور وظيفي جديد</span>
        </button>
      </div>

      {/* Roles Cards Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
        {rankSafeRoles.length === 0 && (
          <div className="col-span-full bg-white dark:bg-slate-900 rounded-3xl border border-slate-200/90 dark:border-slate-800 p-8 text-center">
            <ShieldAlert className="w-10 h-10 text-slate-300 dark:text-slate-600 mx-auto mb-2" />
            <p className="text-xs font-bold text-slate-500 dark:text-slate-400">
              لا توجد أدوار وظيفية متاحة للإدارة ضمن نطاق صلاحياتك الحالية.
            </p>
          </div>
        )}
        {rankSafeRoles.map((role) => {
          const userCount = users.filter(
            (u) => isUserVisibleToViewer(u) && (u.role_id === role.id || u.role === role.name)
          ).length;
          const allowedSectionsCount = SYSTEM_SECTIONS.filter(
            (s) => role.permissions[`${s.key}_view` as keyof RolePermissions]
          ).length;

          const hasFinancial =
            role.permissions.view_fabric_prices ||
            role.permissions.view_accessory_prices ||
            role.permissions.view_printing_prices ||
            role.permissions.view_sewing_prices ||
            role.permissions.view_assembly_prices;

          const hasNotesPerms = NOTES_PERMISSIONS_LIST.some((np) => Boolean(role.permissions[np.key]));
          const hasAdminPerms = Boolean(role.permissions.manage_permissions || role.permissions.manage_users);
          const hasHrPerms =
            Boolean(role.permissions.can_manage_hr) ||
            HR_PERMISSIONS_LIST.some((hp) => Boolean(role.permissions[hp.permKey]));

          return (
            <div
              key={role.id}
              className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200/90 dark:border-slate-800 p-5 shadow-xs hover:shadow-md transition-all flex flex-col justify-between group"
            >
              <div>
                <div className="flex items-start justify-between gap-2 mb-2">
                  <div className="flex items-center gap-2">
                    <div className="w-9 h-9 rounded-xl bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 flex items-center justify-center font-bold text-sm">
                      {role.name[0]}
                    </div>
                    <div>
                      <h4 className="font-extrabold text-base text-slate-900 dark:text-slate-100 leading-tight">
                        {role.name}
                      </h4>
                      <span className="text-[11px] font-semibold text-slate-400">
                        {userCount} موظف مرتبط
                      </span>
                      {roleRankLabel(role) && (
                        <span className="mt-1 inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-violet-50 dark:bg-violet-950/40 text-violet-800 dark:text-violet-300 border border-violet-200 dark:border-violet-800/60 text-[10px] font-black">
                          <ShieldCheck className="w-3 h-3" />
                          {roleRankLabel(role)}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-1 opacity-90 group-hover:opacity-100 transition">
                    <button
                      onClick={() => openEditModal(role)}
                      className="p-1.5 rounded-lg text-slate-500 dark:text-slate-400 hover:text-blue-600 dark:hover:text-blue-300 hover:bg-blue-50 dark:hover:bg-blue-950/50 transition cursor-pointer"
                      title="تعديل الصلاحيات"
                    >
                      <Edit2 className="w-4 h-4" />
                    </button>
                    <button
                      onClick={() => {
                        if (confirm(`هل أنت متأكد من حذف الدور الوظيفي "${role.name}"؟`)) {
                          deleteRole(role.id);
                        }
                      }}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 dark:hover:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/50 transition cursor-pointer"
                      title="حذف الدور"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                <p className="text-xs text-slate-500 dark:text-slate-400 line-clamp-2 min-h-[32px] mb-4">
                  {role.description || 'لا يوجد وصف محدد لهذا الدور'}
                </p>

                {/* Badges for active sections */}
                <div className="space-y-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                  <div className="flex items-center justify-between text-xs font-bold text-slate-600 dark:text-slate-300">
                    <span>الأقسام المصرح بها:</span>
                    <span className="text-blue-600 dark:text-blue-400">
                      {allowedSectionsCount} من {SYSTEM_SECTIONS.length}
                    </span>
                  </div>

                  <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto pt-1">
                    {SYSTEM_SECTIONS.map((sec) => {
                      const canView = role.permissions[`${sec.key}_view` as keyof RolePermissions];
                      const canEdit = role.permissions[`${sec.key}_edit` as keyof RolePermissions];
                      if (!canView) return null;

                      return (
                        <span
                          key={sec.key}
                          className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                            canEdit
                              ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                              : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-800'
                          }`}
                        >
                          {sec.label} {canEdit ? '✍️' : '👁️'}
                        </span>
                      );
                    })}
                  </div>

                  {/* Indicators */}
                  <div className="pt-2 flex flex-wrap gap-1 text-[10px] font-semibold">
                    {hasAdminPerms && (
                      <span className="bg-indigo-50 dark:bg-indigo-950/40 text-indigo-800 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60 px-2 py-0.5 rounded-full flex items-center gap-1">
                        <ShieldCheck className="w-3 h-3 text-indigo-600 dark:text-indigo-400" />
                        إدارة وصلاحيات
                      </span>
                    )}
                    {hasNotesPerms && (
                      <span className="bg-purple-50 dark:bg-purple-950/40 text-purple-800 dark:text-purple-300 border border-purple-200 dark:border-purple-800/60 px-2 py-0.5 rounded-full flex items-center gap-1">
                        <FileText className="w-3 h-3 text-purple-600 dark:text-purple-400" />
                        كتابة ملاحظات
                      </span>
                    )}
                    {hasHrPerms && (
                      <span className="bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60 px-2 py-0.5 rounded-full flex items-center gap-1">
                        <Users className="w-3 h-3 text-rose-600 dark:text-rose-400" />
                        موارد بشرية
                      </span>
                    )}
                    {hasFinancial && (
                      <span className="bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60 px-2 py-0.5 rounded-full flex items-center gap-1">
                        <Coins className="w-3 h-3 text-amber-600 dark:text-amber-400" />
                        صلاحيات مالية
                      </span>
                    )}
                    {role.permissions.send_whatsapp_requests && (
                      <span className="bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60 px-2 py-0.5 rounded-full flex items-center gap-1">
                        <MessageCircle className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                        طلبات واتساب
                      </span>
                    )}
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Add / Edit Role Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-[90] flex items-center justify-center p-2 sm:p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in duration-200">
          <div className="bg-white dark:bg-slate-900 rounded-3xl w-[95vw] sm:w-full max-w-4xl max-h-[90vh] flex flex-col shadow-2xl border border-slate-200 dark:border-slate-800 overflow-hidden">
            {/* Header */}
            <div className="p-4 sm:p-6 border-b border-slate-100 dark:border-slate-800 flex items-start sm:items-center justify-between gap-2 shrink-0 bg-slate-50/70 dark:bg-slate-800/50">
              <div className="flex items-center gap-3 min-w-0">
                <div className="p-2.5 rounded-xl bg-indigo-600 text-white shadow-xs shrink-0">
                  <ShieldCheck className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <h3 className="font-extrabold text-sm sm:text-lg text-slate-900 dark:text-slate-100 break-words">
                    {editingRole ? `تعديل صلاحيات دور: ${editingRole.name}` : 'إنشاء دور وظيفي ديناميكي جديد'}
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    حدد صلاحيات الأقسام، ملاحظات العمل، الإعدادات العامة، والصلاحيات الإدارية والمالية.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="p-2 rounded-xl text-slate-400 hover:text-slate-700 dark:hover:text-slate-100 hover:bg-slate-200/50 dark:hover:bg-slate-700 transition cursor-pointer shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Scrollable Form Body */}
            <form onSubmit={handleSubmit} className="flex-grow overflow-y-auto p-4 sm:p-6 space-y-5 sm:space-y-6">
              {/* Basic Info */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1.5">
                    اسم الدور الوظيفي <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={roleName}
                    onChange={(e) => setRoleName(e.target.value)}
                    placeholder="مثال: مسؤول المخازن والمشتريات"
                    className="w-full px-4 py-2.5 text-sm rounded-xl border border-slate-300 dark:border-slate-700 focus:outline-hidden focus:ring-2 focus:ring-indigo-500 text-slate-900 dark:text-slate-100 bg-white dark:bg-slate-800/80"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1.5">
                    وصف مختصر للدور والمهام
                  </label>
                  <input
                    type="text"
                    value={roleDescription}
                    onChange={(e) => setRoleDescription(e.target.value)}
                    placeholder="مثال: إدارة المخزون وطلب النواقص ومتابعة الجرد"
                    className="w-full px-4 py-2.5 text-sm rounded-xl border border-slate-300 dark:border-slate-700 focus:outline-hidden focus:ring-2 focus:ring-indigo-500 text-slate-900 dark:text-slate-100 bg-white dark:bg-slate-800/80"
                  />
                </div>
              </div>

              {/* شرح آلية التفويض (🔒 / 🔑) */}
              <div className="flex items-start gap-2 p-3 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-[11px] text-amber-900 dark:text-amber-200">
                <Lock className="w-4 h-4 shrink-0 mt-0.5 text-amber-700 dark:text-amber-300" />
                <div className="space-y-1.5">
                  <span className="font-black block">آلية تفويض الصلاحيات (🔒 / 🔑)</span>
                  <span className="block">
                    كل صلاحية <b>شخصية فقط (🔒)</b> افتراضياً ولا يمكن منحها للغير. اضغط الزر بجوار الصلاحية
                    لتحويلها إلى <b>قابلة للتفويض (🔑)</b>، فيحقّ لحاملي هذا الدور منحها وتوريثها لمن هم أدنى منهم فقط.
                  </span>
                  <span className="flex flex-wrap items-center gap-1.5 pt-0.5">
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800/60 text-blue-700 dark:text-blue-300 font-black">
                      <Lock className="w-3 h-3" aria-hidden="true" /> رؤية
                    </span>
                    <span className="text-amber-800 dark:text-amber-300">= تفويض الرؤية والمشاهدة (أزرق)</span>
                    <span className="text-amber-300 dark:text-amber-700">|</span>
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 text-emerald-700 dark:text-emerald-300 font-black">
                      <Lock className="w-3 h-3" aria-hidden="true" /> تعديل
                    </span>
                    <span className="text-amber-800 dark:text-amber-300">= تفويض التعديل والحفظ (أخضر)</span>
                  </span>
                </div>
              </div>

              {/* Quick Presets */}
              <div className="bg-slate-50 dark:bg-slate-800/70 p-4 rounded-2xl border border-slate-200/80 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold text-slate-600 dark:text-slate-300">تطبيق نمط صلاحيات سريع:</span>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => applyPreset('all_full')}
                    className="px-3 py-1 rounded-lg text-xs font-bold bg-white dark:bg-slate-900 hover:bg-blue-50 dark:hover:bg-blue-950/50 text-blue-700 dark:text-blue-300 border border-slate-200 dark:border-slate-800 shadow-2xs cursor-pointer"
                  >
                    تحديد الكل (كامل + إداري + مالي)
                  </button>
                  <button
                    type="button"
                    onClick={() => applyPreset('warehouse_only')}
                    className="px-3 py-1 rounded-lg text-xs font-bold bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-800 shadow-2xs cursor-pointer"
                  >
                    مخازن فقط
                  </button>
                  <button
                    type="button"
                    onClick={() => applyPreset('production_only')}
                    className="px-3 py-1 rounded-lg text-xs font-bold bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-800 shadow-2xs cursor-pointer"
                  >
                    خطوط إنتاج وتشغيل + ملاحظات
                  </button>
                  <button
                    type="button"
                    onClick={() => applyPreset('all_view')}
                    className="px-3 py-1 rounded-lg text-xs font-bold bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-800 shadow-2xs cursor-pointer"
                  >
                    مشاهدة فقط (بدون تعديل)
                  </button>
                </div>
              </div>

              {/* Permissions Section Switcher (3 main sections + رتب عند السماح) */}
              <div
                className={`grid grid-cols-2 gap-2 ${
                  showRankSection ? 'lg:grid-cols-4' : 'lg:grid-cols-3'
                }`}
              >
                {[
                  { id: 'manufacturing', label: 'التصنيع', hint: 'الأقسام والملاحظات والأسعار', icon: Boxes },
                  { id: 'hr', label: 'الموارد البشرية', hint: 'تبويبات HR المستقلة', icon: Users },
                  { id: 'admin', label: 'الإدارة والإعدادات', hint: 'الحسابات والإعدادات العامة', icon: Settings },
                  // يظهر تبويب الأدوار والرتب فقط لمن يملك خيارات مستوى فعلية
                  // (رتبة 3 لا يعلم بوجود نظام رتب أصلاً، ورتبة 2 مثبتة على العام).
                  ...(showRankSection
                    ? [{ id: 'roles', label: 'الأدوار والرتب', hint: 'نطاق الرؤية والتحكم للدور', icon: ShieldCheck }]
                    : [])
                ].map((tab) => {
                  const Icon = tab.icon;
                  const active = permSection === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() =>
                        setPermSection(tab.id as 'manufacturing' | 'hr' | 'admin' | 'roles')
                      }
                      className={`p-3 rounded-2xl border text-start transition cursor-pointer ${
                        active
                          ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm'
                          : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-800 hover:border-indigo-300 dark:hover:border-indigo-700'
                      }`}
                    >
                      <div className="flex items-center gap-2 font-black text-xs">
                        <Icon className="w-4 h-4" />
                        <span>{tab.label}</span>
                      </div>
                      <span
                        className={`block text-[10px] mt-0.5 ${
                          active ? 'text-indigo-100' : 'text-slate-500 dark:text-slate-400'
                        }`}
                      >
                        {tab.hint}
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* ===== SECTION 1: MANUFACTURING ===== */}
              {permSection === 'manufacturing' && (
                <>
              {/* SECTION 1: System Modules (View / Edit Grid) */}
              <div>
                <h4 className="text-sm font-extrabold text-slate-900 dark:text-slate-100 mb-3 flex items-center gap-2">
                  <span>1. صلاحيات الأقسام الرئيسية ({SYSTEM_SECTIONS.length} أقسام):</span>
                </h4>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {SYSTEM_SECTIONS.filter(
                    (sec) =>
                      isPermissionVisible(`${sec.key}_view`) ||
                      isPermissionVisible(`${sec.key}_edit`)
                  ).map((sec) => {
                    const viewKey = `${sec.key}_view` as keyof RolePermissions;
                    const editKey = `${sec.key}_edit` as keyof RolePermissions;
                    const canView = Boolean(permissions[viewKey]);
                    const canEdit = Boolean(permissions[editKey]);
                    const Icon = sec.icon;

                    return (
                      <div
                        key={sec.key}
                        className={`p-3.5 rounded-2xl border transition-all ${
                          canView ? 'bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-700 shadow-2xs' : 'bg-slate-50/70 dark:bg-slate-800/50 border-slate-200 dark:border-slate-800 opacity-70'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2 mb-2">
                          <div className="flex items-center gap-2.5">
                            <div className={`p-2 rounded-xl ${sec.bgColor} ${sec.color}`}>
                              <Icon className="w-4 h-4" />
                            </div>
                            <div>
                              <span className="font-extrabold text-sm text-slate-900 dark:text-slate-100 block leading-tight">
                                {sec.label}
                              </span>
                              <span className="text-[10px] text-slate-500 dark:text-slate-400 line-clamp-1">
                                {sec.description}
                              </span>
                            </div>
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-2 mt-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                          <button
                            type="button"
                            onClick={() => handleToggle(sec.key, 'view')}
                            className={`flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded-xl text-xs font-bold transition border cursor-pointer ${
                              canView
                                ? 'bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-800/60 shadow-2xs'
                                : 'bg-white dark:bg-slate-900 text-slate-400 border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800'
                            }`}
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>رؤية ومشاهدة</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => handleToggle(sec.key, 'edit')}
                            className={`flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded-xl text-xs font-bold transition border cursor-pointer ${
                              canEdit
                                ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60 shadow-2xs'
                                : 'bg-white dark:bg-slate-900 text-slate-400 border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800'
                            }`}
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                            <span>تعديل وحفظ</span>
                          </button>
                        </div>

                        {(canView || canEdit) && (
                          <div className="grid grid-cols-2 gap-2 mt-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                            <div className="flex justify-center">
                              <DelegationBadge
                                permKey={String(viewKey)}
                                granted={Boolean(canView)}
                                isDelegatable={delegatable.includes(String(viewKey))}
                                canDelegate={canDelegatePermission(String(viewKey))}
                                onToggle={toggleDelegatable}
                                scope="view"
                                label="رؤية"
                              />
                            </div>
                            <div className="flex justify-center">
                              <DelegationBadge
                                permKey={String(editKey)}
                                granted={Boolean(canEdit)}
                                isDelegatable={delegatable.includes(String(editKey))}
                                canDelegate={canDelegatePermission(String(editKey))}
                                onToggle={toggleDelegatable}
                                scope="edit"
                                label="تعديل"
                              />
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* SECTION 2: Department Notes Permissions (Task 4) */}
              <div className="bg-purple-50/60 dark:bg-purple-950/40 rounded-3xl p-5 border border-purple-200/90 dark:border-purple-800/60 space-y-4">
                <div className="flex items-center gap-2.5">
                  <div className="p-2 bg-purple-600 text-white rounded-xl shadow-xs">
                    <FileText className="w-5 h-5" />
                  </div>
                  <div>
                    <h4 className="font-black text-sm text-purple-950 dark:text-purple-200">
                      2. صلاحيات تسجيل الملاحظات المستقلة لكل قسم (Notes Permissions)
                    </h4>
                    <p className="text-[11px] text-purple-800 dark:text-purple-300">
                      وصول الموظف للقسم لا يعني قدرته على كتابة ملاحظة؛ حدد بدقة الأقسام التي يحق لهذا الدور كتابة ملاحظات بها.
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  {NOTES_PERMISSIONS_LIST.filter((np) => isPermissionVisible(String(np.key))).map((np) => (
                    <label
                      key={np.key}
                      className="flex items-center gap-3 p-3 bg-white dark:bg-slate-900 rounded-2xl border border-purple-200 dark:border-purple-800/60 hover:border-purple-400 dark:hover:border-purple-700 cursor-pointer transition shadow-2xs"
                    >
                      <input
                        type="checkbox"
                        checked={Boolean(permissions[np.key])}
                        onChange={() => handleToggleBooleanPerm(np.key)}
                        className="w-4 h-4 text-purple-600 dark:text-purple-400 rounded-sm focus:ring-purple-500"
                      />
                      <div className="text-start flex-1">
                        <span className="font-bold text-xs text-slate-900 dark:text-slate-100 block">{np.label}</span>
                        <span className="text-[10px] text-slate-500 dark:text-slate-400">{np.description}</span>
                      </div>
                      <DelegationBadge
                        permKey={String(np.key)}
                        granted={Boolean(permissions[np.key])}
                        isDelegatable={delegatable.includes(String(np.key))}
                        canDelegate={canDelegatePermission(String(np.key))}
                        onToggle={toggleDelegatable}
                        tone="purple"
                      />
                    </label>
                  ))}
                </div>
              </div>

              {/* Model Readiness Per-Stage Permissions (جاهزية الموديلات — 6 مراحل مستقلة) */}
              {READINESS_PERMISSIONS_LIST.some((rp) => isPermissionVisible(String(rp.permKey))) && (
                <div className="bg-emerald-50/60 dark:bg-emerald-950/40 rounded-3xl p-5 border border-emerald-200/90 dark:border-emerald-800/60 space-y-4">
                  <div className="flex items-center gap-2.5">
                    <div className="p-2 bg-emerald-600 text-white rounded-xl shadow-xs">
                      <CheckCircle2 className="w-5 h-5" />
                    </div>
                    <div>
                      <h4 className="font-black text-sm text-emerald-950 dark:text-emerald-200">
                        صلاحيات جاهزية الموديلات (Model Readiness — مستقلة لكل مرحلة)
                      </h4>
                      <p className="text-[11px] text-emerald-800 dark:text-emerald-300">
                        حدّد بدقة مراحل الجاهزية التي يحق لهذا الدور فتحها ومتابعتها من القائمة الجانبية.
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                    {READINESS_PERMISSIONS_LIST.filter((rp) =>
                      isPermissionVisible(String(rp.permKey))
                    ).map((rp) => (
                      <label
                        key={rp.key}
                        className="flex items-center gap-3 p-3 bg-white dark:bg-slate-900 rounded-2xl border border-emerald-200 dark:border-emerald-800/60 hover:border-emerald-400 dark:hover:border-emerald-700 cursor-pointer transition shadow-2xs"
                      >
                        <input
                          type="checkbox"
                          checked={Boolean(permissions[rp.permKey])}
                          onChange={() => handleToggleBooleanPerm(rp.permKey)}
                          className="w-4 h-4 text-emerald-600 dark:text-emerald-400 rounded-sm focus:ring-emerald-500"
                        />
                        <div className="text-start flex-1">
                          <span className="font-bold text-xs text-slate-900 dark:text-slate-100 block">{rp.label}</span>
                          <span className="text-[10px] text-slate-500 dark:text-slate-400">{rp.description}</span>
                        </div>
                        <DelegationBadge
                          permKey={String(rp.permKey)}
                          granted={Boolean(permissions[rp.permKey])}
                          isDelegatable={delegatable.includes(String(rp.permKey))}
                          canDelegate={canDelegatePermission(String(rp.permKey))}
                          onToggle={toggleDelegatable}
                          tone="emerald"
                        />
                      </label>
                    ))}
                  </div>
                </div>
              )}

                </>
              )}

              {/* ===== SECTION 2: HUMAN RESOURCES (Per-Tab) ===== */}
              {permSection === 'hr' && (
                <div className="bg-rose-50/60 dark:bg-rose-950/40 rounded-3xl p-5 border border-rose-200/90 dark:border-rose-800/60 space-y-4">
                  <div className="flex items-center gap-2.5">
                    <div className="p-2 bg-rose-600 text-white rounded-xl shadow-xs">
                      <Users className="w-5 h-5" />
                    </div>
                    <div>
                      <h4 className="font-black text-sm text-rose-950 dark:text-rose-200">
                        صلاحيات تبويبات الموارد البشرية (Per-Tab HR Permissions)
                      </h4>
                      <p className="text-[11px] text-rose-800 dark:text-rose-300">
                        كل تبويب له صلاحية مستقلة. منح «إدارة الموارد البشرية» العامة يفتح كل
                        التبويبات تلقائياً.
                      </p>
                    </div>
                  </div>

                  {isPermissionVisible('can_manage_hr') && (
                  <label className="flex items-center gap-3 p-3 bg-white dark:bg-slate-900 rounded-2xl border border-rose-300 dark:border-rose-800/60 hover:border-rose-500 cursor-pointer transition shadow-2xs">
                    <input
                      type="checkbox"
                      checked={Boolean(permissions.can_manage_hr)}
                      onChange={() => handleToggleBooleanPerm('can_manage_hr')}
                      className="w-4 h-4 text-rose-600 dark:text-rose-400 rounded-sm focus:ring-rose-500"
                    />
                    <div className="text-start flex-1">
                      <span className="font-black text-xs text-rose-950 dark:text-rose-200 block">
                        صلاحية إدارة الموارد البشرية كاملة (Master)
                      </span>
                      <span className="text-[10px] text-slate-500 dark:text-slate-400">
                        تمنح كل تبويبات الموارد البشرية دفعة واحدة
                      </span>
                    </div>
                    <DelegationBadge
                      permKey="can_manage_hr"
                      granted={Boolean(permissions.can_manage_hr)}
                      isDelegatable={delegatable.includes('can_manage_hr')}
                      canDelegate={canDelegatePermission('can_manage_hr')}
                      onToggle={toggleDelegatable}
                      tone="rose"
                    />
                  </label>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {HR_PERMISSIONS_LIST.filter(
                      (hp) =>
                        Boolean(permissions.can_manage_hr) ||
                        isPermissionVisible(String(hp.permKey))
                    ).map((hp) => {
                      const masterOn = Boolean(permissions.can_manage_hr);
                      const enabled = masterOn || Boolean(permissions[hp.permKey]);
                      return (
                        <label
                          key={hp.key}
                          className={`flex items-center gap-3 p-3 rounded-2xl border transition shadow-2xs ${
                            enabled
                              ? 'bg-white dark:bg-slate-900 border-rose-300 dark:border-rose-800/60'
                              : 'bg-slate-50/70 dark:bg-slate-800/50 border-slate-200 dark:border-slate-800 opacity-80'
                          } ${masterOn ? 'cursor-not-allowed' : 'cursor-pointer hover:border-rose-400 dark:hover:border-rose-700'}`}
                        >
                          <input
                            type="checkbox"
                            disabled={masterOn}
                            checked={enabled}
                            onChange={() => handleToggleBooleanPerm(hp.permKey)}
                            className="w-4 h-4 text-rose-600 dark:text-rose-400 rounded-sm focus:ring-rose-500"
                          />
                          <div className="text-start flex-1">
                            <span className="font-bold text-xs text-slate-900 dark:text-slate-100 block">
                              {hp.label}
                            </span>
                            <span className="text-[10px] text-slate-500 dark:text-slate-400">{hp.description}</span>
                          </div>
                          <DelegationBadge
                            permKey={String(hp.permKey)}
                            granted={!masterOn && Boolean(permissions[hp.permKey])}
                            isDelegatable={delegatable.includes(String(hp.permKey))}
                            canDelegate={canDelegatePermission(String(hp.permKey))}
                            onToggle={toggleDelegatable}
                            tone="rose"
                          />
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* ===== SECTION 3: ADMIN & SETTINGS ===== */}
              {permSection === 'admin' && (
                <>
              {/* SECTION 3: Dynamic Administrative & Global Site Settings Permissions (Tasks 2 & 3) */}
              <div className="bg-indigo-50/60 dark:bg-indigo-950/40 rounded-3xl p-5 border border-indigo-200/90 dark:border-indigo-800/60 space-y-4">
                <div className="flex items-center gap-2.5">
                  <div className="p-2 bg-indigo-600 text-white rounded-xl shadow-xs">
                    <Settings className="w-5 h-5" />
                  </div>
                  <div>
                    <h4 className="font-black text-sm text-indigo-950 dark:text-indigo-200">
                      3. الصلاحيات الإدارية وإعدادات الموقع العامة (Admin & Global Settings)
                    </h4>
                    <p className="text-[11px] text-indigo-800 dark:text-indigo-300">
                      يمكنك منح أي من هذه الصلاحيات لأي دور وظيفي أو مستخدم (بما في ذلك صلاحية إدارة الصلاحيات وتعديل الهيدر والرسائل).
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  {ADMIN_AND_SETTINGS_PERMISSIONS_LIST.filter((ap) => isPermissionVisible(String(ap.key))).map((ap) => (
                    <label
                      key={ap.key}
                      className="flex items-center gap-3 p-3 bg-white dark:bg-slate-900 rounded-2xl border border-indigo-200 dark:border-indigo-800/60 hover:border-indigo-400 dark:hover:border-indigo-700 cursor-pointer transition shadow-2xs"
                    >
                      <input
                        type="checkbox"
                        checked={Boolean(permissions[ap.key])}
                        onChange={() => handleToggleBooleanPerm(ap.key)}
                        className="w-4 h-4 text-indigo-600 dark:text-indigo-400 rounded-sm focus:ring-indigo-500"
                      />
                      <div className="text-start flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="font-bold text-xs text-slate-900 dark:text-slate-100">{ap.label}</span>
                          {ap.badge && (
                            <span className="px-1.5 py-0.2 rounded-full bg-indigo-100 dark:bg-indigo-950/50 text-indigo-800 dark:text-indigo-300 text-[9px] font-black">
                              {ap.badge}
                            </span>
                          )}
                        </div>
                        <span className="text-[10px] text-slate-500 dark:text-slate-400 block">{ap.description}</span>
                      </div>
                      <DelegationBadge
                        permKey={String(ap.key)}
                        granted={Boolean(permissions[ap.key])}
                        isDelegatable={delegatable.includes(String(ap.key))}
                        canDelegate={canDelegatePermission(String(ap.key))}
                        onToggle={toggleDelegatable}
                        tone="indigo"
                      />
                    </label>
                  ))}
                </div>
              </div>

                </>
              )}

              {/* ===== SECTION 4: MANUFACTURING (Financial & WhatsApp) ===== */}
              {permSection === 'manufacturing' && (
                <>
              {/* SECTION 4: Fine-grained Financial & WhatsApp Permissions */}
              <div className="bg-amber-50/60 dark:bg-amber-950/40 rounded-3xl p-5 border border-amber-200/90 dark:border-amber-800/60 space-y-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <div className="p-2 bg-amber-500 text-white rounded-xl shadow-xs">
                      <Coins className="w-5 h-5" />
                    </div>
                    <div>
                      <h4 className="font-black text-sm text-amber-950 dark:text-amber-200">
                        4. الصلاحيات المالية والتواصل الحساس (Financial & WhatsApp)
                      </h4>
                      <p className="text-[11px] text-amber-800 dark:text-amber-300">
                        من يمتلك هذه الخيارات فقط هو من تظهر له خانات الأسعار والتكلفة وأزرار طلبات الواتساب في النظام.
                      </p>
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
                  {/* Fabric Prices */}
                  <label
                    style={{ display: isPermissionVisible('view_fabric_prices') ? undefined : 'none' }}
                    className="flex items-center gap-3 p-3 bg-white dark:bg-slate-900 rounded-2xl border border-amber-200 dark:border-amber-800/60 hover:border-amber-400 dark:hover:border-amber-700 cursor-pointer transition shadow-2xs"
                  >
                    <input
                      type="checkbox"
                      checked={permissions.view_fabric_prices}
                      onChange={() => handleToggleBooleanPerm('view_fabric_prices')}
                      className="w-4 h-4 text-amber-600 dark:text-amber-400 rounded-sm focus:ring-amber-500"
                    />
                    <div className="text-start flex-1">
                      <span className="font-bold text-xs text-slate-900 dark:text-slate-100 block">رؤية أسعار القماش</span>
                      <span className="text-[10px] text-slate-500 dark:text-slate-400">إظهار أسعار الكيلو/التوب في مخزن الأقمشة</span>
                    </div>
                    <DelegationBadge
                      permKey="view_fabric_prices"
                      granted={Boolean(permissions.view_fabric_prices)}
                      isDelegatable={delegatable.includes('view_fabric_prices')}
                      canDelegate={canDelegatePermission('view_fabric_prices')}
                      onToggle={toggleDelegatable}
                      tone="amber"
                    />
                  </label>

                  <label
                    style={{ display: isPermissionVisible('edit_fabric_prices') ? undefined : 'none' }}
                    className="flex items-center gap-3 p-3 bg-white dark:bg-slate-900 rounded-2xl border border-amber-200 dark:border-amber-800/60 hover:border-amber-400 dark:hover:border-amber-700 cursor-pointer transition shadow-2xs"
                  >
                    <input
                      type="checkbox"
                      checked={permissions.edit_fabric_prices}
                      onChange={() => handleToggleBooleanPerm('edit_fabric_prices')}
                      className="w-4 h-4 text-amber-600 dark:text-amber-400 rounded-sm focus:ring-amber-500"
                    />
                    <div className="text-start flex-1">
                      <span className="font-bold text-xs text-slate-900 dark:text-slate-100 block">تعديل أسعار القماش</span>
                      <span className="text-[10px] text-slate-500 dark:text-slate-400">السماح بتحديث سعر الوحدة لألوان الأقمشة</span>
                    </div>
                    <DelegationBadge
                      permKey="edit_fabric_prices"
                      granted={Boolean(permissions.edit_fabric_prices)}
                      isDelegatable={delegatable.includes('edit_fabric_prices')}
                      canDelegate={canDelegatePermission('edit_fabric_prices')}
                      onToggle={toggleDelegatable}
                      tone="amber"
                    />
                  </label>

                  {/* Accessory Prices */}
                  <label
                    style={{ display: isPermissionVisible('view_accessory_prices') ? undefined : 'none' }}
                    className="flex items-center gap-3 p-3 bg-white dark:bg-slate-900 rounded-2xl border border-amber-200 dark:border-amber-800/60 hover:border-amber-400 dark:hover:border-amber-700 cursor-pointer transition shadow-2xs"
                  >
                    <input
                      type="checkbox"
                      checked={permissions.view_accessory_prices}
                      onChange={() => handleToggleBooleanPerm('view_accessory_prices')}
                      className="w-4 h-4 text-amber-600 dark:text-amber-400 rounded-sm focus:ring-amber-500"
                    />
                    <div className="text-start flex-1">
                      <span className="font-bold text-xs text-slate-900 dark:text-slate-100 block">رؤية أسعار الإكسسوارات</span>
                      <span className="text-[10px] text-slate-500 dark:text-slate-400">إظهار سعر القطعة في مخزن الإكسسوارات والمستلزمات</span>
                    </div>
                    <DelegationBadge
                      permKey="view_accessory_prices"
                      granted={Boolean(permissions.view_accessory_prices)}
                      isDelegatable={delegatable.includes('view_accessory_prices')}
                      canDelegate={canDelegatePermission('view_accessory_prices')}
                      onToggle={toggleDelegatable}
                      tone="amber"
                    />
                  </label>

                  <label
                    style={{ display: isPermissionVisible('edit_accessory_prices') ? undefined : 'none' }}
                    className="flex items-center gap-3 p-3 bg-white dark:bg-slate-900 rounded-2xl border border-amber-200 dark:border-amber-800/60 hover:border-amber-400 dark:hover:border-amber-700 cursor-pointer transition shadow-2xs"
                  >
                    <input
                      type="checkbox"
                      checked={permissions.edit_accessory_prices}
                      onChange={() => handleToggleBooleanPerm('edit_accessory_prices')}
                      className="w-4 h-4 text-amber-600 dark:text-amber-400 rounded-sm focus:ring-amber-500"
                    />
                    <div className="text-start flex-1">
                      <span className="font-bold text-xs text-slate-900 dark:text-slate-100 block">تعديل أسعار الإكسسوارات</span>
                      <span className="text-[10px] text-slate-500 dark:text-slate-400">السماح بتحديث وتعديل أسعار أصناف الإكسسوارات</span>
                    </div>
                    <DelegationBadge
                      permKey="edit_accessory_prices"
                      granted={Boolean(permissions.edit_accessory_prices)}
                      isDelegatable={delegatable.includes('edit_accessory_prices')}
                      canDelegate={canDelegatePermission('edit_accessory_prices')}
                      onToggle={toggleDelegatable}
                      tone="amber"
                    />
                  </label>

                  {/* Printing Prices */}
                  <label
                    style={{ display: isPermissionVisible('view_printing_prices') ? undefined : 'none' }}
                    className="flex items-center gap-3 p-3 bg-white dark:bg-slate-900 rounded-2xl border border-amber-200 dark:border-amber-800/60 hover:border-amber-400 dark:hover:border-amber-700 cursor-pointer transition shadow-2xs"
                  >
                    <input
                      type="checkbox"
                      checked={permissions.view_printing_prices}
                      onChange={() => handleToggleBooleanPerm('view_printing_prices')}
                      className="w-4 h-4 text-amber-600 dark:text-amber-400 rounded-sm focus:ring-amber-500"
                    />
                    <div className="text-start flex-1">
                      <span className="font-bold text-xs text-slate-900 dark:text-slate-100 block">رؤية أسعار المطابع</span>
                      <span className="text-[10px] text-slate-500 dark:text-slate-400">إظهار سعر طباعة القطعة والإجمالي</span>
                    </div>
                    <DelegationBadge
                      permKey="view_printing_prices"
                      granted={Boolean(permissions.view_printing_prices)}
                      isDelegatable={delegatable.includes('view_printing_prices')}
                      canDelegate={canDelegatePermission('view_printing_prices')}
                      onToggle={toggleDelegatable}
                      tone="amber"
                    />
                  </label>

                  <label
                    style={{ display: isPermissionVisible('edit_printing_prices') ? undefined : 'none' }}
                    className="flex items-center gap-3 p-3 bg-white dark:bg-slate-900 rounded-2xl border border-amber-200 dark:border-amber-800/60 hover:border-amber-400 dark:hover:border-amber-700 cursor-pointer transition shadow-2xs"
                  >
                    <input
                      type="checkbox"
                      checked={permissions.edit_printing_prices}
                      onChange={() => handleToggleBooleanPerm('edit_printing_prices')}
                      className="w-4 h-4 text-amber-600 dark:text-amber-400 rounded-sm focus:ring-amber-500"
                    />
                    <div className="text-start flex-1">
                      <span className="font-bold text-xs text-slate-900 dark:text-slate-100 block">تعديل أسعار المطابع</span>
                      <span className="text-[10px] text-slate-500 dark:text-slate-400">تسجيل وتعديل سعر تشغيل المطابع</span>
                    </div>
                    <DelegationBadge
                      permKey="edit_printing_prices"
                      granted={Boolean(permissions.edit_printing_prices)}
                      isDelegatable={delegatable.includes('edit_printing_prices')}
                      canDelegate={canDelegatePermission('edit_printing_prices')}
                      onToggle={toggleDelegatable}
                      tone="amber"
                    />
                  </label>

                  {/* Sewing Prices */}
                  <label
                    style={{ display: isPermissionVisible('view_sewing_prices') ? undefined : 'none' }}
                    className="flex items-center gap-3 p-3 bg-white dark:bg-slate-900 rounded-2xl border border-amber-200 dark:border-amber-800/60 hover:border-amber-400 dark:hover:border-amber-700 cursor-pointer transition shadow-2xs"
                  >
                    <input
                      type="checkbox"
                      checked={permissions.view_sewing_prices}
                      onChange={() => handleToggleBooleanPerm('view_sewing_prices')}
                      className="w-4 h-4 text-amber-600 dark:text-amber-400 rounded-sm focus:ring-amber-500"
                    />
                    <div className="text-start flex-1">
                      <span className="font-bold text-xs text-slate-900 dark:text-slate-100 block">رؤية أسعار المكن والخياطة</span>
                      <span className="text-[10px] text-slate-500 dark:text-slate-400">إظهار سعر تشغيل القطعة في ورش المكن</span>
                    </div>
                    <DelegationBadge
                      permKey="view_sewing_prices"
                      granted={Boolean(permissions.view_sewing_prices)}
                      isDelegatable={delegatable.includes('view_sewing_prices')}
                      canDelegate={canDelegatePermission('view_sewing_prices')}
                      onToggle={toggleDelegatable}
                      tone="amber"
                    />
                  </label>

                  <label
                    style={{ display: isPermissionVisible('edit_sewing_prices') ? undefined : 'none' }}
                    className="flex items-center gap-3 p-3 bg-white dark:bg-slate-900 rounded-2xl border border-amber-200 dark:border-amber-800/60 hover:border-amber-400 dark:hover:border-amber-700 cursor-pointer transition shadow-2xs"
                  >
                    <input
                      type="checkbox"
                      checked={permissions.edit_sewing_prices}
                      onChange={() => handleToggleBooleanPerm('edit_sewing_prices')}
                      className="w-4 h-4 text-amber-600 dark:text-amber-400 rounded-sm focus:ring-amber-500"
                    />
                    <div className="text-start flex-1">
                      <span className="font-bold text-xs text-slate-900 dark:text-slate-100 block">تعديل أسعار المكن والخياطة</span>
                      <span className="text-[10px] text-slate-500 dark:text-slate-400">تسجيل وتعديل سعر تشغيل ورش المكن</span>
                    </div>
                    <DelegationBadge
                      permKey="edit_sewing_prices"
                      granted={Boolean(permissions.edit_sewing_prices)}
                      isDelegatable={delegatable.includes('edit_sewing_prices')}
                      canDelegate={canDelegatePermission('edit_sewing_prices')}
                      onToggle={toggleDelegatable}
                      tone="amber"
                    />
                  </label>

                  {/* Assembly & Packaging Prices (تشطيب/مكواة/تعبئة/خامات) */}
                  <label
                    style={{ display: isPermissionVisible('view_assembly_prices') ? undefined : 'none' }}
                    className="flex items-center gap-3 p-3 bg-white dark:bg-slate-900 rounded-2xl border border-amber-200 dark:border-amber-800/60 hover:border-amber-400 dark:hover:border-amber-700 cursor-pointer transition shadow-2xs"
                  >
                    <input
                      type="checkbox"
                      checked={permissions.view_assembly_prices}
                      onChange={() => handleToggleBooleanPerm('view_assembly_prices')}
                      className="w-4 h-4 text-amber-600 dark:text-amber-400 rounded-sm focus:ring-amber-500"
                    />
                    <div className="text-start flex-1">
                      <span className="font-bold text-xs text-slate-900 dark:text-slate-100 block">رؤية أسعار الأسمبلي والأمبالاج</span>
                      <span className="text-[10px] text-slate-500 dark:text-slate-400">أسعار التشطيب/المكواة/التعبئة وخامات التشغيل</span>
                    </div>
                    <DelegationBadge
                      permKey="view_assembly_prices"
                      granted={Boolean(permissions.view_assembly_prices)}
                      isDelegatable={delegatable.includes('view_assembly_prices')}
                      canDelegate={canDelegatePermission('view_assembly_prices')}
                      onToggle={toggleDelegatable}
                      tone="amber"
                    />
                  </label>

                  <label
                    style={{ display: isPermissionVisible('edit_assembly_prices') ? undefined : 'none' }}
                    className="flex items-center gap-3 p-3 bg-white dark:bg-slate-900 rounded-2xl border border-amber-200 dark:border-amber-800/60 hover:border-amber-400 dark:hover:border-amber-700 cursor-pointer transition shadow-2xs"
                  >
                    <input
                      type="checkbox"
                      checked={permissions.edit_assembly_prices}
                      onChange={() => handleToggleBooleanPerm('edit_assembly_prices')}
                      className="w-4 h-4 text-amber-600 dark:text-amber-400 rounded-sm focus:ring-amber-500"
                    />
                    <div className="text-start flex-1">
                      <span className="font-bold text-xs text-slate-900 dark:text-slate-100 block">تعديل أسعار الأسمبلي والأمبالاج</span>
                      <span className="text-[10px] text-slate-500 dark:text-slate-400">تسجيل وتعديل أسعار المراحل وخامات التشغيل</span>
                    </div>
                    <DelegationBadge
                      permKey="edit_assembly_prices"
                      granted={Boolean(permissions.edit_assembly_prices)}
                      isDelegatable={delegatable.includes('edit_assembly_prices')}
                      canDelegate={canDelegatePermission('edit_assembly_prices')}
                      onToggle={toggleDelegatable}
                      tone="amber"
                    />
                  </label>

                  {/* WhatsApp Orders Permission */}
                  <label
                    style={{ display: isPermissionVisible('send_whatsapp_requests') ? undefined : 'none' }}
                    className="sm:col-span-2 flex items-center gap-3 p-3 bg-emerald-50/80 dark:bg-emerald-950/40 rounded-2xl border border-emerald-300 dark:border-emerald-800/60 hover:border-emerald-500 cursor-pointer transition shadow-2xs"
                  >
                    <input
                      type="checkbox"
                      checked={permissions.send_whatsapp_requests}
                      onChange={() => handleToggleBooleanPerm('send_whatsapp_requests')}
                      className="w-4 h-4 text-emerald-600 dark:text-emerald-400 rounded-sm focus:ring-emerald-500"
                    />
                    <div className="text-start flex-1">
                      <span className="font-black text-xs text-emerald-950 dark:text-emerald-200 block flex items-center gap-1.5">
                        <MessageCircle className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                        إرسال طلبات النواقص عبر الواتساب (WhatsApp Direct Ordering)
                      </span>
                      <span className="text-[11px] text-emerald-800 dark:text-emerald-300">
                        إظهار أزرار التواصل المباشر وإرسال طلبات النواقص للموردين عبر الواتساب في مخازن الأقمشة والإكسسوارات.
                      </span>
                    </div>
                    <DelegationBadge
                      permKey="send_whatsapp_requests"
                      granted={Boolean(permissions.send_whatsapp_requests)}
                      isDelegatable={delegatable.includes('send_whatsapp_requests')}
                      canDelegate={canDelegatePermission('send_whatsapp_requests')}
                      onToggle={toggleDelegatable}
                      tone="emerald"
                    />
                  </label>

                  {/* Internal Messaging Permission */}
                  <label
                    style={{ display: isPermissionVisible('send_internal_messages') ? undefined : 'none' }}
                    className="sm:col-span-2 flex items-center gap-3 p-3 bg-blue-50/80 dark:bg-blue-950/40 rounded-2xl border border-blue-300 dark:border-blue-800/60 hover:border-blue-500 cursor-pointer transition shadow-2xs"
                  >
                    <input
                      type="checkbox"
                      checked={permissions.send_internal_messages}
                      onChange={() => handleToggleBooleanPerm('send_internal_messages')}
                      className="w-4 h-4 text-blue-600 dark:text-blue-400 rounded-sm focus:ring-blue-500"
                    />
                    <div className="text-start flex-1">
                      <span className="font-black text-xs text-blue-950 dark:text-blue-200 block flex items-center gap-1.5">
                        <Send className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                        إرسال الرسائل والمراسلات الداخلية (Can Send Internal Messages)
                      </span>
                      <span className="text-[11px] text-blue-800 dark:text-blue-300">
                        السماح للمستخدم بإرسال ومراسلة الزملاء مباشرة في نظام الرسائل والتوجيهات الداخلية.
                      </span>
                    </div>
                    <DelegationBadge
                      permKey="send_internal_messages"
                      granted={Boolean(permissions.send_internal_messages)}
                      isDelegatable={delegatable.includes('send_internal_messages')}
                      canDelegate={canDelegatePermission('send_internal_messages')}
                      onToggle={toggleDelegatable}
                      tone="blue"
                    />
                  </label>
                </div>
              </div>

                </>
              )}

              {/* ===== SECTION 5: ROLES & RANKS ===== */}
              {permSection === 'roles' && showRankSection && (
                <div className="bg-violet-50/60 dark:bg-violet-950/40 rounded-3xl p-5 border border-violet-200/90 dark:border-violet-800/60 space-y-4">
                  <div className="flex items-center gap-2.5">
                    <div className="p-2 bg-violet-600 text-white rounded-xl shadow-xs">
                      <ShieldCheck className="w-5 h-5" />
                    </div>
                    <div>
                      <h4 className="font-black text-sm text-violet-950 dark:text-violet-200">
                        نطاق الرؤية والتحكم للدور
                      </h4>
                      <p className="text-[11px] text-violet-800 dark:text-violet-300">
                        اختر النطاق المناسب لهذا الدور: كل نطاق يرى ويدير النطاقات الأقل منه فقط.
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-2">
                    {rankOptions.map((opt) => (
                      <label
                        key={opt.value}
                        className={`flex items-center gap-3 p-3 rounded-2xl border cursor-pointer transition ${
                          roleRank === Number(opt.value)
                            ? 'bg-white dark:bg-slate-900 border-violet-500 ring-2 ring-violet-100 dark:ring-violet-800/60'
                            : 'bg-white/70 dark:bg-slate-900/70 border-violet-200 dark:border-violet-800/60 hover:border-violet-400 dark:hover:border-violet-700'
                        }`}
                      >
                        <input
                          type="radio"
                          name="role-rank"
                          checked={roleRank === Number(opt.value)}
                          onChange={() => setRoleRank(Number(opt.value))}
                          className="w-4 h-4 text-violet-600 dark:text-violet-400"
                        />
                        <div className="text-start">
                          <span className="font-bold text-xs text-slate-900 dark:text-slate-100 block">{opt.label}</span>
                          <span className="text-[10px] text-slate-500 dark:text-slate-400">{opt.description}</span>
                        </div>
                      </label>
                    ))}
                  </div>

                  {editingRole && roleRankLabel(editingRole) && (
                    <p className="text-[11px] font-bold text-violet-800 dark:text-violet-300">
                      النطاق الحالي للدور: {roleRankLabel(editingRole)}
                    </p>
                  )}
                </div>
              )}

              {/* Form Action Buttons */}
              <div className="pt-4 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-end gap-2 sm:gap-3 shrink-0">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-5 py-2.5 rounded-full text-xs font-bold bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  className="px-6 py-2.5 rounded-full text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm transition flex items-center gap-2 cursor-pointer"
                >
                  <Check className="w-4 h-4" />
                  <span>{editingRole ? 'حفظ التعديلات' : 'إنشاء الدور'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
