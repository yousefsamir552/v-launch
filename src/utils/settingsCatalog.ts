import {
  Users,
  ShieldCheck,
  History,
  ShieldAlert,
  Sliders,
  Layers,
  Globe,
  Bell,
  Palette,
  Keyboard,
  HardDrive
} from 'lucide-react';
import { NavigationMode, SettingsLayoutMode } from '../types';

export type SettingsTabId =
  | 'users'
  | 'roles'
  | 'logs'
  | 'material_anomalies'
  | 'sizes_suppliers'
  | 'accessory_groups'
  | 'global_settings'
  | 'backups'
  | 'notifications_sound'
  | 'nav_customization'
  | 'search_shortcuts';

export type SettingsCategoryId = 'accounts_security' | 'warehouses_control' | 'system_ui';

export interface SettingsSectionItem {
  id: SettingsTabId;
  categoryId: SettingsCategoryId;
  label: string;
  description: string;
  keywords: string[];
  icon: any;
  iconColor: string;
  iconBg: string;
  badgeCount?: number;
  badgeLabel?: string;
  badgeTone?: 'danger' | 'amber' | 'neutral';
}

export interface SettingsCategoryGroup {
  id: SettingsCategoryId;
  title: string;
  items: SettingsSectionItem[];
}

export interface SettingsCatalogContext {
  hasUsersPerm: boolean;
  hasRolesPerm: boolean;
  hasAuditLogsPerm: boolean;
  hasMaterialAnomalyPerm: boolean;
  hasSizesOrSuppliersPerm: boolean;
  hasGlobalSettingsPerm: boolean;
  hasNavCustomizePerm: boolean;
  isSudo?: boolean;
  visibleUsersCount?: number;
  materialAnomalyOpenCount?: number;
  accessoryGroupsCount?: number;
}

export type EffectiveSettingsMode = 'sidebar_swap' | 'card_hub';

/**
 * Resolves the active settings layout mode from the user's main navigation mode
 * and explicit `settings_layout_mode` preference:
 * - 'card_hub'     -> always 'card_hub'
 * - 'sidebar_swap' -> 'sidebar_swap' when main nav is Classic Sidebar, else 'card_hub'
 * - 'auto'         -> 'sidebar_swap' in Classic Sidebar, 'card_hub' in Card Launcher
 */
export function resolveEffectiveSettingsMode(
  navMode: NavigationMode,
  settingsLayoutMode: SettingsLayoutMode
): EffectiveSettingsMode {
  if (settingsLayoutMode === 'card_hub') return 'card_hub';
  if (settingsLayoutMode === 'sidebar_swap') {
    return navMode === 'sidebar' ? 'sidebar_swap' : 'card_hub';
  }
  return navMode === 'sidebar' ? 'sidebar_swap' : 'card_hub';
}

export const SETTINGS_TAB_IDS: ReadonlySet<SettingsTabId> = new Set<SettingsTabId>([
  'users',
  'roles',
  'logs',
  'material_anomalies',
  'sizes_suppliers',
  'accessory_groups',
  'global_settings',
  'backups',
  'notifications_sound',
  'nav_customization',
  'search_shortcuts'
]);

export function isValidSettingsTabId(value: unknown): value is SettingsTabId {
  return typeof value === 'string' && SETTINGS_TAB_IDS.has(value as SettingsTabId);
}

/**
 * Canonical 3-category grouping of all Settings sub-sections with strict
 * permission gating and live badge counts.
 */
