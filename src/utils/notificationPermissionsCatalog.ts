import { AppNotification, RolePermissions, UserPermissions } from '../types';

export type NotificationPermissionKey =
  | 'notif_delay_printing'
  | 'notif_delay_sewing'
  | 'notif_delay_finishing'
  | 'notif_delay_ironing'
  | 'notif_delay_packaging'
  | 'notif_stock_fabric'
  | 'notif_stock_accessories'
  | 'notif_stock_packaging'
  | 'notif_daily_production_log'
  | 'notif_stage_readiness'
  | 'notif_secondary_requirements'
  | 'notif_material_anomalies'
  | 'notif_accessory_gate_override'
  | 'notif_delegated_tasks';

export type NotificationPermissionsMap = Record<NotificationPermissionKey, boolean>;

export interface NotificationPermissionItemDef {
  key: NotificationPermissionKey;
  label: string;
  subtitle: string;
  keywords: string;
}

export interface NotificationPermissionCategoryDef {
  id: 'workshop_delays' | 'warehouse_stock' | 'daily_operations' | 'governance_tasks';
  title: string;
  subtitle: string;
  tone: 'amber' | 'blue' | 'emerald' | 'rose';
  items: NotificationPermissionItemDef[];
}

export const NOTIFICATION_PERMISSION_CATEGORIES: NotificationPermissionCategoryDef[] = [
  {
    id: 'workshop_delays',
    title: 'متابعة المواعيد والتأخيرات الخارجية',
    subtitle: 'تنبيهات مواعيد الاستلام (اليوم / غداً / المتأخر) للمطابع والورش ومراحل التشطيب والتغليف',
    tone: 'amber',
    items: [
      {
        key: 'notif_delay_printing',
        label: 'مواعيد استلام وتأخيرات المطابع والتطريز (اليوم / غداً / متأخر)',
        subtitle: 'يُنبه عند اقتراب أو تجاوز موعد استلام إرساليات المطابع والتطريز غير المستلمة',
        keywords: 'مطابع طباعة تطريز تأخير موعد استلام'
      },
      {
        key: 'notif_delay_sewing',
        label: 'مواعيد استلام وتأخيرات ورش المكن والخياطة',
        subtitle: 'يُنبه عند اقتراب أو تجاوز موعد استلام تشغيلات ورش المكن والخياطة',
        keywords: 'مكن خياطة ورش تأخير موعد استلام'
      },
      {
        key: 'notif_delay_finishing',
        label: 'مواعيد استلام وتأخيرات ورش التشطيب',
        subtitle: 'يُنبه عند اقتراب أو تجاوز موعد خروج قطع الموديلات من قسم التشطيب',
        keywords: 'تشطيب ورش تأخير موعد استلام'
      },
      {
        key: 'notif_delay_ironing',
        label: 'مواعيد استلام وتأخيرات المكواة',
        subtitle: 'يُنبه عند اقتراب أو تجاوز موعد استلام الموديلات من قسم المكواة',
        keywords: 'مكواة كي تأخير موعد استلام'
      },
      {
        key: 'notif_delay_packaging',
        label: 'مواعيد استلام وتأخيرات التعبئة والتغليف والدَست',
        subtitle: 'يُنبه عند اقتراب أو تجاوز مواعيد التعبئة والتغليف وقسم الدَست',
        keywords: 'تعبئة تغليف دست امبالاج تأخير موعد'
      }
    ]
  },
  {
    id: 'warehouse_stock',
    title: 'تنبيهات المخازن ونقص الخامات',
    subtitle: 'تنبيهات انخفاض الأرصدة تحت حد الأمان والعجز في القماش والإكسسوارات وخامات التشغيل',
    tone: 'blue',
    items: [
      {
        key: 'notif_stock_fabric',
        label: 'تنبيهات نقص أرصدة القماش وحد الأمان',
        subtitle: 'يُنبه عند هبوط رصيد أي لون قماش تحت حد الأمان المعتمد بالمخزن',
        keywords: 'قماش مخزن رصيد حد امان نقص عجز'
      },
      {
        key: 'notif_stock_accessories',
        label: 'تنبيهات نقص الإكسسوارات وطلبات الشراء',
        subtitle: 'يُنبه عند نقص أصناف الإكسسوارات عن الحد الأدنى أو حاجة موديلات للشراء',
        keywords: 'اكسسوارات مخزن نقص طلبات شراء عجز'
      },
      {
        key: 'notif_stock_packaging',
        label: 'تنبيهات نقص خامات التعبئة والتغليف (أكياس / كرتون / شماعات)',
        subtitle: 'يُنبه عند انخفاض رصيد الأكياس أو الكرتون أو الشماعات عن حد التنبيه أو الاحتياج',
        keywords: 'خامات تغليف تشغيل اكياس كرتون شماعات نقص'
      }
    ]
  },
  {
    id: 'daily_operations',
    title: 'تنبيهات التشغيل اليومي والجاهزية',
    subtitle: 'تذكيرات الإنتاج اليومي للعمال، جاهزية الموديلات للمراحل التالية، والمتطلبات الثانوية',
    tone: 'emerald',
    items: [
      {
        key: 'notif_daily_production_log',
        label: 'تذكير نسيان تسجيل إنتاج العمال اليومي (التشطيب / المكواة / التغليف)',
        subtitle: 'يُنبه صباحاً عند وجود موديلات مفتوحة في التشغيل لم يُسجل لها إنتاج يوم أمس',
        keywords: 'انتاج يومي عمال تذكير نسيان تشطيب مكواة تغليف'
      },
      {
        key: 'notif_stage_readiness',
        label: 'تنبيهات جاهزية الموديلات للمرحلة التالية وأذونات صرف الإكسسوارات',
        subtitle: 'يُنبه عند جاهزية الموديل لدخول مرحلة جديدة أو وجود إذن صرف إكسسوارات منتظر',
        keywords: 'جاهزية مراحل اذن صرف اكسسوارات'
      },
      {
        key: 'notif_secondary_requirements',
        label: 'تنبيهات المتطلبات الثانوية للموديل (التصوير / الباركود / الكروت)',
        subtitle: 'يُنبه عند تأخر استكمال التصوير أو ورق التصوير أو الباركود أو الكروت للموديل',
        keywords: 'متطلبات ثانوية تصوير باركود كروت'
      }
    ]
  },
  {
    id: 'governance_tasks',
    title: 'الرقابة الإدارية والمهام',
    subtitle: 'تنبيهات رقابة الخامات والانحرافات، تجاوز بوابة جاهزية الإكسسوارات، والمهام الموكلة',
    tone: 'rose',
    items: [
      {
        key: 'notif_material_anomalies',
        label: 'تنبيهات رقابة الخامات والانحرافات وتعديلات المخزن',
        subtitle: 'يُنبه فور حدوث تعديل يدوي للرصيد أو تعديل خامات بعد القص/الصرف أو عجز جرد',
        keywords: 'رقابة خامات انحرافات تعديل مخزن جرد'
      },
      {
        key: 'notif_accessory_gate_override',
        label: 'تنبيهات تجاوز بوابة جاهزية الإكسسوارات قبل دخول المكن',
        subtitle: 'يُنبه عند إدخال موديل لورش المكن بالتجاوز قبل تأكيد جاهزية إكسسواراته',
        keywords: 'تجاوز بوابة جاهزية اكسسوارات مكن'
      },
      {
        key: 'notif_delegated_tasks',
        label: 'إشعارات المهام الموكلة والمتابعة',
        subtitle: 'يُنبه عند توكيل مهمة جديدة أو تصعيدها أو طلب اعتماد إغلاقها من المدير',
        keywords: 'مهام موكلة تكليف متابعة تصعيد اعتماد'
      }
    ]
  }
];

