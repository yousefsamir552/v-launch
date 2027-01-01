import { api, auditContextHeaders, clearApiEtagCache } from '../api/client';
import React, { createContext, useContext, useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useBranding } from './BrandingContext';
import { clearAllViewCache } from '../utils/viewDataCache';
import { createGuardedRunner, startAdaptivePoll, type GuardedRunner } from '../utils/pollingGuard';
import {
  buildAuthSessionUserKey,
  clearCachedPermissions,
  readCachedPermissions,
  writeCachedPermissions
} from '../utils/authSessionCache';
import {
  User,
  AuditLog,
  SizeDef,
  Supplier,
  Workshop,
  WorkshopType,
  FactoryBrand,
  Fabric,
  FabricColor,
  FabricTransaction,
  DesignModel,
  ModelRequirement,
  ModelAccessory,
  CuttingRecord,
  CuttingSpreadLayer,
  QCRecord,
  QCMatrixCellInput,
  QCStageType,
  GarmentPart,
  GarmentComposition,
  partsForComposition,
  DEFAULT_GARMENT_COMPOSITION,
  PART_ORDER,
  getPartLabel,
  PrintDispatch,
  DispatchStatus,
  CustomRole,
  SystemSectionKey,
  RolePermissions,
  HRSectionKey,
  HR_SECTION_KEYS,
  HR_SECTION_PERM_MAP,
  RankLevel,
  RankOption,
  GlobalSiteSettings,
  AccessoryType,
  AccessoryItem,
  AccessoryTransaction,
  AccessoryUnit,
  AccessoryUsageType,
  PurchaseRequest,
  ModelTimelineEvent,
  SewingDispatch,
  SewingDispatchStatus,
  AccountingCheque,
  AppNotification,
  InternalMessage,
  PackagingRequirement,
  ModelSecondaryRequirement,
  PackagingStepKey,
  FinishingRecord,
  AssemblyStageRecord,
  AssemblyStageKey,
  PackagingMaterialRule,
  PackagingMaterialSizeRule,
  PackagingMaterialOperation,
  WorkshopEvaluation,
  WorkshopEvaluationStage,
  PartStage,
  PART_STAGE_LABELS,
  PART_STAGE_ORDER,
  MODEL_STATUS_TO_PART_STAGE,
  deriveStatusFromStages,
  SnoozeHours,
  SNOOZED_NOTIFICATIONS_STORAGE_KEY,
  UIPreferences,
  SettingsLayoutMode,
  DEFAULT_UI_PREFERENCES,
  DelegatedTaskItem,
  ModelStageHoldSummary
} from '../types';
import { buildPackagingDemandMap } from '../utils/packagingMaterials';
import { finishedSetsOf, photographyOutstandingOf } from '../utils/completedModels';
import { exportCsv, exportZipCsv, datedFileName, CsvValue, CsvSheet } from '../utils/exportExcel';

/**
 * ربط مرحلة التنبيه بمفتاح الصلاحية المطلوبة لرؤيته.
 * التنبيهات لا تظهر إلا لمن يملك صلاحية القسم — حساب sudo يرى كل شيء.
 */
import { NOTIFICATION_STAGE_PERMISSION, FlashMessage, modelPartsOf, seedModelPartStages, patchModelPartStage, patchModelPartsStage, DEFAULT_GLOBAL_SETTINGS, DESIGN_STAGES, PRE_PRODUCTION_STAGES, auditHeadersForModel, AppContextType, LEGACY_STORAGE_KEYS } from './appContextTypes';
import { buildPermissionHelpers } from './appPermissions';
import { buildWarehouseActions } from './appWarehouseActions';
import { buildDesignActions } from './appDesignActions';
import { buildCuttingQcActions } from './appCuttingQcActions';
import { buildExportActions } from './appExports';
import { buildPrintSewingActions } from './appPrintSewingActions';
import { buildAssemblyActions } from './appAssemblyActions';
import { buildSettingsUsersActions } from './appSettingsUsersActions';
import { buildAppNotifications } from './appNotificationsBuilder';
import {
  ALL_ENABLED_NOTIFICATION_PERMISSIONS,
  ALL_NOTIFICATION_PERMISSION_KEYS,
  NotificationPermissionKey,
  NotificationPermissionsMap,
  deriveDefaultNotificationsFromRolePerms,
  normalizeNotificationPermissions,
  resolveNotificationChannelFromEvent
} from '../utils/notificationPermissionsCatalog';

const AppContext = createContext<AppContextType | null>(null);

/**
 * البادئات المعروفة لكل قطعة. تُستخدم لمعرفة ما إذا كان اسم البند يبدأ بقطعة
 * أساسية صريحة (مثل "تيشرت - الصدر") أو أنه اسم حر قديم (مثل "الصدر").
 */
const KNOWN_PART_PREFIXES: Record<GarmentPart, string[]> = {
  shirt: ['تيشرت', 'تيشيرت', 'قميص', 'shirt', 'tshirt', 't-shirt'],
  pants: ['بنطلون', 'بنطال', 'بنطل', 'pants', 'trouser'],
  jacket: ['جاكيت', 'jacket'],
  single: ['قطعة واحدة', 'single']
};

/** هل يبدأ اسم البند بقطعة أساسية معروفة (تيشرت / بنطلون / جاكيت / قطعة واحدة)؟ */
const hasKnownPartPrefix = (value?: string | null): boolean => {
  const raw = (value || '').trim().toLowerCase();
  if (!raw) return false;
  if ((PART_ORDER as string[]).includes(raw)) return true;
  return PART_ORDER.some((part) =>
    KNOWN_PART_PREFIXES[part].some((prefix) => raw.startsWith(prefix))
  );
};