export function getAuthorizedSettingsGroups(
  ctx: SettingsCatalogContext
): SettingsCategoryGroup[] {
  const {
    hasUsersPerm,
    hasRolesPerm,
    hasAuditLogsPerm,
    hasMaterialAnomalyPerm,
    hasSizesOrSuppliersPerm,
    hasGlobalSettingsPerm,
    hasNavCustomizePerm,
    isSudo = false,
    visibleUsersCount = 0,
    materialAnomalyOpenCount = 0,
    accessoryGroupsCount = 0
  } = ctx;

  const accountsItems: SettingsSectionItem[] = [];
  if (hasUsersPerm) {
    accountsItems.push({
      id: 'users',
      categoryId: 'accounts_security',
      label: 'إدارة الموظفين',
      description: 'إنشاء وتعديل حسابات الموظفين وإدارة كلمات المرور والتفعيل',
      keywords: ['موظفين', 'حسابات', 'مستخدمين', 'كلمة المرور', 'users'],
      icon: Users,
      iconColor: 'text-indigo-600 dark:text-[#8ab4f8]',
      iconBg: 'bg-indigo-50 dark:bg-[#28292c]',
      badgeCount: visibleUsersCount > 0 ? visibleUsersCount : undefined,
      badgeTone: 'neutral'
    });
  }
  if (hasRolesPerm) {
    accountsItems.push({
      id: 'roles',
      categoryId: 'accounts_security',
      label: 'إدارة الصلاحيات',
      description: 'تخصيص الأدوار الوظيفية ومصفوفة الصلاحيات وتفويضها حسب الرتب',
      keywords: ['صلاحيات', 'أدوار', 'تفويض', 'رتب', 'roles', 'permissions'],
      icon: ShieldCheck,
      iconColor: 'text-indigo-600 dark:text-[#8ab4f8]',
      iconBg: 'bg-indigo-50 dark:bg-[#28292c]'
    });
  }
  if (hasAuditLogsPerm) {
    accountsItems.push({
      id: 'logs',
      categoryId: 'accounts_security',
      label: 'سجل التدقيق',
      description: 'متابعة سجل جميع العمليات والتعديلات وحركات المستخدمين في النظام',
      keywords: ['تدقيق', 'سجل', 'مراقبة', 'حركات', 'audit', 'logs'],
      icon: History,
      iconColor: 'text-slate-700 dark:text-[#c4c7c5]',
      iconBg: 'bg-slate-100 dark:bg-[#28292c]'
    });
  }

  const warehouseControlItems: SettingsSectionItem[] = [];
  if (hasMaterialAnomalyPerm) {
    warehouseControlItems.push({
      id: 'material_anomalies',
      categoryId: 'warehouses_control',
      label: 'رقابة الخامات والانحرافات',
      description: 'رصد انحرافات القماش والإكسسوارات وفحص خامات الموديلات المحذوفة',
      keywords: ['خامات', 'رقابة', 'انحرافات', 'عجز', 'قماش', 'تلاعب', 'anomalies'],
      icon: ShieldAlert,
      iconColor: 'text-rose-600 dark:text-rose-400',
      iconBg: 'bg-rose-50 dark:bg-rose-950/40',
      badgeCount: materialAnomalyOpenCount > 0 ? materialAnomalyOpenCount : undefined,
      badgeLabel: materialAnomalyOpenCount > 0 ? 'مفتوحة' : undefined,
      badgeTone: 'danger'
    });
  }
  if (hasSizesOrSuppliersPerm) {
    warehouseControlItems.push({
      id: 'sizes_suppliers',
      categoryId: 'warehouses_control',
      label: 'المقاسات والموردين والورش',
      description: 'إدارة فئات المقاسات وبيانات موردي الخامات وورش التشغيل والطباعة',
      keywords: ['مقاسات', 'موردين', 'ورش', 'مطابع', 'خياطة', 'suppliers', 'workshops', 'sizes'],
      icon: Sliders,
      iconColor: 'text-emerald-600 dark:text-emerald-400',
      iconBg: 'bg-emerald-50 dark:bg-emerald-950/40'
    });
  }
  if (hasGlobalSettingsPerm) {
    warehouseControlItems.push({
      id: 'accessory_groups',
      categoryId: 'warehouses_control',
      label: 'مجموعات الإكسسوارات',
      description: 'إنشاء حزم إكسسوارات جاهزة وتطبيقها تلقائياً على الموديلات بضغطة واحدة',
      keywords: ['مجموعات', 'إكسسوارات', 'اكسسوارات', 'تيكت', 'حزم', 'accessories'],
      icon: Layers,
      iconColor: 'text-amber-600 dark:text-amber-400',
      iconBg: 'bg-amber-50 dark:bg-amber-950/40',
      badgeCount: accessoryGroupsCount,
      badgeTone: 'amber'
    });
  }

  const systemUiItems: SettingsSectionItem[] = [];
  if (hasGlobalSettingsPerm) {
    systemUiItems.push({
      id: 'global_settings',
      categoryId: 'system_ui',
      label: 'الإعدادات والأدوات العامة',
      description: 'هوية المصنع والشعارات، قوالب الرسائل، تصدير Excel، وأدوات النظام',
      keywords: ['عامة', 'شعار', 'هوية', 'واتساب', 'مصانع', 'تصفير', 'branding', 'ذكاء', 'gemini', 'ai'],
      icon: Globe,
      iconColor: 'text-emerald-600 dark:text-emerald-400',
      iconBg: 'bg-emerald-50 dark:bg-emerald-950/40'
    });
  }
  if (isSudo) {
    systemUiItems.push({
      id: 'backups',
      categoryId: 'system_ui',
      label: 'النسخ الاحتياطي والاسترجاع',
      description: 'مركز النسخ الاحتياطي المباشر على الماك، نقاط الحفظ المحلية، ومزامنة Google Drive',
      keywords: ['نسخ', 'احتياطي', 'استرجاع', 'داتابيز', 'ماك', 'درايف', 'backup', 'restore', 'snapshot', 'dump'],
      icon: HardDrive,
      iconColor: 'text-indigo-600 dark:text-[#8ab4f8]',
      iconBg: 'bg-indigo-50 dark:bg-[#28292c]'
    });
  }
  systemUiItems.push({
    id: 'notifications_sound',
    categoryId: 'system_ui',
    label: 'الإشعارات والأصوات',
    description: 'تخصيص نغمات التنبيهات وإشعارات المتصفح وشارات قائمة المهام',
    keywords: ['إشعارات', 'أصوات', 'نغمات', 'تنبيهات', 'notifications', 'sound'],
    icon: Bell,
    iconColor: 'text-indigo-600 dark:text-[#8ab4f8]',
    iconBg: 'bg-indigo-50 dark:bg-[#28292c]'
  });
  if (hasNavCustomizePerm) {
    systemUiItems.push({
      id: 'nav_customization',
      categoryId: 'system_ui',
      label: 'تخصيص التنقل والواجهة',
      description: 'التبديل بين القائمة الجانبية وكروت التنقل ونمط عرض الإعدادات وإعادة الترتيب',
      keywords: ['تخصيص', 'واجهة', 'تنقل', 'كروت', 'قائمة', 'إعدادات', 'navigation', 'layout'],
      icon: Palette,
      iconColor: 'text-violet-600 dark:text-violet-400',
      iconBg: 'bg-violet-50 dark:bg-violet-950/40'
    });
  }
  systemUiItems.push({
    id: 'search_shortcuts',
    categoryId: 'system_ui',
    label: 'دليل البحث السريع والاختصارات',
    description: 'اختصارات لوحة المفاتيح والوصول الفوري للموديلات والفواتير والأقسام',
    keywords: ['بحث', 'اختصارات', 'كيبورد', 'ctrl', 'cmd', 'shortcuts', 'search'],
    icon: Keyboard,
    iconColor: 'text-sky-600 dark:text-[#8ab4f8]',
    iconBg: 'bg-sky-50 dark:bg-[#28292c]'
  });

  const groups: SettingsCategoryGroup[] = [
    {
      id: 'accounts_security',
      title: 'الحسابات والأمان',
      items: accountsItems
    },
    {
      id: 'warehouses_control',
      title: 'المخازن والرقابة',
      items: warehouseControlItems
    },
    {
      id: 'system_ui',
      title: 'النظام والواجهة',
      items: systemUiItems
    }
  ];

  return groups.filter((group) => group.items.length > 0);
}

export function flattenSettingsSections(groups: SettingsCategoryGroup[]): SettingsSectionItem[] {
  return groups.flatMap((g) => g.items);
}

export function getDefaultSettingsTab(groups: SettingsCategoryGroup[]): SettingsTabId {
  const flat = flattenSettingsSections(groups);
  const priorityOrder: SettingsTabId[] = [
    'users',
    'roles',
    'material_anomalies',
    'global_settings',
    'sizes_suppliers',
    'nav_customization',
    'notifications_sound',
    'accessory_groups',
    'search_shortcuts',
    'logs'
  ];
  for (const candidate of priorityOrder) {
    if (flat.some((item) => item.id === candidate)) {
      return candidate;
    }
  }
  return flat[0]?.id || 'notifications_sound';
}