export const ALL_NOTIFICATION_PERMISSION_KEYS: NotificationPermissionKey[] =
  NOTIFICATION_PERMISSION_CATEGORIES.flatMap((cat) => cat.items.map((item) => item.key));

export const DEFAULT_NOTIFICATION_PERMISSIONS: NotificationPermissionsMap =
  ALL_NOTIFICATION_PERMISSION_KEYS.reduce((acc, key) => {
    acc[key] = false;
    return acc;
  }, {} as NotificationPermissionsMap);

export const ALL_ENABLED_NOTIFICATION_PERMISSIONS: NotificationPermissionsMap =
  ALL_NOTIFICATION_PERMISSION_KEYS.reduce((acc, key) => {
    acc[key] = true;
    return acc;
  }, {} as NotificationPermissionsMap);

export const normalizeNotificationPermissions = (
  raw?: Partial<Record<string, any>> | null
): NotificationPermissionsMap => {
  const src = raw && typeof raw === 'object' ? raw : {};
  const result = {} as NotificationPermissionsMap;
  for (const key of ALL_NOTIFICATION_PERMISSION_KEYS) {
    result[key] = Boolean(src[key]);
  }
  return result;
};

export const countEnabledNotifications = (
  perms?: Partial<Record<string, any>> | null
): number => {
  if (!perms || typeof perms !== 'object') return 0;
  return ALL_NOTIFICATION_PERMISSION_KEYS.reduce(
    (sum, key) => sum + (perms[key] ? 1 : 0),
    0
  );
};

