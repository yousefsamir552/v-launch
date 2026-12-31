import React, { useState, useEffect, useRef } from 'react';
import { useApp } from './context/AppContext';
import { useBranding } from './context/BrandingContext';
import { useTheme } from './context/ThemeContext';
import { useChat } from './context/ChatContext';
import { getThemeLogoUrl } from './utils/brandingCache';
import { HRSectionKey, ReadinessStageKey } from './types';
import {
  initRootNavHistory,
  pushNavHistory,
  replaceNavHistory,
  stepBackOrNavigate,
  subscribeNavPop
} from './utils/mobileBackNav';
import { Navbar } from './components/Navbar';
import { FlashAlerts } from './components/FlashAlerts';
import { DashboardView } from './components/DashboardView';
import { WarehouseView } from './components/WarehouseView';
import { AccessoriesWarehouseView } from './components/AccessoriesWarehouseView';
import { PackagingMaterialsView } from './components/PackagingMaterialsView';
import { ProductionWarehouseView } from './components/ProductionWarehouseView';
import { PurchaseRequestsView } from './components/PurchaseRequestsView';
import { ModelReadinessView } from './components/ModelReadinessView';
import { DesignView } from './components/DesignView';
import { ModelDetailsView } from './components/ModelDetailsView';
import { CuttingView } from './components/CuttingView';
import { CuttingDetailsView } from './components/CuttingDetailsView';
import { QCDetailsView } from './components/QCDetailsView';
import { ProductionControlView } from './components/ProductionControlView';
import { UnifiedModelCardsView } from './components/UnifiedModelCardsView';
import { FinishingView } from './components/FinishingView';
import { IroningView } from './components/IroningView';
import { PackagingView } from './components/PackagingView';
import { DozensView } from './components/DozensView';
import { FinishedGoodsWarehouseView } from './components/FinishedGoodsWarehouseView';
import { SettingsView } from './components/SettingsView';
import { AuditLogsView } from './components/AuditLogsView';
import { ReportsView } from './components/ReportsView';
import { HRView } from './components/HRView';
import { LoginModal } from './components/LoginModal';
import { NavigationCardsView } from './components/NavigationCardsView';
import { ModelHistoryUndoView } from './components/ModelHistoryUndoView';
import { ModelSecondaryRequirementsView } from './components/ModelSecondaryRequirementsView';
import { CustomersView } from './components/accounting/CustomersView';
import { InvoicesView } from './components/accounting/InvoicesView';
import { PaymentsView } from './components/accounting/PaymentsView';
import { ChequesView } from './components/accounting/ChequesView';
import { DiscountsAdjustmentsView } from './components/accounting/DiscountsAdjustmentsView';
import { AccountingSeasonsView } from './components/AccountingSeasonsView';
import { TasksHubView } from './components/TasksHubView';
import { ModelCostingProfitabilityView } from './components/ModelCostingProfitabilityView';
import { IncomingRingOverlay } from './components/IncomingRingOverlay';
import { GlobalSearchModal } from './components/GlobalSearchModal';
import { NotificationToastStack } from './components/NotificationToastStack';
import { NotificationSoundSettingsModal } from './components/NotificationSoundSettingsModal';
import { ScrollToTopButton } from './components/ScrollToTopButton';
import { AppUpdateBanner } from './components/AppUpdateBanner';
import { Factory, Loader2 } from 'lucide-react';
import {
  isValidSettingsTabId,
  resolveEffectiveSettingsMode,
  SettingsTabId
} from './utils/settingsCatalog';
import { matchQuickSearchShortcut } from './utils/keyboardShortcuts';

const PENDING_DEEP_LINK_KEY = 'joneer_pending_deep_link';

interface PendingDeepLink {
  tab: string;
  modelId: string;
}

const QR_DEEP_LINK_TAB_MAP: Record<string, string> = {
  unified_cards: 'unified_model_cards',
  unified_model_cards: 'unified_model_cards',
  cutting: 'cutting',
  cutting_details: 'cutting',
  qc: 'qc',
  qc_details: 'qc',
  printing: 'printing',
  sewing: 'sewing',
  dozens: 'dozens',
  finishing: 'finishing',
  ironing: 'ironing',
  packing: 'packing',
  assembly_packaging: 'finishing',
  design: 'design',
  model_details: 'design'
};

const parseModelQrDeepLink = (rawUrl: string): PendingDeepLink | null => {
  try {
    const parsed = new URL(rawUrl, window.location.origin);
    const rawTab = (parsed.searchParams.get('tab') || '').trim().toLowerCase();
    const rawModelId = (parsed.searchParams.get('model_id') || '').trim();
    const mappedTab = QR_DEEP_LINK_TAB_MAP[rawTab];
    if (mappedTab && (rawModelId || mappedTab === 'unified_model_cards')) {
      return { tab: mappedTab, modelId: rawModelId };
    }
  } catch {
    // ignore malformed URLs
  }
  return null;
};

const readStoredPendingDeepLink = (): PendingDeepLink | null => {
  try {
    const raw = sessionStorage.getItem(PENDING_DEEP_LINK_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.tab === 'string') {
      return {
        tab: parsed.tab,
        modelId: String(parsed.modelId || '').trim()
      };
    }
  } catch {
    // ignore storage errors
  }
  return null;
};

const savePendingDeepLink = (target: PendingDeepLink): void => {
  try {
    sessionStorage.setItem(PENDING_DEEP_LINK_KEY, JSON.stringify(target));
  } catch {
    // ignore storage errors
  }
};

const clearPendingDeepLink = (): void => {
  try {
    sessionStorage.removeItem(PENDING_DEEP_LINK_KEY);
  } catch {
    // ignore storage errors
  }
};

