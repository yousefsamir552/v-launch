import React, { useEffect, useMemo, useState } from 'react';
import { useApp } from '../context/AppContext';
import {
  LayoutDashboard,
  Package,
  Palette,
  Scissors,
  Activity,
  Settings,
  LogOut,
  ChevronDown,
  Menu,
  X,
  Bell,
  AlertCircle,
  Clock,
  Calendar,
  CalendarRange,
  CreditCard,
  Banknote,
  BadgePercent,
  CheckCircle2,
  MessageSquare,
  BarChart3,
  Factory,
  Calculator,
  Users,
  Boxes,
  Scale,
  Wallet,
  FileText,
  Layers,
  Sparkles,
  ShoppingCart,
  Search,
  Printer,
  Shirt,
  PackageOpen,
  Flame,
  PackageCheck,
  ClipboardCheck,
  LayoutGrid,
  PanelLeftClose,
  PanelLeftOpen,
  RotateCcw,
  Camera,
  UserCheck,
  Receipt,
  ListTodo,
  TrendingUp,
  Moon,
  Sun,
  ArrowRight
} from 'lucide-react';
import { InternalMessagingModal } from './InternalMessagingModal';
import { MyProfileModal } from './MyProfileModal';
import { UserAvatar } from './UserAvatar';
import { Tooltip } from './Tooltip';
import { SNOOZE_OPTIONS } from '../types';
import { computeAccessoryShortages } from '../utils/accessoryShortages';
import { useModalBackHandler } from '../utils/mobileBackNav';
import { useChat } from '../context/ChatContext';
import { useNotificationCenter } from '../context/NotificationCenterContext';
import { useTheme } from '../context/ThemeContext';
import { useBranding } from '../context/BrandingContext';
import { getThemeLogoUrl } from '../utils/brandingCache';
import { toLatinDigits } from '../utils/latinDigits';
import { AppIcon } from './AppIcon';
import { navTabToIconKey } from '../utils/customIconCatalog';
import {
  getAuthorizedSettingsGroups,
  SettingsTabId
} from '../utils/settingsCatalog';
import { getQuickSearchShortcutLabel } from '../utils/keyboardShortcuts';

interface NavbarProps {
  currentTab: string;
  setCurrentTab: (tab: string) => void;
  onOpenModel?: (modelId: string) => boolean;
  onOpenGlobalSearch?: () => void;
  onLogout: () => void;
  isSettingsSidebarSwap?: boolean;
  activeSettingsTab?: SettingsTabId;
  onSelectSettingsTab?: (tabId: SettingsTabId) => void;
  onExitSettings?: () => void;
  onOpenSettingsRoot?: () => void;
}