/**
 * Mirrors backend `derive_default_notifications_from_role_perms` 1:1.
 * Used for one-click auto-sync in Role/Employee notification editors and legacy fallback.
 */
export const deriveDefaultNotificationsFromRolePerms = (
  perms?: Partial<RolePermissions & UserPermissions> | Record<string, any> | null
): NotificationPermissionsMap => {
  const p = perms && typeof perms === 'object' ? (perms as Record<string, any>) : {};

  const hasAny = (...keys: string[]): boolean =>
    keys.some((k) => {
      const val = p[k];
      if (typeof val === 'string') {
        return val === 'view' || val === 'edit' || val === 'true' || val === 'True';
      }
      return Boolean(val);
    });

  const hasPrinting = hasAny('printing_view', 'printing_edit', 'printing');
  const hasSewing = hasAny('sewing_view', 'sewing_edit', 'sewing');
  const hasAssembly = hasAny(
    'assembly_packaging_view',
    'assembly_packaging_edit',
    'assembly_packaging'
  );
  const hasDozens = hasAny('dozens_packing');
  const hasFabric = hasAny('fabric_warehouse_view', 'fabric_warehouse_edit', 'fabric_warehouse');
  const hasAccessories = hasAny(
    'accessories_warehouse_view',
    'accessories_warehouse_edit',
    'accessories_warehouse',
    'purchase_requests_view',
    'purchase_requests_edit',
    'purchase_requests'
  );
  const hasReadiness = hasAny(
    'accessories_warehouse_view',
    'accessories_warehouse_edit',
    'accessories_warehouse',
    'readiness_print',
    'readiness_sewing',
    'readiness_finishing',
    'readiness_ironing',
    'readiness_packaging',
    'readiness_dest'
  );
  const hasSecondary = hasAny(
    'model_secondary_requirements',
    'model_secondary_requirements_view',
    'model_secondary_requirements_edit'
  );
  const hasManage = hasAny('manage_permissions');
  const hasAnomalies =
    hasManage || hasAny('material_anomaly_alerts', 'material_anomaly_resolve');
  const hasGate = hasManage || hasAny('confirm_accessories_ready');
  const hasTasks =
    hasManage ||
    hasAny(
      'tasks_personal',
      'tasks_automated',
      'tasks_delegated',
      'tasks_delegate',
      'tasks_require_approval'
    );

  return {
    notif_delay_printing: hasPrinting,
    notif_delay_sewing: hasSewing,
    notif_delay_finishing: hasAssembly,
    notif_delay_ironing: hasAssembly,
    notif_delay_packaging: hasAssembly || hasDozens,
    notif_stock_fabric: hasFabric,
    notif_stock_accessories: hasAccessories,
    notif_stock_packaging: hasAssembly,
    notif_daily_production_log: hasAssembly,
    notif_stage_readiness: hasReadiness,
    notif_secondary_requirements: hasSecondary,
    notif_material_anomalies: hasAnomalies,
    notif_accessory_gate_override: hasGate,
    notif_delegated_tasks: hasTasks
  };
};

export const resolveNotificationChannelFromEvent = (
  notif: Pick<AppNotification, 'id' | 'stage' | 'kind' | 'notification_channel'>
): NotificationPermissionKey | '' => {
  if (notif.notification_channel && ALL_NOTIFICATION_PERMISSION_KEYS.includes(notif.notification_channel)) {
    return notif.notification_channel;
  }
  const nid = String(notif.id || '');
  const kind = String(notif.kind || '');
  const stage = String(notif.stage || '');

  if (nid.startsWith('personal-task-')) return '';
  if (kind === 'daily_production_log' || nid.startsWith('finishing-missing-log-')) {
    return 'notif_daily_production_log';
  }
  if (kind === 'material_anomaly' || stage === 'material_anomaly') {
    return 'notif_material_anomalies';
  }
  if (kind === 'accessories_readiness' || stage === 'accessories_readiness') {
    return 'notif_accessory_gate_override';
  }
  if (kind === 'task' || stage === 'tasks') {
    return 'notif_delegated_tasks';
  }
  if (kind === 'material' || stage === 'materials') {
    return 'notif_stock_packaging';
  }
  switch (stage) {
    case 'printing':
      return 'notif_delay_printing';
    case 'sewing':
      return 'notif_delay_sewing';
    case 'finishing':
      return 'notif_delay_finishing';
    case 'ironing':
      return 'notif_delay_ironing';
    case 'packaging':
    case 'dest':
      return 'notif_delay_packaging';
    default:
      return '';
  }
};