const mergeRecordsById = <T extends { id?: string | number }>(
  hotList: T[],
  archivedList?: T[] | null
): T[] => {
  if (!Array.isArray(archivedList) || archivedList.length === 0) {
    return hotList;
  }
  const seen = new Set<string>();
  const merged: T[] = [];
  hotList.forEach((item) => {
    const key = String(item?.id ?? '');
    if (key) seen.add(key);
    merged.push(item);
  });
  archivedList.forEach((item) => {
    const key = String(item?.id ?? '');
    if (key && seen.has(key)) return;
    if (key) seen.add(key);
    merged.push(item);
  });
  return merged;
};

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { syncBrandingFromGlobalSettings } = useBranding();
  useEffect(() => {
    try {
      LEGACY_STORAGE_KEYS.forEach((key) => localStorage.removeItem(key));
    } catch {
      // ignore storage errors
    }
  }, []);

  const [bootSessionSeed] = useState<{
    user: User | null;
    permissions: (Partial<RolePermissions> & Record<string, any>) | null;
    role: CustomRole | null;
  }>(() => {
    try {
      const token = localStorage.getItem('factory_erp_auth_token');
      const storedUser = localStorage.getItem('factory_erp_current_user');
      if (!token || !storedUser) {
        localStorage.removeItem('factory_erp_current_user');
        localStorage.removeItem('factory_erp_auth_token');
        clearCachedPermissions();
        return { user: null, permissions: null, role: null };
      }
      const parsedUser: User = JSON.parse(storedUser);
      const userKey = buildAuthSessionUserKey(parsedUser?.id, token);
      const cached = userKey ? readCachedPermissions(userKey) : null;
      if (cached) {
        const snap = cached.profileSnapshot;
        const seededUser: User = {
          ...parsedUser,
          ...(snap
            ? {
                real_name: snap.real_name || parsedUser.real_name,
                role: snap.role || parsedUser.role,
                role_id: snap.role_id ?? parsedUser.role_id,
                rank_level: snap.rank_level ?? parsedUser.rank_level,
                avatar: snap.avatar ?? parsedUser.avatar,
                ui_preferences: snap.ui_preferences ?? parsedUser.ui_preferences,
                delegatable_permissions:
                  snap.delegatable_permissions ?? parsedUser.delegatable_permissions
              }
            : {}),
          is_sudo: cached.isSudo || parsedUser.is_sudo
        };
        return {
          user: seededUser,
          permissions: cached.permissions || null,
          role: cached.roleSnapshot ?? null
        };
      }
      return { user: parsedUser, permissions: null, role: null };
    } catch {
      clearCachedPermissions();
      return { user: null, permissions: null, role: null };
    }
  });

  const [currentUser, setCurrentUserState] = useState<User | null>(bootSessionSeed.user);
  const [bootCachedPermissions, setBootCachedPermissions] = useState<
    (Partial<RolePermissions> & Record<string, any>) | null
  >(bootSessionSeed.permissions);
  const [bootCachedRole, setBootCachedRole] = useState<CustomRole | null>(bootSessionSeed.role);

  const [isLoadingState, setIsLoadingState] = useState<boolean>(true);
  const [isInitialStateLoading, setIsInitialStateLoading] = useState<boolean>(true);
  const [stateLoadError, setStateLoadError] = useState<string | null>(null);
  const [isStateLoaded, setIsStateLoaded] = useState<boolean>(false);
  const isStateLoadedRef = useRef<boolean>(false);
  const refreshStateInFlightRef = useRef<Promise<void> | null>(null);
  const refreshStateQueuedRef = useRef<boolean>(false);
  const [archivedModelsCount, setArchivedModelsCount] = useState<number>(0);
  const [archivedWindowDays, setArchivedWindowDays] = useState<number>(30);
  const [isArchivedLoaded, setIsArchivedLoaded] = useState<boolean>(false);
  const [isLoadingArchived, setIsLoadingArchived] = useState<boolean>(false);
  const archivedDataRef = useRef<Record<string, any[]> | null>(null);
  const archivedInFlightRef = useRef<Promise<void> | null>(null);
  const [globalSettings, setGlobalSettings] = useState<GlobalSiteSettings>(DEFAULT_GLOBAL_SETTINGS);
  const [roles, setRoles] = useState<CustomRole[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [onlineUsers, setOnlineUsers] = useState<User[]>([]);
  const [sizeDefs, setSizeDefs] = useState<SizeDef[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [workshops, setWorkshops] = useState<Workshop[]>([]);
  const [factories, setFactories] = useState<FactoryBrand[]>([]);
  const [fabrics, setFabrics] = useState<Fabric[]>([]);
  const [fabricColorsRaw, setFabricColors] = useState<FabricColor[]>([]);
  const [fabricTransactions, setFabricTransactions] = useState<FabricTransaction[]>([]);
  const [models, setModels] = useState<DesignModel[]>([]);
  const [requirements, setRequirements] = useState<ModelRequirement[]>([]);
  const [accessories, setAccessories] = useState<ModelAccessory[]>([]);
  const [accessoryTypes, setAccessoryTypes] = useState<AccessoryType[]>([]);
  const [accessoryItemsRaw, setAccessoryItems] = useState<AccessoryItem[]>([]);
  const [accessoryTransactions, setAccessoryTransactions] = useState<AccessoryTransaction[]>([]);
  const [purchaseRequests, setPurchaseRequests] = useState<PurchaseRequest[]>([]);
  const [cuttingRecords, setCuttingRecords] = useState<CuttingRecord[]>([]);
  const [qcRecords, setQcRecords] = useState<QCRecord[]>([]);
  const [printDispatches, setPrintDispatches] = useState<PrintDispatch[]>([]);
  const [sewingDispatches, setSewingDispatches] = useState<SewingDispatch[]>([]);
  const [packagingRequirements, setPackagingRequirements] = useState<PackagingRequirement[]>([]);
  const [modelSecondaryRequirements, setModelSecondaryRequirements] = useState<ModelSecondaryRequirement[]>([]);
  const [finishingRecords, setFinishingRecords] = useState<FinishingRecord[]>([]);
  const [assemblyStageRecords, setAssemblyStageRecords] = useState<AssemblyStageRecord[]>([]);
  const [workshopEvaluations, setWorkshopEvaluations] = useState<WorkshopEvaluation[]>([]);
  const [packagingMaterialRules, setPackagingMaterialRules] = useState<PackagingMaterialRule[]>([]);
  const [internalMessages, setInternalMessages] = useState<InternalMessage[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [flashMessages, setFlashMessages] = useState<FlashMessage[]>([]);
  const [readNotificationIds, setReadNotificationIds] = useState<string[]>([]);
  const [dismissedNotificationIds, setDismissedNotificationIds] = useState<string[]>([]);
  // Snoozed notifications: map of notification id → ISO date-time until it stays hidden (persisted in DB AppNotification).
  const [snoozedNotifications, setSnoozedNotifications] = useState<Record<string, string>>({});
  const [tasksOpenCount, setTasksOpenCount] = useState<number>(0);
  const [tasksActionableCount, setTasksActionableCount] = useState<number>(0);
  const [tasksAutomatedCount, setTasksAutomatedCount] = useState<number>(0);
  const tasksCountsRef = useRef<{ personal: number; delegated: number; automated: number }>({
    personal: 0,
    delegated: 0,
    automated: 0
  });
  const [materialAnomalyOpenCount, setMaterialAnomalyOpenCount] = useState<number>(0);
  const [materialAnomalyCriticalCount, setMaterialAnomalyCriticalCount] = useState<number>(0);
  const [serverTaskNotifications, setServerTaskNotifications] = useState<AppNotification[]>([]);
  const [dueSoonCheques, setDueSoonCheques] = useState<AccountingCheque[]>([]);
  const [chequeAlertDaysBefore, setChequeAlertDaysBefore] = useState<number>(5);

  /**
   * Automatically compute `reserved_quantity` for each FabricColor and AccessoryItem
   * from active models in the Design stage ('مرحلة التصميم' or 'تصميم').
   * This guarantees that selecting/planning a fabric for a model in Design ONLY deducts
   * from "Available for Design" (`quantity - reserved_quantity`), while actual total
   * stock (`quantity`) remains untouched until "صرف القماش والتوجيه للقص" is clicked.
   */
  const designModelIdsSet = useMemo(() => {
    return new Set(
      models
        .filter((m) => !m.is_deleted && DESIGN_STAGES.has(m.status))
        .map((m) => m.id)
    );
  }, [models]);

  const activeModelIdsSet = useMemo(() => {
    return new Set(models.filter((m) => !m.is_deleted).map((m) => m.id));
  }, [models]);

  const fabricColors = useMemo<FabricColor[]>(() => {
    // إذا لم تُحمَّل الموديلات أو المتطلبات لهذا المستخدم (مثل أمين مخزن القماش فقط)، نُبقي المحجوز القادم من السيرفر كما هو دون تصفيره.
    if (models.length === 0 && requirements.length === 0) {
      return fabricColorsRaw;
    }
    const reservedByColor: Record<string, number> = {};
    requirements.forEach((req) => {
      if (designModelIdsSet.has(req.model_id)) {
        const qty = Math.max(0, Number(req.planned_quantity) || 0);
        reservedByColor[req.color_id] = Number(
          ((reservedByColor[req.color_id] || 0) + qty).toFixed(2)
        );
      }
    });
    return fabricColorsRaw.map((c) => ({
      ...c,
      reserved_quantity: reservedByColor[c.id] ?? 0
    }));
  }, [fabricColorsRaw, requirements, designModelIdsSet, models.length]);

  const accessoryItems = useMemo<AccessoryItem[]>(() => {
    // إذا لم تُحمَّل الموديلات أو إكسسواراتها لهذا المستخدم، نُبقي المحجوز القادم من السيرفر كما هو دون تصفيره.
    if (models.length === 0 && accessories.length === 0) {
      return accessoryItemsRaw;
    }
    // الإكسسوار يبقى محجوزاً عبر كل مراحل التشغيل حتى يتم صرفه فعلياً (is_issued = false).
    const reservedByAcc: Record<string, number> = {};
    accessories.forEach((acc) => {
      if (acc.accessory_id && !acc.is_issued && activeModelIdsSet.has(acc.model_id)) {
        const qty = Math.max(0, Number(acc.planned_quantity) || 0);
        reservedByAcc[acc.accessory_id] = Number(
          ((reservedByAcc[acc.accessory_id] || 0) + qty).toFixed(3)
        );
      }
    });
    return accessoryItemsRaw.map((it) => ({
      ...it,
      reserved_quantity: reservedByAcc[it.id] ?? 0
    }));
  }, [accessoryItemsRaw, accessories, activeModelIdsSet, models.length]);

  const removeFlashMessage = useCallback((id: string) => {
    setFlashMessages((prev) => prev.filter((m) => m.id !== id));
  }, []);

  const addFlashMessage = useCallback(
    (text: string, type: 'success' | 'danger' | 'warning' | 'info' = 'success') => {
      const id = 'flash-' + Date.now() + Math.random().toString(36).slice(2, 6);
      setFlashMessages((prev) => [...prev, { id, type, text }]);
      const durationMs = type === 'danger' ? 6000 : 4500;
      setTimeout(() => {
        removeFlashMessage(id);
      }, durationMs);
    },
    [removeFlashMessage]
  );

  const isValidSettingsLayoutMode = (value: unknown): value is SettingsLayoutMode =>
    value === 'auto' || value === 'sidebar_swap' || value === 'card_hub';

  const setCurrentUser = useCallback((user: User | null) => {
    setCurrentUserState(user);
    try {
      if (user) {
        localStorage.setItem('factory_erp_current_user', JSON.stringify(user));
        if (typeof user.ui_preferences?.sidebar_collapsed === 'boolean') {
          localStorage.setItem(
            `factory_erp_sidebar_collapsed_${user.id}`,
            String(user.ui_preferences.sidebar_collapsed)
          );
          localStorage.setItem(
            'factory_erp_sidebar_collapsed',
            String(user.ui_preferences.sidebar_collapsed)
          );
        }
        if (isValidSettingsLayoutMode(user.ui_preferences?.settings_layout_mode)) {
          localStorage.setItem(
            `factory_erp_settings_layout_mode_${user.id}`,
            user.ui_preferences.settings_layout_mode
          );
          localStorage.setItem(
            'factory_erp_settings_layout_mode',
            user.ui_preferences.settings_layout_mode
          );
        }
      } else {
        localStorage.removeItem('factory_erp_current_user');
        localStorage.removeItem('factory_erp_auth_token');
        clearCachedPermissions();
        setBootCachedPermissions(null);
        setBootCachedRole(null);
      }
    } catch {
      // ignore
    }
  }, []);

  const [sidebarCollapsedLocal, setSidebarCollapsedLocal] = useState<boolean>(() => {
    try {
      const storedUser = localStorage.getItem('factory_erp_current_user');
      if (storedUser) {
        const parsed = JSON.parse(storedUser);
        if (typeof parsed?.ui_preferences?.sidebar_collapsed === 'boolean') {
          return parsed.ui_preferences.sidebar_collapsed;
        }
        const perUser = localStorage.getItem(`factory_erp_sidebar_collapsed_${parsed?.id}`);
        if (perUser === 'true' || perUser === 'false') return perUser === 'true';
      }
      return localStorage.getItem('factory_erp_sidebar_collapsed') === 'true';
    } catch {
      return false;
    }
  });

  const [settingsLayoutModeLocal, setSettingsLayoutModeLocal] = useState<SettingsLayoutMode>(() => {
    try {
      const storedUser = localStorage.getItem('factory_erp_current_user');
      if (storedUser) {
        const parsed = JSON.parse(storedUser);
        if (isValidSettingsLayoutMode(parsed?.ui_preferences?.settings_layout_mode)) {
          return parsed.ui_preferences.settings_layout_mode;
        }
        const perUser = localStorage.getItem(`factory_erp_settings_layout_mode_${parsed?.id}`);
        if (isValidSettingsLayoutMode(perUser)) return perUser;
      }
      const generic = localStorage.getItem('factory_erp_settings_layout_mode');
      if (isValidSettingsLayoutMode(generic)) return generic;
      return DEFAULT_UI_PREFERENCES.settings_layout_mode;
    } catch {
      return DEFAULT_UI_PREFERENCES.settings_layout_mode;
    }
  });

  useEffect(() => {
    if (!currentUser) return;
    if (typeof currentUser.ui_preferences?.sidebar_collapsed === 'boolean') {
      setSidebarCollapsedLocal(currentUser.ui_preferences.sidebar_collapsed);
    } else {
      try {
        const perUser = localStorage.getItem(`factory_erp_sidebar_collapsed_${currentUser.id}`);
        if (perUser === 'true' || perUser === 'false') {
          setSidebarCollapsedLocal(perUser === 'true');
        }
      } catch {
        // ignore
      }
    }
    if (isValidSettingsLayoutMode(currentUser.ui_preferences?.settings_layout_mode)) {
      setSettingsLayoutModeLocal(currentUser.ui_preferences.settings_layout_mode);
    } else {
      try {
        const perUser = localStorage.getItem(`factory_erp_settings_layout_mode_${currentUser.id}`);
        if (isValidSettingsLayoutMode(perUser)) {
          setSettingsLayoutModeLocal(perUser);
        }
      } catch {
        // ignore
      }
    }
  }, [
    currentUser?.id,
    currentUser?.ui_preferences?.sidebar_collapsed,
    currentUser?.ui_preferences?.settings_layout_mode
  ]);

  const uiPreferences = useMemo<UIPreferences>(() => {
    const raw = currentUser?.ui_preferences;
    return {
      nav_mode: raw?.nav_mode === 'cards' ? 'cards' : 'sidebar',
      sidebar_collapsed:
        typeof raw?.sidebar_collapsed === 'boolean'
          ? raw.sidebar_collapsed
          : sidebarCollapsedLocal,
      accordion_mode:
        typeof raw?.accordion_mode === 'boolean'
          ? raw.accordion_mode
          : DEFAULT_UI_PREFERENCES.accordion_mode,
      cards_layout:
        raw?.cards_layout && typeof raw.cards_layout === 'object' ? raw.cards_layout : null,
      settings_layout_mode: isValidSettingsLayoutMode(raw?.settings_layout_mode)
        ? raw.settings_layout_mode
        : settingsLayoutModeLocal,
      production_speed_monitors: Array.isArray(raw?.production_speed_monitors)
        ? raw.production_speed_monitors
        : []
    };
  }, [currentUser?.ui_preferences, sidebarCollapsedLocal, settingsLayoutModeLocal]);

  const setSidebarCollapsed = useCallback(
    (collapsed: boolean) => {
      const nextVal = Boolean(collapsed);
      setSidebarCollapsedLocal(nextVal);
      try {
        localStorage.setItem('factory_erp_sidebar_collapsed', String(nextVal));
        if (currentUser?.id) {
          localStorage.setItem(`factory_erp_sidebar_collapsed_${currentUser.id}`, String(nextVal));
        }
      } catch {
        // ignore
      }
      if (!currentUser) return;
      const optimisticUser: User = {
        ...currentUser,
        ui_preferences: {
          ...uiPreferences,
          sidebar_collapsed: nextVal
        }
      };
      setCurrentUser(optimisticUser);
      api
        .updateMyProfile({ ui_preferences: { sidebar_collapsed: nextVal } })
        .then((res) => {
          if (res?.user) {
            setCurrentUser(res.user);
          }
        })
        .catch(() => {
          // Keep optimistic localStorage value if network hiccups
        });
    },
    [currentUser, uiPreferences, setCurrentUser]
  );

  const updateUiPreferences = useCallback(
    async (
      patch: Partial<UIPreferences>
    ): Promise<{ success: boolean; message?: string; user?: User }> => {
      if (!currentUser) {
        return { success: false, message: 'يرجى تسجيل الدخول أولاً' };
      }
      if (isValidSettingsLayoutMode(patch.settings_layout_mode)) {
        setSettingsLayoutModeLocal(patch.settings_layout_mode);
        try {
          localStorage.setItem('factory_erp_settings_layout_mode', patch.settings_layout_mode);
          localStorage.setItem(
            `factory_erp_settings_layout_mode_${currentUser.id}`,
            patch.settings_layout_mode
          );
        } catch {
          // ignore
        }
      }
      try {
        const res = await api.updateMyProfile({ ui_preferences: patch });
        if (res?.user) {
          const mergedPrefs: Partial<UIPreferences> = {
            ...uiPreferences,
            ...patch,
            ...(res.user.ui_preferences || {})
          };
          if (
            isValidSettingsLayoutMode(patch.settings_layout_mode) &&
            !isValidSettingsLayoutMode(res.user.ui_preferences?.settings_layout_mode)
          ) {
            mergedPrefs.settings_layout_mode = patch.settings_layout_mode;
          }
          const hydratedUser: User = {
            ...res.user,
            ui_preferences: mergedPrefs
          };
          setCurrentUser(hydratedUser);
          if (typeof hydratedUser.ui_preferences?.sidebar_collapsed === 'boolean') {
            setSidebarCollapsedLocal(hydratedUser.ui_preferences.sidebar_collapsed);
          }
          if (isValidSettingsLayoutMode(hydratedUser.ui_preferences?.settings_layout_mode)) {
            setSettingsLayoutModeLocal(hydratedUser.ui_preferences.settings_layout_mode);
          }
          return { success: true, user: hydratedUser };
        }
        return { success: false, message: 'لم يتم استلام بيانات الحساب المحدثة' };
      } catch (err: any) {
        return {
          success: false,
          message: err?.message || 'تعذر حفظ تفضيلات التنقل والواجهة'
        };
      }
    },
    [currentUser, uiPreferences, setCurrentUser]
  );

  const lastStateObjRef = useRef<any>(null);
  const lastStateFetchAtRef = useRef<number>(0);
  const lastHeartbeatAtRef = useRef<number>(0);
  const heartbeatInFlightRef = useRef<boolean>(false);
  const lastNotifResRef = useRef<any>(null);
  const lastTasksSummaryResRef = useRef<any>(null);
  const chequeAlertsLoadedUserRef = useRef<string | null>(null);
  const notifRunnerRef = useRef<GuardedRunner | null>(null);
  const tasksSummaryRunnerRef = useRef<GuardedRunner | null>(null);
  const anomaliesRunnerRef = useRef<GuardedRunner | null>(null);
  const chequeAlertsRunnerRef = useRef<GuardedRunner | null>(null);
  const prevUserIdForCacheRef = useRef<string | null>(currentUser?.id ?? null);

  useEffect(() => {
    const nextId = currentUser?.id ?? null;
    if (prevUserIdForCacheRef.current !== nextId) {
      prevUserIdForCacheRef.current = nextId;
      clearAllViewCache();
      clearApiEtagCache();
      clearCachedPermissions();
      setBootCachedPermissions(null);
      setBootCachedRole(null);
      lastStateObjRef.current = null;
      lastNotifResRef.current = null;
      lastTasksSummaryResRef.current = null;
      chequeAlertsLoadedUserRef.current = null;
      notifRunnerRef.current?.reset();
      tasksSummaryRunnerRef.current?.reset();
      anomaliesRunnerRef.current?.reset();
      chequeAlertsRunnerRef.current?.reset();
      archivedDataRef.current = null;
      archivedInFlightRef.current = null;
      setArchivedModelsCount(0);
      setArchivedWindowDays(30);
      setIsArchivedLoaded(false);
      setIsLoadingArchived(false);
      if (nextId) {
        try {
          const rawLocal = localStorage.getItem(`joneer_dismissed_notifications_${nextId}`);
          const parsedLocal = rawLocal ? JSON.parse(rawLocal) : [];
          setDismissedNotificationIds(Array.isArray(parsedLocal) ? parsedLocal : []);
        } catch {
          setDismissedNotificationIds([]);
        }
      } else {
        setDismissedNotificationIds([]);
      }
    }
  }, [currentUser?.id]);

  const executeRefreshState = useCallback(async () => {
    lastStateFetchAtRef.current = Date.now();
    const hasToken = Boolean(localStorage.getItem('factory_erp_auth_token'));
    if (!hasToken) {
      setStateLoadError(null);
      setIsInitialStateLoading(false);
      setIsLoadingState(false);
      return;
    }
    if (!isStateLoadedRef.current) {
      setIsInitialStateLoading(true);
      setStateLoadError(null);
    }
    try {
      const state = await api.getState();
      if (state) {
        setStateLoadError(null);
        // 304 Not Modified returns the identical cached object reference — skip redundant React updates.
        if (state === lastStateObjRef.current) {
          if (localStorage.getItem('factory_erp_auth_token')) {
            isStateLoadedRef.current = true;
            setIsStateLoaded(true);
          }
          return;
        }
        lastStateObjRef.current = state;
        if (state.globalSettings) {
          const mergedSettings = {
            ...DEFAULT_GLOBAL_SETTINGS,
            ...state.globalSettings
          };
          setGlobalSettings(mergedSettings);
          syncBrandingFromGlobalSettings(mergedSettings);
        }
        if (state.notificationStates) {
          setReadNotificationIds(
            Array.isArray(state.notificationStates.readIds) ? state.notificationStates.readIds : []
          );
          if (Array.isArray(state.notificationStates.dismissedIds)) {
            setDismissedNotificationIds((prev) =>
              Array.from(new Set([...prev, ...state.notificationStates.dismissedIds]))
            );
          }
          setSnoozedNotifications(
            state.notificationStates.snoozed && typeof state.notificationStates.snoozed === 'object'
              ? state.notificationStates.snoozed
              : {}
          );
        }
        setRoles(Array.isArray(state.roles) ? state.roles : []);
        // Strictly filter out sudo from any frontend user list (Task 2)
        const rawUsers: User[] = Array.isArray(state.users) ? state.users : [];
        setUsers(
          rawUsers.filter((u) => u.username?.toLowerCase() !== 'sudo' && !u.is_sudo)
        );
        const rawOnlineUsers: User[] = Array.isArray(state.onlineUsers) ? state.onlineUsers : [];
        setOnlineUsers(
          rawOnlineUsers.filter((u) => u.username?.toLowerCase() !== 'sudo' && !u.is_sudo)
        );
        setSizeDefs(Array.isArray(state.sizeDefs) ? state.sizeDefs : []);
        setSuppliers(Array.isArray(state.suppliers) ? state.suppliers : []);
        setWorkshops(Array.isArray(state.workshops) ? state.workshops : []);
        setFactories(Array.isArray(state.factories) ? state.factories : []);
        setFabrics(Array.isArray(state.fabrics) ? state.fabrics : []);
        setFabricColors(Array.isArray(state.fabricColors) ? state.fabricColors : []);
        setFabricTransactions(Array.isArray(state.fabricTransactions) ? state.fabricTransactions : []);
        setAccessoryTypes(Array.isArray(state.accessoryTypes) ? state.accessoryTypes : []);
        setAccessoryItems(Array.isArray(state.accessoryItems) ? state.accessoryItems : []);
        setAccessoryTransactions(
          Array.isArray(state.accessoryTransactions) ? state.accessoryTransactions : []
        );
        setPurchaseRequests(
          Array.isArray(state.purchaseRequests) ? state.purchaseRequests : []
        );
        const archivedSnap = archivedDataRef.current;
        if (typeof state.archivedModelsCount === 'number') {
          setArchivedModelsCount(Math.max(0, Number(state.archivedModelsCount) || 0));
        }
        if (typeof state.archivedWindowDays === 'number' && state.archivedWindowDays > 0) {
          setArchivedWindowDays(Number(state.archivedWindowDays));
        }
        setModels(
          mergeRecordsById(
            Array.isArray(state.models) ? state.models : [],
            archivedSnap?.models
          )
        );
        setRequirements(
          mergeRecordsById(
            Array.isArray(state.requirements) ? state.requirements : [],
            archivedSnap?.requirements
          )
        );
        setAccessories(
          mergeRecordsById(
            Array.isArray(state.accessories) ? state.accessories : [],
            archivedSnap?.accessories
          )
        );
        setCuttingRecords(
          mergeRecordsById(
            Array.isArray(state.cuttingRecords) ? state.cuttingRecords : [],
            archivedSnap?.cuttingRecords
          )
        );
        setQcRecords(
          mergeRecordsById(
            Array.isArray(state.qcRecords) ? state.qcRecords : [],
            archivedSnap?.qcRecords
          )
        );
        setPrintDispatches(
          mergeRecordsById(
            Array.isArray(state.printDispatches) ? state.printDispatches : [],
            archivedSnap?.printDispatches
          )
        );
        setSewingDispatches(
          mergeRecordsById(
            Array.isArray(state.sewingDispatches) ? state.sewingDispatches : [],
            archivedSnap?.sewingDispatches
          )
        );
        setPackagingRequirements(
          mergeRecordsById(
            Array.isArray(state.packagingRequirements) ? state.packagingRequirements : [],
            archivedSnap?.packagingRequirements
          )
        );
        setModelSecondaryRequirements(
          mergeRecordsById(
            Array.isArray(state.modelSecondaryRequirements) ? state.modelSecondaryRequirements : [],
            archivedSnap?.modelSecondaryRequirements
          )
        );
        setFinishingRecords(
          mergeRecordsById(
            Array.isArray(state.finishingRecords) ? state.finishingRecords : [],
            archivedSnap?.finishingRecords
          )
        );
        setAssemblyStageRecords(
          mergeRecordsById(
            Array.isArray(state.assemblyStageRecords) ? state.assemblyStageRecords : [],
            archivedSnap?.assemblyStageRecords
          )
        );
        setWorkshopEvaluations(
          mergeRecordsById(
            Array.isArray(state.workshopEvaluations) ? state.workshopEvaluations : [],
            archivedSnap?.workshopEvaluations
          )
        );
        setPackagingMaterialRules(
          Array.isArray(state.packagingMaterialRules) ? state.packagingMaterialRules : []
        );
        setInternalMessages(Array.isArray(state.internalMessages) ? state.internalMessages : []);
        const rawLogs: AuditLog[] = Array.isArray(state.auditLogs) ? state.auditLogs : [];
        setAuditLogs(
          rawLogs.filter(
            (l) =>
              l.userId?.toLowerCase() !== 'user-sudo' &&
              !l.userName?.toLowerCase().includes('sudo')
          )
        );
        if (localStorage.getItem('factory_erp_auth_token')) {
          isStateLoadedRef.current = true;
          setIsStateLoaded(true);
        }
      }
    } catch (err: any) {
      console.error('Failed to sync state from backend:', err);
      if (err?.status === 401) {
        clearCachedPermissions();
        setBootCachedPermissions(null);
        setBootCachedRole(null);
        isStateLoadedRef.current = false;
        setIsStateLoaded(false);
        setStateLoadError(null);
        setCurrentUser(null);
      } else {
        setStateLoadError(
          err?.message || 'تعذر الاتصال بالسيرفر — يرجى التحقق من شبكة المصنع وإعادة المحاولة'
        );
      }
    } finally {
      setIsInitialStateLoading(false);
      setIsLoadingState(false);
    }
  }, [syncBrandingFromGlobalSettings, setCurrentUser]);

  const refreshState = useCallback((): Promise<void> => {
    // In-flight deduplication: reuse the active /api/state/ Promise and coalesce
    // concurrent callers into at most one trailing refresh instead of overlapping heavy loads.
    if (refreshStateInFlightRef.current) {
      refreshStateQueuedRef.current = true;
      return refreshStateInFlightRef.current;
    }

    const run = (async () => {
      try {
        await executeRefreshState();
      } finally {
        refreshStateInFlightRef.current = null;
      }
      if (refreshStateQueuedRef.current) {
        refreshStateQueuedRef.current = false;
        await refreshState();
      }
    })();

    refreshStateInFlightRef.current = run;
    return run;
  }, [executeRefreshState]);

  const ensureArchivedModelsLoaded = useCallback(async (): Promise<void> => {
    if (archivedDataRef.current) {
      setIsArchivedLoaded(true);
      return;
    }
    if (archivedInFlightRef.current) {
      return archivedInFlightRef.current;
    }
    if (!localStorage.getItem('factory_erp_auth_token')) {
      return;
    }
    const task = (async () => {
      setIsLoadingArchived(true);
      try {
        const archived = await api.getArchivedState();
        if (!archived || typeof archived !== 'object') return;
        const normalized: Record<string, any[]> = {
          models: Array.isArray(archived.models) ? archived.models : [],
          requirements: Array.isArray(archived.requirements) ? archived.requirements : [],
          accessories: Array.isArray(archived.accessories) ? archived.accessories : [],
          cuttingRecords: Array.isArray(archived.cuttingRecords) ? archived.cuttingRecords : [],
          qcRecords: Array.isArray(archived.qcRecords) ? archived.qcRecords : [],
          printDispatches: Array.isArray(archived.printDispatches) ? archived.printDispatches : [],
          sewingDispatches: Array.isArray(archived.sewingDispatches) ? archived.sewingDispatches : [],
          packagingRequirements: Array.isArray(archived.packagingRequirements)
            ? archived.packagingRequirements
            : [],
          modelSecondaryRequirements: Array.isArray(archived.modelSecondaryRequirements)
            ? archived.modelSecondaryRequirements
            : [],
          finishingRecords: Array.isArray(archived.finishingRecords)
            ? archived.finishingRecords
            : [],
          assemblyStageRecords: Array.isArray(archived.assemblyStageRecords)
            ? archived.assemblyStageRecords
            : [],
          workshopEvaluations: Array.isArray(archived.workshopEvaluations)
            ? archived.workshopEvaluations
            : []
        };
        archivedDataRef.current = normalized;
        setModels((prev) => mergeRecordsById(prev, normalized.models));
        setRequirements((prev) => mergeRecordsById(prev, normalized.requirements));
        setAccessories((prev) => mergeRecordsById(prev, normalized.accessories));
        setCuttingRecords((prev) => mergeRecordsById(prev, normalized.cuttingRecords));
        setQcRecords((prev) => mergeRecordsById(prev, normalized.qcRecords));
        setPrintDispatches((prev) => mergeRecordsById(prev, normalized.printDispatches));
        setSewingDispatches((prev) => mergeRecordsById(prev, normalized.sewingDispatches));
        setPackagingRequirements((prev) => mergeRecordsById(prev, normalized.packagingRequirements));
        setModelSecondaryRequirements((prev) =>
          mergeRecordsById(prev, normalized.modelSecondaryRequirements)
        );
        setFinishingRecords((prev) => mergeRecordsById(prev, normalized.finishingRecords));
        setAssemblyStageRecords((prev) => mergeRecordsById(prev, normalized.assemblyStageRecords));
        setWorkshopEvaluations((prev) => mergeRecordsById(prev, normalized.workshopEvaluations));
        setIsArchivedLoaded(true);
      } catch (err) {
        console.error('Failed to load archived ERP state:', err);
      } finally {
        setIsLoadingArchived(false);
        archivedInFlightRef.current = null;
      }
    })();
    archivedInFlightRef.current = task;
    return task;
  }, []);

  useEffect(() => {
    let isMounted = true;

    async function bootstrap() {
      const token = localStorage.getItem('factory_erp_auth_token');
      if (token) {
        try {
          const meRes = await api.getMe();
          if (isMounted && meRes?.user) {
            setCurrentUser(meRes.user);
          }
        } catch (err: any) {
          if (isMounted && (err?.status === 401 || err?.status === 403)) {
            setCurrentUser(null);
          }
        }
      }
      if (isMounted) {
        await refreshState();
      }
    }

    bootstrap();

    const maybeRefreshOnReturn = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      if (!localStorage.getItem('factory_erp_auth_token')) return;
      if (Date.now() - lastStateFetchAtRef.current < 20000) return;
      refreshState();
    };
    const handleVisibilityChange = () => {
      if (typeof document !== 'undefined' && !document.hidden) {
        maybeRefreshOnReturn();
      }
    };
    window.addEventListener('focus', maybeRefreshOnReturn);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      isMounted = false;
      window.removeEventListener('focus', maybeRefreshOnReturn);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [refreshState, setCurrentUser]);

  const currentUserId = currentUser?.id ?? null;

  // Live ONLINE heartbeat: 90s active interval (StateViewSet & ChatPulse also refresh last_seen), paused when tab hidden.
  useEffect(() => {
    if (!currentUserId) {
      setOnlineUsers((prev) => (prev.length === 0 ? prev : []));
      return;
    }
    let cancelled = false;
    const tick = async (force = false) => {
      if (typeof document !== 'undefined' && document.hidden) return;
      if (!localStorage.getItem('factory_erp_auth_token')) return;
      if (heartbeatInFlightRef.current) return;
      if (!force && Date.now() - lastHeartbeatAtRef.current < 30000) return;
      heartbeatInFlightRef.current = true;
      lastHeartbeatAtRef.current = Date.now();
      try {
        const res = await api.heartbeat();
        if (cancelled) return;
        const list: User[] = Array.isArray(res?.onlineUsers) ? res.onlineUsers : [];
        setOnlineUsers(
          list.filter((u) => u.username?.toLowerCase() !== 'sudo' && !u.is_sudo)
        );
      } catch {
        // Silently ignore heartbeat errors (offline / session expired handled elsewhere)
      } finally {
        heartbeatInFlightRef.current = false;
      }
    };
    tick(true);
    const intervalId = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      tick(true);
    }, 90000);
    const onVisibility = () => {
      if (typeof document !== 'undefined' && !document.hidden) {
        tick(false);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [currentUserId]);

  const login = async (
    username: string,
    password: string
  ): Promise<{ success: boolean; message: string }> => {
    try {
      clearCachedPermissions();
      setBootCachedPermissions(null);
      setBootCachedRole(null);
      const res = await api.login(username, password);
      localStorage.setItem('factory_erp_auth_token', res.token);
      isStateLoadedRef.current = false;
      setIsStateLoaded(false);
      setStateLoadError(null);
      setIsInitialStateLoading(true);
      setIsLoadingState(true);
      setCurrentUser(res.user);
      await refreshState();
      return { success: true, message: 'تم تسجيل الدخول بنجاح' };
    } catch (err: any) {
      return {
        success: false,
        message: err?.message || 'اسم المستخدم أو كلمة المرور غير صحيحة'
      };
    }
  };

  const logout = useCallback(() => {
    api.logout().catch(() => {});
    clearAllViewCache();
    clearApiEtagCache();
    clearCachedPermissions();
    setBootCachedPermissions(null);
    setBootCachedRole(null);
    lastStateObjRef.current = null;
    archivedDataRef.current = null;
    archivedInFlightRef.current = null;
    setArchivedModelsCount(0);
    setArchivedWindowDays(30);
    setIsArchivedLoaded(false);
    setIsLoadingArchived(false);
    refreshStateQueuedRef.current = false;
    isStateLoadedRef.current = false;
    setIsStateLoaded(false);
    setIsInitialStateLoading(false);
    setStateLoadError(null);
    setCurrentUser(null);
    // مسح كافة بيانات الجلسة من الذاكرة فوراً لمنع تسرب أي بيانات عند تبديل الحسابات.
    setRoles([]);
    setUsers([]);
    setOnlineUsers([]);
    setSizeDefs([]);
    setSuppliers([]);
    setWorkshops([]);
    setFactories([]);
    setFabrics([]);
    setFabricColors([]);
    setFabricTransactions([]);
    setModels([]);
    setRequirements([]);
    setAccessories([]);
    setAccessoryTypes([]);
    setAccessoryItems([]);
    setAccessoryTransactions([]);
    setCuttingRecords([]);
    setQcRecords([]);
    setPrintDispatches([]);
    setSewingDispatches([]);
    setPackagingRequirements([]);
    setFinishingRecords([]);
    setAssemblyStageRecords([]);
    setWorkshopEvaluations([]);
    setPackagingMaterialRules([]);
    setPurchaseRequests([]);
    setInternalMessages([]);
    setAuditLogs([]);
    setReadNotificationIds([]);
    setDismissedNotificationIds([]);
    setSnoozedNotifications({});
    setTasksOpenCount(0);
    setTasksActionableCount(0);
    setTasksAutomatedCount(0);
    tasksCountsRef.current = { personal: 0, delegated: 0, automated: 0 };
    setServerTaskNotifications([]);
    setDueSoonCheques([]);
  }, [setCurrentUser]);

  const logAction = useCallback(
    (
      action: string,
      details: string,
      options?: {
        persist?: boolean;
        actionType?: 'export' | 'print' | 'custom';
        targetName?: string;
      }
    ) => {
      // Do not log sudo emergency account actions into visible audit logs (Task 2)
      if (currentUser?.username?.toLowerCase() === 'sudo' || currentUser?.is_sudo) {
        return;
      }
      const combinedText = `${action} ${details}`;
      const isPrint =
        options?.actionType === 'print' || /طباعة|كشف للطباعة|ورقة|print/i.test(combinedText);
      const isExport =
        options?.actionType === 'export' ||
        /تصدير|تحميل قالب|نسخة احتياطية|إكسيل|excel|csv|zip/i.test(combinedText);
      const shouldPersist = Boolean(options?.persist || isPrint || isExport);
      const resolvedType: 'export' | 'print' | 'custom' =
        options?.actionType || (isPrint ? 'print' : isExport ? 'export' : 'custom');

      const tempId = 'log-' + Date.now() + '-' + Math.random().toString(36).slice(2, 5);
      const newLog: AuditLog = {
        id: tempId,
        userName: currentUser?.real_name || currentUser?.username || 'مستخدم غير معروف',
        userId: currentUser?.id,
        section: action,
        actionType: resolvedType,
        action: resolvedType === 'print' ? 'طباعة مستند' : resolvedType === 'export' ? 'تصدير ملف' : action,
        targetName: options?.targetName || '',
        details,
        ip_address: '',
        timestamp: new Date().toLocaleString('ar-EG-u-nu-latn', { hour12: false })
      };
      setAuditLogs((prev) => [newLog, ...prev.slice(0, 200)]);

      // حفظ دائم في قاعدة البيانات لعمليات التصدير والطباعة وإجراءات العميل حتى لا تختفي بعد التحديث.
      if (shouldPersist && localStorage.getItem('factory_erp_auth_token')) {
        api
          .logClientAction({
            section: action || 'عام',
            action_type: resolvedType,
            target_name: options?.targetName || '',
            details
          })
          .then((saved) => {
            if (saved && saved.id) {
              setAuditLogs((prev) => prev.map((item) => (item.id === tempId ? saved : item)));
            }
          })
          .catch(() => {
            // لا نُعطل التصدير أو الطباعة إذا تعذر تسجيل الحركة
          });
      }
    },
    [currentUser]
  );

  const updateGlobalSettings = async (updates: Partial<GlobalSiteSettings>): Promise<boolean> => {
    const previous = { ...globalSettings };
    const optimistic = { ...globalSettings, ...updates };
    setGlobalSettings(optimistic);
    try {
      const saved = await api.updateGlobalSettings(updates);
      const mergedSaved = { ...DEFAULT_GLOBAL_SETTINGS, ...saved };
      setGlobalSettings(mergedSaved);
      syncBrandingFromGlobalSettings(mergedSaved);
      logAction('إعدادات الموقع العامة', 'تحديث إعدادات الموقع والرسائل الجاهزة');
      addFlashMessage('تم حفظ الإعدادات العامة للموقع بنجاح');
      return true;
    } catch (err: any) {
      setGlobalSettings(previous);
      addFlashMessage(err?.message || 'فشل حفظ الإعدادات العامة في السيرفر', 'danger');
      return false;
    }
  };

  const formatSupplierWhatsappMessage = (params: {
    supplierName?: string;
    itemName: string;
    code: string;
    quantity: number | string;
    unit: string;
    available: number | string;
    modelCode?: string;
  }): string => {
    const tpl =
      globalSettings?.whatsapp_supplier_template ||
      DEFAULT_GLOBAL_SETTINGS.whatsapp_supplier_template;
    return tpl
      .replace(/\{supplier_name\}/g, params.supplierName || 'حضرة المورد')
      .replace(/\{item_name\}/g, params.itemName || '')
      .replace(/\{code\}/g, params.code || '')
      .replace(/\{quantity\}/g, String(params.quantity ?? ''))
      .replace(/\{unit\}/g, params.unit || '')
      .replace(/\{available\}/g, String(params.available ?? ''))
      .replace(/\{model_code\}/g, params.modelCode || '');
  };
  /**
   * الدالة الموحدة لفتح واتساب وإرسال نص الطلب.
   * الجروبات لا تدعم تمرير نص مسبق، لذلك ننسخ النص تلقائياً ثم نفتح الجروب.
   */
  const openWhatsAppOrder = (
    phone: string | undefined | null,
    groupLink: string | undefined | null,
    messageText: string
  ) => {
    const cleanGroup = (groupLink || '').trim();
    const cleanPhone = (phone || '').replace(/[^0-9]/g, '');

    const copyText = (): boolean => {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(messageText).catch(() => undefined);
        return true;
      }
      return false;
    };

    if (cleanGroup && /^https?:\/\//i.test(cleanGroup)) {
      copyText();
      addFlashMessage(
        '✅ تم نسخ نص الرسالة تلقائياً! اضغط لصق (Paste) داخل جروب الواتساب',
        'success'
      );
      window.open(cleanGroup, '_blank', 'noopener,noreferrer');
      return;
    }

    if (cleanPhone) {
      const url = `https://wa.me/${cleanPhone}?text=${encodeURIComponent(messageText)}`;
      window.open(url, '_blank', 'noopener,noreferrer');
      return;
    }

    if (copyText()) {
      addFlashMessage('تم نسخ نص الرسالة (لا يوجد رقم هاتف أو جروب لهذه الجهة)', 'warning');
    } else {
      addFlashMessage('لا يوجد رقم هاتف أو جروب، وتعذّر نسخ النص تلقائياً', 'danger');
    }
  };



  const addModelTimelineEvent = (
    modelId: string,
    event: Omit<ModelTimelineEvent, 'id' | 'timestamp'>
  ) => {
    const newEvent: ModelTimelineEvent = {
      ...event,
      id: 'tl-' + Date.now() + '-' + Math.random().toString(36).slice(2, 5),
      timestamp: new Date().toLocaleString('ar-EG-u-nu-latn', { hour12: false })
    };
    setModels((prev) =>
      prev.map((m) => {
        if (m.id !== modelId) return m;
        return {
          ...m,
          timeline: [newEvent, ...(m.timeline || [])]
        };
      })
    );
    api.addModelTimeline(modelId, newEvent).catch((err) => console.error('Timeline error:', err));
  };

  const unreadMessagesCount = useMemo(() => {
    if (!currentUser) return 0;
    return internalMessages.filter(
      (m) =>
        (m.receiver_id === currentUser.id || m.receiver_id === currentUser.username) && !m.is_read
    ).length;
  }, [internalMessages, currentUser]);

  const sendInternalMessage = (
    receiverId: string,
    content: string
  ): { success: boolean; message: string } => {
    if (!canSendMessages()) {
      addFlashMessage(
        'ليس لديك صلاحية إرسال الرسائل والمراسلات الداخلية. يرجى مراجعة مسؤول الصلاحيات.',
        'danger'
      );
      return { success: false, message: 'ليس لديك صلاحية إرسال الرسائل الداخلية' };
    }
    if (!content.trim()) {
      return { success: false, message: 'لا يمكن إرسال رسالة فارغة' };
    }
    const receiverFromUsers = users.find((u) => u.id === receiverId || u.username === receiverId);
    // السماح للموظف بالرد على مدير أعلى رتبة أرسل له رسالة سابقاً حتى لو لم يظهر المدير في قائمة users.
    const threadPeer = !receiverFromUsers
      ? internalMessages.find((m) => m.sender_id === receiverId || m.receiver_id === receiverId)
      : undefined;
    const receiver = receiverFromUsers
      ? { id: receiverFromUsers.id, real_name: receiverFromUsers.real_name }
      : threadPeer
        ? {
            id: receiverId,
            real_name:
              threadPeer.sender_id === receiverId ? threadPeer.sender_name : threadPeer.receiver_name
          }
        : null;
    if (!receiver) {
      return { success: false, message: 'المستلم المحدد غير موجود' };
    }

    const newMsg: InternalMessage = {
      id: 'msg-' + Date.now(),
      sender_id: currentUser?.id || 'user-sudo',
      sender_name: currentUser?.real_name || 'إدارة النظام',
      receiver_id: receiver.id,
      receiver_name: receiver.real_name,
      content: content.trim(),
      created_at: new Date().toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' }),
      is_read: false
    };

    setInternalMessages((prev) => [...prev, newMsg]);
    api
      .sendInternalMessage(newMsg)
      .then((saved) => {
        setInternalMessages((prev) => prev.map((m) => (m.id === newMsg.id ? saved : m)));
        logAction('المراسلات الداخلية', `إرسال رسالة من ${currentUser?.real_name} إلى ${receiver.real_name}`);
        addFlashMessage(`تم إرسال الرسالة إلى ${receiver.real_name} بنجاح`, 'success');
      })
      .catch((err) => {
        setInternalMessages((prev) => prev.filter((m) => m.id !== newMsg.id));
        addFlashMessage(err.message || 'فشل إرسال الرسالة عبر الباك إند', 'danger');
      });

    return { success: true, message: 'تم إرسال الرسالة بنجاح' };
  };

  const markMessageRead = (messageId: string) => {
    setInternalMessages((prev) =>
      prev.map((m) => (m.id === messageId ? { ...m, is_read: true } : m))
    );
    api.markMessageRead(messageId).catch((err) => console.error('Mark message read error:', err));
  };

  // Warehouse Actions
  const normalizePartKey = useCallback((value?: string | null): GarmentPart => {
    const raw = (value || '').trim().toLowerCase();
    if (!raw) return 'shirt';
    if ((PART_ORDER as string[]).includes(raw)) return raw as GarmentPart;
    // فحص بداية النص أولاً: اسم القطعة الأساسية قد تتبعه قصة فرعية
    // مثل "تيشرت - الصدر" أو "تيشرت - الكم" فيجب أن يُنسب للقطعة الأساسية.
    for (const part of PART_ORDER) {
      if (KNOWN_PART_PREFIXES[part].some((prefix) => raw.startsWith(prefix))) return part;
    }
    // احتياطي للبنود الحرة القديمة التي تحمل اسم القطعة داخل النص.
    if (raw.includes('بنطل') || raw.includes('pants') || raw.includes('trouser')) return 'pants';
    if (raw.includes('جاكيت') || raw.includes('jacket')) return 'jacket';
    if (raw.includes('كامل') || raw.includes('قطعة واحدة') || raw.includes('single')) return 'single';
    if (
      raw.includes('تيشرت') || raw.includes('تيشيرت') || raw.includes('قميص') ||
      raw.includes('shirt') || raw.includes('tshirt')
    ) return 'shirt';
    return 'shirt';
  }, []);

  // Ordered list of garment parts for a model (explicit → requirements → shirt+pants).
  const getModelParts = useCallback(
    (modelId: string): GarmentPart[] => {
      const model = models.find((m) => m.id === modelId);
      const explicit = (model?.garment_parts || []).map((p) => normalizePartKey(p));
      let parts = Array.from(new Set(explicit));
      if (parts.length === 0 && model?.garment_composition) {
        parts = partsForComposition(model.garment_composition);
      }
      if (parts.length === 0) {
        const modelReqs = requirements.filter((r) => r.model_id === modelId);
        const inferred = Array.from(new Set(modelReqs.map((r) => normalizePartKey(r.part_name))));
        parts = inferred.length > 0 ? inferred : partsForComposition(DEFAULT_GARMENT_COMPOSITION);
      }
      return parts.sort((a, b) => PART_ORDER.indexOf(a) - PART_ORDER.indexOf(b));
    },
    [models, requirements, normalizePartKey]
  );

  // Helper to resolve colors and sizes for a model (used in Cutting Spreads & QC Matrix).
  // When `part` is provided only that part's colors are returned, without the "(part)" suffix.
  const getModelColorList = useCallback(
    (modelId: string, part?: GarmentPart): string[] => {
      const model = models.find((m) => m.id === modelId);
      const allModelReqs = requirements.filter((r) => r.model_id === modelId);
      // الموديلات القديمة فقط: كل بنودها أسماء حرة بلا بادئة قطعة معروفة (مثل "الصدر").
      const isLegacyFreeTextModel =
        allModelReqs.length > 0 &&
        allModelReqs.every((r) => !hasKnownPartPrefix(r.part_name));
      let modelReqs = part
        ? allModelReqs.filter((r) => normalizePartKey(r.part_name) === part)
        : allModelReqs;
      // الاختلاط بين ألوان القطع ممنوع في القص والفرز والعد.
      // الرجوع لكل ألوان الموديل مسموح فقط للموديلات القديمة التي لا تحمل
      // أي بند فيها بادئة قطعة معروفة، حتى لا تظهر ألوان التيشرت داخل البنطلون.
      if (part && modelReqs.length === 0 && isLegacyFreeTextModel) {
        modelReqs = allModelReqs;
      }
      const colors: string[] = [];

      modelReqs.forEach((req) => {
        const col = fabricColors.find((c) => c.id === req.color_id);
        const baseLabel = col?.color_name
          ? `${col.color_code} - ${col.color_name}`
          : `${col?.color_code || 'لون'}`;
        // مع تحديد القطعة نعرض اسم اللون الأساسي فقط: نفس اللون المستخدم في
        // أكثر من قصة فرعية (الصدر والكم) يظهر مرة واحدة بدون تكرار.
        const colorLabel = part ? baseLabel : `${baseLabel} (${req.part_name})`;
        if (!colors.includes(colorLabel)) {
          colors.push(colorLabel);
        }
      });

      // Also include any distinct colors recorded in Cutting Spreads if requirements were empty
      if (colors.length === 0) {
        const modelSpreads = cuttingRecords.filter(
          (r) =>
            r.model_id === modelId &&
            (!part || normalizePartKey(r.part_type || r.partType) === part)
        );
        modelSpreads.forEach((sp) => {
          const spreadLayers = sp.color_layers || sp.colorLayers || [];
          spreadLayers.forEach((lay) => {
            const cName = (lay.color_name || lay.colorName || '').trim();
            if (cName && !colors.includes(cName)) {
              colors.push(cName);
            }
          });
        });
      }

      if (colors.length === 0 && model) {
        colors.push(`اللون الأساسي (${model.model_code})`);
      }
      return colors;
    },
    [models, requirements, fabricColors, cuttingRecords, normalizePartKey]
  );

  const getModelSizeList = useCallback(
    (modelId: string): string[] => {
      const model = models.find((m) => m.id === modelId);
      const sizeCat = sizeDefs.find((s) => s.id === model?.size_category_id);
      if (sizeCat && sizeCat.values) {
        const parsed = sizeCat.values
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        if (parsed.length > 0) return parsed;
      }
      return ['S', 'M', 'L', 'XL'];
    },
    [models, sizeDefs]
  );

  // Cutting Actions (Spreads / Lays System)
  const getPackagingRequirement = useCallback(
    (modelId: string): PackagingRequirement | undefined =>
      packagingRequirements.find((req) => req.model_id === modelId),
    [packagingRequirements]
  );

  const getModelSecondaryRequirement = useCallback(
    (modelId: string): ModelSecondaryRequirement | undefined =>
      modelSecondaryRequirements.find((req) => req.model_id === modelId),
    [modelSecondaryRequirements]
  );

  const updateModelSecondaryRequirement = useCallback(
    async (
      modelId: string,
      patch: Partial<ModelSecondaryRequirement>
    ): Promise<ModelSecondaryRequirement | null> => {
      try {
        const saved: ModelSecondaryRequirement = await api.updateModelSecondaryRequirement(
          modelId,
          {
            ...patch,
            user_name: currentUser?.real_name || currentUser?.username || 'مسؤول المتطلبات الثانوية'
          }
        );
        setModelSecondaryRequirements((prev) => [
          saved,
          ...prev.filter((item) => item.model_id !== saved.model_id && item.id !== saved.id)
        ]);
        if (saved.packagingRequirement) {
          const pkg = saved.packagingRequirement;
          setPackagingRequirements((prev) => [
            pkg,
            ...prev.filter((item) => item.model_id !== pkg.model_id && item.id !== pkg.id)
          ]);
        }
        addFlashMessage('تم حفظ تحديثات المتطلبات الثانوية للموديل بنجاح');
        return saved;
      } catch (err: any) {
        addFlashMessage(err?.message || 'فشل حفظ المتطلبات الثانوية للموديل', 'danger');
        return null;
      }
    },
    [currentUser, addFlashMessage]
  );

  /** Independent stage per garment part, falling back to the model status. */
  const getPartStages = useCallback(
    (modelId: string): Partial<Record<GarmentPart, PartStage>> => {
      const model = models.find((m) => m.id === modelId);
      if (!model) return {};
      const raw = model.part_stages || {};
      const fallback = MODEL_STATUS_TO_PART_STAGE[model.status as string] || 'cutting';
      const stages: Partial<Record<GarmentPart, PartStage>> = {};
      getModelParts(modelId).forEach((part) => {
        const stage = raw[part];
        stages[part] =
          stage && PART_STAGE_ORDER.includes(stage) ? (stage as PartStage) : fallback;
      });
      return stages;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [models]
  );

  /** Packaging is locked until every part of the model reaches packaging. */
  const isPackagingReady = useCallback(
    (modelId: string): boolean => {
      const stages = Object.values(getPartStages(modelId));
      if (!stages.length) return false;
      return stages.every(
        (stage) => stage === 'packaging' || stage === 'dest' || stage === 'completed'
      );
    },
    [getPartStages]
  );


  const submitWorkshopEvaluation = useCallback(
    async (data: {
      workshopId?: string;
      workshopName: string;
      stage: WorkshopEvaluationStage;
      modelId: string;
      printDispatchId?: string;
      sewingDispatchId?: string;
      finishingRecordId?: string;
      assemblyStageRecordId?: string;
      deliveryTimeliness: number;
      workQuality: number;
      finishingQuality: number;
      criteriaScores?: Record<string, number>;
      notes?: string;
    }): Promise<{ success: boolean; message: string; evaluation?: WorkshopEvaluation }> => {
      try {
        const saved = await api.submitWorkshopEvaluation({
          workshop_id: data.workshopId,
          workshop_name: data.workshopName,
          stage: data.stage,
          model_id: data.modelId,
          print_dispatch_id: data.printDispatchId,
          sewing_dispatch_id: data.sewingDispatchId,
          finishing_record_id: data.finishingRecordId,
          assembly_stage_record_id: data.assemblyStageRecordId,
          delivery_timeliness: data.deliveryTimeliness,
          work_quality: data.workQuality,
          finishing_quality: data.finishingQuality,
          criteria_scores: data.criteriaScores,
          notes: data.notes || '',
          evaluated_by: currentUser?.real_name || currentUser?.username || 'مسؤول التشغيل'
        });
        setWorkshopEvaluations((prev) => [saved, ...prev.filter((item) => item.id !== saved.id)]);
        addFlashMessage(`تم حفظ تقييم ورشة (${saved.workshop_name}) بنجاح ⭐`, 'success');
        return { success: true, message: 'تم حفظ التقييم بنجاح', evaluation: saved };
      } catch (err: any) {
        const msg = err?.message || 'تعذر حفظ تقييم الورشة';
        addFlashMessage(msg, 'danger');
        return { success: false, message: msg };
      }
    },
    [currentUser, addFlashMessage]
  );

  const baseCtx: any = { currentUser, setCurrentUser, setCurrentUserState, isLoadingState, setIsLoadingState, isStateLoaded, bootCachedPermissions, bootCachedRole, globalSettings, setGlobalSettings, roles, setRoles, users, setUsers, onlineUsers, setOnlineUsers, sizeDefs, setSizeDefs, suppliers, setSuppliers, workshops, setWorkshops, factories, setFactories, fabrics, setFabrics, fabricColorsRaw, setFabricColors, fabricColors, fabricTransactions, setFabricTransactions, models, setModels, requirements, setRequirements, accessories, setAccessories, accessoryTypes, setAccessoryTypes, accessoryItemsRaw, setAccessoryItems, accessoryItems, accessoryTransactions, setAccessoryTransactions, purchaseRequests, setPurchaseRequests, cuttingRecords, setCuttingRecords, qcRecords, setQcRecords, printDispatches, setPrintDispatches, sewingDispatches, setSewingDispatches, packagingRequirements, setPackagingRequirements, finishingRecords, setFinishingRecords, assemblyStageRecords, setAssemblyStageRecords, workshopEvaluations, setWorkshopEvaluations, submitWorkshopEvaluation, packagingMaterialRules, setPackagingMaterialRules, internalMessages, setInternalMessages, auditLogs, setAuditLogs, flashMessages, setFlashMessages, readNotificationIds, setReadNotificationIds, dismissedNotificationIds, setDismissedNotificationIds, setServerTaskNotifications, snoozedNotifications, setSnoozedNotifications, designModelIdsSet, removeFlashMessage, addFlashMessage, refreshState, login, logout, logAction, updateGlobalSettings, formatSupplierWhatsappMessage, openWhatsAppOrder, addModelTimelineEvent, sendInternalMessage, markMessageRead, normalizePartKey, getModelParts, getModelColorList, getModelSizeList, getPackagingRequirement, getPartStages, isPackagingReady };
  const permHelpers = buildPermissionHelpers(baseCtx);
  const { getUserPermissionsObject, hasSpecificPermission, hasPermission, ASSEMBLY_ACCESS_KEYS, hasAssemblyPackagingAccess, canManagePermissions, canManageUsers, canManageSuppliers, canManageSizes, canViewAuditLogs, canViewGlobalSettings, canEditHeaderSettings, canEditMessageTemplates, canAccessSettings, isCurrentUserSudo, canAccessHRSection, canManageHR, canAccessReadinessStage, canAccessAnyReadiness, canViewPreviousModels, canCustomizeNavigation, canRollbackModelStage, canAccessModelSecondaryRequirements, canAccessDozensPacking, canAccessFinishedGoodsWarehouse, canManageFinishedGoodsPrices, canViewFinishedGoodsPrices, canManageFactories, canAccessAccountingCustomers, canAccessAccountingInvoices, canCancelAccountingInvoice, canManageAccountingAdmin, canAccessAccounting, canAccessExecutiveDashboard, canAccessTasksPersonal, canAccessTasksAutomated, canAccessTasksDelegated, canDelegateTasks, canRequireTaskApproval, canAccessTasksHub, canViewModelCostingProfitability, canViewMaterialAnomalies, canResolveMaterialAnomalies, canConfirmAccessoriesReady, canPerformFabricCycleCount, canPerformAccessoryCycleCount, currentUserRank, visibleRankLevels, visibleRankOptions, rankLabelFor, isRankVisibleToActor, clampRankToVisible, getEffectiveDelegatablePermissions, canDelegatePermission, getRoleEnabledPermissionKeys, isRoleAssignable, getCreatedDescendants, canAddDesignNotes, canAddCuttingNotes, canAddQCBeforePrintNotes, canAddQCAfterPrintNotes, canAddSewingNotes, canAddPrintingNotes, canViewFabricPrices, canEditFabricPrices, canViewAccessoryPrices, canEditAccessoryPrices, canViewPrintingPrices, canEditPrintingPrices, canViewPrintingCosts, canEditPrintingCosts, canViewSewingPrices, canEditSewingPrices, canViewAssemblyPrices, canEditAssemblyPrices, canSendWhatsApp, canSendMessages } = permHelpers;

  // Authoritative permissions persistence: once `/api/state/` hydrates, discard boot-only cache fallback
  // and write the fresh server-authoritative permissions snapshot keyed by (userId + token fingerprint).
  useEffect(() => {
    if (!currentUser || !isStateLoaded) return;
    setBootCachedPermissions(null);
    setBootCachedRole(null);
    const token = localStorage.getItem('factory_erp_auth_token');
    const userKey = buildAuthSessionUserKey(currentUser.id, token);
    if (!userKey) return;
    const effectivePerms = getUserPermissionsObject() || {};
    const matchedRole =
      (currentUser.role_id ? roles.find((r) => r.id === currentUser.role_id) : undefined) ||
      roles.find((r) => r.name === currentUser.role) ||
      null;
    writeCachedPermissions(userKey, {
      profileSnapshot: {
        id: currentUser.id,
        username: currentUser.username,
        real_name: currentUser.real_name,
        role: currentUser.role,
        role_id: currentUser.role_id,
        rank_level: currentUser.rank_level,
        avatar: currentUser.avatar,
        ui_preferences: currentUser.ui_preferences,
        delegatable_permissions: currentUser.delegatable_permissions
      },
      permissions: { ...effectivePerms },
      roleSnapshot: matchedRole,
      isSudo: isCurrentUserSudo()
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentUser, roles, isStateLoaded]);

  const isAwaitingInitialPermissions =
    Boolean(currentUser) &&
    !isStateLoaded &&
    !bootCachedPermissions &&
    !isCurrentUserSudo() &&
    isLoadingState;

  const canAccessTasks = canAccessTasksHub();
  const canViewAnomalies = canViewMaterialAnomalies();
  const canAccessCheques = canAccessAccountingCustomers();

  // Keep latest primitive flags in refs so polling callbacks stay 100% referentially stable
  // and NEVER re-trigger useEffect loops on unrelated AppProvider re-renders.
  const currentUserIdRef = useRef<string | null>(currentUserId);
  currentUserIdRef.current = currentUserId;
  const canAccessTasksRef = useRef<boolean>(canAccessTasks);
  canAccessTasksRef.current = canAccessTasks;
  const canViewAnomaliesRef = useRef<boolean>(canViewAnomalies);
  canViewAnomaliesRef.current = canViewAnomalies;
  const canAccessChequesRef = useRef<boolean>(canAccessCheques);
  canAccessChequesRef.current = canAccessCheques;

  const areStringArraysEqual = (a: string[], b: string[]): boolean =>
    a.length === b.length && a.every((v, i) => v === b[i]);

  const areStringRecordsEqual = (
    a: Record<string, string>,
    b: Record<string, string>
  ): boolean => {
    const aKeys = Object.keys(a);
    const bKeys = Object.keys(b);
    if (aKeys.length !== bKeys.length) return false;
    return aKeys.every((k) => a[k] === b[k]);
  };

  if (!anomaliesRunnerRef.current) {
    anomaliesRunnerRef.current = createGuardedRunner({
      minCooldownMs: 15_000,
      task: async () => {
        if (!currentUserIdRef.current || !canViewAnomaliesRef.current) {
          setMaterialAnomalyOpenCount((prev) => (prev === 0 ? prev : 0));
          setMaterialAnomalyCriticalCount((prev) => (prev === 0 ? prev : 0));
          return;
        }
        try {
          const res = await api.getMaterialAnomalies({ status: 'open' });
          const nextOpen = Number(res?.open_count || 0);
          const nextCritical = Number(res?.critical_count || 0);
          setMaterialAnomalyOpenCount((prev) => (prev === nextOpen ? prev : nextOpen));
          setMaterialAnomalyCriticalCount((prev) =>
            prev === nextCritical ? prev : nextCritical
          );
        } catch {
          // Silent fallback if user lacks permission or network error
        }
      }
    });
  }

  const refreshMaterialAnomalySummary = useCallback(async () => {
    if (!currentUserIdRef.current || !canViewAnomaliesRef.current) {
      setMaterialAnomalyOpenCount((prev) => (prev === 0 ? prev : 0));
      setMaterialAnomalyCriticalCount((prev) => (prev === 0 ? prev : 0));
      return;
    }
    await anomaliesRunnerRef.current!.run({ force: true });
  }, []);

  const syncDelegatedTaskHoldInModels = useCallback(
    (task: DelegatedTaskItem, options?: { deleted?: boolean }) => {
      if (!task || typeof task.id !== 'number') return;
      const ACTIVE_BLOCKING_STATUSES = new Set<string>([
        'open',
        'pending',
        'acknowledged',
        'in_progress',
        'pending_approval',
        'rejected'
      ]);
      const linkedIds = new Set<string>();
      if (task.linked_model_id) linkedIds.add(String(task.linked_model_id));
      if (Array.isArray(task.linked_model_ids)) {
        task.linked_model_ids.forEach((id) => {
          if (id) linkedIds.add(String(id));
        });
      }
      if (Array.isArray(task.linked_models)) {
        task.linked_models.forEach((m) => {
          if (m?.id) linkedIds.add(String(m.id));
        });
      }
      const isActivelyBlocking =
        !options?.deleted &&
        Boolean(task.blocks_model_progression) &&
        !task.gate_overridden_at &&
        ACTIVE_BLOCKING_STATUSES.has(String(task.status || '')) &&
        linkedIds.size > 0;

      const holdEntry: ModelStageHoldSummary = {
        id: task.id,
        title: task.title,
        status: task.status,
        status_label: task.status_label,
        urgency_mode: task.urgency_mode,
        due_date: task.due_date ?? null,
        assignee_key: task.assignee_key || '',
        assignee_name: task.assignee_name || '',
        created_by_key: task.created_by_key || '',
        created_by_name: task.created_by_name || '',
        requires_manager_approval: Boolean(task.requires_manager_approval),
        blocked_stage_code: task.blocked_stage_code || '',
        blocked_stage_label: task.blocked_stage_label || '',
        blocked_routing_step_id: task.blocked_routing_step_id ?? null,
        blocked_routing_step_label: task.blocked_routing_step_label || '',
        display_gate_label:
          task.display_gate_label ||
          task.blocked_routing_step_label ||
          task.blocked_stage_label ||
          task.blocked_stage_code ||
          ''
      };

      setModels((prev) => {
        let anyChanged = false;
        const next = prev.map((model) => {
          const existing = Array.isArray(model.active_stage_holds) ? model.active_stage_holds : [];
          const hadTask = existing.some(
            (h: any) => h?.id === task.id || h?.task_id === task.id
          );
          const shouldHaveTask = isActivelyBlocking && linkedIds.has(String(model.id));
          if (!hadTask && !shouldHaveTask) {
            return model;
          }
          anyChanged = true;
          const withoutTask = existing.filter(
            (h: any) => h?.id !== task.id && h?.task_id !== task.id
          );
          const nextHolds = shouldHaveTask ? [holdEntry, ...withoutTask] : withoutTask;
          return {
            ...model,
            active_stage_holds: nextHolds
          };
        });
        return anyChanged ? next : prev;
      });
    },
    []
  );

  const updateLocalTasksBadgeCounts = useCallback(
    (patch: {
      personalOpenCount?: number;
      delegatedOpenCount?: number;
      automatedOpenCount?: number;
    }) => {
      const nextPersonal =
        patch.personalOpenCount !== undefined
          ? Math.max(0, Number(patch.personalOpenCount) || 0)
          : tasksCountsRef.current.personal;
      const nextDelegated =
        patch.delegatedOpenCount !== undefined
          ? Math.max(0, Number(patch.delegatedOpenCount) || 0)
          : tasksCountsRef.current.delegated;
      const nextAutomated =
        patch.automatedOpenCount !== undefined
          ? Math.max(0, Number(patch.automatedOpenCount) || 0)
          : tasksCountsRef.current.automated;
      tasksCountsRef.current = {
        personal: nextPersonal,
        delegated: nextDelegated,
        automated: nextAutomated
      };
      const actionable = nextPersonal + nextDelegated;
      setTasksActionableCount(actionable);
      setTasksAutomatedCount(nextAutomated);
      setTasksOpenCount(actionable + nextAutomated);
    },
    []
  );

  if (!chequeAlertsRunnerRef.current) {
    chequeAlertsRunnerRef.current = createGuardedRunner({
      minCooldownMs: 15_000,
      task: async () => {
        if (!currentUserIdRef.current || !canAccessChequesRef.current) {
          setDueSoonCheques((prev) => (prev.length === 0 ? prev : []));
          return;
        }
        try {
          const res = await api.getChequeAlertSettings();
          if (res && typeof res.cheque_alert_days_before === 'number') {
            const nextDays = res.cheque_alert_days_before;
            setChequeAlertDaysBefore((prev) => (prev === nextDays ? prev : nextDays));
          }
          const nextCheques = Array.isArray(res?.cheques) ? res.cheques : [];
          setDueSoonCheques((prev) => {
            if (
              prev.length === nextCheques.length &&
              prev.every(
                (item, idx) =>
                  item.id === nextCheques[idx]?.id &&
                  item.status === nextCheques[idx]?.status &&
                  item.due_date === nextCheques[idx]?.due_date &&
                  item.amount === nextCheques[idx]?.amount
              )
            ) {
              return prev;
            }
            return nextCheques;
          });
        } catch {
          // Silent fallback if user lacks accounting permission or transient network hiccup
        }
      }
    });
  }

  const refreshChequeAlerts = useCallback(async () => {
    if (!currentUserIdRef.current || !canAccessChequesRef.current) {
      setDueSoonCheques((prev) => (prev.length === 0 ? prev : []));
      return;
    }
    await chequeAlertsRunnerRef.current!.run({ force: true });
  }, []);

  if (!tasksSummaryRunnerRef.current) {
    tasksSummaryRunnerRef.current = createGuardedRunner({
      minCooldownMs: 15_000,
      task: async () => {
        if (!currentUserIdRef.current || !canAccessTasksRef.current) {
          tasksCountsRef.current = { personal: 0, delegated: 0, automated: 0 };
          setTasksOpenCount((prev) => (prev === 0 ? prev : 0));
          setTasksActionableCount((prev) => (prev === 0 ? prev : 0));
          setTasksAutomatedCount((prev) => (prev === 0 ? prev : 0));
          return;
        }
        try {
          const res = await api.getTasksSummary();
          if (res === lastTasksSummaryResRef.current) {
            return; // 304 Not Modified -> zero state writes & zero re-renders
          }
          lastTasksSummaryResRef.current = res;
          const personalOpen = Number(res?.personal_open_count || 0);
          const delegatedOpen = Number(res?.delegated_open_count || 0);
          const actionable =
            res?.actionable_open_count !== undefined
              ? Number(res.actionable_open_count || 0)
              : personalOpen + delegatedOpen;
          const automated = Number(res?.automated_open_count || 0);
          const total = Number(res?.total_open_count ?? actionable + automated);
          tasksCountsRef.current = {
            personal: personalOpen,
            delegated: delegatedOpen,
            automated
          };
          setTasksActionableCount((prev) => (prev === actionable ? prev : actionable));
          setTasksAutomatedCount((prev) => (prev === automated ? prev : automated));
          setTasksOpenCount((prev) => (prev === total ? prev : total));
        } catch {
          // Silent fallback if user lacks tasks permission or network hiccups
        }
      }
    });
  }

  const refreshTasksSummary = useCallback(async () => {
    if (!currentUserIdRef.current || !canAccessTasksRef.current) {
      tasksCountsRef.current = { personal: 0, delegated: 0, automated: 0 };
      setTasksOpenCount((prev) => (prev === 0 ? prev : 0));
      setTasksActionableCount((prev) => (prev === 0 ? prev : 0));
      setTasksAutomatedCount((prev) => (prev === 0 ? prev : 0));
      return;
    }
    await tasksSummaryRunnerRef.current!.run({ force: true });
  }, []);

  if (!notifRunnerRef.current) {
    notifRunnerRef.current = createGuardedRunner({
      minCooldownMs: 10_000,
      task: async () => {
        if (!currentUserIdRef.current) {
          lastNotifResRef.current = null;
          setServerTaskNotifications((prev) => (prev.length === 0 ? prev : []));
          return;
        }
        try {
          const notifRes = await api.getNotifications();
          if (notifRes === lastNotifResRef.current) {
            return; // 304 Not Modified -> zero state updates & zero re-renders
          }
          lastNotifResRef.current = notifRes;
          if (notifRes?.states) {
            if (Array.isArray(notifRes.states.readIds)) {
              const nextRead: string[] = notifRes.states.readIds;
              setReadNotificationIds((prev) =>
                areStringArraysEqual(prev, nextRead) ? prev : nextRead
              );
            }
            if (Array.isArray(notifRes.states.dismissedIds)) {
              const serverDismissed: string[] = notifRes.states.dismissedIds;
              setDismissedNotificationIds((prev) => {
                const merged = Array.from(new Set([...prev, ...serverDismissed]));
                return areStringArraysEqual(prev, merged) ? prev : merged;
              });
            }
            if (notifRes.states.snoozed && typeof notifRes.states.snoozed === 'object') {
              const nextSnoozed: Record<string, string> = notifRes.states.snoozed;
              setSnoozedNotifications((prev) =>
                areStringRecordsEqual(prev, nextSnoozed) ? prev : nextSnoozed
              );
            }
          }
          const taskNotifs = (notifRes?.notifications || []).filter(
            (n: any) =>
              n?.stage === 'tasks' ||
              n?.kind === 'task' ||
              n?.stage === 'material_anomaly' ||
              n?.kind === 'material_anomaly' ||
              n?.stage === 'accessories_readiness' ||
              n?.kind === 'accessories_readiness' ||
              n?.kind === 'daily_production_log' ||
              String(n?.id || '').startsWith('finishing-missing-log-')
          ) as AppNotification[];
          setServerTaskNotifications((prev) => {
            if (
              prev.length === taskNotifs.length &&
              prev.every(
                (item, idx) =>
                  item.id === taskNotifs[idx]?.id &&
                  item.is_read === taskNotifs[idx]?.is_read &&
                  item.urgency === taskNotifs[idx]?.urgency &&
                  item.message === taskNotifs[idx]?.message
              )
            ) {
              return prev;
            }
            return taskNotifs;
          });
        } catch {
          // ignore transient poll errors
        }
      }
    });
  }

  // 1) Cheque alert settings: NEVER polled — fetched strictly ONCE per login session
  //    (and refreshed explicitly only when opening ChequesView or updating settings/payments).
  useEffect(() => {
    if (!currentUserId || !canAccessCheques) {
      chequeAlertsLoadedUserRef.current = null;
      setDueSoonCheques((prev) => (prev.length === 0 ? prev : []));
      return;
    }
    if (chequeAlertsLoadedUserRef.current === currentUserId) {
      return;
    }
    chequeAlertsLoadedUserRef.current = currentUserId;
    void chequeAlertsRunnerRef.current!.run({ force: false });
  }, [currentUserId, canAccessCheques, isStateLoaded]);

  // 2) Notifications polling (/api/notifications/ with ETag/304):
  //    60s when tab is active, slowed to 120s in background tabs so alert sounds keep working,
  //    plus one immediate refresh on visibilitychange -> visible (min 10s cooldown).
  useEffect(() => {
    if (!currentUserId) {
      lastNotifResRef.current = null;
      setServerTaskNotifications((prev) => (prev.length === 0 ? prev : []));
      return;
    }
    return startAdaptivePoll({
      activeIntervalMs: 60_000,
      backgroundIntervalMs: 120_000,
      pauseWhenHidden: false,
      visibilityCooldownMs: 10_000,
      runImmediately: true,
      runner: notifRunnerRef.current!
    });
  }, [currentUserId]);

  // 3) Tasks summary polling (/api/tasks/summary/ with ETag/304):
  //    75s when tab is active, COMPLETELY PAUSED when document.hidden === true,
  //    plus one immediate refresh on visibilitychange -> visible (min 15s cooldown).
  useEffect(() => {
    if (!currentUserId || !canAccessTasks) {
      lastTasksSummaryResRef.current = null;
      tasksCountsRef.current = { personal: 0, delegated: 0, automated: 0 };
      setTasksOpenCount((prev) => (prev === 0 ? prev : 0));
      setTasksActionableCount((prev) => (prev === 0 ? prev : 0));
      setTasksAutomatedCount((prev) => (prev === 0 ? prev : 0));
      return;
    }
    return startAdaptivePoll({
      activeIntervalMs: 75_000,
      pauseWhenHidden: true,
      visibilityCooldownMs: 15_000,
      runImmediately: true,
      runner: tasksSummaryRunnerRef.current!
    });
  }, [currentUserId, canAccessTasks]);

  // 4) Material anomalies summary polling (/api/material-anomalies/?status=open):
  //    90s when tab is active, COMPLETELY PAUSED when document.hidden === true,
  //    plus one immediate refresh on visibilitychange -> visible (min 15s cooldown).
  useEffect(() => {
    if (!currentUserId || !canViewAnomalies) {
      setMaterialAnomalyOpenCount((prev) => (prev === 0 ? prev : 0));
      setMaterialAnomalyCriticalCount((prev) => (prev === 0 ? prev : 0));
      return;
    }
    return startAdaptivePoll({
      activeIntervalMs: 90_000,
      pauseWhenHidden: true,
      visibilityCooldownMs: 15_000,
      runImmediately: true,
      runner: anomaliesRunnerRef.current!
    });
  }, [currentUserId, canViewAnomalies]);
  // Dynamic Role Management
  const addRole = (data: Omit<CustomRole, 'id'>) => {
    const newRole: CustomRole = {
      ...data,
      // حماية الرتب: دور جديد لا يحمل رتبة أعلى من رتبة منشئه.
      rank_level: clampRankToVisible(data.rank_level),
      id: 'role-' + Date.now(),
      users_count: 0,
      created_at: new Date().toISOString()
    };
    setRoles((prev) => [...prev, newRole]);
    api
      .createRole(newRole)
      .then((saved) => {
        setRoles((prev) => prev.map((r) => (r.id === newRole.id ? saved : r)));
        logAction('الصلاحيات', `إنشاء دور وظيفي جديد: ${newRole.name}`);
        addFlashMessage(`تم إنشاء الدور "${newRole.name}" بنجاح`);
      })
      .catch((err) => {
        setRoles((prev) => prev.filter((r) => r.id !== newRole.id));
        addFlashMessage(err.message || 'فشل إنشاء الدور في الباك إند', 'danger');
      });
  };

  const updateRole = (id: string, updates: Partial<CustomRole>) => {
    const previousRoles = [...roles];
    // حماية الرتب: منع رفع الدور إلى رتبة مساوية أو أعلى من رتبة المستخدم الحالي،
    // ومنع تعديل أدوار أعلى من رتبته أصلاً.
    const targetRole = roles.find((r) => r.id === id);
    if (targetRole && !isRankVisibleToActor(targetRole.rank_level)) {
      addFlashMessage('لا تمتلك صلاحية تعديل هذا الدور', 'danger');
      return;
    }
    const safeUpdates: Partial<CustomRole> = {
      ...updates,
      ...(updates.rank_level !== undefined
        ? { rank_level: clampRankToVisible(updates.rank_level) }
        : {})
    };
    setRoles((prev) => prev.map((r) => (r.id === id ? { ...r, ...safeUpdates } : r)));
    api
      .updateRole(id, safeUpdates)
      .then((saved) => {
        setRoles((prev) => prev.map((r) => (r.id === id ? saved : r)));
        logAction('الصلاحيات', `تحديث صلاحيات الدور: ${updates.name || id}`);
        addFlashMessage('تم تحديث الدور الوظيفي بنجاح');
      })
      .catch((err) => {
        setRoles(previousRoles);
        addFlashMessage(err.message || 'فشل تحديث الدور في الباك إند', 'danger');
      });
  };

  const deleteRole = (id: string): { success: boolean; message: string } => {
    const role = roles.find((r) => r.id === id);
    // حماية الرتب: لا يمكن حذف دور أعلى من رتبة المستخدم الحالي.
    if (role && !isRankVisibleToActor(role.rank_level)) {
      return { success: false, message: 'لا تمتلك صلاحية حذف هذا الدور' };
    }
    const roleUsers = users.filter((u) => u.role_id === id);
    if (roleUsers.length > 0) {
      return {
        success: false,
        message: `لا يمكن حذف هذا الدور لوجود ${roleUsers.length} موظف مرتبط به حالياً.`
      };
    }
    const previousRoles = [...roles];
    setRoles((prev) => prev.filter((r) => r.id !== id));
    api
      .deleteRole(id)
      .then(() => {
        logAction('الصلاحيات', `حذف الدور: ${role?.name || id}`);
        addFlashMessage('تم حذف الدور الوظيفي بنجاح');
      })
      .catch((err) => {
        setRoles(previousRoles);
        addFlashMessage(err.message || 'فشل حذف الدور من الباك إند', 'danger');
      });
    return { success: true, message: 'تم الحذف بنجاح' };
  };

  // Permission Resolver

  const ctxWithPerms: any = { ...baseCtx, ...permHelpers, addRole, updateRole, deleteRole };
  const designActions = buildDesignActions(ctxWithPerms);
  const { addDesignModel, cloneDesignModel, updateModelPlan, updateModelNotesAndTarget, updateDesignModelBasicInfo, addModelRequirement, deleteModelRequirement, addModelAccessory, deleteModelAccessory, issueFabricToCutting, returnFabricFromCutting, deleteDesignModel } = designActions;
  const fullCtx: any = { ...ctxWithPerms, ...designActions };
  const { addFabricOrColor, recordTransaction, exportWarehouseInventoryCsv, updateColorPrice, updateFabricColorDetails, updateFabricDetails, addAccessoryType, addAccessoryItem, updateAccessoryItem, deleteAccessoryItem, markAccessoryWithdrawn, recordAccessoryTransaction, exportAccessoryInventoryCsv, issueModelAccessories, addPurchaseRequest, updatePurchaseRequest, deletePurchaseRequest, markPurchaseRequestPurchased, exportPurchaseRequestsCsv } = buildWarehouseActions(fullCtx);
  const { addCuttingRecord, updateCuttingRecord, deleteCuttingRecord, finishCuttingToQC, exportCuttingCsv, recordQCData, saveQCMatrix, recordQCStageCount, finishQCApproval, exportQcCsv } = buildCuttingQcActions(fullCtx);
  const { modelCodeOf, exportDesignModelsCsv, exportFabricTransactionsCsv, exportAccessoryTransactionsCsv, exportProductionWarehouseCsv, exportPrintDispatchesCsv, exportSewingDispatchesCsv, exportAssemblyPackagingCsv, exportPackagingMaterialsCsv, exportSuppliersCsv, exportWorkshopsCsv, exportAuditLogsCsv, buildHRSectionsSheets, exportHRSectionsZip, exportFullBackupZip } = buildExportActions(fullCtx);
  const { addPrintDispatch, updateDispatchStatus, skipPrintToSewing, dispatchModelToSewing, receiveModelFromSewing, finishSewingToQC, finishQCToProduction } = buildPrintSewingActions(fullCtx);
  const { setPackagingStep, startFinishing, receiveFinishing, skipFinishing, patchFinishingRecordLocal, patchAssemblyStageRecordLocal, startIroning, receiveIroning, skipIroning, ASSEMBLY_STAGE_STATUS_MAP, ASSEMBLY_STAGE_NEXT_STATUS_MAP, startAssemblyStage, receiveAssemblyStage, savePackagingMaterialRule, deletePackagingMaterialRule, recordPackagingMaterialTransaction } = buildAssemblyActions(fullCtx);
  const { addSizeDef, addSupplier, updateSizeDef, deleteSizeDef, updateSupplier, deleteSupplier, addWorkshop, updateWorkshop, deleteWorkshop, addFactory, updateFactory, deleteFactory, addUser, toggleUserActive, updateUserPermissionsAndPassword, deleteUser, markNotificationRead, dismissNotification, snoozeNotification, clearSnoozedNotifications } = buildSettingsUsersActions(fullCtx);

  const toggleModelAccessoriesReady = useCallback(
    async (modelId: string, ready?: boolean): Promise<DesignModel | null> => {
      try {
        const updated = await api.toggleAccessoriesReady(modelId, ready);
        if (updated && updated.id) {
          setModels((prev) => prev.map((m) => (m.id === updated.id ? { ...m, ...updated } : m)));
        }
        addFlashMessage(
          updated?.accessories_ready_for_sewing
            ? `تم تأكيد جاهزية إكسسوارات الموديل ${updated.model_code || ''} للمكن بنجاح`
            : `تم إلغاء تأكيد جاهزية إكسسوارات الموديل ${updated?.model_code || ''}`
        );
        refreshState();
        return updated || null;
      } catch (err: any) {
        addFlashMessage(err?.message || 'تعذر تحديث حالة جاهزية الإكسسوارات للموديل', 'danger');
        return null;
      }
    },
    [addFlashMessage, refreshState]
  );

  const effectiveNotificationPermissions = useMemo<NotificationPermissionsMap>(() => {
    const isSudo =
      Boolean(currentUser?.is_sudo) || currentUser?.username?.toLowerCase() === 'sudo';
    if (isSudo) return ALL_ENABLED_NOTIFICATION_PERMISSIONS;

    const matchedRole = currentUser
      ? roles.find((r) => r.id === currentUser.role_id || r.name === currentUser.role)
      : undefined;

    let base: NotificationPermissionsMap;
    if (
      matchedRole?.notification_permissions &&
      typeof matchedRole.notification_permissions === 'object' &&
      ALL_NOTIFICATION_PERMISSION_KEYS.some((k) => k in (matchedRole.notification_permissions as any))
    ) {
      base = normalizeNotificationPermissions(matchedRole.notification_permissions);
    } else if (
      currentUser?.effective_notification_permissions &&
      typeof currentUser.effective_notification_permissions === 'object'
    ) {
      base = normalizeNotificationPermissions(currentUser.effective_notification_permissions);
    } else {
      base = deriveDefaultNotificationsFromRolePerms(getUserPermissionsObject());
    }

    const customOverrides = currentUser?.custom_notification_permissions;
    if (customOverrides && typeof customOverrides === 'object') {
      const merged = { ...base };
      ALL_NOTIFICATION_PERMISSION_KEYS.forEach((k) => {
        if (customOverrides[k] !== undefined && customOverrides[k] !== null) {
          merged[k] = Boolean(customOverrides[k]);
        }
      });
      return merged;
    }
    return base;
  }, [currentUser, roles, getUserPermissionsObject]);

  const canReceiveNotification = useCallback(
    (key: NotificationPermissionKey): boolean => {
      const isSudo =
        Boolean(currentUser?.is_sudo) || currentUser?.username?.toLowerCase() === 'sudo';
      if (isSudo) return true;
      return Boolean(effectiveNotificationPermissions[key]);
    },
    [currentUser, effectiveNotificationPermissions]
  );

  const setLocalMaterialAnomalyCounts = useCallback(
    (openCount: number, criticalCount?: number) => {
      setMaterialAnomalyOpenCount(Math.max(0, Number(openCount || 0)));
      if (criticalCount !== undefined) {
        setMaterialAnomalyCriticalCount(Math.max(0, Number(criticalCount || 0)));
      }
    },
    []
  );

  const canViewNotificationStage = useCallback(
    (stage?: AppNotification['stage'] | string, permissionKey?: string, notif?: Partial<AppNotification>): boolean => {
      const isSudo =
        Boolean(currentUser?.is_sudo) || currentUser?.username?.toLowerCase() === 'sudo';
      if (isSudo) return true;

      const channel = resolveNotificationChannelFromEvent({
        id: String(notif?.id || ''),
        stage: (stage || '') as AppNotification['stage'],
        kind: notif?.kind,
        notification_channel: notif?.notification_channel
      });
      if (channel) {
        if (!canReceiveNotification(channel)) return false;
        if (channel === 'notif_material_anomalies') return canViewMaterialAnomalies();
        if (channel === 'notif_accessory_gate_override') return canConfirmAccessoriesReady();
        if (channel === 'notif_delegated_tasks') return canAccessTasksHub();
        return true;
      }

      const key = String(permissionKey || '').trim();
      const stg = String(stage || '').trim();
      if (stg === 'material_anomaly' || key === 'material_anomaly_alerts' || key === 'material_anomaly_resolve') {
        return canViewMaterialAnomalies() && canReceiveNotification('notif_material_anomalies');
      }
      if (stg === 'accessories_readiness' || key === 'confirm_accessories_ready') {
        return canConfirmAccessoriesReady() && canReceiveNotification('notif_accessory_gate_override');
      }
      if (stg === 'tasks' || key === 'tasks') return canAccessTasksHub();
      if (stg === 'printing' || key === 'printing') return hasPermission('printing');
      if (stg === 'sewing' || key === 'sewing') return hasPermission('sewing');
      if (stg === 'dest' || stg === 'dozens' || key === 'dozens_packing') {
        return canAccessDozensPacking() || hasAssemblyPackagingAccess();
      }
      if (
        stg === 'finishing' ||
        stg === 'ironing' ||
        stg === 'packaging' ||
        stg === 'materials' ||
        key === 'assembly_packaging'
      ) {
        return hasAssemblyPackagingAccess();
      }
      if (key === 'hr' || stg === 'hr') return canManageHR();
      if (stg === 'accounting_cheques') {
        return canAccessAccountingCustomers();
      }
      if (key === 'accounting' || stg === 'accounting') {
        return canAccessAccounting();
      }
      if (key === 'finished_goods_warehouse' || stg === 'finished_goods') {
        return canAccessFinishedGoodsWarehouse();
      }
      if (key === 'executive_dashboard' || stg === 'executive') {
        return canAccessExecutiveDashboard();
      }
      if (key) {
        return hasPermission(key as SystemSectionKey);
      }
      return false;
    },
    [
      currentUser,
      roles,
      canReceiveNotification,
      canAccessTasksHub,
      hasPermission,
      canAccessDozensPacking,
      hasAssemblyPackagingAccess,
      canManageHR,
      canAccessAccounting,
      canAccessAccountingCustomers,
      canAccessFinishedGoodsWarehouse,
      canAccessExecutiveDashboard,
      canViewMaterialAnomalies,
      canConfirmAccessoriesReady
    ]
  );

  const appNotifications = useMemo<AppNotification[]>(() => {
    const built = buildAppNotifications({
      printDispatches,
      sewingDispatches,
      finishingRecords,
      assemblyStageRecords,
      packagingMaterialRules,
      models,
      readNotificationIds,
      dueSoonCheques,
      chequeAlertDaysBefore,
      canViewStage: (stage) => canViewNotificationStage(stage),
      canReceiveNotification
    });
    if (!serverTaskNotifications.length) return built;
    const seen = new Set(built.map((n) => n.id));
    const merged = [...built];
    serverTaskNotifications.forEach((tn) => {
      if (!seen.has(tn.id)) {
        merged.unshift({
          ...tn,
          is_read: Boolean(tn.is_read) || readNotificationIds.includes(tn.id)
        });
      }
    });
    return merged;
  }, [
    printDispatches,
    sewingDispatches,
    finishingRecords,
    assemblyStageRecords,
    packagingMaterialRules,
    models,
    readNotificationIds,
    dueSoonCheques,
    chequeAlertDaysBefore,
    serverTaskNotifications,
    canViewNotificationStage,
    canReceiveNotification
  ]);

  const dismissedSet = useMemo(() => new Set(dismissedNotificationIds), [dismissedNotificationIds]);

  const visibleAppNotifications = useMemo<AppNotification[]>(() => {
    const now = Date.now();
    return appNotifications.filter((notif) => {
      if (dismissedSet.has(notif.id)) return false;
      const until = snoozedNotifications[notif.id];
      if (until && new Date(until).getTime() > now) return false;
      return canViewNotificationStage(notif.stage, notif.permission_key, notif);
    });
  }, [appNotifications, dismissedSet, snoozedNotifications, canViewNotificationStage]);

  const dismissAllNotifications = useCallback(() => {
    const keysToDismiss = visibleAppNotifications.map((n) => n.id).filter(Boolean);
    setReadNotificationIds((prev) => Array.from(new Set([...prev, ...keysToDismiss])));
    setDismissedNotificationIds((prev) => {
      const merged = Array.from(new Set([...prev, ...keysToDismiss]));
      try {
        const storageKey = currentUser?.id
          ? `joneer_dismissed_notifications_${currentUser.id}`
          : 'joneer_dismissed_notifications';
        localStorage.setItem(storageKey, JSON.stringify(merged.slice(-500)));
      } catch {
        // ignore storage errors
      }
      return merged;
    });
    setServerTaskNotifications([]);
    api
      .dismissAllNotifications(keysToDismiss)
      .then((res) => {
        if (res && Array.isArray(res.readIds)) {
          setReadNotificationIds(res.readIds);
        }
        if (res && Array.isArray(res.dismissedIds)) {
          setDismissedNotificationIds((prev) => {
            const merged = Array.from(new Set([...prev, ...res.dismissedIds]));
            try {
              const storageKey = currentUser?.id
                ? `joneer_dismissed_notifications_${currentUser.id}`
                : 'joneer_dismissed_notifications';
              localStorage.setItem(storageKey, JSON.stringify(merged.slice(-500)));
            } catch {
              // ignore
            }
            return merged;
          });
        }
      })
      .catch(() => {});
  }, [visibleAppNotifications, currentUser?.id]);

  const unreadNotificationsCount = useMemo(() => {
    return visibleAppNotifications.filter((n) => !n.is_read || n.urgency === 'overdue' || n.urgency === 'critical').length;
  }, [visibleAppNotifications]);

  /** عدد التنبيهات المؤجلة حالياً (تأجيل لم ينتهِ بعد) — لعرض زر «استعادة». */
  const snoozedNotificationsCount = useMemo(() => {
    const now = Date.now();
    return appNotifications.filter((n) => {
      if (dismissedSet.has(n.id)) return false;
      if (!canViewNotificationStage(n.stage, n.permission_key)) return false;
      const until = snoozedNotifications[n.id];
      return Boolean(until) && new Date(until as string).getTime() > now;
    }).length;
  }, [appNotifications, dismissedSet, snoozedNotifications, canViewNotificationStage]);

  return (
    <AppContext.Provider
      value={{
        currentUser,
        setCurrentUser,
        login,
        logout,
        refreshState,
        refreshData: refreshState,
        isLoadingState,
        isInitialStateLoading,
        stateLoadError,
        isStateLoaded,
        isAwaitingInitialPermissions,
        archivedModelsCount,
        archivedWindowDays,
        isArchivedLoaded,
        isLoadingArchived,
        ensureArchivedModelsLoaded,
        globalSettings,
        updateGlobalSettings,
        formatSupplierWhatsappMessage,
        openWhatsAppOrder,
        users,
        onlineUsers,
        roles,
        auditLogs,
        sizeDefs,
        suppliers,
        workshops,
        factories,
        fabrics,
        fabricColors,
        fabricTransactions,
        models,
        requirements,
        accessories,
        modelAccessories: accessories,
        cuttingRecords,
        qcRecords,
        printDispatches,
        sewingDispatches,
        packagingRequirements,
        modelSecondaryRequirements,
        finishingRecords,
        assemblyStageRecords,
        workshopEvaluations,
        submitWorkshopEvaluation,
        packagingMaterialRules,
        savePackagingMaterialRule,
        recordPackagingMaterialTransaction,
        deletePackagingMaterialRule,
        appNotifications: visibleAppNotifications,
        unreadNotificationsCount,
        dueSoonCheques,
        chequeAlertCount: dueSoonCheques.length,
        chequeAlertDaysBefore,
        refreshChequeAlerts,
        markNotificationRead,
        dismissNotification,
        dismissAllNotifications,
        snoozeNotification,
        clearSnoozedNotifications,
        snoozedNotificationsCount,
        flashMessages,
        addFlashMessage,
        removeFlashMessage,
        addRole,
        updateRole,
        deleteRole,
        hasPermission,
        hasSpecificPermission,
        getEffectiveDelegatablePermissions,
        canDelegatePermission,
        getRoleEnabledPermissionKeys,
        isRoleAssignable,
        getCreatedDescendants,
        hasAssemblyPackagingAccess,
        canManagePermissions,
        canManageUsers,
        canManageSuppliers,
        canManageSizes,
        canViewAuditLogs,
        canViewGlobalSettings,
        canEditHeaderSettings,
        canEditMessageTemplates,
        canAccessSettings,
        canManageHR,
        currentUserRank,
        visibleRankLevels,
        visibleRankOptions,
        rankLabelFor,
        canAccessHRSection,
        canAccessReadinessStage,
        canAccessAnyReadiness,
        canViewPreviousModels,
        canCustomizeNavigation,
        canRollbackModelStage,
        canAccessModelSecondaryRequirements,
        canAccessDozensPacking,
        canAccessFinishedGoodsWarehouse,
        canManageFinishedGoodsPrices,
        canViewFinishedGoodsPrices,
        canManageFactories,
        canAccessAccountingCustomers,
        canAccessAccountingInvoices,
        canCancelAccountingInvoice,
        canManageAccountingAdmin,
        canAccessAccounting,
        canAccessExecutiveDashboard,
        canAccessTasksPersonal,
        canAccessTasksAutomated,
        canAccessTasksDelegated,
        canDelegateTasks,
        canRequireTaskApproval,
        isCurrentUserSudo,
        canAccessTasksHub,
        tasksOpenCount,
        tasksActionableCount,
        tasksAutomatedCount,
        refreshTasksSummary,
        syncDelegatedTaskHoldInModels,
        updateLocalTasksBadgeCounts,
        canViewMaterialAnomalies,
        canResolveMaterialAnomalies,
        canConfirmAccessoriesReady,
        canPerformFabricCycleCount,
        canPerformAccessoryCycleCount,
        materialAnomalyOpenCount,
        materialAnomalyCriticalCount,
        setLocalMaterialAnomalyCounts,
        refreshMaterialAnomalySummary,
        effectiveNotificationPermissions,
        canReceiveNotification,
        canViewModelCostingProfitability,
        uiPreferences,
        setSidebarCollapsed,
        updateUiPreferences,
        canAddDesignNotes,
        canAddCuttingNotes,
        canAddQCBeforePrintNotes,
        canAddQCAfterPrintNotes,
        canAddSewingNotes,
        canAddPrintingNotes,
        canViewFabricPrices,
        canEditFabricPrices,
        canViewAccessoryPrices,
        canEditAccessoryPrices,
        canViewPrintingPrices,
        canEditPrintingPrices,
        canViewPrintingCosts,
        canEditPrintingCosts,
        canViewSewingPrices,
        canEditSewingPrices,
        canViewAssemblyPrices,
        canEditAssemblyPrices,
        canSendWhatsApp,
        canSendMessages,
        internalMessages,
        unreadMessagesCount,
        sendInternalMessage,
        markMessageRead,
        addFabricOrColor,
        recordTransaction,
        exportWarehouseInventoryCsv,
        updateColorPrice,
        updateFabricColorDetails,
        updateFabricDetails,
        accessoryTypes,
        accessoryItems,
        accessoryTransactions,
        addAccessoryType,
        addAccessoryItem,
        updateAccessoryItem,
        deleteAccessoryItem,
        recordAccessoryTransaction,
        exportAccessoryInventoryCsv,
        markAccessoryWithdrawn,
        issueModelAccessories,
        purchaseRequests,
        addPurchaseRequest,
        updatePurchaseRequest,
        deletePurchaseRequest,
        markPurchaseRequestPurchased,
        exportPurchaseRequestsCsv,
        addDesignModel,
        cloneDesignModel,
        updateModelPlan,
        updateModelNotesAndTarget,
        updateDesignModelBasicInfo,
        addModelRequirement,
        deleteModelRequirement,
        addModelAccessory,
        deleteModelAccessory,
        issueFabricToCutting,
        returnFabricFromCutting,
        deleteDesignModel,
        addCuttingRecord,
        updateCuttingRecord,
        deleteCuttingRecord,
        finishCuttingToQC,
        exportCuttingCsv,
        getModelParts,
        normalizePartKey,
        getModelColorList,
        getModelSizeList,
        recordQCData,
        addQCRecord: recordQCData,
        saveQCMatrix,
        recordQCStageCount,
        finishQCApproval,
        exportQcCsv,
        exportDesignModelsCsv,
        exportFabricTransactionsCsv,
        exportAccessoryTransactionsCsv,
        exportProductionWarehouseCsv,
        exportPrintDispatchesCsv,
        exportSewingDispatchesCsv,
        exportAssemblyPackagingCsv,
        exportPackagingMaterialsCsv,
        exportSuppliersCsv,
        exportWorkshopsCsv,
        exportAuditLogsCsv,
        exportFullBackupZip,
        exportHRSectionsZip,
        addPrintDispatch,
        updateDispatchStatus,
        skipPrintToSewing,
        dispatchModelToSewing,
        toggleModelAccessoriesReady,
        receiveModelFromSewing,
        finishSewingToQC,
        finishQCToProduction,
        getPackagingRequirement,
        getModelSecondaryRequirement,
        updateModelSecondaryRequirement,
        setPackagingStep,
        startFinishing,
        receiveFinishing,
        skipFinishing,
        patchFinishingRecordLocal,
        patchAssemblyStageRecordLocal,
        startAssemblyStage,
        receiveAssemblyStage,
        startIroning,
        receiveIroning,
        skipIroning,
        getPartStages,
        isPackagingReady,
        addSizeDef,
        updateSizeDef,
        deleteSizeDef,
        addSupplier,
        updateSupplier,
        deleteSupplier,
        addWorkshop,
        updateWorkshop,
        deleteWorkshop,
        addFactory,
        updateFactory,
        deleteFactory,
        addUser,
        toggleUserActive,
        updateUserPermissionsAndPassword,
        deleteUser,
        logAction,
        addModelTimelineEvent
      }}
    >
      {children}
    </AppContext.Provider>
  );
};

export const useApp = () => {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error('useApp must be used within an AppProvider');
  }
  return context;
};