export const Navbar: React.FC<NavbarProps> = ({
  currentTab,
  setCurrentTab,
  onOpenModel,
  onOpenGlobalSearch,
  onLogout,
  isSettingsSidebarSwap = false,
  activeSettingsTab = 'notifications_sound',
  onSelectSettingsTab,
  onExitSettings,
  onOpenSettingsRoot
}) => {
  const {
    currentUser,
    users,
    currentUserRank,
    visibleRankLevels,
    hasPermission,
    hasAssemblyPackagingAccess,
    canAccessSettings,
    canManageUsers,
    canManagePermissions,
    canManageSizes,
    canManageSuppliers,
    canViewAuditLogs,
    canViewGlobalSettings,
    canCustomizeNavigation,
    canRollbackModelStage,
    canAccessModelSecondaryRequirements,
    canAccessDozensPacking,
    canAccessFinishedGoodsWarehouse,
    canAccessAccountingCustomers,
    canAccessAccountingInvoices,
    canAccessAccounting,
    canAccessTasksHub,
    tasksActionableCount,
    tasksAutomatedCount,
    canViewMaterialAnomalies,
    materialAnomalyOpenCount,
    canViewModelCostingProfitability,
    canManageHR,
    canAccessHRSection,
    canAccessReadinessStage,
    globalSettings,
    appNotifications,
    unreadNotificationsCount,
    chequeAlertCount,
    dismissNotification,
    dismissAllNotifications,
    snoozeNotification,
    clearSnoozedNotifications,
    snoozedNotificationsCount,
    unreadMessagesCount: legacyUnreadMessagesCount,
    addFlashMessage,
    purchaseRequests,
    accessoryItems,
    suppliers,
    uiPreferences,
    setSidebarCollapsed
  } = useApp();
  const {
    totalUnreadCount: chatUnreadCount,
    isChatModalOpen: messagesModalOpen,
    openChatModal,
    closeChatModal
  } = useChat();
  const { preferences: notifPreferences, openNotificationSettings } = useNotificationCenter();
  const { isDark, toggleTheme } = useTheme();
  const { branding } = useBranding();
  const includeAutomatedInTaskBadge = Boolean(notifPreferences.include_automated_in_task_badge);
  const sidebarTasksBadgeCount = includeAutomatedInTaskBadge
    ? tasksActionableCount + tasksAutomatedCount
    : tasksActionableCount;
  const showAutomatedTasksDot = !includeAutomatedInTaskBadge && tasksAutomatedCount > 0;
  const tasksTooltipLabel = showAutomatedTasksDot
    ? `قائمة المهام (${toLatinDigits(sidebarTasksBadgeCount)} مهام فعلية • ${toLatinDigits(tasksAutomatedCount)} تنبيه تلقائي)`
    : 'قائمة المهام';
  const unreadMessagesCount = chatUnreadCount > 0 ? chatUnreadCount : legacyUnreadMessagesCount;
  const setMessagesModalOpen = (open: boolean) => {
    if (open) openChatModal();
    else closeChatModal();
  };

  const navMode = uiPreferences.nav_mode;
  const isCardsMode = navMode === 'cards';
  const sidebarCollapsed = uiPreferences.sidebar_collapsed;
  const effectiveSidebarCollapsed = isSettingsSidebarSwap ? false : sidebarCollapsed;
  const accordionMode = uiPreferences.accordion_mode;
  const quickSearchShortcut = useMemo(() => getQuickSearchShortcutLabel(), []);

  const visibleUsersCount = useMemo(() => {
    const allowedRanks = visibleRankLevels();
    return (users || []).filter((u) => {
      if (u.username?.toLowerCase() === 'sudo' || u.is_sudo) return false;
      if (currentUserRank === 0) return true;
      const userRank = Number(u.rank_level ?? 3);
      if (userRank === 0) return false;
      return allowedRanks.includes(userRank as 0 | 1 | 2 | 3) || u.id === currentUser?.id;
    }).length;
  }, [users, currentUserRank, visibleRankLevels, currentUser?.id]);

  const isSudoAccount =
    currentUser?.username?.toLowerCase() === 'sudo' || Boolean(currentUser?.is_sudo);

  const settingsSidebarGroups = useMemo(
    () =>
      getAuthorizedSettingsGroups({
        hasUsersPerm: canManageUsers(),
        hasRolesPerm: canManagePermissions(),
        hasAuditLogsPerm: canViewAuditLogs(),
        hasMaterialAnomalyPerm: canViewMaterialAnomalies(),
        hasSizesOrSuppliersPerm: canManageSizes() || canManageSuppliers(),
        hasGlobalSettingsPerm: canViewGlobalSettings(),
        hasNavCustomizePerm: canCustomizeNavigation(),
        isSudo: isSudoAccount,
        visibleUsersCount,
        materialAnomalyOpenCount,
        accessoryGroupsCount: (globalSettings.accessory_groups || []).length
      }),
    [
      canManageUsers,
      canManagePermissions,
      canViewAuditLogs,
      canViewMaterialAnomalies,
      canManageSizes,
      canManageSuppliers,
      canViewGlobalSettings,
      canCustomizeNavigation,
      isSudoAccount,
      visibleUsersCount,
      materialAnomalyOpenCount,
      globalSettings.accessory_groups
    ]
  );

  const [productionOpen, setProductionOpen] = useState(true);
  const [warehousesOpen, setWarehousesOpen] = useState(false);
  const [productionControlOpen, setProductionControlOpen] = useState(false);
  const [finishingOpen, setFinishingOpen] = useState(false);
  const [readinessOpen, setReadinessOpen] = useState(false);
  const [accountingOpen, setAccountingOpen] = useState(!accordionMode);
  const [hrOpen, setHrOpen] = useState(!accordionMode);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [profileModalOpen, setProfileModalOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [comingSoonModal, setComingSoonModal] = useState<string | null>(null);
  const [railTooltip, setRailTooltip] = useState<{ label: string; top: number } | null>(null);

  const showRailTooltip = (e: React.MouseEvent<HTMLElement>, label: string) => {
    const rect = e.currentTarget.getBoundingClientRect();
    setRailTooltip({ label, top: rect.top + rect.height / 2 });
  };
  const hideRailTooltip = () => setRailTooltip(null);

  useModalBackHandler(mobileMenuOpen, () => setMobileMenuOpen(false));
  useModalBackHandler(notificationsOpen, () => setNotificationsOpen(false));
  useModalBackHandler(messagesModalOpen, () => setMessagesModalOpen(false));
  useModalBackHandler(Boolean(comingSoonModal), () => setComingSoonModal(null));

  const isSudo = currentUser?.username?.toLowerCase() === 'sudo' || currentUser?.is_sudo;
  const siteName =
    branding.company_name || globalSettings?.company_name || globalSettings?.site_name || 'Joneer';
  const siteSubtitle = branding.company_subtitle || globalSettings?.company_subtitle || '';
  const siteLogo = getThemeLogoUrl(branding, isDark) || globalSettings?.logo || '🏭';
  const isImageLogo =
    siteLogo.startsWith('http://') ||
    siteLogo.startsWith('https://') ||
    siteLogo.startsWith('data:image/') ||
    siteLogo.startsWith('/');

  // Yellow/Amber Alert Dot count: pending manual purchase requests + low-stock accessory shortages
  const purchaseAlertCount = useMemo(() => {
    const pendingManual = (purchaseRequests || []).filter((r) => r.status === 'pending').length;
    const lowStockAccessories = computeAccessoryShortages(accessoryItems || [], suppliers || []).length;
    return pendingManual + lowStockAccessories;
  }, [purchaseRequests, accessoryItems, suppliers]);

  // Nested Group A: قسم المخازن (5 direct sub-items)
  const warehouseSubItems = [
    {
      id: 'warehouse',
      label: 'مخزن القماش',
      icon: Layers,
      color: 'text-blue-600',
      isVisible: hasPermission('fabric_warehouse')
    },
    {
      id: 'accessories_warehouse',
      label: 'مخزن الإكسسوارات',
      icon: Sparkles,
      color: 'text-pink-600',
      isVisible: hasPermission('accessories_warehouse')
    },
    {
      id: 'packaging_materials',
      label: 'مخزن خامات التشغيل والأمبالاج',
      icon: PackageOpen,
      color: 'text-orange-600',
      isVisible: hasAssemblyPackagingAccess()
    },
    {
      id: 'finished_goods',
      label: 'مخزن الإنتاج التام',
      icon: Boxes,
      color: 'text-emerald-600',
      isVisible: canAccessFinishedGoodsWarehouse()
    },
    {
      id: 'production_warehouse',
      label: 'أرشيف مخزن الإنتاج',
      icon: Boxes,
      color: 'text-indigo-600',
      isVisible: hasPermission('production_warehouse')
    },
    {
      id: 'purchase_requests',
      label: 'طلبات الشراء',
      icon: ShoppingCart,
      color: 'text-amber-600',
      isVisible: hasPermission('purchase_requests'),
      alertCount: purchaseAlertCount
    }
  ].filter((item) => item.isVisible);

  // Nested Group B: متابعة الإنتاج (3 direct sub-items)
  const productionControlSubItems = [
    {
      id: 'qc',
      label: 'قسم الفرز',
      icon: Search,
      color: 'text-purple-600',
      isVisible: hasPermission('qc')
    },
    {
      id: 'printing',
      label: 'قسم الطباعة',
      icon: Printer,
      color: 'text-teal-600',
      isVisible: hasPermission('printing') || hasPermission('reports')
    },
    {
      id: 'sewing',
      label: 'قسم المكن',
      icon: Shirt,
      color: 'text-emerald-600',
      isVisible: hasPermission('sewing')
    }
  ].filter((item) => item.isVisible);

  // Nested Group B2: التشطيب والتغليف (4 independent pages: finishing, ironing, packing, dozens)
  const finishingSubItems = [
    {
      id: 'finishing',
      label: 'التشطيب',
      icon: Sparkles,
      color: 'text-purple-600',
      isVisible: hasAssemblyPackagingAccess()
    },
    {
      id: 'ironing',
      label: 'المكواة',
      icon: Flame,
      color: 'text-rose-600',
      isVisible: hasAssemblyPackagingAccess()
    },
    {
      id: 'packing',
      label: 'التعبئة والتغليف',
      icon: Package,
      color: 'text-emerald-600',
      isVisible: hasAssemblyPackagingAccess()
    },
    {
      id: 'dozens',
      label: 'الدست',
      icon: PackageCheck,
      color: 'text-indigo-600',
      isVisible: canAccessDozensPacking()
    }
  ].filter((item) => item.isVisible);

  // Nested Group C: جاهزية الموديلات (6 independent permission-gated stages)
  const readinessSubItems = [
    {
      id: 'readiness_print',
      label: 'المطابع',
      icon: Printer,
      color: 'text-teal-600',
      isVisible: canAccessReadinessStage('print')
    },
    {
      id: 'readiness_sewing',
      label: 'المكن',
      icon: Shirt,
      color: 'text-emerald-600',
      isVisible: canAccessReadinessStage('sewing')
    },
    {
      id: 'readiness_finishing',
      label: 'التشطيب',
      icon: Sparkles,
      color: 'text-purple-600',
      isVisible: canAccessReadinessStage('finishing')
    },
    {
      id: 'readiness_ironing',
      label: 'المكواة',
      icon: Flame,
      color: 'text-rose-600',
      isVisible: canAccessReadinessStage('ironing')
    },
    {
      id: 'readiness_packaging',
      label: 'التغليف',
      icon: Package,
      color: 'text-orange-600',
      isVisible: canAccessReadinessStage('packaging')
    },
    {
      id: 'readiness_dest',
      label: 'الدَست',
      icon: PackageCheck,
      color: 'text-indigo-600',
      isVisible: canAccessReadinessStage('dest')
    }
  ].filter((item) => item.isVisible);

  type ProductionNavEntry =
    | {
        kind: 'item';
        id: string;
        label: string;
        icon: any;
        color: string;
        isVisible: boolean;
      }
      | {
        kind: 'group';
        id: 'warehouses_group' | 'production_control_group' | 'finishing_group' | 'readiness_group';
        label: string;
        icon: any;
        color: string;
        isVisible: boolean;
        alertCount?: number;
        children: Array<{
          id: string;
          label: string;
          icon: any;
          color: string;
          alertCount?: number;
        }>;
      };

  const productionNavEntries: ProductionNavEntry[] = (
    [
      {
        kind: 'item',
        id: 'dashboard',
        label: 'الرئيسية',
        icon: LayoutDashboard,
        color: 'text-slate-700 dark:text-[#c4c7c5]',
        isVisible: true
      },
      {
        kind: 'group',
        id: 'warehouses_group',
        label: 'قسم المخازن',
        icon: Package,
        color: 'text-blue-600 dark:text-blue-400',
        isVisible: warehouseSubItems.length > 0,
        alertCount: purchaseAlertCount,
        children: warehouseSubItems
      },
      {
        kind: 'item',
        id: 'design',
        label: 'التصميم',
        icon: Palette,
        color: 'text-slate-700 dark:text-[#c4c7c5]',
        isVisible: hasPermission('design')
      },
      {
        kind: 'item',
        id: 'cutting',
        label: 'القص',
        icon: Scissors,
        color: 'text-rose-600',
        isVisible: hasPermission('cutting')
      },
      {
        kind: 'group',
        id: 'production_control_group',
        label: 'متابعة الإنتاج',
        icon: Activity,
        color: 'text-indigo-600',
        isVisible: productionControlSubItems.length > 0,
        children: productionControlSubItems
      },
      {
        kind: 'group',
        id: 'finishing_group',
        label: 'التشطيب والتغليف',
        icon: Boxes,
        color: 'text-orange-600',
        isVisible: finishingSubItems.length > 0,
        children: finishingSubItems
      },
      {
        kind: 'item',
        id: 'model_secondary_requirements',
        label: 'المتطلبات الثانوية للموديلات',
        icon: Camera,
        color: 'text-indigo-600',
        isVisible: canAccessModelSecondaryRequirements()
      },
      {
        kind: 'group',
        id: 'readiness_group',
        label: 'جاهزية الموديلات',
        icon: ClipboardCheck,
        color: 'text-emerald-600',
        isVisible: readinessSubItems.length > 0,
        children: readinessSubItems
      },
      {
        kind: 'item',
        id: 'unified_model_cards',
        label: 'بطاقة الموديل الشاملة',
        icon: FileText,
        color: 'text-violet-600',
        isVisible: hasPermission('models_tracking') || hasPermission('reports') || isSudo
      },
      {
        kind: 'item',
        id: 'reports',
        label: 'التقارير والإحصائيات',
        icon: BarChart3,
        color: 'text-amber-600',
        isVisible: hasPermission('reports') || isSudo
      }
    ] as ProductionNavEntry[]
  ).filter((entry) => entry.isVisible);

  // Accordion-aware group togglers
  const toggleProductionGroup = () => {
    setProductionOpen((prev) => {
      const next = !prev;
      if (next && accordionMode) {
        setAccountingOpen(false);
        setHrOpen(false);
      }
      return next;
    });
  };

  const toggleAccountingGroup = () => {
    setAccountingOpen((prev) => {
      const next = !prev;
      if (next && accordionMode) {
        setProductionOpen(false);
        setWarehousesOpen(false);
        setProductionControlOpen(false);
        setFinishingOpen(false);
        setReadinessOpen(false);
        setHrOpen(false);
      }
      return next;
    });
  };

  const toggleHrGroup = () => {
    setHrOpen((prev) => {
      const next = !prev;
      if (next && accordionMode) {
        setProductionOpen(false);
        setWarehousesOpen(false);
        setProductionControlOpen(false);
        setFinishingOpen(false);
        setReadinessOpen(false);
        setAccountingOpen(false);
      }
      return next;
    });
  };

  const toggleNestedProductionGroup = (
    groupId: 'warehouses_group' | 'production_control_group' | 'finishing_group' | 'readiness_group'
  ) => {
    if (groupId === 'warehouses_group') {
      setWarehousesOpen((prev) => {
        const next = !prev;
        if (next && accordionMode) {
          setProductionControlOpen(false);
          setFinishingOpen(false);
          setReadinessOpen(false);
          setHrOpen(false);
        }
        return next;
      });
    } else if (groupId === 'production_control_group') {
      setProductionControlOpen((prev) => {
        const next = !prev;
        if (next && accordionMode) {
          setWarehousesOpen(false);
          setFinishingOpen(false);
          setReadinessOpen(false);
          setHrOpen(false);
        }
        return next;
      });
    } else if (groupId === 'finishing_group') {
      setFinishingOpen((prev) => {
        const next = !prev;
        if (next && accordionMode) {
          setWarehousesOpen(false);
          setProductionControlOpen(false);
          setReadinessOpen(false);
          setHrOpen(false);
        }
        return next;
      });
    } else {
      setReadinessOpen((prev) => {
        const next = !prev;
        if (next && accordionMode) {
          setWarehousesOpen(false);
          setProductionControlOpen(false);
          setFinishingOpen(false);
          setHrOpen(false);
        }
        return next;
      });
    }
  };

  // Auto-open the relevant nested sub-dropdown when navigating to one of its child tabs
  useEffect(() => {
    const isWarehouseTab =
      currentTab === 'warehouse' ||
      currentTab === 'accessories_warehouse' ||
      currentTab === 'packaging_materials' ||
      currentTab === 'finished_goods' ||
      currentTab === 'production_warehouse' ||
      currentTab === 'purchase_requests';
    const isProdControlTab =
      currentTab === 'qc' ||
      currentTab === 'qc_details' ||
      currentTab === 'printing' ||
      currentTab === 'sewing' ||
      currentTab === 'production_control';
    const isFinishingTab =
      currentTab === 'finishing' ||
      currentTab === 'ironing' ||
      currentTab === 'packing' ||
      currentTab === 'dozens' ||
      currentTab === 'assembly_packaging';
    const isReadinessTab = currentTab.startsWith('readiness_');
    const isAccountingTabCurrent =
      currentTab === 'accounting_customers' ||
      currentTab === 'accounting_invoices' ||
      currentTab === 'accounting_payments' ||
      currentTab === 'accounting_cheques' ||
      currentTab === 'accounting_discounts' ||
      currentTab === 'accounting_seasons' ||
      currentTab === 'model_costing';
    const isHrTabCurrent = currentTab.startsWith('hr_');

    if (isWarehouseTab) {
      setProductionOpen(true);
      setWarehousesOpen(true);
      if (accordionMode) {
        setProductionControlOpen(false);
        setFinishingOpen(false);
        setReadinessOpen(false);
        setAccountingOpen(false);
        setHrOpen(false);
      }
    } else if (isProdControlTab) {
      setProductionOpen(true);
      setProductionControlOpen(true);
      if (accordionMode) {
        setWarehousesOpen(false);
        setFinishingOpen(false);
        setReadinessOpen(false);
        setAccountingOpen(false);
        setHrOpen(false);
      }
    } else if (isFinishingTab) {
      setProductionOpen(true);
      setFinishingOpen(true);
      if (accordionMode) {
        setWarehousesOpen(false);
        setProductionControlOpen(false);
        setReadinessOpen(false);
        setAccountingOpen(false);
        setHrOpen(false);
      }
    } else if (isReadinessTab) {
      setProductionOpen(true);
      setReadinessOpen(true);
      if (accordionMode) {
        setWarehousesOpen(false);
        setProductionControlOpen(false);
        setFinishingOpen(false);
        setAccountingOpen(false);
        setHrOpen(false);
      }
    } else if (isAccountingTabCurrent) {
      setAccountingOpen(true);
      if (accordionMode) {
        setProductionOpen(false);
        setWarehousesOpen(false);
        setProductionControlOpen(false);
        setFinishingOpen(false);
        setReadinessOpen(false);
        setHrOpen(false);
      }
    } else if (isHrTabCurrent) {
      setHrOpen(true);
      if (accordionMode) {
        setProductionOpen(false);
        setWarehousesOpen(false);
        setProductionControlOpen(false);
        setFinishingOpen(false);
        setReadinessOpen(false);
        setAccountingOpen(false);
      }
    }
  }, [currentTab, accordionMode]);

  // قسم الحسابات (مجموعة مستقلة: حسابات العملاء + الفواتير + تقرير التكلفة والربحية الحساس)
  const accountingSubItems = [
    {
      id: 'accounting_customers',
      label: 'حسابات العملاء',
      icon: UserCheck,
      color: 'text-emerald-600',
      isVisible: canAccessAccountingCustomers()
    },
    {
      id: 'accounting_invoices',
      label: 'الفواتير',
      icon: Receipt,
      color: 'text-emerald-700',
      alertCount: 0,
      isVisible: canAccessAccountingInvoices()
    },
    {
      id: 'accounting_payments',
      label: 'الدفعات والتحصيلات',
      icon: Banknote,
      color: 'text-emerald-600',
      alertCount: 0,
      isVisible: canAccessAccountingCustomers()
    },
    {
      id: 'accounting_cheques',
      label: 'الشيكات',
      icon: CreditCard,
      color: 'text-emerald-600',
      alertCount: chequeAlertCount,
      isVisible: canAccessAccountingCustomers()
    },
    {
      id: 'accounting_discounts',
      label: 'الخصومات والتسويات',
      icon: BadgePercent,
      color: 'text-emerald-600',
      alertCount: 0,
      isVisible: canAccessAccountingCustomers()
    },
    {
      id: 'accounting_seasons',
      label: 'المواسم وتقفيل الأرصدة',
      icon: CalendarRange,
      color: 'text-emerald-600',
      alertCount: 0,
      isVisible: canAccessAccountingCustomers()
    },
    {
      id: 'model_costing',
      label: 'تقرير التكلفة والربحية',
      icon: TrendingUp,
      color: 'text-amber-600',
      alertCount: 0,
      isVisible: canViewModelCostingProfitability()
    }
  ].filter((item) => item.isVisible);

  // الموارد البشرية (HR) - 4 عناصر رئيسية فقط.
  // الصفحات المدمجة (موظفين + وظائف)، (حضور + قواعد)، (سلف + جزاءات) تُفتح كشاشة واحدة
  // بتبويبات داخلية تُفلتر هي نفسها حسب الصلاحيات السبعة الدقيقة داخل HRView.
  const hrSubItems = [
    {
      id: 'hr_employees',
      label: 'الموظفين والوظائف',
      icon: Users,
      color: 'text-purple-600',
      isVisible: canAccessHRSection('employees') || canAccessHRSection('jobs')
    },
    {
      id: 'hr_attendance',
      label: 'الحضور والانصراف',
      icon: Clock,
      color: 'text-purple-600',
      isVisible: canAccessHRSection('attendance') || canAccessHRSection('rules')
    },
    {
      id: 'hr_loans',
      label: 'السُلف والجزاءات',
      icon: Scale,
      color: 'text-purple-600',
      isVisible: canAccessHRSection('loans') || canAccessHRSection('penalties')
    },
    {
      id: 'hr_payroll',
      label: 'المرتبات',
      icon: Wallet,
      color: 'text-purple-600',
      isVisible: canAccessHRSection('payroll')
    },
    {
      id: 'hr_reports',
      label: 'تقارير الموارد البشرية',
      icon: BarChart3,
      color: 'text-purple-600',
      isVisible: canAccessHRSection('reports') || canAccessHRSection('payroll')
    }
  ].filter((item) => item.isVisible);

  const handleNavClick = (tabId: string) => {
    if (tabId === 'settings' && onOpenSettingsRoot) {
      onOpenSettingsRoot();
      setMobileMenuOpen(false);
      return;
    }
    setCurrentTab(tabId);
    setMobileMenuOpen(false);
  };

  const handleComingSoon = (sectionName: string) => {
    const msg = 'قريباً - فضوا يوسف شوية وهو هيظبطه';
    setComingSoonModal(sectionName);
    addFlashMessage(msg, 'info');
  };

  const isTabActive = (itemId: string) => {
    if (currentTab === itemId) return true;
    if (
      itemId === 'design' &&
      (currentTab === 'design' || currentTab === 'model_details')
    ) {
      return true;
    }
    if (
      itemId === 'cutting' &&
      (currentTab === 'cutting' || currentTab === 'cutting_details')
    ) {
      return true;
    }
    if (itemId === 'qc' && (currentTab === 'qc' || currentTab === 'qc_details')) {
      return true;
    }
    if (
      (itemId === 'tasks' || itemId === 'executive_dashboard') &&
      (currentTab === 'tasks' || currentTab === 'executive_dashboard')
    ) {
      return true;
    }
    if (
      itemId === 'settings' &&
      (currentTab === 'settings' || currentTab === 'logs')
    ) {
      return true;
    }
    return false;
  };

  const isAnyProductionActive = productionNavEntries.some((entry) =>
    entry.kind === 'group'
      ? entry.children.some((child) => isTabActive(child.id))
      : isTabActive(entry.id)
  );
  const isAnyAccountingActive = accountingSubItems.some((item) => isTabActive(item.id));
  const isAnyHrActive = hrSubItems.some((item) => isTabActive(item.id));

  // Flattened authorized items for the Collapsed Slim Rail (sidebar mode)
  const slimRailSections = useMemo(() => {
    const groups: Array<{
      id: string;
      items: Array<{
        id: string;
        label: string;
        icon: any;
        color: string;
        alertCount?: number;
        secondaryMutedDot?: boolean;
        accent?: 'blue' | 'emerald' | 'purple' | 'slate';
      }>;
    }> = [];

    const mainItems: Array<{
      id: string;
      label: string;
      icon: any;
      color: string;
      alertCount?: number;
      secondaryMutedDot?: boolean;
      accent?: 'blue' | 'emerald' | 'purple' | 'slate';
    }> = [];

    if (canAccessTasksHub()) {
      groups.push({
        id: 'tasks',
        items: [
          {
            id: 'tasks',
            label: tasksTooltipLabel,
            icon: ListTodo,
            color: 'text-indigo-600 dark:text-[#8ab4f8]',
            alertCount: sidebarTasksBadgeCount,
            secondaryMutedDot: showAutomatedTasksDot,
            accent: 'blue'
          }
        ]
      });
    }

    productionNavEntries.forEach((entry) => {
      if (entry.kind === 'item') {
        mainItems.push({
          id: entry.id,
          label: entry.label,
          icon: entry.icon,
          color: entry.color,
          accent: 'blue'
        });
      } else {
        entry.children.forEach((child) => {
          mainItems.push({
            id: child.id,
            label:
              entry.id === 'readiness_group' ? `جاهزية: ${child.label}` : child.label,
            icon: child.icon,
            color: child.color,
            alertCount: child.alertCount,
            accent: 'blue'
          });
        });
      }
    });

    if (mainItems.length > 0) {
      groups.push({ id: 'prod', items: mainItems });
    }

    if (accountingSubItems.length > 0) {
      groups.push({
        id: 'accounting',
        items: accountingSubItems.map((it) => ({
          id: it.id,
          label: it.label,
          icon: it.icon,
          color: it.color,
          alertCount: (it as any).alertCount || 0,
          accent: 'emerald'
        }))
      });
    }

    if (canManageHR() && hrSubItems.length > 0) {
      groups.push({
        id: 'hr',
        items: hrSubItems.map((it) => ({
          id: it.id,
          label: it.label,
          icon: it.icon,
          color: it.color,
          accent: 'purple'
        }))
      });
    }

    if (canAccessSettings() || canRollbackModelStage()) {
      const adminItems: Array<{
        id: string;
        label: string;
        icon: any;
        color: string;
        accent?: 'blue' | 'purple' | 'slate';
        alertCount?: number;
      }> = [];
      if (canRollbackModelStage()) {
        adminItems.push({
          id: 'model_history_undo',
          label: 'سجل المراحل والتراجع',
          icon: RotateCcw,
          color: 'text-rose-600',
          accent: 'slate'
        });
      }
      if (canAccessSettings()) {
        const anomalyBadge = canViewMaterialAnomalies() ? materialAnomalyOpenCount : 0;
        adminItems.push({
          id: 'settings',
          label: 'الإعدادات',
          icon: Settings,
          color: 'text-slate-600 dark:text-[#c4c7c5]',
          accent: 'slate',
          alertCount: anomalyBadge > 0 ? anomalyBadge : undefined
        });
      }
      groups.push({
        id: 'settings',
        items: adminItems
      });
    }

    return groups;
  }, [
    productionNavEntries,
    accountingSubItems,
    hrSubItems,
    canManageHR,
    canAccessSettings,
    canRollbackModelStage,
    canAccessTasksHub,
    sidebarTasksBadgeCount,
    showAutomatedTasksDot,
    tasksTooltipLabel,
    canViewMaterialAnomalies,
    materialAnomalyOpenCount
  ]);

  const isDesktopSlimRail = isCardsMode || effectiveSidebarCollapsed;

  return (
    <>
      {/* Mobile Top Sticky Header */}
      {isCardsMode ? (
        <header className="no-print lg:hidden sticky top-0 z-30 w-full bg-white/95 dark:bg-[#1e1f20]/95 backdrop-blur-xs border-b border-slate-200/80 dark:border-[#3c4043] px-3 py-2 flex items-center justify-between gap-2 shadow-2xs">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => handleNavClick('nav_cards')}
              className="flex items-center gap-2 font-black text-sm text-slate-900 dark:text-[#e3e3e3] min-w-0 cursor-pointer"
              title={siteName}
            >
              {isImageLogo ? (
                <img
                  src={siteLogo}
                  alt={siteName}
                  className="w-8 h-8 rounded-full object-contain bg-white dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] p-0.5 shrink-0"
                />
              ) : (
                <span className="w-8 h-8 rounded-full bg-slate-100 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] flex items-center justify-center text-base shrink-0">
                  {siteLogo || '🏭'}
                </span>
              )}
              <span className="truncate max-w-[130px]">{siteName}</span>
            </button>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {canAccessTasksHub() && (
              <button
                type="button"
                onClick={() => handleNavClick('tasks')}
                className={`relative p-2 rounded-xl border transition cursor-pointer ${
                  isTabActive('tasks')
                    ? 'bg-indigo-600 border-indigo-600 text-white shadow-xs dark:bg-[#8ab4f8]/15 dark:text-[#8ab4f8] dark:border-[#8ab4f8]/30 dark:shadow-none'
                    : 'bg-indigo-50/80 dark:bg-[#28292c] border-indigo-200/80 dark:border-[#3c4043] text-indigo-700 dark:text-[#8ab4f8] hover:bg-indigo-100 dark:hover:bg-[#333539]'
                }`}
                title={tasksTooltipLabel}
                aria-label="قائمة المهام"
              >
                <AppIcon iconKey="tasks" fallback={ListTodo} className="w-4 h-4" />
                {sidebarTasksBadgeCount > 0 && (
                  <span className="absolute -top-1 -end-1 min-w-[16px] h-[16px] px-1 bg-indigo-600 dark:bg-[#8ab4f8] text-white dark:text-[#131314] rounded-full text-[9px] font-black tabular-nums flex items-center justify-center shadow-xs ring-2 ring-white dark:ring-[#1e1f20]">
                    {toLatinDigits(sidebarTasksBadgeCount > 99 ? '99+' : sidebarTasksBadgeCount)}
                  </span>
                )}
                {showAutomatedTasksDot && (
                  <span
                    className={`absolute ${
                      sidebarTasksBadgeCount > 0 ? '-bottom-0.5 -end-0.5' : '-top-0.5 -end-0.5'
                    } w-2 h-2 rounded-full bg-slate-400 dark:bg-[#8e918f] ring-2 ring-white dark:ring-[#1e1f20]`}
                    title={`${toLatinDigits(tasksAutomatedCount)} تنبيه تلقائي`}
                  />
                )}
              </button>
            )}

            <button
              type="button"
              onClick={toggleTheme}
              className="p-2 rounded-xl border bg-slate-100 dark:bg-[#28292c] border-slate-200 dark:border-[#3c4043] text-slate-700 dark:text-amber-300 hover:bg-slate-200/80 dark:hover:bg-[#323438] transition cursor-pointer"
              title={isDark ? 'Light Mode' : 'Night Mode'}
              aria-label={isDark ? 'Light Mode' : 'Night Mode'}
            >
              {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>

            <button
              type="button"
              onClick={() => handleNavClick('nav_cards')}
              className={`p-2 rounded-xl border transition cursor-pointer ${
                currentTab === 'nav_cards'
                  ? 'bg-indigo-600 border-indigo-600 text-white shadow-xs dark:bg-[#8ab4f8]/15 dark:text-[#8ab4f8] dark:border-[#8ab4f8]/30 dark:shadow-none'
                  : 'bg-slate-100 dark:bg-[#28292c] border-slate-200 dark:border-[#3c4043] text-slate-700 dark:text-[#e3e3e3] hover:bg-slate-200/80 dark:hover:bg-[#323438]'
              }`}
              title="صفحة كروت التنقل"
              aria-label="صفحة كروت التنقل"
            >
              <AppIcon iconKey="nav_cards" fallback={LayoutGrid} className="w-4 h-4" />
            </button>

            {onOpenGlobalSearch && (
              <button
                type="button"
                onClick={onOpenGlobalSearch}
                className="p-2 rounded-full border bg-indigo-50 dark:bg-indigo-950/60 border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 transition cursor-pointer"
                title={`بحث سريع (${quickSearchShortcut})`}
                aria-label="بحث سريع"
              >
                <AppIcon iconKey="search" fallback={Search} className="w-4 h-4" />
              </button>
            )}

            {canAccessSettings() && (
              <button
                type="button"
                onClick={() => handleNavClick('settings')}
                className={`relative p-2 rounded-xl border transition cursor-pointer ${
                  isTabActive('settings')
                    ? 'bg-indigo-600 border-indigo-600 text-white shadow-xs dark:bg-[#8ab4f8]/15 dark:text-[#8ab4f8] dark:border-[#8ab4f8]/30 dark:shadow-none'
                    : 'bg-slate-100 dark:bg-[#28292c] border-slate-200 dark:border-[#3c4043] text-slate-700 dark:text-[#e3e3e3] hover:bg-slate-200/80 dark:hover:bg-[#323438]'
                }`}
                title="الإعدادات"
                aria-label="الإعدادات"
              >
                <AppIcon iconKey="settings" fallback={Settings} className="w-4 h-4" />
                {canViewMaterialAnomalies() && materialAnomalyOpenCount > 0 && (
                  <span className="absolute -top-1 -end-1 min-w-[16px] h-[16px] px-1 bg-rose-600 text-white rounded-full text-[9px] font-black tabular-nums flex items-center justify-center ring-2 ring-white dark:ring-[#1e1f20]">
                    {toLatinDigits(materialAnomalyOpenCount > 99 ? '99+' : materialAnomalyOpenCount)}
                  </span>
                )}
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                setMessagesModalOpen(true);
                setNotificationsOpen(false);
              }}
              className={`relative p-2 rounded-full border transition cursor-pointer ${
                unreadMessagesCount > 0
                  ? 'bg-indigo-50 dark:bg-indigo-950/60 border-indigo-300 dark:border-indigo-700 text-indigo-700 dark:text-indigo-300'
                  : 'bg-slate-100 dark:bg-[#28292c] border-slate-200 dark:border-[#3c4043] text-slate-700 dark:text-[#e3e3e3]'
              }`}
              title="الرسائل الداخلية"
            >
              <AppIcon iconKey="chat" fallback={MessageSquare} className="w-4 h-4" />
              {unreadMessagesCount > 0 && (
                <span className="absolute -top-1 -end-1 min-w-[17px] h-[17px] px-1 bg-rose-600 text-white rounded-full text-[9px] font-black tabular-nums flex items-center justify-center shadow-xs ring-2 ring-white dark:ring-[#1e1f20]">
                  {toLatinDigits(unreadMessagesCount)}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setNotificationsOpen(!notificationsOpen)}
              className={`relative p-2 rounded-full border transition cursor-pointer ${
                unreadNotificationsCount > 0
                  ? 'bg-rose-50 dark:bg-rose-950/60 border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300'
                  : 'bg-slate-100 dark:bg-[#28292c] border-slate-200 dark:border-[#3c4043] text-slate-700 dark:text-[#e3e3e3]'
              }`}
              title="التنبيهات"
            >
              <AppIcon iconKey="notifications" fallback={Bell} className="w-4 h-4" />
              {unreadNotificationsCount > 0 && (
                <span className="absolute -top-1 -end-1 min-w-[16px] h-[16px] px-1 bg-rose-600 text-white rounded-full text-[9px] font-black tabular-nums flex items-center justify-center animate-pulse">
                  {toLatinDigits(unreadNotificationsCount)}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setProfileModalOpen(true)}
              className="rounded-full overflow-hidden border border-slate-200 dark:border-[#3c4043] shadow-2xs cursor-pointer shrink-0"
              title="حسابي الشخصي"
            >
              <UserAvatar
                src={currentUser?.avatar}
                name={currentUser?.real_name}
                username={currentUser?.username}
                sizeClass="w-8 h-8 text-xs"
                fallbackClassName="bg-indigo-600 text-white font-black"
                imgClassName="bg-white dark:bg-[#28292c]"
              />
            </button>

            <button
              type="button"
              onClick={onLogout}
              className="p-2 rounded-full text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/50 transition cursor-pointer"
              title="تسجيل الخروج"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </header>
      ) : (
        <header className="no-print lg:hidden sticky top-0 z-30 w-full bg-white/95 dark:bg-[#1e1f20]/95 backdrop-blur-xs border-b border-slate-200/80 dark:border-[#3c4043] px-3 py-2.5 flex items-center justify-between gap-2 shadow-2xs">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
              className="p-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs cursor-pointer shrink-0 transition"
              title="القائمة الجانبية"
              aria-label="القائمة الجانبية"
            >
              {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
            </button>
            <button
              type="button"
              onClick={() => handleNavClick('dashboard')}
              className="flex items-center gap-2 font-black text-sm text-slate-900 dark:text-[#e3e3e3] min-w-0 cursor-pointer"
            >
              {isImageLogo ? (
                <img
                  src={siteLogo}
                  alt={siteName}
                  className="w-7 h-7 rounded-lg object-contain bg-white dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] p-0.5 shrink-0"
                />
              ) : (
                <span className="text-lg shrink-0">{siteLogo || '🏭'}</span>
              )}
              <span className="truncate">{siteName}</span>
            </button>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {canAccessTasksHub() && (
              <button
                type="button"
                onClick={() => handleNavClick('tasks')}
                className={`relative p-2 rounded-xl border transition cursor-pointer ${
                  isTabActive('tasks')
                    ? 'bg-indigo-600 border-indigo-600 text-white shadow-xs dark:bg-[#8ab4f8]/15 dark:text-[#8ab4f8] dark:border-[#8ab4f8]/30 dark:shadow-none'
                    : 'bg-indigo-50/80 dark:bg-[#28292c] border-indigo-200/80 dark:border-[#3c4043] text-indigo-700 dark:text-[#8ab4f8] hover:bg-indigo-100 dark:hover:bg-[#333539]'
                }`}
                title={tasksTooltipLabel}
                aria-label="قائمة المهام"
              >
                <AppIcon iconKey="tasks" fallback={ListTodo} className="w-4 h-4" />
                {sidebarTasksBadgeCount > 0 && (
                  <span className="absolute -top-1 -end-1 min-w-[16px] h-[16px] px-1 bg-indigo-600 dark:bg-[#8ab4f8] text-white dark:text-[#131314] rounded-full text-[9px] font-black tabular-nums flex items-center justify-center shadow-xs ring-2 ring-white dark:ring-[#1e1f20]">
                    {toLatinDigits(sidebarTasksBadgeCount > 99 ? '99+' : sidebarTasksBadgeCount)}
                  </span>
                )}
                {showAutomatedTasksDot && (
                  <span
                    className={`absolute ${
                      sidebarTasksBadgeCount > 0 ? '-bottom-0.5 -end-0.5' : '-top-0.5 -end-0.5'
                    } w-2 h-2 rounded-full bg-slate-400 dark:bg-[#8e918f] ring-2 ring-white dark:ring-[#1e1f20]`}
                    title={`${toLatinDigits(tasksAutomatedCount)} تنبيه تلقائي`}
                  />
                )}
              </button>
            )}

            <button
              type="button"
              onClick={toggleTheme}
              className="p-2 rounded-full border bg-slate-100 dark:bg-[#28292c] border-slate-200 dark:border-[#3c4043] text-slate-700 dark:text-amber-300 hover:bg-slate-200/80 dark:hover:bg-[#323438] transition cursor-pointer"
              title={isDark ? 'Light Mode' : 'Night Mode'}
              aria-label={isDark ? 'Light Mode' : 'Night Mode'}
            >
              {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>

            <button
              type="button"
              onClick={() => {
                setMessagesModalOpen(true);
                setNotificationsOpen(false);
              }}
              className={`relative p-2 rounded-full border transition cursor-pointer ${
                unreadMessagesCount > 0
                  ? 'bg-indigo-50 dark:bg-indigo-950/60 border-indigo-300 dark:border-indigo-700 text-indigo-700 dark:text-indigo-300'
                  : 'bg-slate-100 dark:bg-[#28292c] border-slate-200 dark:border-[#3c4043] text-slate-700 dark:text-[#e3e3e3]'
              }`}
              title="المراسلات والمحادثات الداخلية"
            >
              <AppIcon iconKey="chat" fallback={MessageSquare} className="w-4 h-4" />
              {unreadMessagesCount > 0 && (
                <span className="absolute -top-1 -end-1 min-w-[17px] h-[17px] px-1 bg-rose-600 text-white rounded-full text-[9px] font-black tabular-nums flex items-center justify-center shadow-xs ring-2 ring-white dark:ring-[#1e1f20]">
                  {toLatinDigits(unreadMessagesCount)}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setNotificationsOpen(!notificationsOpen)}
              className={`relative p-2 rounded-full border transition cursor-pointer ${
                unreadNotificationsCount > 0
                  ? 'bg-rose-50 dark:bg-rose-950/60 border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300'
                  : 'bg-slate-100 dark:bg-[#28292c] border-slate-200 dark:border-[#3c4043] text-slate-700 dark:text-[#e3e3e3]'
              }`}
              title="التنبيهات والإشعارات"
            >
              <AppIcon iconKey="notifications" fallback={Bell} className="w-4 h-4" />
              {unreadNotificationsCount > 0 && (
                <span className="absolute -top-1 -end-1 min-w-[16px] h-[16px] px-1 bg-rose-600 text-white rounded-full text-[9px] font-black tabular-nums flex items-center justify-center animate-pulse">
                  {toLatinDigits(unreadNotificationsCount)}
                </span>
              )}
            </button>
          </div>
        </header>
      )}

      {/* Mobile Backdrop (Sidebar Mode only) */}
      {!isCardsMode && mobileMenuOpen && (
        <div
          onClick={() => setMobileMenuOpen(false)}
          className="no-print lg:hidden fixed inset-0 bg-slate-900/40 dark:bg-black/70 backdrop-blur-xs z-40"
        />
      )}

      {/* ===================================================================== */}
      {/* MODE 1: CARDS LAUNCHER SLIM RAIL (Desktop fixed vertical rail only)   */}
      {/* Order: Logo -> Profile Avatar -> Messages -> Notifications -> 4-Grid  */}
      {/*        ... Theme Toggle + Logout at bottom                            */}
      {/* ===================================================================== */}
      {isCardsMode && (
        <aside className="no-print hidden lg:flex fixed top-0 left-0 bottom-0 z-40 w-[68px] bg-white dark:bg-[#1e1f20] border-r border-slate-200/80 dark:border-[#3c4043] shadow-xs flex-col items-center py-3.5 px-2 gap-3">
          {/* 1. Factory Logo */}
          <button
            type="button"
            onClick={() => handleNavClick('nav_cards')}
            onMouseEnter={(e) => showRailTooltip(e, `${siteName} — الرئيسية`)}
            onMouseLeave={hideRailTooltip}
            title={siteName}
            className="w-11 h-11 rounded-2xl bg-slate-50 dark:bg-[#28292c] border border-slate-200/90 dark:border-[#3c4043] hover:border-slate-400 dark:hover:border-[#5f6368] flex items-center justify-center shadow-2xs transition hover:scale-105 cursor-pointer shrink-0 overflow-hidden"
          >
            {isImageLogo ? (
              <img src={siteLogo} alt={siteName} className="w-8 h-8 object-contain" />
            ) : (
              <span className="text-xl leading-none">{siteLogo || '🏭'}</span>
            )}
          </button>

          {/* 2. My Profile Avatar */}
          <button
            type="button"
            onClick={() => setProfileModalOpen(true)}
            onMouseEnter={(e) =>
              showRailTooltip(
                e,
                `حسابي الشخصي (${currentUser?.real_name || currentUser?.username || ''})`
              )
            }
            onMouseLeave={hideRailTooltip}
            title="حسابي الشخصي"
            className="w-10 h-10 rounded-full border-2 border-slate-200 dark:border-[#3c4043] hover:border-indigo-500 overflow-hidden shadow-xs transition hover:scale-105 cursor-pointer shrink-0"
          >
            <UserAvatar
              src={currentUser?.avatar}
              name={currentUser?.real_name}
              username={currentUser?.username}
              sizeClass="w-full h-full text-sm"
              fallbackClassName="bg-indigo-600 text-white font-black"
              imgClassName="bg-white dark:bg-[#28292c]"
            />
          </button>

          <div className="w-7 h-px bg-slate-200/80 dark:bg-[#28292c]" />

          {/* Quick Search */}
          {onOpenGlobalSearch && (
            <button
              type="button"
              onClick={onOpenGlobalSearch}
              onMouseEnter={(e) => showRailTooltip(e, `بحث سريع (${quickSearchShortcut})`)}
              onMouseLeave={hideRailTooltip}
              title={`بحث سريع (${quickSearchShortcut})`}
              className="w-10 h-10 rounded-2xl border bg-indigo-50 dark:bg-indigo-950/60 border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 flex items-center justify-center transition cursor-pointer shrink-0"
            >
              <AppIcon iconKey="search" fallback={Search} className="w-4 h-4" />
            </button>
          )}

          {/* 3. Internal Messages */}
          <button
            type="button"
            onClick={() => {
              setMessagesModalOpen(true);
              setNotificationsOpen(false);
            }}
            onMouseEnter={(e) => showRailTooltip(e, 'الرسائل الداخلية')}
            onMouseLeave={hideRailTooltip}
            title="الرسائل الداخلية"
            className={`relative w-10 h-10 rounded-2xl border flex items-center justify-center transition cursor-pointer shrink-0 ${
              unreadMessagesCount > 0
                ? 'bg-indigo-50 dark:bg-indigo-950/60 border-indigo-300 dark:border-indigo-700 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-900/60'
                : 'bg-slate-50 dark:bg-[#28292c] border-slate-200 dark:border-[#3c4043] text-slate-700 dark:text-[#e3e3e3] hover:bg-slate-100 dark:hover:bg-[#323438]'
            }`}
          >
            <AppIcon iconKey="chat" fallback={MessageSquare} className="w-4 h-4" />
            {unreadMessagesCount > 0 && (
              <span className="absolute -top-1 -end-1 min-w-[17px] h-[17px] px-1 bg-rose-600 text-white rounded-full text-[9px] font-black tabular-nums flex items-center justify-center shadow-xs ring-2 ring-white dark:ring-[#1e1f20]">
                {toLatinDigits(unreadMessagesCount)}
              </span>
            )}
          </button>

          {/* 4. Notifications */}
          <button
            type="button"
            onClick={() => setNotificationsOpen((v) => !v)}
            onMouseEnter={(e) => showRailTooltip(e, 'التنبيهات والإشعارات')}
            onMouseLeave={hideRailTooltip}
            title="التنبيهات والإشعارات"
            className={`relative w-10 h-10 rounded-2xl border flex items-center justify-center transition cursor-pointer shrink-0 ${
              unreadNotificationsCount > 0
                ? 'bg-rose-50 dark:bg-rose-950/60 border-rose-300 dark:border-rose-800 text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-900/60'
                : 'bg-slate-50 dark:bg-[#28292c] border-slate-200 dark:border-[#3c4043] text-slate-700 dark:text-[#e3e3e3] hover:bg-slate-100 dark:hover:bg-[#323438]'
            }`}
          >
            <AppIcon iconKey="notifications" fallback={Bell} className="w-4 h-4" />
            {unreadNotificationsCount > 0 && (
              <span className="absolute -top-1 -end-1 min-w-[17px] h-[17px] px-1 bg-rose-600 text-white rounded-full text-[9px] font-black tabular-nums flex items-center justify-center animate-pulse">
                {toLatinDigits(unreadNotificationsCount)}
              </span>
            )}
          </button>

          {/* 5. Tasks Hub Shortcut (Cards Slim Rail) */}
          {canAccessTasksHub() && (
            <button
              type="button"
              onClick={() => handleNavClick('tasks')}
              onMouseEnter={(e) => showRailTooltip(e, tasksTooltipLabel)}
              onMouseLeave={hideRailTooltip}
              aria-label="قائمة المهام"
              className={`relative w-10 h-10 rounded-2xl flex items-center justify-center transition cursor-pointer shrink-0 border ${
                isTabActive('tasks')
                  ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs dark:bg-[#8ab4f8]/15 dark:text-[#8ab4f8] dark:border-[#8ab4f8]/30 dark:shadow-none'
                  : 'bg-indigo-50/80 dark:bg-[#28292c] text-indigo-700 dark:text-[#8ab4f8] border-indigo-200/80 dark:border-[#3c4043] hover:bg-indigo-100 dark:hover:bg-[#333539]'
              }`}
            >
              <AppIcon iconKey="tasks" fallback={ListTodo} className="w-4 h-4" />
              {sidebarTasksBadgeCount > 0 && (
                <span className="absolute -top-1 -end-1 min-w-[17px] h-[17px] px-1 bg-indigo-600 dark:bg-[#8ab4f8] text-white dark:text-[#131314] rounded-full text-[9px] font-black tabular-nums flex items-center justify-center shadow-xs ring-2 ring-white dark:ring-[#1e1f20]">
                  {toLatinDigits(sidebarTasksBadgeCount > 99 ? '99+' : sidebarTasksBadgeCount)}
                </span>
              )}
              {showAutomatedTasksDot && (
                <span
                  className={`absolute ${
                    sidebarTasksBadgeCount > 0 ? '-bottom-0.5 -end-0.5' : '-top-0.5 -end-0.5'
                  } w-2 h-2 rounded-full bg-slate-400 dark:bg-[#8e918f] ring-2 ring-white dark:ring-[#1e1f20]`}
                />
              )}
            </button>
          )}

          {/* 5. Four-Squares Launcher Button (LayoutGrid) */}
          <button
            type="button"
            onClick={() => handleNavClick('nav_cards')}
            onMouseEnter={(e) => showRailTooltip(e, 'صفحة كروت التنقل')}
            onMouseLeave={hideRailTooltip}
            aria-label="صفحة كروت التنقل"
            className={`w-11 h-11 rounded-2xl flex items-center justify-center transition cursor-pointer shrink-0 border ${
              currentTab === 'nav_cards'
                ? 'bg-indigo-600 text-white border-indigo-600 shadow-md scale-105 dark:bg-[#8ab4f8]/15 dark:text-[#8ab4f8] dark:border-[#8ab4f8]/30 dark:shadow-none'
                : 'bg-indigo-50 dark:bg-[#28292c] text-indigo-700 dark:text-[#8ab4f8] border-indigo-200 dark:border-[#3c4043] hover:bg-indigo-600 hover:text-white hover:border-indigo-600 dark:hover:bg-[#8ab4f8]/15 dark:hover:text-[#8ab4f8] dark:hover:border-[#8ab4f8]/30'
            }`}
          >
            <AppIcon iconKey="nav_cards" fallback={LayoutGrid} className="w-5 h-5" />
          </button>

          {/* 6. Settings + Theme Toggle + Logout at Bottom */}
          <div className="mt-auto pt-3 border-t border-slate-200/80 dark:border-[#3c4043] w-full flex flex-col items-center gap-2">
            {canAccessSettings() && (
              <button
                type="button"
                onClick={() => handleNavClick('settings')}
                onMouseEnter={(e) =>
                  showRailTooltip(
                    e,
                    canViewMaterialAnomalies() && materialAnomalyOpenCount > 0
                      ? `الإعدادات (${toLatinDigits(materialAnomalyOpenCount)} تنبيه رقابة خامات)`
                      : 'الإعدادات'
                  )
                }
                onMouseLeave={hideRailTooltip}
                aria-label="الإعدادات"
                className={`relative w-10 h-10 rounded-2xl border flex items-center justify-center transition cursor-pointer ${
                  isTabActive('settings')
                    ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs dark:bg-[#8ab4f8]/15 dark:text-[#8ab4f8] dark:border-[#8ab4f8]/30 dark:shadow-none'
                    : 'bg-slate-100 dark:bg-[#28292c] border-slate-200 dark:border-[#3c4043] text-slate-700 dark:text-[#e3e3e3] hover:bg-slate-200 dark:hover:bg-[#323438]'
                }`}
              >
                <AppIcon iconKey="settings" fallback={Settings} className="w-4 h-4" />
                {canViewMaterialAnomalies() && materialAnomalyOpenCount > 0 && (
                  <span className="absolute -top-1 -end-1 min-w-[16px] h-[16px] px-1 rounded-full bg-rose-600 text-white text-[9px] font-black tabular-nums flex items-center justify-center ring-2 ring-white dark:ring-[#1e1f20]">
                    {toLatinDigits(materialAnomalyOpenCount > 99 ? '99+' : materialAnomalyOpenCount)}
                  </span>
                )}
              </button>
            )}
            <button
              type="button"
              onClick={toggleTheme}
              onMouseEnter={(e) =>
                showRailTooltip(e, isDark ? 'Light Mode' : 'Night Mode')
              }
              onMouseLeave={hideRailTooltip}
              aria-label={isDark ? 'Light Mode' : 'Night Mode'}
              className="w-10 h-10 rounded-2xl bg-slate-100 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] text-slate-700 dark:text-amber-300 hover:bg-slate-200 dark:hover:bg-[#323438] flex items-center justify-center transition cursor-pointer"
            >
              {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={onLogout}
              onMouseEnter={(e) => showRailTooltip(e, 'تسجيل الخروج')}
              onMouseLeave={hideRailTooltip}
              title="تسجيل الخروج"
              className="w-10 h-10 rounded-2xl text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/50 border border-transparent hover:border-rose-200 dark:hover:border-rose-800 flex items-center justify-center transition cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </aside>
      )}

      {/* ===================================================================== */}
      {/* MODE 2A: SIDEBAR COLLAPSED SLIM RAIL (Desktop lg: only when collapsed) */}
      {/* ===================================================================== */}
      {!isCardsMode && effectiveSidebarCollapsed && (
        <aside className="no-print hidden lg:flex fixed top-0 left-0 bottom-0 z-40 w-[68px] bg-white dark:bg-[#1e1f20] border-r border-slate-200/80 dark:border-[#3c4043] shadow-xs flex-col items-center py-3 px-2 gap-2.5">
          {/* Logo Bubble */}
          <button
            type="button"
            onClick={() => handleNavClick('dashboard')}
            onMouseEnter={(e) => showRailTooltip(e, siteName)}
            onMouseLeave={hideRailTooltip}
            title={siteName}
            className="w-10 h-10 rounded-full bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] hover:border-slate-400 dark:hover:border-[#5f6368] flex items-center justify-center shadow-2xs transition hover:scale-105 cursor-pointer shrink-0 overflow-hidden"
          >
            {isImageLogo ? (
              <img src={siteLogo} alt={siteName} className="w-7 h-7 object-contain" />
            ) : (
              <span className="text-lg leading-none">{siteLogo || '🏭'}</span>
            )}
          </button>

          {/* Profile Avatar Bubble */}
          <button
            type="button"
            onClick={() => setProfileModalOpen(true)}
            onMouseEnter={(e) =>
              showRailTooltip(
                e,
                `حسابي الشخصي (${currentUser?.real_name || currentUser?.username || ''})`
              )
            }
            onMouseLeave={hideRailTooltip}
            title="حسابي الشخصي"
            className="w-9 h-9 rounded-full border-2 border-slate-200 dark:border-[#3c4043] hover:border-indigo-500 overflow-hidden shadow-2xs transition hover:scale-105 cursor-pointer shrink-0"
          >
            <UserAvatar
              src={currentUser?.avatar}
              name={currentUser?.real_name}
              username={currentUser?.username}
              sizeClass="w-full h-full text-xs"
              fallbackClassName="bg-indigo-600 text-white font-black"
              imgClassName="bg-white dark:bg-[#28292c]"
            />
          </button>

          {/* Notifications + Messages */}
          <button
            type="button"
            onClick={() => setNotificationsOpen((v) => !v)}
            onMouseEnter={(e) => showRailTooltip(e, 'التنبيهات والإشعارات')}
            onMouseLeave={hideRailTooltip}
            title="التنبيهات والإشعارات"
            className={`relative w-9 h-9 rounded-xl border flex items-center justify-center transition cursor-pointer shrink-0 ${
              unreadNotificationsCount > 0
                ? 'bg-rose-50 dark:bg-rose-950/60 border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-900/60'
                : 'bg-slate-50 dark:bg-[#28292c] border-slate-200 dark:border-[#3c4043] text-slate-600 dark:text-[#c4c7c5] hover:bg-slate-100 dark:hover:bg-[#323438]'
            }`}
          >
            <AppIcon iconKey="notifications" fallback={Bell} className="w-4 h-4" />
            {unreadNotificationsCount > 0 && (
              <span className="absolute -top-1 -end-1 min-w-[15px] h-[15px] px-0.5 bg-rose-600 text-white rounded-full text-[9px] font-black tabular-nums flex items-center justify-center animate-pulse">
                {toLatinDigits(unreadNotificationsCount)}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              setMessagesModalOpen(true);
              setNotificationsOpen(false);
            }}
            onMouseEnter={(e) => showRailTooltip(e, 'الرسائل الداخلية')}
            onMouseLeave={hideRailTooltip}
            title="الرسائل الداخلية"
            className={`relative w-9 h-9 rounded-xl border flex items-center justify-center transition cursor-pointer shrink-0 ${
              unreadMessagesCount > 0
                ? 'bg-indigo-50 dark:bg-indigo-950/60 border-indigo-300 dark:border-indigo-700 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-900/60'
                : 'bg-slate-50 dark:bg-[#28292c] border-slate-200 dark:border-[#3c4043] text-slate-600 dark:text-[#c4c7c5] hover:bg-slate-100 dark:hover:bg-[#323438]'
            }`}
          >
            <AppIcon iconKey="chat" fallback={MessageSquare} className="w-4 h-4" />
            {unreadMessagesCount > 0 && (
              <span className="absolute -top-1 -end-1 min-w-[16px] h-[16px] px-1 bg-rose-600 text-white rounded-full text-[9px] font-black tabular-nums flex items-center justify-center shadow-xs ring-2 ring-white dark:ring-[#1e1f20]">
                {toLatinDigits(unreadMessagesCount)}
              </span>
            )}
          </button>

          {onOpenGlobalSearch && (
            <button
              type="button"
              onClick={onOpenGlobalSearch}
              onMouseEnter={(e) => showRailTooltip(e, `بحث سريع (${quickSearchShortcut})`)}
              onMouseLeave={hideRailTooltip}
              title={`بحث سريع (${quickSearchShortcut})`}
              className="w-9 h-9 rounded-xl border bg-indigo-50 dark:bg-indigo-950/60 border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 flex items-center justify-center transition cursor-pointer shrink-0"
            >
              <AppIcon iconKey="search" fallback={Search} className="w-4 h-4" />
            </button>
          )}

          <div className="w-7 h-px bg-slate-200 dark:bg-[#28292c] shrink-0" />

          {/* Authorized Section Icons */}
          <div className="flex-1 w-full overflow-y-auto overflow-x-hidden flex flex-col items-center gap-1.5 py-0.5">
            {slimRailSections.map((group, gIdx) => (
              <React.Fragment key={group.id}>
                {gIdx > 0 && <div className="w-6 h-px bg-slate-200/80 dark:bg-[#28292c] my-1 shrink-0" />}
                {group.items.map((item) => {
                  const Icon = item.icon;
                  const active = isTabActive(item.id);
                  const activeClass =
                    item.accent === 'emerald'
                      ? 'bg-emerald-600 text-white shadow-xs border border-transparent dark:bg-emerald-400/15 dark:text-emerald-300 dark:border-emerald-400/30 dark:shadow-none'
                      : item.accent === 'purple'
                      ? 'bg-purple-600 text-white shadow-xs border border-transparent dark:bg-[#8ab4f8]/15 dark:text-[#8ab4f8] dark:border-[#8ab4f8]/30 dark:shadow-none'
                      : 'bg-indigo-600 text-white shadow-xs border border-transparent dark:bg-[#8ab4f8]/15 dark:text-[#8ab4f8] dark:border-[#8ab4f8]/30 dark:shadow-none';
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => handleNavClick(item.id)}
                      onMouseEnter={(e) => showRailTooltip(e, item.label)}
                      onMouseLeave={hideRailTooltip}
                      title={item.label}
                      className={`relative w-10 h-10 rounded-xl flex items-center justify-center transition cursor-pointer shrink-0 ${
                        active
                          ? activeClass
                          : 'text-slate-600 dark:text-[#c4c7c5] hover:bg-slate-100 dark:hover:bg-[#28292c] hover:text-slate-900 dark:hover:text-[#e3e3e3]'
                      }`}
                    >
                      <AppIcon
                        iconKey={navTabToIconKey(item.id)}
                        fallback={Icon}
                        className={`w-4 h-4 ${
                          active
                            ? item.accent === 'emerald'
                              ? 'text-white dark:text-emerald-300'
                              : 'text-white dark:text-[#8ab4f8]'
                            : item.color
                        }`}
                      />
                      {(item.alertCount || 0) > 0 &&
                        (item.id === 'tasks' ? (
                          <span className="absolute -top-1 -end-1 min-w-[16px] h-[16px] px-1 rounded-full bg-indigo-600 dark:bg-[#8ab4f8] text-white dark:text-[#131314] text-[9px] font-black tabular-nums flex items-center justify-center ring-2 ring-white dark:ring-[#1e1f20]">
                            {toLatinDigits((item.alertCount || 0) > 99 ? '99+' : item.alertCount || 0)}
                          </span>
                        ) : item.id === 'settings' ? (
                          <span className="absolute -top-1 -end-1 min-w-[16px] h-[16px] px-1 rounded-full bg-rose-600 text-white text-[9px] font-black tabular-nums flex items-center justify-center ring-2 ring-white dark:ring-[#1e1f20]">
                            {toLatinDigits((item.alertCount || 0) > 99 ? '99+' : item.alertCount || 0)}
                          </span>
                        ) : (
                          <span className="absolute -top-0.5 -end-0.5 w-2.5 h-2.5 rounded-full bg-amber-500 ring-2 ring-white dark:ring-[#1e1f20]" />
                        ))}
                      {item.secondaryMutedDot && (
                        <span
                          className={`absolute ${
                            (item.alertCount || 0) > 0 ? '-bottom-0.5 -end-0.5' : '-top-0.5 -end-0.5'
                          } w-2 h-2 rounded-full bg-slate-400 dark:bg-[#8e918f] ring-2 ring-white dark:ring-[#1e1f20]`}
                        />
                      )}
                    </button>
                  );
                })}
              </React.Fragment>
            ))}
          </div>

          {/* Theme Toggle + Expand Sidebar + Logout */}
          <div className="pt-2 border-t border-slate-200/80 dark:border-[#3c4043] w-full flex flex-col items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={toggleTheme}
              onMouseEnter={(e) =>
                showRailTooltip(e, isDark ? 'Light Mode' : 'Night Mode')
              }
              onMouseLeave={hideRailTooltip}
              aria-label={isDark ? 'Light Mode' : 'Night Mode'}
              className="w-10 h-10 rounded-xl bg-slate-100 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] text-slate-700 dark:text-amber-300 hover:bg-slate-200 dark:hover:bg-[#323438] flex items-center justify-center transition cursor-pointer"
            >
              {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={() => {
                hideRailTooltip();
                setSidebarCollapsed(false);
              }}
              onMouseEnter={(e) => showRailTooltip(e, 'فتح الشريط الجانبي')}
              onMouseLeave={hideRailTooltip}
              title="فتح الشريط الجانبي"
              className="w-10 h-10 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white flex items-center justify-center shadow-xs transition cursor-pointer"
            >
              <PanelLeftOpen className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={onLogout}
              onMouseEnter={(e) => showRailTooltip(e, 'تسجيل الخروج')}
              onMouseLeave={hideRailTooltip}
              title="تسجيل الخروج"
              className="w-9 h-9 rounded-xl text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/50 flex items-center justify-center transition cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </aside>
      )}

      {/* ===================================================================== */}
      {/* MODE 2B: EXPANDED SIDEBAR (Desktop when not collapsed + Mobile drawer)*/}
      {/* ===================================================================== */}
      {!isCardsMode && (
        <aside
          className={`no-print fixed top-0 left-0 bottom-0 z-50 lg:z-40 w-[82vw] max-w-72 lg:w-72 bg-white dark:bg-[#1e1f20] border-r border-slate-200/80 dark:border-[#3c4043] shadow-xl lg:shadow-xs flex flex-col justify-between transition-transform duration-200 ${
            effectiveSidebarCollapsed ? 'lg:hidden' : ''
          } ${mobileMenuOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'}`}
        >
        {/* 1. Top Section: Clean Brand Header, Full-Width Quick Search & Balanced Quick Actions Strip */}
        <div className="p-3.5 border-b border-slate-200/80 dark:border-[#3c4043] space-y-2.5 shrink-0">
          {/* Row 1: Brand Identity Only + Collapse / Mobile Close Button */}
          <div className="flex items-center justify-between gap-2.5">
            <button
              type="button"
              onClick={() => handleNavClick('dashboard')}
              className="flex items-center gap-2.5 flex-1 min-w-0 text-start hover:opacity-90 transition cursor-pointer"
            >
              {isImageLogo ? (
                <img
                  src={siteLogo}
                  alt={siteName}
                  className="w-9 h-9 rounded-xl object-contain bg-white border border-slate-200 dark:border-[#3c4043] p-0.5 shrink-0 shadow-2xs"
                />
              ) : (
                <span className="w-9 h-9 rounded-xl bg-slate-100 dark:bg-[#28292c] border border-slate-200/80 dark:border-[#3c4043] flex items-center justify-center text-xl shrink-0">
                  {siteLogo || '🏭'}
                </span>
              )}
              <span className="flex flex-col flex-1 min-w-0 text-start">
                <span className="font-black text-[15px] tracking-tight text-slate-900 dark:text-[#e3e3e3] truncate leading-tight">
                  {siteName}
                </span>
                {siteSubtitle && (
                  <span className="text-[10.5px] font-semibold text-slate-500 dark:text-[#9aa0a6] truncate leading-tight mt-0.5">
                    {siteSubtitle}
                  </span>
                )}
              </span>
            </button>

            {/* Desktop Collapse Sidebar Button */}
            <Tooltip label="طي الشريط الجانبي" placement="bottom">
              <button
                type="button"
                onClick={() => setSidebarCollapsed(true)}
                aria-label="طي الشريط الجانبي"
                className="hidden lg:flex p-2 rounded-xl border bg-slate-50 dark:bg-[#28292c] border-slate-200/80 dark:border-[#3c4043] text-slate-600 dark:text-[#c4c7c5] hover:bg-indigo-600 hover:text-white hover:border-indigo-600 dark:hover:bg-[#8ab4f8]/20 dark:hover:text-[#8ab4f8] dark:hover:border-[#8ab4f8]/40 transition cursor-pointer shrink-0"
              >
                <PanelLeftClose className="w-4 h-4" />
              </button>
            </Tooltip>

            {/* Mobile Drawer Close Button */}
            <button
              type="button"
              onClick={() => setMobileMenuOpen(false)}
              aria-label="إغلاق القائمة"
              className="flex lg:hidden p-2 rounded-xl border bg-slate-50 dark:bg-[#28292c] border-slate-200/80 dark:border-[#3c4043] text-slate-600 dark:text-[#c4c7c5] hover:bg-slate-200/80 dark:hover:bg-[#333539] transition cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Row 2: Full-Width Quick Search Bar (Notion / Linear Style) */}
          {onOpenGlobalSearch && (
            <button
              type="button"
              onClick={() => {
                setMobileMenuOpen(false);
                onOpenGlobalSearch();
              }}
              aria-label="بحث سريع شامل"
              title={`بحث سريع (${quickSearchShortcut})`}
              className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl border bg-slate-50/90 dark:bg-[#28292c] border-slate-200/90 dark:border-[#3c4043] text-slate-500 dark:text-[#9aa0a6] hover:bg-indigo-50/60 dark:hover:bg-[#303236] hover:border-indigo-300/80 dark:hover:border-[#8ab4f8]/40 hover:text-indigo-700 dark:hover:text-[#e3e3e3] transition cursor-pointer group"
            >
              <span className="flex items-center gap-2 min-w-0">
                <AppIcon
                  iconKey="search"
                  fallback={Search}
                  className="w-3.5 h-3.5 shrink-0 text-slate-400 dark:text-[#9aa0a6] group-hover:text-indigo-600 dark:group-hover:text-[#8ab4f8] transition"
                />
                <span className="text-xs font-bold truncate">بحث سريع...</span>
              </span>
              <kbd
                dir="ltr"
                className="px-1.5 py-0.5 rounded-md bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] font-mono text-[10px] font-black leading-none text-slate-500 dark:text-[#c4c7c5] shadow-2xs shrink-0"
              >
                {quickSearchShortcut}
              </kbd>
            </button>
          )}

          {/* Row 3: Balanced Quick Actions Strip (Chat | Notifications | Tasks) */}
          <div
            className={`grid ${canAccessTasksHub() ? 'grid-cols-3' : 'grid-cols-2'} gap-1.5`}
          >
            {/* Internal Messaging */}
            <Tooltip label="المحادثات الداخلية" placement="bottom" className="w-full flex">
              <button
                type="button"
                onClick={() => {
                  setMessagesModalOpen(true);
                  setNotificationsOpen(false);
                  setMobileMenuOpen(false);
                }}
                aria-label="المحادثات الداخلية"
                className={`relative w-full flex flex-col items-center justify-center gap-1 py-2 px-1.5 rounded-xl border transition cursor-pointer ${
                  unreadMessagesCount > 0
                    ? 'bg-indigo-50 dark:bg-indigo-950/60 border-indigo-300 dark:border-indigo-700 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 shadow-2xs'
                    : 'bg-slate-50/90 dark:bg-[#28292c] border-slate-200/80 dark:border-[#3c4043] text-slate-700 dark:text-[#e3e3e3] hover:bg-slate-100 dark:hover:bg-[#333539]'
                }`}
              >
                <AppIcon iconKey="chat" fallback={MessageSquare} className="w-4 h-4 shrink-0" />
                <span className="text-[10.5px] font-bold leading-none truncate max-w-full">
                  المحادثات
                </span>
                {unreadMessagesCount > 0 && (
                  <span className="absolute -top-1.5 -end-1 min-w-[17px] h-[17px] px-1 bg-rose-600 text-white rounded-full text-[9px] font-black tabular-nums flex items-center justify-center shadow-xs ring-2 ring-white dark:ring-[#1e1f20]">
                    {toLatinDigits(unreadMessagesCount > 99 ? '99+' : unreadMessagesCount)}
                  </span>
                )}
              </button>
            </Tooltip>

            {/* Notifications */}
            <Tooltip label="التنبيهات والإشعارات" placement="bottom" className="w-full flex">
              <button
                type="button"
                onClick={() => setNotificationsOpen(!notificationsOpen)}
                aria-label="التنبيهات والإشعارات"
                className={`relative w-full flex flex-col items-center justify-center gap-1 py-2 px-1.5 rounded-xl border transition cursor-pointer ${
                  unreadNotificationsCount > 0 || notificationsOpen
                    ? 'bg-rose-50 dark:bg-rose-950/60 border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-900/60'
                    : 'bg-slate-50/90 dark:bg-[#28292c] border-slate-200/80 dark:border-[#3c4043] text-slate-700 dark:text-[#e3e3e3] hover:bg-slate-100 dark:hover:bg-[#333539]'
                }`}
              >
                <AppIcon iconKey="notifications" fallback={Bell} className="w-4 h-4 shrink-0" />
                <span className="text-[10.5px] font-bold leading-none truncate max-w-full">
                  التنبيهات
                </span>
                {unreadNotificationsCount > 0 && (
                  <span className="absolute -top-1.5 -end-1 min-w-[17px] h-[17px] px-1 bg-rose-600 text-white rounded-full text-[9px] font-black tabular-nums flex items-center justify-center animate-pulse shadow-xs ring-2 ring-white dark:ring-[#1e1f20]">
                    {toLatinDigits(unreadNotificationsCount > 99 ? '99+' : unreadNotificationsCount)}
                  </span>
                )}
              </button>
            </Tooltip>

            {/* Tasks Hub */}
            {canAccessTasksHub() && (
              <Tooltip label={tasksTooltipLabel} placement="bottom" className="w-full flex">
                <button
                  type="button"
                  onClick={() => handleNavClick('tasks')}
                  aria-label="قائمة المهام"
                  className={`relative w-full flex flex-col items-center justify-center gap-1 py-2 px-1.5 rounded-xl border transition cursor-pointer ${
                    isTabActive('tasks')
                      ? 'bg-indigo-600 border-indigo-600 text-white shadow-xs dark:bg-[#8ab4f8]/20 dark:text-[#8ab4f8] dark:border-[#8ab4f8]/40 dark:shadow-none'
                      : 'bg-slate-50/90 dark:bg-[#28292c] border-slate-200/80 dark:border-[#3c4043] text-slate-700 dark:text-[#e3e3e3] hover:bg-indigo-50/70 dark:hover:bg-[#333539] hover:text-indigo-700 dark:hover:text-[#8ab4f8] hover:border-indigo-200 dark:hover:border-[#8ab4f8]/30'
                  }`}
                >
                  <AppIcon iconKey="tasks" fallback={ListTodo} className="w-4 h-4 shrink-0" />
                  <span className="text-[10.5px] font-bold leading-none truncate max-w-full">
                    المهام
                  </span>
                  {sidebarTasksBadgeCount > 0 && (
                    <span className="absolute -top-1.5 -end-1 min-w-[17px] h-[17px] px-1 bg-indigo-600 dark:bg-[#8ab4f8] text-white dark:text-[#131314] rounded-full text-[9px] font-black tabular-nums flex items-center justify-center shadow-xs ring-2 ring-white dark:ring-[#1e1f20]">
                      {toLatinDigits(sidebarTasksBadgeCount > 99 ? '99+' : sidebarTasksBadgeCount)}
                    </span>
                  )}
                  {showAutomatedTasksDot && (
                    <span
                      className={`absolute ${
                        sidebarTasksBadgeCount > 0 ? '-bottom-0.5 -end-0.5' : '-top-1 -end-1'
                      } w-2.5 h-2.5 rounded-full bg-slate-400 dark:bg-[#8e918f] ring-2 ring-white dark:ring-[#1e1f20]`}
                    />
                  )}
                </button>
              </Tooltip>
            )}
          </div>
        </div>

        {/* Middle Navigation Items (Contextual Settings Sidebar Swap OR Factory Nav Groups) */}
        {isSettingsSidebarSwap ? (
          <div className="flex-1 overflow-y-auto p-3 space-y-3">
            {/* Prominent Return to Factory Sections Button */}
            <button
              type="button"
              onClick={() => {
                setMobileMenuOpen(false);
                if (onExitSettings) {
                  onExitSettings();
                } else {
                  handleNavClick('dashboard');
                }
              }}
              className="w-full flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-indigo-50 dark:bg-[#28292c] hover:bg-indigo-100 dark:hover:bg-[#323438] text-indigo-700 dark:text-[#8ab4f8] border border-indigo-200/80 dark:border-[#3c4043] text-xs font-black transition cursor-pointer shadow-2xs"
            >
              <span className="flex items-center gap-2 min-w-0">
                <ArrowRight className="w-4 h-4 shrink-0" />
                <span className="truncate">رجوع لأقسام المصنع</span>
              </span>
              <span className="text-[10px] font-bold opacity-80 shrink-0">←</span>
            </button>

            <div className="px-1 pt-0.5 flex items-center gap-2 text-[11px] font-black text-slate-500 dark:text-[#9aa0a6]">
              <Settings className="w-3.5 h-3.5 text-indigo-600 dark:text-[#8ab4f8] shrink-0" />
              <span>أقسام الإعدادات والنظام</span>
            </div>

            {/* 3 Canonical Settings Categories */}
            <div className="space-y-3.5">
              {settingsSidebarGroups.map((group) => (
                <div key={group.id} className="space-y-1">
                  <div className="px-2.5 pb-0.5 text-[10.5px] font-black text-slate-400 dark:text-[#9aa0a6] tracking-wide">
                    {group.title}
                  </div>
                  <div className="space-y-1">
                    {group.items.map((item) => {
                      const Icon = item.icon;
                      const isActive = activeSettingsTab === item.id;
                      const showBadge =
                        typeof item.badgeCount === 'number' &&
                        (item.badgeCount > 0 || item.id === 'accessory_groups');
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => {
                            if (onSelectSettingsTab) {
                              onSelectSettingsTab(item.id);
                            }
                            setMobileMenuOpen(false);
                          }}
                          className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl text-xs font-bold transition cursor-pointer text-start border ${
                            isActive
                              ? 'bg-indigo-600 text-white border-transparent shadow-xs dark:bg-[#8ab4f8]/15 dark:text-[#8ab4f8] dark:border-[#8ab4f8]/30 dark:shadow-none'
                              : 'text-slate-700 dark:text-[#c4c7c5] border-transparent hover:bg-slate-100 dark:hover:bg-[#28292c] hover:text-slate-900 dark:hover:text-[#e3e3e3]'
                          }`}
                        >
                          <span className="flex items-center gap-2.5 min-w-0">
                            <Icon
                              className={`w-4 h-4 shrink-0 ${
                                isActive ? 'text-white dark:text-[#8ab4f8]' : item.iconColor
                              }`}
                            />
                            <span className="truncate">{item.label}</span>
                          </span>
                          {showBadge && (
                            <span
                              className={`px-1.5 py-0.2 rounded-full text-[10px] font-mono tabular-nums font-black shrink-0 ${
                                item.badgeTone === 'danger'
                                  ? 'bg-rose-600 text-white shadow-2xs'
                                  : isActive
                                  ? 'bg-white/20 text-white dark:bg-[#8ab4f8]/25 dark:text-[#8ab4f8]'
                                  : item.badgeTone === 'amber'
                                  ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300'
                                  : 'bg-slate-200 dark:bg-[#323438] text-slate-800 dark:text-[#e3e3e3]'
                              }`}
                            >
                              {toLatinDigits(item.badgeCount!)}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : (
        <div className="flex-1 overflow-y-auto p-3 space-y-2">
          {/* 1. Production Button (Accordion / Dropdown) */}
          <div className="space-y-1">
            <button
              type="button"
              onClick={toggleProductionGroup}
              className={`w-full flex items-center justify-between px-3.5 py-2.5 rounded-xl text-xs font-black transition cursor-pointer border ${
                isAnyProductionActive
                  ? 'bg-indigo-600 text-white border-transparent shadow-xs dark:bg-[#8ab4f8]/15 dark:text-[#8ab4f8] dark:border-[#8ab4f8]/30 dark:shadow-none'
                  : 'bg-slate-100/80 dark:bg-[#28292c] text-slate-800 dark:text-[#e3e3e3] border-transparent hover:bg-slate-200/70 dark:hover:bg-[#323438]/80'
              }`}
            >
              <div className="flex items-center gap-2.5">
                <AppIcon
                  iconKey="production"
                  fallback={Factory}
                  className={`w-4 h-4 ${
                    isAnyProductionActive
                      ? 'text-white dark:text-[#8ab4f8]'
                      : 'text-indigo-600 dark:text-indigo-400'
                  }`}
                />
                <span>التصنيع</span>
              </div>
              <ChevronDown
                className={`w-4 h-4 transition-transform duration-200 ${
                  productionOpen ? 'rotate-180' : ''
                }`}
              />
            </button>

            {productionOpen && (
              <div className="pr-3 pl-1 py-1 space-y-1 border-r-2 border-slate-200 dark:border-[#3c4043] mr-3">
                {productionNavEntries.map((entry) => {
                  if (entry.kind === 'group') {
                    const GroupIcon = entry.icon;
                    const isGroupOpen =
                      entry.id === 'warehouses_group'
                        ? warehousesOpen
                        : entry.id === 'production_control_group'
                        ? productionControlOpen
                        : entry.id === 'finishing_group'
                        ? finishingOpen
                        : readinessOpen;
                    const toggleGroup = () => toggleNestedProductionGroup(entry.id);
                    const isGroupActive = entry.children.some((c) => isTabActive(c.id));
                    const groupAlertCount = entry.alertCount || 0;

                    return (
                      <div key={entry.id} className="space-y-1">
                        <button
                          type="button"
                          onClick={toggleGroup}
                          aria-expanded={isGroupOpen}
                          className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-xs font-extrabold transition cursor-pointer text-start ${
                            isGroupActive
                              ? 'bg-slate-100 dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] ring-1 ring-slate-200 dark:ring-[#3c4043]'
                              : 'text-slate-700 dark:text-[#c4c7c5] hover:bg-slate-100 dark:hover:bg-[#28292c]'
                          }`}
                        >
                          <span className="flex items-center gap-2.5 min-w-0">
                            <AppIcon
                              iconKey={navTabToIconKey(entry.id)}
                              fallback={GroupIcon}
                              className={`w-4 h-4 shrink-0 ${entry.color}`}
                            />
                            <span className="truncate">{entry.label}</span>
                            {groupAlertCount > 0 && (
                              <span
                                className="inline-flex items-center gap-1 shrink-0"
                                title={`يوجد ${groupAlertCount} طلب شراء أو نقص إكسسوارات`}
                              >
                                <span className="relative flex h-2.5 w-2.5">
                                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-amber-400 opacity-75" />
                                  <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-amber-500 ring-2 ring-amber-200 dark:ring-amber-900" />
                                </span>
                                <span className="px-1.5 py-0.2 rounded-full bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-300 border border-amber-300 dark:border-amber-800 text-[10px] font-mono font-black leading-tight">
                                  {groupAlertCount}
                                </span>
                              </span>
                            )}
                          </span>
                          <ChevronDown
                            className={`w-3.5 h-3.5 text-slate-400 shrink-0 transition-transform duration-200 ${
                              isGroupOpen ? 'rotate-180' : ''
                            }`}
                          />
                        </button>

                        {isGroupOpen && (
                          <div className="pr-3 pl-0.5 py-0.5 space-y-0.5 border-r-2 border-slate-200/80 dark:border-[#3c4043] mr-3">
                            {entry.children.map((child) => {
                              const ChildIcon = child.icon;
                              const isChildActive = isTabActive(child.id);
                              const childAlerts = child.alertCount || 0;
                              return (
                                <button
                                  key={child.id}
                                  type="button"
                                  onClick={() => handleNavClick(child.id)}
                                  className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl text-[11.5px] font-bold transition cursor-pointer text-start border ${
                                    isChildActive
                                      ? 'bg-indigo-600 text-white border-transparent shadow-xs dark:bg-[#8ab4f8]/15 dark:text-[#8ab4f8] dark:border-[#8ab4f8]/30 dark:shadow-none'
                                      : 'text-slate-600 dark:text-[#c4c7c5] border-transparent hover:bg-slate-100 dark:hover:bg-[#28292c] hover:text-slate-900 dark:hover:text-[#e3e3e3]'
                                  }`}
                                >
                                  <span className="flex items-center gap-2 min-w-0">
                                    <AppIcon
                                      iconKey={navTabToIconKey(child.id)}
                                      fallback={ChildIcon}
                                      className={`w-3.5 h-3.5 shrink-0 ${
                                        isChildActive
                                          ? 'text-white dark:text-[#8ab4f8]'
                                          : child.color
                                      }`}
                                    />
                                    <span className="truncate">{child.label}</span>
                                  </span>
                                  {childAlerts > 0 && (
                                    <span
                                      className="inline-flex items-center gap-1 shrink-0"
                                      title={`يوجد ${childAlerts} صنف مطلوب للشراء`}
                                    >
                                      <span className="relative flex h-2 w-2">
                                        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-amber-300 opacity-80" />
                                        <span
                                          className={`relative inline-flex rounded-full h-2 w-2 ${
                                            isChildActive ? 'bg-amber-300' : 'bg-amber-500'
                                          }`}
                                        />
                                      </span>
                                      <span
                                        className={`px-1.5 py-0.2 rounded-full text-[10px] font-mono font-black leading-tight ${
                                          isChildActive
                                            ? 'bg-amber-400 text-slate-950'
                                            : 'bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-300 border border-amber-300 dark:border-amber-800'
                                        }`}
                                      >
                                        {childAlerts}
                                      </span>
                                    </span>
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  }

                  const Icon = entry.icon;
                  const isActive = isTabActive(entry.id);
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      onClick={() => handleNavClick(entry.id)}
                      className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-bold transition cursor-pointer text-start border ${
                        isActive
                          ? 'bg-indigo-600 text-white border-transparent shadow-xs dark:bg-[#8ab4f8]/15 dark:text-[#8ab4f8] dark:border-[#8ab4f8]/30 dark:shadow-none'
                          : 'text-slate-700 dark:text-[#c4c7c5] border-transparent hover:bg-slate-100 dark:hover:bg-[#28292c]'
                      }`}
                    >
                      <AppIcon
                        iconKey={navTabToIconKey(entry.id)}
                        fallback={Icon}
                        className={`w-4 h-4 shrink-0 ${
                          isActive ? 'text-white dark:text-[#8ab4f8]' : entry.color
                        }`}
                      />
                      <span className="truncate">{entry.label}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* 3. Accounting Dropdown (الحسابات) - gated by accounting_customers / accounting_invoices */}
          {accountingSubItems.length > 0 && (
          <div className="space-y-1">
            <button
              type="button"
              onClick={toggleAccountingGroup}
              className={`w-full flex items-center justify-between px-3.5 py-2.5 rounded-xl text-xs font-black transition cursor-pointer border ${
                isAnyAccountingActive
                  ? 'bg-emerald-600 text-white border-transparent shadow-xs dark:bg-emerald-400/15 dark:text-emerald-300 dark:border-emerald-400/30 dark:shadow-none'
                  : 'text-slate-700 dark:text-[#e3e3e3] border-transparent hover:bg-slate-100 dark:hover:bg-[#28292c]'
              }`}
            >
              <div className="flex items-center gap-2.5">
                <AppIcon
                  iconKey="accounting"
                  fallback={Calculator}
                  className={`w-4 h-4 ${
                    isAnyAccountingActive
                      ? 'text-white dark:text-emerald-300'
                      : 'text-emerald-600 dark:text-emerald-400'
                  }`}
                />
                <span>الحسابات</span>
                {chequeAlertCount > 0 && !accountingOpen && (
                  <span className="px-1.5 py-0.5 rounded-full bg-rose-600 text-white text-[10px] font-mono font-black leading-none">
                    {toLatinDigits(chequeAlertCount)}
                  </span>
                )}
              </div>
              <ChevronDown
                className={`w-4 h-4 transition-transform duration-200 ${accountingOpen ? 'rotate-180' : ''}`}
              />
            </button>

            {accountingOpen && (
              <div className="pr-3 pl-1 py-1 space-y-1 border-r-2 border-slate-200 dark:border-[#3c4043] mr-3">
                {accountingSubItems.map((item) => {
                  const Icon = item.icon;
                  const isActive = isTabActive(item.id);
                  const badgeCount = Number((item as any).alertCount || 0);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => handleNavClick(item.id)}
                      className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-xs font-bold transition cursor-pointer text-start border ${
                        isActive
                          ? 'bg-emerald-600 text-white border-transparent shadow-xs dark:bg-emerald-400/15 dark:text-emerald-300 dark:border-emerald-400/30 dark:shadow-none'
                          : 'text-slate-700 dark:text-[#c4c7c5] border-transparent hover:bg-slate-100 dark:hover:bg-[#28292c]'
                      }`}
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        <AppIcon
                          iconKey={navTabToIconKey(item.id)}
                          fallback={Icon}
                          className={`w-4 h-4 shrink-0 ${
                            isActive ? 'text-white dark:text-emerald-300' : item.color
                          }`}
                        />
                        <span className="truncate">{item.label}</span>
                      </span>
                      {badgeCount > 0 && (
                        <span
                          className={`px-1.5 py-0.5 rounded-full text-[10px] font-mono font-black leading-none shrink-0 ${
                            isActive
                              ? 'bg-white text-emerald-700 dark:bg-rose-500 dark:text-white'
                              : 'bg-rose-600 text-white'
                          }`}
                        >
                          {toLatinDigits(badgeCount)}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          )}

          {/* 4. HR Dropdown (الموارد البشرية) - gated by can_manage_hr permission */}
          {canManageHR() && (
          <div className="space-y-1">
            <button
              type="button"
              onClick={toggleHrGroup}
              className={`w-full flex items-center justify-between px-3.5 py-2.5 rounded-xl text-xs font-black transition cursor-pointer border ${
                isAnyHrActive
                  ? 'bg-purple-600 text-white border-transparent shadow-xs dark:bg-[#8ab4f8]/15 dark:text-[#8ab4f8] dark:border-[#8ab4f8]/30 dark:shadow-none'
                  : 'text-slate-700 dark:text-[#e3e3e3] border-transparent hover:bg-slate-100 dark:hover:bg-[#28292c]'
              }`}
            >
              <div className="flex items-center gap-2.5">
                <AppIcon
                  iconKey="hr"
                  fallback={Users}
                  className={`w-4 h-4 ${
                    isAnyHrActive
                      ? 'text-white dark:text-[#8ab4f8]'
                      : 'text-purple-600 dark:text-purple-400'
                  }`}
                />
                <span>الموارد البشرية (HR)</span>
              </div>
              <ChevronDown
                className={`w-4 h-4 transition-transform duration-200 ${hrOpen ? 'rotate-180' : ''}`}
              />
            </button>

            {hrOpen && (
              <div className="pr-3 pl-1 py-1 space-y-1 border-r-2 border-slate-200 dark:border-[#3c4043] mr-3">
                {hrSubItems.map((item) => {
                  const Icon = item.icon;
                  const isActive = isTabActive(item.id);
                  return (
                    <button
                      key={item.id}
                      onClick={() => handleNavClick(item.id)}
                      className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-bold transition cursor-pointer text-start border ${
                        isActive
                          ? 'bg-purple-600 text-white border-transparent shadow-xs dark:bg-[#8ab4f8]/15 dark:text-[#8ab4f8] dark:border-[#8ab4f8]/30 dark:shadow-none'
                          : 'text-slate-700 dark:text-[#c4c7c5] border-transparent hover:bg-slate-100 dark:hover:bg-[#28292c]'
                      }`}
                    >
                      <AppIcon
                        iconKey={navTabToIconKey(item.id)}
                        fallback={Icon}
                        className={`w-4 h-4 shrink-0 ${
                          isActive ? 'text-white dark:text-[#8ab4f8]' : item.color
                        }`}
                      />
                      <span className="truncate">{item.label}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          )}
        </div>
        )}

        {/* 5. Sidebar Footer: Compact Utility Dock + User Profile Card & Logout (Slack / Linear Style) */}
        <div className="p-2.5 border-t border-slate-200/80 dark:border-[#3c4043] bg-slate-50/70 dark:bg-[#1e1f20] shrink-0 space-y-2">
          {/* Utility Dock: Settings | Stage History & Rollback | Theme Toggle */}
          <div className="flex items-center justify-around gap-1.5 p-1 rounded-2xl bg-white dark:bg-[#28292c] border border-slate-200/80 dark:border-[#3c4043]">
            {canAccessSettings() && (
              <Tooltip
                label={
                  canViewMaterialAnomalies() && materialAnomalyOpenCount > 0
                    ? `الإعدادات (${toLatinDigits(materialAnomalyOpenCount)} تنبيه رقابة خامات)`
                    : 'الإعدادات'
                }
                placement="top"
                className="flex-1 flex"
              >
                <button
                  type="button"
                  onClick={() => handleNavClick('settings')}
                  aria-label="الإعدادات"
                  className={`relative w-full h-8 rounded-xl flex items-center justify-center transition cursor-pointer border ${
                    isTabActive('settings')
                      ? 'bg-indigo-600 text-white border-transparent shadow-xs dark:bg-[#8ab4f8]/20 dark:text-[#8ab4f8] dark:border-[#8ab4f8]/40 dark:shadow-none'
                      : 'text-slate-600 dark:text-[#e3e3e3] border-transparent hover:bg-slate-100 dark:hover:bg-[#333539]'
                  }`}
                >
                  <AppIcon iconKey="settings" fallback={Settings} className="w-4 h-4" />
                  {canViewMaterialAnomalies() && materialAnomalyOpenCount > 0 && (
                    <span className="absolute -top-1 -end-1 min-w-[16px] h-[16px] px-1 rounded-full bg-rose-600 text-white text-[9px] font-black tabular-nums flex items-center justify-center ring-2 ring-white dark:ring-[#28292c]">
                      {toLatinDigits(materialAnomalyOpenCount > 99 ? '99+' : materialAnomalyOpenCount)}
                    </span>
                  )}
                </button>
              </Tooltip>
            )}

            {canRollbackModelStage() && (
              <Tooltip label="سجل المراحل والتراجع" placement="top" className="flex-1 flex">
                <button
                  type="button"
                  onClick={() => handleNavClick('model_history_undo')}
                  aria-label="سجل المراحل والتراجع"
                  className={`w-full h-8 rounded-xl flex items-center justify-center transition cursor-pointer border ${
                    isTabActive('model_history_undo')
                      ? 'bg-rose-600 text-white border-transparent shadow-xs'
                      : 'text-rose-600 dark:text-rose-400 border-transparent hover:bg-rose-50 dark:hover:bg-rose-950/40'
                  }`}
                >
                  <AppIcon iconKey="rollback" fallback={RotateCcw} className="w-4 h-4" />
                </button>
              </Tooltip>
            )}

            <Tooltip
              label={isDark ? 'Light Mode' : 'Night Mode'}
              placement="top"
              className="flex-1 flex"
            >
              <button
                type="button"
                onClick={toggleTheme}
                aria-label={isDark ? 'Light Mode' : 'Night Mode'}
                className="w-full h-8 rounded-xl flex items-center justify-center text-slate-700 dark:text-amber-300 border border-transparent hover:bg-slate-100 dark:hover:bg-[#333539] transition cursor-pointer"
              >
                {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
              </button>
            </Tooltip>
          </div>

          {/* User Profile Card + Logout */}
          <div className="flex items-center justify-between gap-1.5 p-1.5 rounded-2xl bg-white dark:bg-[#28292c] border border-slate-200/80 dark:border-[#3c4043] shadow-2xs">
            <button
              type="button"
              onClick={() => {
                setProfileModalOpen(true);
                setMobileMenuOpen(false);
              }}
              title="حسابي الشخصي — تعديل الصورة والبيانات وكلمة المرور"
              className="flex items-center gap-2.5 min-w-0 flex-1 py-1 px-1.5 rounded-xl hover:bg-slate-100/80 dark:hover:bg-[#333539] transition cursor-pointer text-start"
            >
              <UserAvatar
                src={currentUser?.avatar}
                name={currentUser?.real_name}
                username={currentUser?.username}
                sizeClass="w-8 h-8 text-xs"
                fallbackClassName="bg-indigo-600 text-white font-black shadow-xs"
                imgClassName="border border-slate-200 dark:border-[#3c4043] shadow-xs bg-white dark:bg-[#1e1f20]"
              />
              <div className="flex flex-col min-w-0 text-start">
                <span className="text-xs font-black text-slate-900 dark:text-[#e3e3e3] truncate leading-tight">
                  {currentUser?.real_name || currentUser?.username}
                </span>
                <span className="text-[10px] font-semibold text-slate-500 dark:text-[#9aa0a6] truncate leading-tight mt-0.5">
                  {isSudo ? 'مدير النظام' : currentUser?.role || 'موظف تشغيل'}
                </span>
              </div>
            </button>
            <Tooltip label="تسجيل الخروج" placement="top">
              <button
                type="button"
                onClick={onLogout}
                aria-label="تسجيل الخروج"
                className="p-2 rounded-xl text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/50 transition cursor-pointer shrink-0"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </Tooltip>
          </div>
        </div>
        </aside>
      )}

      {/* Floating Tooltip for Desktop Slim Rail (never clipped by overflow-y-auto) */}
      {railTooltip && isDesktopSlimRail && (
        <div
          style={{ top: railTooltip.top }}
          className="no-print hidden lg:flex fixed left-[76px] -translate-y-1/2 z-[60] pointer-events-none px-3 py-1.5 rounded-xl bg-slate-900 dark:bg-[#28292c] text-white border border-slate-700/60 text-[11px] font-bold shadow-lg whitespace-nowrap animate-in fade-in duration-100"
        >
          {railTooltip.label}
        </div>
      )}

      {/* Notifications Popover (rendered outside <aside> so it never clips when mobile drawer is closed) */}
      {notificationsOpen && (
        <>
          <div
            onClick={() => setNotificationsOpen(false)}
            className="no-print fixed inset-0 z-40"
          />
          <div
            className={`no-print fixed inset-x-3 sm:inset-x-auto ${
              isDesktopSlimRail ? 'sm:left-20' : 'sm:left-4'
            } top-16 sm:w-96 max-w-[calc(100vw-1.5rem)] max-h-[80vh] flex flex-col bg-white dark:bg-[#1e1f20] rounded-2xl shadow-2xl border border-slate-200 dark:border-[#3c4043] py-3 z-50 animate-in fade-in zoom-in-95 duration-150`}
          >
            <div className="px-4 pb-2 border-b border-slate-100 dark:border-[#3c4043] flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2 min-w-0">
                <Bell className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
                <h4 className="font-black text-xs text-slate-900 dark:text-[#e3e3e3] truncate">
                  إشعارات المواعيد وخامات التشغيل
                </h4>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <span className="text-[10px] font-bold font-mono px-2 py-0.5 rounded-full bg-slate-100 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5]">
                  {toLatinDigits(appNotifications.length)} إشعار
                </span>
                {snoozedNotificationsCount > 0 && (
                  <button
                    type="button"
                    onClick={clearSnoozedNotifications}
                    title="استعادة كل التنبيهات المؤجلة"
                    className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 transition cursor-pointer"
                  >
                    ↺ استعادة ({toLatinDigits(snoozedNotificationsCount)})
                  </button>
                )}
                {appNotifications.length > 0 && (
                  <button
                    type="button"
                    onClick={dismissAllNotifications}
                    title="مسح وتحديد جميع الإشعارات كمقروءة"
                    className="text-[10px] font-black px-2 py-0.5 rounded-full bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800 hover:bg-rose-100 dark:hover:bg-rose-900/60 transition cursor-pointer"
                  >
                    مسح الكل
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setNotificationsOpen(false);
                    openNotificationSettings();
                  }}
                  title="إعدادات الإشعارات والأصوات"
                  aria-label="إعدادات الإشعارات والأصوات"
                  className="p-1.5 rounded-lg bg-slate-100 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] hover:text-indigo-600 dark:hover:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/50 border border-slate-200 dark:border-[#3c4043] transition cursor-pointer"
                >
                  <Settings className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <div className="overflow-y-auto divide-y divide-slate-100 dark:divide-[#3c4043]/70 p-2 space-y-1 flex-1">
              {appNotifications.length > 0 ? (
                appNotifications.map((notif) => {
                  const isCritical = notif.urgency === 'critical';
                  const isOverdue = notif.urgency === 'overdue';
                  const isToday = notif.urgency === 'today';

                  return (
                    <div
                      key={notif.id}
                      onClick={() => {
                        dismissNotification(notif.id);
                        if (notif.kind === 'cheque_due' || notif.stage === 'accounting_cheques') {
                          setCurrentTab('accounting_cheques');
                        } else if (notif.kind === 'material_anomaly' || notif.stage === 'material_anomaly') {
                          if (onSelectSettingsTab) {
                            onSelectSettingsTab('material_anomalies');
                          } else {
                            setCurrentTab('settings');
                            window.setTimeout(() => {
                              window.dispatchEvent(
                                new CustomEvent('joneer:open-settings-tab', {
                                  detail: { tab: 'material_anomalies' }
                                })
                              );
                            }, 50);
                          }
                        } else if (notif.kind === 'task' || notif.stage === 'tasks') {
                          setCurrentTab('tasks');
                        } else if (notif.kind === 'material' || notif.stage === 'materials') {
                          setCurrentTab('packaging_materials');
                        } else if (notif.stage === 'finishing') {
                          setCurrentTab('finishing');
                        } else if (notif.stage === 'ironing') {
                          setCurrentTab('ironing');
                        } else if (notif.stage === 'packaging') {
                          setCurrentTab('packing');
                        } else if (notif.stage === 'dest') {
                          setCurrentTab('dozens');
                        } else if (notif.stage === 'sewing') {
                          setCurrentTab('sewing');
                        } else if (notif.stage === 'printing') {
                          setCurrentTab('printing');
                        } else {
                          setCurrentTab('qc');
                        }
                        setNotificationsOpen(false);
                        setMobileMenuOpen(false);
                      }}
                      className={`p-3 rounded-xl transition cursor-pointer text-xs flex flex-col gap-1 border ${
                        isCritical
                          ? 'bg-purple-50/80 dark:bg-purple-950/40 border-purple-300 dark:border-purple-800 text-purple-950 dark:text-purple-100 hover:bg-purple-100 dark:hover:bg-purple-900/50'
                          : isOverdue
                          ? 'bg-rose-50/80 dark:bg-rose-950/40 border-rose-300 dark:border-rose-800 text-rose-950 dark:text-rose-100 hover:bg-rose-100 dark:hover:bg-rose-900/50'
                          : isToday
                          ? 'bg-amber-50/80 dark:bg-amber-950/40 border-amber-300 dark:border-amber-800 text-amber-950 dark:text-amber-100 hover:bg-amber-100 dark:hover:bg-amber-900/50'
                          : 'bg-blue-50/60 dark:bg-blue-950/40 border-blue-200 dark:border-blue-800 text-blue-950 dark:text-blue-100 hover:bg-blue-100 dark:hover:bg-blue-900/50'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-1.5">
                        <div className="flex items-center gap-1 flex-wrap min-w-0 flex-1">
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-black text-[10px] ${
                              isCritical
                                ? 'bg-purple-700 text-white animate-pulse'
                                : isOverdue
                                ? 'bg-rose-600 text-white animate-pulse'
                                : isToday
                                ? 'bg-amber-500 text-white'
                                : 'bg-indigo-600 text-white'
                            }`}
                          >
                            {isCritical && <AlertCircle className="w-3 h-3" />}
                            {isOverdue && <AlertCircle className="w-3 h-3" />}
                            {isToday && <Clock className="w-3 h-3" />}
                            {!isCritical && !isOverdue && !isToday && (
                              <Calendar className="w-3 h-3" />
                            )}
                            <span>{notif.title}</span>
                          </span>
                          <span className="text-[10px] text-slate-500 dark:text-[#9aa0a6] font-mono">
                            {notif.kind === 'task'
                              ? notif.model_code
                                ? `مهمة • ${toLatinDigits(notif.model_code)}`
                                : 'مهمة'
                              : notif.kind === 'material'
                              ? `خامة: ${notif.model_code}`
                              : `موديل ${toLatinDigits(notif.model_code)}`}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            dismissNotification(notif.id);
                          }}
                          title="إخفاء / مسح الإشعار"
                          aria-label="إخفاء الإشعار"
                          className="p-1 rounded-lg bg-white/80 dark:bg-[#28292c] border border-slate-200/80 dark:border-[#3c4043] text-slate-500 dark:text-[#c4c7c5] hover:text-rose-600 dark:hover:text-rose-400 hover:border-rose-300 dark:hover:border-rose-700 transition cursor-pointer shrink-0"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <p className="font-bold text-slate-800 dark:text-[#e3e3e3] text-[11px] leading-relaxed">
                        {notif.message}
                      </p>
                      <div className="flex items-center justify-between gap-1 flex-wrap text-[10px] text-slate-500 dark:text-[#9aa0a6] pt-1">
                        <span>
                          {notif.kind === 'task'
                            ? notif.source_name || 'قائمة المهام'
                            : notif.kind === 'material'
                            ? `المورد: ${notif.source_name}`
                            : `الموقع: ${notif.source_name}`}
                        </span>
                        <span className="font-mono font-bold">
                          {notif.kind === 'task'
                            ? toLatinDigits(notif.expected_date || '')
                            : notif.kind === 'material'
                            ? `آخر تحديث: ${toLatinDigits(notif.expected_date || '')}`
                            : `تاريخ الاستلام: ${toLatinDigits(notif.expected_date || '')}`}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1 pt-1.5 mt-1 border-t border-white/70 dark:border-[#3c4043]/70">
                        <span className="text-[9px] font-black text-slate-500 dark:text-[#9aa0a6]">تأجيل مؤقت:</span>
                        {SNOOZE_OPTIONS.map((opt) => (
                          <button
                            key={opt.hours}
                            type="button"
                            title={`إخفاء التنبيه لمدة ${opt.label}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              snoozeNotification(notif.id, opt.hours);
                            }}
                            className="px-1.5 py-0.5 rounded-md bg-white/90 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] text-[9px] font-bold text-slate-700 dark:text-[#e3e3e3] hover:bg-indigo-600 hover:text-white hover:border-indigo-600 transition cursor-pointer"
                          >
                            ⏰ {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  );
                })
              ) : (
                <div className="py-8 text-center text-slate-400">
                  <CheckCircle2 className="w-8 h-8 mx-auto mb-1 text-emerald-500" />
                  <p className="font-bold text-xs text-slate-700 dark:text-[#e3e3e3]">لا توجد تنبيهات متأخرة أو عاجلة حالياً</p>
                  {snoozedNotificationsCount > 0 && (
                    <p className="mt-1 text-[10px] font-bold text-amber-600 dark:text-amber-400">
                      {snoozedNotificationsCount} تنبيه مؤجل — اضغط «↺ استعادة» لإظهاره.
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>
        </>
      )}

      {/* Coming Soon Modal for Accounting & HR */}
      {comingSoonModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 dark:bg-black/75 backdrop-blur-xs p-3 sm:p-4"
          onClick={() => setComingSoonModal(null)}
        >
          <div
            className="bg-white dark:bg-[#1e1f20] rounded-2xl shadow-2xl border border-slate-200 dark:border-[#3c4043] w-[95vw] sm:w-full max-w-sm max-h-[90vh] overflow-y-auto p-5 sm:p-6 text-center space-y-4 animate-in fade-in zoom-in-95 duration-150"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-12 h-12 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-600 dark:text-amber-400 flex items-center justify-center mx-auto text-2xl">
              ⏳
            </div>
            <h3 className="font-black text-base text-slate-900 dark:text-[#e3e3e3]">قسم {comingSoonModal}</h3>
            <p className="text-sm font-bold text-slate-700 dark:text-[#c4c7c5] leading-relaxed">
              قريباً - فضوا يوسف شوية وهو هيظبطه
            </p>
            <button
              type="button"
              onClick={() => setComingSoonModal(null)}
              className="w-full py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black transition cursor-pointer"
            >
              حسناً
            </button>
          </div>
        </div>
      )}

      <InternalMessagingModal
        isOpen={messagesModalOpen}
        onClose={() => setMessagesModalOpen(false)}
        onOpenModel={onOpenModel}
      />

      <MyProfileModal
        isOpen={profileModalOpen}
        onClose={() => setProfileModalOpen(false)}
      />
    </>
  );
};