export const App: React.FC = () => {
  const {
    currentUser,
    isStateLoaded,
    isAwaitingInitialPermissions,
    models,
    logout,
    addFlashMessage,
    hasPermission,
    hasAssemblyPackagingAccess,
    canAccessSettings,
    canViewAuditLogs,
    canRollbackModelStage,
    canAccessModelSecondaryRequirements,
    canAccessDozensPacking,
    canAccessFinishedGoodsWarehouse,
    canAccessAccountingCustomers,
    canAccessAccountingInvoices,
    canAccessAccounting,
    canAccessTasksHub,
    canViewModelCostingProfitability,
    canAccessHRSection,
    canAccessReadinessStage,
    globalSettings,
    uiPreferences
  } = useApp();
  const { branding } = useBranding();
  const { isDark } = useTheme();
  const { openChatModal } = useChat();

  const [currentTab, setCurrentTab] = useState<string>(() =>
    uiPreferences.nav_mode === 'cards' ? 'nav_cards' : 'dashboard'
  );
  const [accountingSeasonId, setAccountingSeasonId] = useState<string>('');
  const [previousFactoryView, setPreviousFactoryView] = useState<string>(() =>
    uiPreferences.nav_mode === 'cards' ? 'nav_cards' : 'dashboard'
  );
  const [activeSettingsTab, setActiveSettingsTab] = useState<SettingsTabId>(() => {
    try {
      const qs = new URLSearchParams(window.location.search);
      const requestedTab = qs.get('settings_tab');
      if (isValidSettingsTabId(requestedTab)) {
        return requestedTab;
      }
    } catch {
      // ignore
    }
    return 'users';
  });
  const [settingsHubView, setSettingsHubView] = useState<'hub' | 'section'>(() => {
    try {
      const qs = new URLSearchParams(window.location.search);
      const requestedTab = qs.get('settings_tab');
      if (isValidSettingsTabId(requestedTab)) {
        return 'section';
      }
    } catch {
      // ignore
    }
    return 'hub';
  });
  const [selectedModelId, setSelectedModelId] = useState<string>('');
  const [modelOpenNonce, setModelOpenNonce] = useState<number>(0);
  const [tasksSubTab, setTasksSubTab] = useState<'delegated' | 'automated' | 'personal' | undefined>(
    undefined
  );
  const [tasksSubTabNonce, setTasksSubTabNonce] = useState<number>(0);
  const [globalSearchOpen, setGlobalSearchOpen] = useState<boolean>(false);

  const effectiveSettingsMode = resolveEffectiveSettingsMode(
    uiPreferences.nav_mode,
    uiPreferences.settings_layout_mode
  );

  // Track last non-settings factory view so "← رجوع لأقسام المصنع" returns immediately to it
  useEffect(() => {
    if (currentTab !== 'settings' && currentTab !== 'logs') {
      setPreviousFactoryView(currentTab);
    }
  }, [currentTab]);

  // Listen globally for deep-link custom events into any specific Settings sub-tab
  useEffect(() => {
    if (!currentUser) return;
    const handler = (event: Event) => {
      const detail = (event as CustomEvent)?.detail;
      if (isValidSettingsTabId(detail?.tab)) {
        setActiveSettingsTab(detail.tab);
        setSettingsHubView('section');
        if (currentTabRef.current !== 'settings' && canAccessTabRef.current('settings')) {
          setCurrentTab('settings');
          pushNavHistory('settings', '');
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }
      }
    };
    window.addEventListener('joneer:open-settings-tab', handler as EventListener);
    return () => {
      window.removeEventListener('joneer:open-settings-tab', handler as EventListener);
    };
  }, [currentUser]);

  // اختصار لوحة المفاتيح الشامل (capture phase) لدعم Windows/Arabic (KeyK / 'ن') و Ctrl+/ و /
  useEffect(() => {
    if (!currentUser) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const trigger = matchQuickSearchShortcut(e);
      if (!trigger) return;
      e.preventDefault();
      e.stopPropagation();
      if (trigger === 'toggle') {
        setGlobalSearchOpen((prev) => !prev);
      } else {
        setGlobalSearchOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true });
  }, [currentUser]);

  const isSudo =
    currentUser?.username?.toLowerCase() === 'sudo' || Boolean(currentUser?.is_sudo);

  // Preserve QR deep-link target (?tab=unified_cards&model_id=<id>) when unauthenticated
  // so login never bypasses authentication and redirects seamlessly after sign-in.
  const [hasPendingModelDeepLink, setHasPendingModelDeepLink] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    const fromUrl = parseModelQrDeepLink(window.location.href);
    if (fromUrl) {
      savePendingDeepLink(fromUrl);
      return true;
    }
    return Boolean(readStoredPendingDeepLink());
  });

  useEffect(() => {
    if (currentUser) return;
    if (typeof window === 'undefined') return;
    const fromUrl = parseModelQrDeepLink(window.location.href);
    if (fromUrl) {
      savePendingDeepLink(fromUrl);
      setHasPendingModelDeepLink(true);
    }
  }, [currentUser]);

  const HR_TAB_SECTIONS: Record<string, HRSectionKey> = {
    hr_jobs: 'jobs',
    hr_employees: 'employees',
    hr_attendance: 'attendance',
    hr_rules: 'rules',
    hr_loans: 'loans',
    hr_penalties: 'penalties',
    hr_payroll: 'payroll',
    hr_reports: 'reports'
  };

  const isHrTab = (tab: string): boolean => tab in HR_TAB_SECTIONS;

  // الشاشات المدمجة في القائمة الجانبية: عنصر واحد يغطي أكثر من صلاحية HR دقيقة
  // (الموظفين + الوظائف، الحضور + القواعد، السُلف + الجزاءات).
  const HR_TAB_SECTIONS_GROUPED: Record<string, HRSectionKey[]> = {
    hr_employees: ['employees', 'jobs'],
    hr_attendance: ['attendance', 'rules'],
    hr_loans: ['loans', 'penalties'],
    hr_payroll: ['payroll'],
    hr_reports: ['reports', 'payroll']
  };

  const canAccessHrTab = (tab: string): boolean => {
    const grouped = HR_TAB_SECTIONS_GROUPED[tab];
    if (grouped) return grouped.some((sectionKey) => canAccessHRSection(sectionKey));
    return canAccessHRSection(HR_TAB_SECTIONS[tab]);
  };

  const READINESS_TAB_STAGE: Record<string, ReadinessStageKey> = {
    readiness_print: 'print',
    readiness_sewing: 'sewing',
    readiness_finishing: 'finishing',
    readiness_ironing: 'ironing',
    readiness_packaging: 'packaging',
    readiness_dest: 'dest'
  };

  const canAccessTab = (tab: string): boolean => {
    if (tab === 'models_tracking') return false;
    if (tab === 'nav_cards') return true;
    if (isSudo) return true;
    if (tab === 'dashboard') return true;
    if (tab in READINESS_TAB_STAGE) {
      return canAccessReadinessStage(READINESS_TAB_STAGE[tab]);
    }
    if (tab === 'warehouse') return hasPermission('fabric_warehouse');
    if (tab === 'accessories_warehouse') return hasPermission('accessories_warehouse');
    if (tab === 'packaging_materials') return hasAssemblyPackagingAccess();
    if (tab === 'finished_goods') return canAccessFinishedGoodsWarehouse();
    if (tab === 'production_warehouse') return hasPermission('production_warehouse');
    if (tab === 'purchase_requests') return hasPermission('purchase_requests');
    if (tab === 'design' || tab === 'model_details') return hasPermission('design');
    if (tab === 'cutting' || tab === 'cutting_details') return hasPermission('cutting');
    if (tab === 'qc' || tab === 'qc_details') return hasPermission('qc');
    if (tab === 'printing') return hasPermission('printing') || hasPermission('reports');
    if (tab === 'sewing') return hasPermission('sewing');
    if (tab === 'production_control') {
      return (
        hasPermission('qc') ||
        hasPermission('printing') ||
        hasPermission('sewing') ||
        hasPermission('reports')
      );
    }
    if (tab === 'unified_model_cards' || tab === 'unified_cards') {
      return hasPermission('models_tracking') || hasPermission('reports');
    }
    if (
      tab === 'assembly_packaging' ||
      tab === 'finishing' ||
      tab === 'ironing' ||
      tab === 'packing'
    ) {
      return hasAssemblyPackagingAccess();
    }
    if (tab === 'dozens') return canAccessDozensPacking();
    if (tab === 'accounting_customers') return canAccessAccountingCustomers();
    if (tab === 'accounting_invoices') return canAccessAccountingInvoices();
    if (tab === 'accounting_payments') return canAccessAccountingCustomers();
    if (tab === 'accounting_cheques') return canAccessAccountingCustomers();
    if (tab === 'accounting_discounts') return canAccessAccountingCustomers();
    if (tab === 'accounting_seasons') return canAccessAccountingCustomers();
    if (tab === 'tasks' || tab === 'executive_dashboard') return canAccessTasksHub();
    if (tab === 'model_costing') return canViewModelCostingProfitability();
    if (tab === 'model_secondary_requirements') return canAccessModelSecondaryRequirements();
    if (tab === 'reports') return hasPermission('reports');
    if (tab === 'settings') return canAccessSettings();
    if (tab === 'logs') return canViewAuditLogs();
    if (tab === 'model_history_undo') return canRollbackModelStage();
    if (isHrTab(tab)) {
      return canAccessHrTab(tab);
    }
    return false;
  };

  // Initialize browser history root state once logged in & listen to hardware/browser Back button
  const currentTabRef = useRef(currentTab);
  currentTabRef.current = currentTab;
  const canAccessTabRef = useRef(canAccessTab);
  canAccessTabRef.current = canAccessTab;

  useEffect(() => {
    if (!currentUser) return;
    initRootNavHistory(currentTabRef.current, selectedModelId);
    const unsubscribe = subscribeNavPop((state) => {
      if (state && state.tab) {
        const nextTab = canAccessTabRef.current(state.tab) ? state.tab : 'dashboard';
        setSelectedModelId(state.modelId || '');
        setCurrentTab(nextTab);
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }
      // If browser popped to an unknown state while not on dashboard, step back to dashboard without reloading
      if (currentTabRef.current !== 'dashboard') {
        setSelectedModelId('');
        setCurrentTab('dashboard');
        replaceNavHistory('dashboard', '');
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    });
    return unsubscribe;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Boolean(currentUser)]);

  const modelsRef = useRef(models);
  modelsRef.current = models;

  // If user role changes and they lose permission for the current tab, send them to dashboard.
  // Never run before state & permissions finish hydrating!
  // HR tabs are excluded so the dedicated "no permission" guard can render instead.
  useEffect(() => {
    if (!currentUser || !isStateLoaded) return;
    if (isHrTab(currentTab)) return;
    if (!canAccessTab(currentTab)) {
      setCurrentTab('dashboard');
      replaceNavHistory('dashboard', '');
    }
  }, [currentTab, currentUser, isStateLoaded]);

  // If user switches back from cards mode to sidebar mode while on nav_cards, return to dashboard
  useEffect(() => {
    if (currentTab === 'nav_cards' && uiPreferences.nav_mode !== 'cards') {
      setCurrentTab('dashboard');
      replaceNavHistory('dashboard', '');
    }
  }, [currentTab, uiPreferences.nav_mode]);

  // Deep-link routing for Department-Aware Permission-Gated Model QR Codes (/?tab=<dept>&model_id=<id>)
  // AND Web Push notification clicks (?tab=tasks, ?chat=<id>).
  // CRITICAL: Holds any pending QR deep-link until `currentUser && isStateLoaded` (roles + permissions + models
  // fully hydrated) so authorized users (including admins & Sudo) NEVER get a false "no permission" error.
  useEffect(() => {
    if (!currentUser || !isStateLoaded) return;

    const cleanUrlQueryParams = () => {
      try {
        if (window.location.search) {
          window.history.replaceState(window.history.state, '', window.location.pathname);
        }
      } catch {
        // ignore
      }
    };

    const resolveModelId = (rawKey: string): string => {
      const clean = String(rawKey || '').trim();
      if (!clean) return '';
      const matched = (modelsRef.current || []).find(
        (m) =>
          !m.is_deleted &&
          (String(m.id) === clean || String(m.model_code || '').trim() === clean)
      );
      return matched ? matched.id : clean;
    };

    const handleModelQrDeepLink = (target: PendingDeepLink): boolean => {
      clearPendingDeepLink();
      setHasPendingModelDeepLink(false);
      cleanUrlQueryParams();

      const canonicalTab = QR_DEEP_LINK_TAB_MAP[target.tab] || 'unified_model_cards';

      // Strict fail-closed RBAC check AFTER full auth + state hydration.
      if (!canAccessTabRef.current(canonicalTab)) {
        if (currentTabRef.current === canonicalTab) {
          setCurrentTab('dashboard');
          replaceNavHistory('dashboard', '');
        }
        addFlashMessage('عفواً، ليس لديك صلاحية عرض هذا الموديل في هذا القسم', 'danger');
        return true;
      }

      const resolvedModelId = resolveModelId(target.modelId);
      const destinationTab =
        canonicalTab === 'cutting' && resolvedModelId
          ? 'cutting_details'
          : canonicalTab === 'design' && resolvedModelId
            ? 'model_details'
            : canonicalTab;

      setSelectedModelId(resolvedModelId);
      setModelOpenNonce((n) => n + 1);
      setCurrentTab(destinationTab);
      pushNavHistory(destinationTab, resolvedModelId);
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return true;
    };

    const routeFromNotificationUrl = (rawUrl: string) => {
      try {
        const qrLink = parseModelQrDeepLink(rawUrl);
        if (qrLink) {
          return handleModelQrDeepLink(qrLink);
        }
        const parsed = new URL(rawUrl, window.location.origin);
        const chatParam = parsed.searchParams.get('chat');
        const tabParam = parsed.searchParams.get('tab');
        const subParam = parsed.searchParams.get('sub');
        const settingsTabParam = parsed.searchParams.get('settings_tab');
        if (chatParam) {
          const convId = Number(chatParam);
          openChatModal(Number.isFinite(convId) && convId > 0 ? convId : undefined);
          return true;
        }
        if (tabParam && canAccessTabRef.current(tabParam)) {
          if (
            tabParam === 'tasks' &&
            (subParam === 'personal' || subParam === 'automated' || subParam === 'delegated')
          ) {
            setTasksSubTab(subParam);
            setTasksSubTabNonce((n) => n + 1);
          }
          if (tabParam === 'settings') {
            if (isValidSettingsTabId(settingsTabParam)) {
              setActiveSettingsTab(settingsTabParam);
              setSettingsHubView('section');
            } else {
              setSettingsHubView('hub');
            }
          }
          setCurrentTab(tabParam);
          pushNavHistory(tabParam, '');
          window.scrollTo({ top: 0, behavior: 'smooth' });
          return true;
        }
      } catch {
        // ignore malformed notification URLs
      }
      return false;
    };

    // 1) Check initial URL query params or preserved post-login QR deep-link
    const pendingFromUrl = window.location.search ? parseModelQrDeepLink(window.location.href) : null;
    const pendingFromStorage = readStoredPendingDeepLink();
    if (pendingFromUrl) {
      handleModelQrDeepLink(pendingFromUrl);
    } else if (pendingFromStorage) {
      handleModelQrDeepLink(pendingFromStorage);
    } else if (window.location.search && routeFromNotificationUrl(window.location.href)) {
      cleanUrlQueryParams();
    }

    // 2) Listen for Service Worker notificationclick postMessage when an existing tab is focused
    const sw = typeof navigator !== 'undefined' ? navigator.serviceWorker : undefined;
    if (!sw) return;
    const onSwMessage = (event: MessageEvent) => {
      const msg = event.data;
      if (msg && msg.type === 'JONEER_NOTIFICATION_CLICK' && typeof msg.url === 'string') {
        routeFromNotificationUrl(msg.url);
      }
    };
    sw.addEventListener('message', onSwMessage);
    return () => {
      sw.removeEventListener('message', onSwMessage);
    };
  }, [Boolean(currentUser), isStateLoaded, openChatModal, addFlashMessage]);

  if (!currentUser) {
    return (
      <>
        <AppUpdateBanner />
        <LoginModal
          hasPendingModelDeepLink={hasPendingModelDeepLink}
          onSuccess={() => {
            const hasPending =
              Boolean(parseModelQrDeepLink(window.location.href)) ||
              Boolean(readStoredPendingDeepLink());
            let initialTab = 'dashboard';
            try {
              const raw = localStorage.getItem('factory_erp_current_user');
              if (raw && JSON.parse(raw)?.ui_preferences?.nav_mode === 'cards') {
                initialTab = 'nav_cards';
              }
            } catch {
              // ignore
            }
            if (!hasPending && currentTabRef.current !== 'unified_model_cards') {
              setCurrentTab(initialTab);
              initRootNavHistory(initialTab, '');
            }
            addFlashMessage('تم تسجيل الدخول بنجاح');
          }}
        />
      </>
    );
  }

  // Brand-new browser/device before first permission sync: show a clean centered loading
  // skeleton with the factory's cached branding logo instead of a broken half-empty sidebar.
  if (isAwaitingInitialPermissions) {
    const bootLogoUrl = getThemeLogoUrl(branding, isDark);
    const bootCompanyName =
      branding.company_name || globalSettings?.company_name || globalSettings?.site_name || 'Joneer';
    return (
      <div
        className="min-h-screen w-full overflow-x-hidden bg-slate-50 dark:bg-[#131314] text-slate-900 dark:text-[#e3e3e3] flex items-center justify-center p-4"
        dir="rtl"
      >
        <AppUpdateBanner />
        <FlashAlerts />
        <div className="w-full max-w-sm bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] rounded-2xl shadow-sm p-6 sm:p-8 text-center space-y-5 animate-in fade-in duration-200">
          <div
            className={`w-20 h-20 rounded-2xl mx-auto flex items-center justify-center shadow-xs overflow-hidden border ${
              bootLogoUrl
                ? 'bg-white dark:bg-[#28292c] border-slate-200 dark:border-[#3c4043] p-2'
                : 'bg-indigo-600 dark:bg-[#28292c] border-indigo-600 dark:border-[#3c4043] text-white dark:text-[#8ab4f8]'
            }`}
          >
            {bootLogoUrl ? (
              <img
                src={bootLogoUrl}
                alt={bootCompanyName}
                className="w-full h-full object-contain"
              />
            ) : (
              <Factory className="w-9 h-9" />
            )}
          </div>

          <div className="space-y-1.5">
            <h1 className="text-lg font-black text-slate-900 dark:text-[#e3e3e3] truncate">
              {bootCompanyName}
            </h1>
            <div className="inline-flex items-center justify-center gap-2 text-xs font-bold text-slate-500 dark:text-[#c4c7c5]">
              <Loader2 className="w-4 h-4 animate-spin text-indigo-600 dark:text-[#8ab4f8]" />
              <span>جاري تهيئة صلاحيات الحساب والقائمة...</span>
            </div>
          </div>

          <div className="space-y-2 pt-1" aria-hidden="true">
            <div className="h-2.5 w-3/4 mx-auto rounded-full bg-slate-200/80 dark:bg-[#28292c] animate-pulse" />
            <div className="h-2.5 w-1/2 mx-auto rounded-full bg-slate-200/60 dark:bg-[#28292c]/80 animate-pulse" />
          </div>
        </div>
      </div>
    );
  }

  const handleNavigate = (tab: string, modelId?: string) => {
    if (!canAccessTab(tab)) {
      addFlashMessage(
        isHrTab(tab)
          ? 'عفواً، لا تمتلك الصلاحية للوصول لقسم الموارد البشرية'
          : 'عفواً، ليس لديك صلاحية للوصول لهذا القسم',
        'warning'
      );
      return;
    }
    if (tab === 'settings') {
      if (effectiveSettingsMode === 'card_hub') {
        setSettingsHubView('hub');
      } else {
        setSettingsHubView('section');
      }
    }
    const nextModelId = modelId !== undefined ? modelId : '';
    pushNavHistory(tab, nextModelId);
    if (modelId !== undefined) {
      setSelectedModelId(modelId);
      setModelOpenNonce((n) => n + 1);
    } else {
      setSelectedModelId('');
    }
    setCurrentTab(tab);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleOpenSettingsRoot = () => {
    if (!canAccessTab('settings')) {
      addFlashMessage('عفواً، ليس لديك صلاحية للوصول لهذا القسم', 'warning');
      return;
    }
    if (effectiveSettingsMode === 'card_hub') {
      setSettingsHubView('hub');
    } else {
      setSettingsHubView('section');
    }
    if (currentTab !== 'settings') {
      pushNavHistory('settings', '');
      setSelectedModelId('');
      setCurrentTab('settings');
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleSelectSettingsTab = (tabId: SettingsTabId) => {
    setActiveSettingsTab(tabId);
    setSettingsHubView('section');
    if (currentTab !== 'settings') {
      pushNavHistory('settings', '');
      setSelectedModelId('');
      setCurrentTab('settings');
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleExitSettings = () => {
    const fallback = uiPreferences.nav_mode === 'cards' ? 'nav_cards' : 'dashboard';
    const target =
      previousFactoryView &&
      previousFactoryView !== 'settings' &&
      previousFactoryView !== 'logs' &&
      canAccessTab(previousFactoryView)
        ? previousFactoryView
        : fallback;
    handleNavigate(target);
  };

  const handleNavigateToStage = (tab: string, subTab?: string, modelId?: string) => {
    if (tab === 'design') {
      handleNavigate(modelId ? 'model_details' : 'design', modelId);
      return;
    }
    if (tab === 'cutting') {
      handleNavigate(modelId ? 'cutting_details' : 'cutting', modelId);
      return;
    }
    if (tab === 'production_control') {
      if (subTab === 'qc' || subTab === 'printing' || subTab === 'sewing') {
        handleNavigate(subTab, modelId);
      } else {
        handleNavigate('production_control', modelId);
      }
      return;
    }
    if (tab === 'warehouse') {
      if (subTab === 'production_warehouse') {
        handleNavigate('production_warehouse', modelId);
      } else {
        handleNavigate('warehouse', modelId);
      }
      return;
    }
    handleNavigate(tab, modelId);
  };

  const handleStepBack = (fallbackTab: string) => {
    stepBackOrNavigate(() => handleNavigate(fallbackTab));
  };

  const handleOpenModelFromChat = (modelId: string): boolean => {
    if (!modelId) return false;
    if (canAccessTab('model_details')) {
      handleNavigate('model_details', modelId);
      return true;
    }
    if (canAccessTab('cutting_details')) {
      handleNavigate('cutting_details', modelId);
      return true;
    }
    if (canAccessTab('unified_model_cards')) {
      handleNavigate('unified_model_cards', modelId);
      return true;
    }
    return false;
  };

  // Cmd+K / Ctrl+K يفتح مباشرة «بطاقة الموديل الشاملة» على الموديل المحدد
  const handleOpenModelFromGlobalSearch = (modelId: string): boolean => {
    if (!modelId) return false;
    if (canAccessTab('unified_model_cards')) {
      handleNavigate('unified_model_cards', modelId);
      return true;
    }
    if (canAccessTab('model_details')) {
      handleNavigate('model_details', modelId);
      return true;
    }
    if (canAccessTab('cutting_details')) {
      handleNavigate('cutting_details', modelId);
      return true;
    }
    return false;
  };

  const handleLogout = () => {
    logout();
  };

  const siteLogo = getThemeLogoUrl(branding, isDark) || globalSettings?.logo || '🏭';
  const companyDisplayName =
    branding.company_name || globalSettings?.company_name || globalSettings?.site_name || 'Joneer';
  const isImageLogo =
    siteLogo.startsWith('http://') ||
    siteLogo.startsWith('https://') ||
    siteLogo.startsWith('data:image/') ||
    siteLogo.startsWith('/');

  const isSettingsSidebarSwap =
    currentTab === 'settings' && effectiveSettingsMode === 'sidebar_swap';
  const isSlimRail =
    !isSettingsSidebarSwap &&
    (uiPreferences.nav_mode === 'cards' || uiPreferences.sidebar_collapsed);

  return (
    <div
      className={`min-h-screen w-full overflow-x-hidden bg-slate-50 dark:bg-[#131314] text-slate-900 dark:text-[#e3e3e3] flex flex-col transition-[padding,background-color] duration-200 ${
        isSlimRail ? 'lg:pl-[68px]' : 'lg:pl-72'
      } antialiased`}
    >
      <Navbar
        currentTab={currentTab}
        setCurrentTab={(tab) => handleNavigate(tab)}
        onOpenModel={handleOpenModelFromChat}
        onOpenGlobalSearch={() => setGlobalSearchOpen(true)}
        onLogout={handleLogout}
        isSettingsSidebarSwap={isSettingsSidebarSwap}
        activeSettingsTab={activeSettingsTab}
        onSelectSettingsTab={handleSelectSettingsTab}
        onExitSettings={handleExitSettings}
        onOpenSettingsRoot={handleOpenSettingsRoot}
      />

      <AppUpdateBanner />
      <FlashAlerts />

      <main className="flex-grow min-w-0 max-w-7xl w-full mx-auto px-3 sm:px-6 lg:px-8 py-4 sm:py-6">
        {currentTab === 'nav_cards' && (
          <NavigationCardsView onNavigate={(tab) => handleNavigate(tab)} />
        )}

        {currentTab === 'dashboard' && (
          <DashboardView onNavigate={(tab, id) => handleNavigate(tab, id)} />
        )}

        {/* Warehouses (Direct routes from sidebar nested sub-menu) */}
        {currentTab === 'warehouse' && <WarehouseView />}
        {currentTab === 'accessories_warehouse' && <AccessoriesWarehouseView />}
        {currentTab === 'packaging_materials' && <PackagingMaterialsView />}
        {currentTab === 'finished_goods' && <FinishedGoodsWarehouseView />}
        {currentTab === 'production_warehouse' && <ProductionWarehouseView />}
        {currentTab === 'purchase_requests' && <PurchaseRequestsView />}

        {/* Design View */}
        {currentTab === 'design' && (
          <DesignView onOpenModelDetails={(id) => handleNavigate('model_details', id)} />
        )}

        {currentTab === 'model_details' && (
          <ModelDetailsView
            modelId={selectedModelId}
            onBack={() => handleStepBack('design')}
            onGoToCutting={(id) => handleNavigate('cutting_details', id)}
            onOpenModelDetails={(id) => handleNavigate('model_details', id)}
          />
        )}

        {/* Cutting View */}
        {currentTab === 'cutting' && (
          <CuttingView
            initialModelId={selectedModelId}
            initialModelTrigger={modelOpenNonce}
            onClearInitialModel={() => setSelectedModelId('')}
            onOpenCuttingDetails={(id) => handleNavigate('cutting_details', id)}
          />
        )}

        {currentTab === 'cutting_details' && (
          <CuttingDetailsView
            modelId={selectedModelId}
            onBack={() => handleStepBack('cutting')}
            onFinishedToQC={() => handleNavigate('qc')}
          />
        )}

        {/* Production Control (Direct routes from sidebar nested sub-menu: QC / Print / Sewing) */}
        {currentTab === 'production_control' && (
          <ProductionControlView
            initialModelId={selectedModelId}
            initialModelTrigger={modelOpenNonce}
            onClearInitialModel={() => setSelectedModelId('')}
          />
        )}
        {currentTab === 'qc' && (
          <ProductionControlView
            initialSubTab="qc"
            initialModelId={selectedModelId}
            initialModelTrigger={modelOpenNonce}
            onClearInitialModel={() => setSelectedModelId('')}
          />
        )}
        {currentTab === 'printing' && (
          <ProductionControlView
            initialSubTab="printing"
            initialModelId={selectedModelId}
            initialModelTrigger={modelOpenNonce}
            onClearInitialModel={() => setSelectedModelId('')}
          />
        )}
        {currentTab === 'sewing' && (
          <ProductionControlView
            initialSubTab="sewing"
            initialModelId={selectedModelId}
            initialModelTrigger={modelOpenNonce}
            onClearInitialModel={() => setSelectedModelId('')}
          />
        )}

        {currentTab === 'qc_details' && (
          <QCDetailsView
            modelId={selectedModelId}
            onBack={() => handleStepBack('qc')}
            onFinishedApproval={() => handleStepBack('qc')}
          />
        )}

        {/* Finishing & Packaging Group (4 Independent Pages: Finishing, Ironing, Packing, Dozens) */}
        {(currentTab === 'assembly_packaging' || currentTab === 'finishing') && (
          <FinishingView
            initialModelId={selectedModelId}
            initialModelTrigger={modelOpenNonce}
            onClearInitialModel={() => setSelectedModelId('')}
          />
        )}
        {currentTab === 'ironing' && (
          <IroningView
            initialModelId={selectedModelId}
            initialModelTrigger={modelOpenNonce}
            onClearInitialModel={() => setSelectedModelId('')}
          />
        )}
        {currentTab === 'packing' && (
          <PackagingView
            initialModelId={selectedModelId}
            initialModelTrigger={modelOpenNonce}
            onClearInitialModel={() => setSelectedModelId('')}
          />
        )}
        {currentTab === 'dozens' && (
          <DozensView
            initialModelId={selectedModelId}
            initialModelTrigger={modelOpenNonce}
            onClearInitialModel={() => setSelectedModelId('')}
          />
        )}

        {/* Model Secondary Requirements Section (المتطلبات الثانوية للموديلات) */}
        {currentTab === 'model_secondary_requirements' && <ModelSecondaryRequirementsView />}

        {/* Model Readiness Views (جاهزية الموديلات — 6 مراحل مستقلة) */}
        {currentTab in READINESS_TAB_STAGE && (
          <ModelReadinessView
            stage={READINESS_TAB_STAGE[currentTab]}
            onNavigate={(tab, id) => handleNavigate(tab, id)}
          />
        )}

        {/* Unified Detailed Model Cards & Master Sheet */}
        {currentTab === 'unified_model_cards' && (
          <UnifiedModelCardsView
            initialModelId={selectedModelId}
            initialModelTrigger={modelOpenNonce}
            onClearInitialModel={() => setSelectedModelId('')}
            onNavigateToStage={handleNavigateToStage}
          />
        )}

        {/* Unified Tasks Hub (قائمة المهام — الموكلة / التلقائية / الشخصية) */}
        {(currentTab === 'tasks' || currentTab === 'executive_dashboard') && canAccessTasksHub() && (
          <TasksHubView
            onNavigate={(tab, id) => handleNavigate(tab, id)}
            initialSubTab={tasksSubTab}
            subTabTrigger={tasksSubTabNonce}
          />
        )}

        {/* Reports & Analytics Section */}
        {currentTab === 'reports' && (
          <ReportsView
            onNavigateToStage={handleNavigateToStage}
            onOpenUnifiedModelCard={(id) => handleNavigate('unified_model_cards', id)}
          />
        )}

        {/* Accounting Section (حسابات العملاء + الفواتير + المواسم وتقفيل الأرصدة + تقرير التكلفة والربحية) */}
        {currentTab === 'accounting_customers' && canAccessAccountingCustomers() && (
          <CustomersView
            selectedSeasonId={accountingSeasonId}
            onSelectSeasonId={setAccountingSeasonId}
            onOpenSeasonsPage={() => handleNavigate('accounting_seasons')}
          />
        )}
        {currentTab === 'accounting_invoices' && canAccessAccountingInvoices() && (
          <InvoicesView
            selectedSeasonId={accountingSeasonId}
            onSelectSeasonId={setAccountingSeasonId}
            onOpenSeasonsPage={
              canAccessAccountingCustomers() ? () => handleNavigate('accounting_seasons') : undefined
            }
          />
        )}
        {currentTab === 'accounting_payments' && canAccessAccountingCustomers() && (
          <PaymentsView
            selectedSeasonId={accountingSeasonId}
            onSelectSeasonId={setAccountingSeasonId}
            onOpenSeasonsPage={() => handleNavigate('accounting_seasons')}
          />
        )}
        {currentTab === 'accounting_cheques' && canAccessAccountingCustomers() && (
          <ChequesView
            selectedSeasonId={accountingSeasonId}
            onSelectSeasonId={setAccountingSeasonId}
            onOpenSeasonsPage={() => handleNavigate('accounting_seasons')}
          />
        )}
        {currentTab === 'accounting_discounts' && canAccessAccountingCustomers() && (
          <DiscountsAdjustmentsView
            selectedSeasonId={accountingSeasonId}
            onSelectSeasonId={setAccountingSeasonId}
            onOpenSeasonsPage={() => handleNavigate('accounting_seasons')}
          />
        )}
        {currentTab === 'accounting_seasons' && canAccessAccountingCustomers() && (
          <AccountingSeasonsView
            onBrowseSeasonInCustomers={(seasonId) => {
              setAccountingSeasonId(seasonId);
              handleNavigate('accounting_customers');
            }}
            onBrowseSeasonInInvoices={(seasonId) => {
              setAccountingSeasonId(seasonId);
              handleNavigate('accounting_invoices');
            }}
          />
        )}
        {currentTab === 'model_costing' && canViewModelCostingProfitability() && (
          <ModelCostingProfitabilityView />
        )}

        {/* Human Resources (HR) - الموارد البشرية */}
        {isHrTab(currentTab) &&
          (canAccessHrTab(currentTab) ? (
            <>
              {currentTab === 'hr_employees' && (
                <HRView initialSection="staff" initialSubTab="employees" />
              )}
              {currentTab === 'hr_jobs' && <HRView initialSection="staff" initialSubTab="jobs" />}
              {currentTab === 'hr_attendance' && (
                <HRView initialSection="attendance" initialSubTab="records" />
              )}
              {currentTab === 'hr_rules' && (
                <HRView initialSection="attendance" initialSubTab="rules" />
              )}
              {currentTab === 'hr_loans' && (
                <HRView initialSection="loans_penalties" initialSubTab="loans" />
              )}
              {currentTab === 'hr_penalties' && (
                <HRView initialSection="loans_penalties" initialSubTab="penalties" />
              )}
              {currentTab === 'hr_payroll' && <HRView initialSection="payroll" />}
              {currentTab === 'hr_reports' && <HRView initialSection="reports" />}
            </>
          ) : (
            <div className="p-4 lg:p-8">
              <div className="max-w-2xl mx-auto bg-white dark:bg-[#1e1f20] rounded-2xl border border-rose-200 dark:border-rose-800/60 shadow-sm p-8 text-center space-y-4">
                <div className="w-16 h-16 mx-auto rounded-full bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 flex items-center justify-center text-3xl">
                  🔒
                </div>
                <h2 className="text-lg font-black text-slate-900 dark:text-[#e3e3e3]">
                  لا تمتلك صلاحية الوصول لقسم الموارد البشرية
                </h2>
                <p className="text-xs text-slate-600 dark:text-[#c4c7c5] leading-relaxed">
                  عفواً، هذا القسم مخصص للمستخدمين الذين يمتلكون صلاحية
                  <strong className="text-slate-800 dark:text-[#e3e3e3]"> «إدارة الموارد البشرية (HR)» </strong>
                  . يرجى التواصل مع مدير النظام لمنحك الصلاحية من شاشة الصلاحيات والأدوار.
                </p>
                <button
                  type="button"
                  onClick={() => handleNavigate('dashboard')}
                  className="px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs shadow-sm transition cursor-pointer"
                >
                  العودة إلى الرئيسية
                </button>
              </div>
            </div>
          ))}

        {/* Settings & Audit Logs */}
        {currentTab === 'settings' && (
          <SettingsView
            onOpenLogs={() => handleSelectSettingsTab('logs')}
            onOpenNavCards={() => handleNavigate('nav_cards')}
            onOpenGlobalSearch={() => setGlobalSearchOpen(true)}
            onOpenModelCutting={
              canAccessTab('cutting_details')
                ? (modelId) => handleNavigate('cutting_details', modelId)
                : undefined
            }
            onOpenModelDetails={(modelId) => handleNavigate('model_details', modelId)}
            effectiveMode={effectiveSettingsMode}
            activeTab={activeSettingsTab}
            onSelectTab={handleSelectSettingsTab}
            hubView={settingsHubView}
            onChangeHubView={setSettingsHubView}
            onExitSettings={handleExitSettings}
          />
        )}

        {currentTab === 'logs' && (
          <AuditLogsView onBack={() => handleStepBack('settings')} />
        )}

        {currentTab === 'model_history_undo' && <ModelHistoryUndoView />}
      </main>

      {/* Dynamic Footer connected to GlobalSettings (Task 3) */}
      <footer className="no-print border-t border-slate-200/80 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] py-6 mt-12 text-center text-xs text-slate-500 dark:text-[#9aa0a6]">
        <div className="max-w-7xl mx-auto px-4 flex flex-col sm:flex-row items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-semibold text-slate-700 dark:text-[#e3e3e3]">
            {isImageLogo ? (
              <img
                src={siteLogo}
                alt={companyDisplayName}
                className="w-5 h-5 rounded-md object-contain bg-white p-0.5"
              />
            ) : (
              <span>{siteLogo}</span>
            )}
            <span>
              {globalSettings?.footer_title ||
                `${companyDisplayName}${branding.company_subtitle ? ` — ${branding.company_subtitle}` : ''}`}
            </span>
          </div>
          <p className="text-slate-400 dark:text-[#9aa0a6]">
            {globalSettings?.copyright_text ||
              `تم التطوير لدعم دورة الإنتاج الشاملة والصلاحيات المتقدمة © ${new Date().getFullYear()}`}
          </p>
        </div>
      </footer>

      {/* بانر الإشعارات المرئي الفوري داخل الموقع */}
      <NotificationToastStack
        onNavigate={(tab, subTab) => {
          if (
            tab === 'tasks' &&
            (subTab === 'personal' || subTab === 'automated' || subTab === 'delegated')
          ) {
            setTasksSubTab(subTab);
            setTasksSubTabNonce((n) => n + 1);
          }
          handleNavigate(tab);
        }}
      />

      {/* نافذة إعدادات الإشعارات والأصوات */}
      <NotificationSoundSettingsModal />

      {/* نافذة استقبال الرنة (Incoming Ring Overlay) فوق جميع صفحات النظام */}
      <IncomingRingOverlay />

      {/* البحث الشامل السريع (Cmd+K / Ctrl+K) */}
      <GlobalSearchModal
        isOpen={globalSearchOpen}
        onClose={() => setGlobalSearchOpen(false)}
        onNavigate={(tab, id) => handleNavigate(tab, id)}
        onOpenModel={handleOpenModelFromGlobalSearch}
      />

      {/* زر العودة السلس للأعلى في جميع الصفحات */}
      <ScrollToTopButton resetKey={currentTab} />
    </div>
  );
};