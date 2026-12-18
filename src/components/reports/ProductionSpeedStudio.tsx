import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Award,
  BarChart3,
  Building2,
  Calendar,
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  Flame,
  Gauge,
  Layers,
  LineChart as LineChartIcon,
  Loader2,
  Pencil,
  Plus,
  Printer,
  Save,
  Trash2,
  TrendingDown,
  TrendingUp,
  Users,
  X
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  LabelList,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from 'recharts';
import { api } from '../../api/client';
import { useApp } from '../../context/AppContext';
import { useTheme } from '../../context/ThemeContext';
import { datedFileName, exportCsv } from '../../utils/exportExcel';
import { toLatinDigits } from '../../utils/latinDigits';
import {
  escapeHtml,
  logClientPrintAction,
  openUnifiedPrintWindow,
  renderSignatureBar
} from '../../utils/printShared';
import {
  fetchWithCache,
  getCached,
  invalidateCache,
  isCacheStale
} from '../../utils/viewDataCache';
import type {
  ProductionSpeedChartMode,
  ProductionSpeedDepartmentKey,
  ProductionSpeedGranularityKey,
  ProductionSpeedPeriodKey,
  ProductionSpeedResponse,
  ProductionSpeedUnitKey,
  SavedProductionSpeedMonitor
} from '../../types';
import {
  getSeriesColor,
  SavedMonitorsMultiPicker,
  SPEED_DEPARTMENT_MAP,
  SPEED_DEPARTMENTS,
  SPEED_GRANULARITY_OPTIONS,
  SPEED_PERIOD_OPTIONS,
  SPEED_UNIT_OPTIONS,
  SpeedSingleSelect,
  StageTaskMultiPicker,
  WORKER_TRACKED_DEPTS,
  WorkerMultiPicker
} from './SpeedCustomDropdowns';

const SPEED_SWR_TTL_MS = 45_000;

const numberFormatter = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const fmt = (value: number | null | undefined): string =>
  toLatinDigits(numberFormatter.format(Number(value || 0)));

const defaultCustomDates = (): { from: string; to: string } => {
  const pad = (v: number) => String(v).padStart(2, '0');
  const toIso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const today = new Date();
  const start = new Date(today.getFullYear(), today.getMonth(), 1);
  return { from: toIso(start), to: toIso(today) };
};

const normalizeLegacyUnit = (raw?: string): ProductionSpeedUnitKey => {
  const u = String(raw || 'piece').toLowerCase();
  if (u === 'pieces' || u === 'piece') return 'piece';
  if (u === 'sets' || u === 'set') return 'set';
  if (u === 'models' || u === 'model') return 'model';
  if (u === 'dozens' || u === 'dozen') return 'dozen';
  return 'piece';
};

const normalizeLegacyDept = (raw?: string): ProductionSpeedDepartmentKey => {
  const d = String(raw || 'cutting').toLowerCase();
  if (d === 'packing') return 'packaging';
  if (d === 'dest') return 'dozens';
  if (d in SPEED_DEPARTMENT_MAP) return d as ProductionSpeedDepartmentKey;
  return 'cutting';
};

const generateMonitorId = (): string =>
  `spd-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

interface MonitorModalForm {
  name: string;
  department: ProductionSpeedDepartmentKey;
  unit: ProductionSpeedUnitKey;
  period: ProductionSpeedPeriodKey;
  granularity: ProductionSpeedGranularityKey;
  brand: string;
  workers: string[];
  custom_date_from: string;
  custom_date_to: string;
}

const DEFAULT_MODAL_FORM: MonitorModalForm = {
  name: '',
  department: 'finishing',
  unit: 'piece',
  period: '30d',
  granularity: 'daily',
  brand: '',
  workers: [],
  custom_date_from: '',
  custom_date_to: ''
};

interface ActiveSeriesDef {
  key: string;
  dataKey: string;
  label: string;
  color: string;
  kind: 'total' | 'department' | 'worker';
  workerKey?: string;
}

/* ------------------------------------------------------------------ */
/* Collision-Free Bar Label Calculator                                 */
/* ------------------------------------------------------------------ */

function computeCollisionFreeLabelIndices(
  values: number[],
  slotPx: number,
  minLabelWidthPx: number
): Set<number> {
  const allowed = new Set<number>();
  if (values.length === 0) return allowed;

  // If every single bucket comfortably fits a horizontal label, show all non-zero bars
  if (values.length <= 12 && slotPx >= minLabelWidthPx) {
    values.forEach((v, i) => {
      if (v > 0) allowed.add(i);
    });
    return allowed;
  }

  // Otherwise greedily place labels prioritized by value (so global & local peaks ALWAYS show)
  // with a strict mathematical minimum horizontal distance guarantee so labels NEVER touch.
  const minGapPx = minLabelWidthPx + 10;
  const candidates = values
    .map((v, idx) => ({ v, idx }))
    .filter((x) => x.v > 0)
    .sort((a, b) => b.v - a.v);

  const chosen: number[] = [];
  for (const cand of candidates) {
    const collides = chosen.some((existingIdx) => Math.abs(existingIdx - cand.idx) * slotPx < minGapPx);
    if (!collides) {
      chosen.push(cand.idx);
      allowed.add(cand.idx);
    }
  }
  return allowed;
}

/* ------------------------------------------------------------------ */
/* Main Component: ProductionSpeedStudio                               */
/* ------------------------------------------------------------------ */

export const ProductionSpeedStudio: React.FC<{
  refreshTick?: number;
  onOpenUnifiedModelCard?: (modelId: string) => void;
}> = ({ refreshTick = 0, onOpenUnifiedModelCard }) => {
  const {
    currentUser,
    uiPreferences,
    updateUiPreferences,
    factories,
    globalSettings,
    addFlashMessage,
    logAction
  } = useApp();
  const { isDark } = useTheme();

  const userStorageId = currentUser?.id || currentUser?.username || 'anon';
  const monitorsStorageKey = `joneer_production_speed_monitors_${userStorageId}`;
  const migrationStorageKey = `joneer_production_speed_migrated_${userStorageId}`;

  /* ------------------- Saved Monitors Persistence ------------------- */
  const [monitors, setMonitors] = useState<SavedProductionSpeedMonitor[]>(() => {
    const fromPrefs = uiPreferences?.production_speed_monitors;
    if (Array.isArray(fromPrefs) && fromPrefs.length > 0) return fromPrefs;
    try {
      const raw = localStorage.getItem(monitorsStorageKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {
      // ignore storage errors
    }
    return [];
  });
  const [monitorsHydrating, setMonitorsHydrating] = useState(false);

  // Sync from server ui_preferences if loaded after initial mount
  useEffect(() => {
    const serverList = uiPreferences?.production_speed_monitors;
    if (Array.isArray(serverList) && serverList.length > 0) {
      setMonitors((prev) => {
        if (JSON.stringify(prev) === JSON.stringify(serverList)) return prev;
        try {
          localStorage.setItem(monitorsStorageKey, JSON.stringify(serverList));
        } catch {
          // ignore
        }
        return serverList;
      });
    }
  }, [uiPreferences?.production_speed_monitors, monitorsStorageKey]);

  const persistMonitors = useCallback(
    async (nextMonitors: SavedProductionSpeedMonitor[]) => {
      setMonitors(nextMonitors);
      try {
        localStorage.setItem(monitorsStorageKey, JSON.stringify(nextMonitors));
        localStorage.setItem(migrationStorageKey, '1');
      } catch {
        // ignore
      }
      if (currentUser) {
        await updateUiPreferences({ production_speed_monitors: nextMonitors });
      }
    },
    [monitorsStorageKey, migrationStorageKey, currentUser, updateUiPreferences]
  );

  // Automatic one-time migration from legacy ReportVelocityMonitor rows if user has 0 new monitors
  useEffect(() => {
    if (!currentUser) return;
    if (monitors.length > 0) return;
    let alreadyMigrated = false;
    try {
      alreadyMigrated = localStorage.getItem(migrationStorageKey) === '1';
    } catch {
      alreadyMigrated = false;
    }
    if (alreadyMigrated) return;

    let cancelled = false;
    setMonitorsHydrating(true);
    api
      .getVelocityMonitors(false)
      .then((res) => {
        if (cancelled) return;
        const legacy = res?.monitors || [];
        if (legacy.length > 0) {
          const migrated: SavedProductionSpeedMonitor[] = legacy.map((m) => ({
            id: `legacy-${m.id}`,
            name: m.raw_title || m.title || SPEED_DEPARTMENT_MAP[normalizeLegacyDept(m.department)]?.label || 'مراقبة',
            department: normalizeLegacyDept(m.department),
            unit: normalizeLegacyUnit(m.unit),
            period: (m.period as ProductionSpeedPeriodKey) || '30d',
            granularity: (m.granularity as ProductionSpeedGranularityKey) || 'daily',
            brand: m.brand_name || '',
            workers: [],
            stage_tasks: [],
            custom_date_from: m.custom_date_from || '',
            custom_date_to: m.custom_date_to || ''
          }));
          void persistMonitors(migrated);
        } else {
          try {
            localStorage.setItem(migrationStorageKey, '1');
          } catch {
            // ignore
          }
        }
      })
      .catch(() => {
        // non-fatal
      })
      .finally(() => {
        if (!cancelled) setMonitorsHydrating(false);
      });
    return () => {
      cancelled = true;
    };
  }, [currentUser, monitors.length, migrationStorageKey, persistMonitors]);

  /* ---------------------- Active Filter State ----------------------- */
  const [selectedMonitorIds, setSelectedMonitorIds] = useState<string[]>(() =>
    monitors.length > 0 ? [monitors[0].id] : []
  );

  // Ensure selectedMonitorIds stays valid as monitors load/change
  useEffect(() => {
    if (monitors.length === 0) {
      setSelectedMonitorIds([]);
      return;
    }
    setSelectedMonitorIds((prev) => {
      const validIds = new Set(monitors.map((m) => m.id));
      const kept = prev.filter((id) => validIds.has(id));
      return kept.length > 0 ? kept : [monitors[0].id];
    });
  }, [monitors]);

  const activeMonitors = useMemo(() => {
    const byId = new Map(monitors.map((m) => [m.id, m]));
    return selectedMonitorIds
      .map((id) => byId.get(id))
      .filter((m): m is SavedProductionSpeedMonitor => Boolean(m));
  }, [monitors, selectedMonitorIds]);

  const singleMonitor = activeMonitors.length === 1 ? activeMonitors[0] : null;

  const [unit, setUnit] = useState<ProductionSpeedUnitKey>('piece');
  const [period, setPeriod] = useState<ProductionSpeedPeriodKey>('30d');
  const [granularity, setGranularity] = useState<ProductionSpeedGranularityKey>('daily');
  const [customFrom, setCustomFrom] = useState<string>('');
  const [customTo, setCustomTo] = useState<string>('');
  const [brand, setBrand] = useState<string>('');
  const [selectedWorkers, setSelectedWorkers] = useState<string[]>([]);
  const [selectedStageTasks, setSelectedStageTasks] = useState<string[]>([]);
  const [splitAllWorkers, setSplitAllWorkers] = useState<boolean>(false);
  const [chartMode, setChartMode] = useState<ProductionSpeedChartMode>('grouped');
  const [selectedBucketKey, setSelectedBucketKey] = useState<string | null>(null);
  const [drilldownOpen, setDrilldownOpen] = useState<boolean>(true);
  const [savingMonitorConfig, setSavingMonitorConfig] = useState<boolean>(false);

  // Apply single saved monitor defaults whenever the user switches to a single monitor
  const lastAppliedSingleIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!singleMonitor) {
      lastAppliedSingleIdRef.current = null;
      return;
    }
    if (lastAppliedSingleIdRef.current === singleMonitor.id) return;
    lastAppliedSingleIdRef.current = singleMonitor.id;
    setUnit(singleMonitor.unit || 'piece');
    setPeriod(singleMonitor.period || '30d');
    setGranularity(singleMonitor.granularity || 'daily');
    setCustomFrom(singleMonitor.custom_date_from || '');
    setCustomTo(singleMonitor.custom_date_to || '');
    setBrand(singleMonitor.brand || '');
    setSelectedWorkers(singleMonitor.workers || []);
    setSelectedStageTasks(singleMonitor.stage_tasks || []);
    setSplitAllWorkers(false);
    setSelectedBucketKey(null);
  }, [singleMonitor]);

  const activeDepartments = useMemo<ProductionSpeedDepartmentKey[]>(() => {
    const list: ProductionSpeedDepartmentKey[] = [];
    activeMonitors.forEach((m) => {
      if (!list.includes(m.department)) list.push(m.department);
    });
    return list;
  }, [activeMonitors]);

  const hasWorkerTrackedDept = useMemo(
    () => activeDepartments.some((d) => WORKER_TRACKED_DEPTS.has(d)),
    [activeDepartments]
  );

  // Detect unsaved changes relative to single selected monitor
  const hasUnsavedMonitorChanges = useMemo(() => {
    if (!singleMonitor) return false;
    const normArr = (a?: string[]) => [...(a || [])].sort().join('|');
    return (
      singleMonitor.unit !== unit ||
      singleMonitor.period !== period ||
      singleMonitor.granularity !== granularity ||
      (singleMonitor.brand || '') !== (brand || '') ||
      normArr(singleMonitor.workers) !== normArr(selectedWorkers) ||
      normArr(singleMonitor.stage_tasks) !== normArr(selectedStageTasks) ||
      (period === 'custom' &&
        ((singleMonitor.custom_date_from || '') !== customFrom ||
          (singleMonitor.custom_date_to || '') !== customTo))
    );
  }, [
    singleMonitor,
    unit,
    period,
    granularity,
    brand,
    selectedWorkers,
    selectedStageTasks,
    customFrom,
    customTo
  ]);

  /* ---------------------- Fetch Analytics Data ---------------------- */
  const [data, setData] = useState<ProductionSpeedResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [revalidating, setRevalidating] = useState<boolean>(false);
  const [error, setError] = useState<string>('');

  const loadAnalytics = useCallback(
    async (force = false) => {
      if (activeDepartments.length === 0) {
        setData(null);
        setLoading(false);
        return;
      }
      const params = {
        departments: activeDepartments,
        period,
        date_from: period === 'custom' ? customFrom || undefined : undefined,
        date_to: period === 'custom' ? customTo || undefined : undefined,
        granularity,
        unit,
        brand: brand || undefined,
        workers: hasWorkerTrackedDept && selectedWorkers.length > 0 ? selectedWorkers : undefined,
        stage_tasks: selectedStageTasks.length > 0 ? selectedStageTasks : undefined
      };
      const cacheKey = `reports:velocity:speed:${JSON.stringify(params)}`;
      const cached = getCached<ProductionSpeedResponse>(cacheKey);

      if (cached) {
        setData(cached.data);
        setLoading(false);
        if (!force && !isCacheStale(cacheKey, SPEED_SWR_TTL_MS)) {
          return;
        }
        setRevalidating(true);
      } else {
        setLoading(true);
      }
      setError('');
      try {
        const res = await fetchWithCache(cacheKey, () => api.getProductionSpeedReport(params), {
          force
        });
        setData(res);
      } catch (err) {
        if (!cached) {
          setError(
            err instanceof Error ? err.message : 'تعذّر تحميل بيانات الإنتاج والسرعة.'
          );
        }
      } finally {
        setLoading(false);
        setRevalidating(false);
      }
    },
    [
      activeDepartments,
      period,
      customFrom,
      customTo,
      granularity,
      unit,
      brand,
      hasWorkerTrackedDept,
      selectedWorkers,
      selectedStageTasks
    ]
  );

  useEffect(() => {
    void loadAnalytics(refreshTick > 0);
  }, [loadAnalytics, refreshTick]);

  // Clear selected day bucket when query filters change
  useEffect(() => {
    setSelectedBucketKey(null);
  }, [activeDepartments, period, customFrom, customTo, granularity, unit, brand, selectedWorkers, selectedStageTasks]);

  /* ---------------------- Modal Add / Edit State -------------------- */
  const [modalOpen, setModalOpen] = useState(false);
  const [editingMonitor, setEditingMonitor] = useState<SavedProductionSpeedMonitor | null>(null);
  const [modalForm, setModalForm] = useState<MonitorModalForm>({ ...DEFAULT_MODAL_FORM });
  const [modalWorkers, setModalWorkers] = useState<
    ProductionSpeedResponse['available_workers']
  >([]);
  const [modalWorkersLoading, setModalWorkersLoading] = useState(false);
  const [modalSaving, setModalSaving] = useState(false);

  // Fetch available workers for the modal's chosen department when worker-tracked
  useEffect(() => {
    if (!modalOpen) return;
    if (!WORKER_TRACKED_DEPTS.has(modalForm.department)) {
      setModalWorkers([]);
      return;
    }
    let cancelled = false;
    setModalWorkersLoading(true);
    api
      .getProductionSpeedReport({
        departments: [modalForm.department],
        period: '30d',
        granularity: 'daily',
        unit: 'piece'
      })
      .then((res) => {
        if (!cancelled) setModalWorkers(res?.available_workers || []);
      })
      .catch(() => {
        if (!cancelled) setModalWorkers([]);
      })
      .finally(() => {
        if (!cancelled) setModalWorkersLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [modalOpen, modalForm.department]);

  const openAddModal = () => {
    setEditingMonitor(null);
    setModalForm({ ...DEFAULT_MODAL_FORM });
    setModalOpen(true);
  };

  const openEditModal = (mon: SavedProductionSpeedMonitor) => {
    setEditingMonitor(mon);
    setModalForm({
      name: mon.name || '',
      department: mon.department,
      unit: mon.unit || 'piece',
      period: mon.period || '30d',
      granularity: mon.granularity || 'daily',
      brand: mon.brand || '',
      workers: mon.workers || [],
      custom_date_from: mon.custom_date_from || '',
      custom_date_to: mon.custom_date_to || ''
    });
    setModalOpen(true);
  };

  const handleSaveModal = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalSaving(true);
    try {
      const deptMeta = SPEED_DEPARTMENT_MAP[modalForm.department] || SPEED_DEPARTMENTS[0];
      const unitMeta = SPEED_UNIT_OPTIONS.find((u) => u.key === modalForm.unit);
      const autoName = `${deptMeta.label}${unitMeta ? ` • ${unitMeta.phrase}` : ''}${
        modalForm.brand ? ` • ${modalForm.brand}` : ''
      }`;
      const built: SavedProductionSpeedMonitor = {
        id: editingMonitor ? editingMonitor.id : generateMonitorId(),
        name: modalForm.name.trim() || autoName,
        department: modalForm.department,
        unit: modalForm.unit,
        period: modalForm.period,
        granularity: modalForm.granularity,
        brand: modalForm.brand || '',
        workers: WORKER_TRACKED_DEPTS.has(modalForm.department) ? modalForm.workers : [],
        stage_tasks: editingMonitor?.stage_tasks || [],
        custom_date_from: modalForm.period === 'custom' ? modalForm.custom_date_from : '',
        custom_date_to: modalForm.period === 'custom' ? modalForm.custom_date_to : ''
      };

      const nextList = editingMonitor
        ? monitors.map((m) => (m.id === editingMonitor.id ? built : m))
        : [...monitors, built];

      await persistMonitors(nextList);
      lastAppliedSingleIdRef.current = null;
      setSelectedMonitorIds([built.id]);
      setModalOpen(false);
      addFlashMessage(
        editingMonitor ? 'تم تحديث المراقبة بنجاح.' : 'تمت إضافة المراقبة الجديدة وحفظها بنجاح.',
        'success'
      );
    } catch (err) {
      addFlashMessage(err instanceof Error ? err.message : 'تعذّر حفظ المراقبة.', 'danger');
    } finally {
      setModalSaving(false);
    }
  };

  const handleDeleteMonitor = async (mon: SavedProductionSpeedMonitor) => {
    const nextList = monitors.filter((m) => m.id !== mon.id);
    await persistMonitors(nextList);
    addFlashMessage('تم حذف المراقبة.', 'success');
  };

  const handleSaveCurrentFiltersToMonitor = async () => {
    if (!singleMonitor) return;
    setSavingMonitorConfig(true);
    try {
      const updated: SavedProductionSpeedMonitor = {
        ...singleMonitor,
        unit,
        period,
        granularity,
        brand,
        workers: hasWorkerTrackedDept ? selectedWorkers : [],
        stage_tasks: selectedStageTasks,
        custom_date_from: period === 'custom' ? customFrom : '',
        custom_date_to: period === 'custom' ? customTo : ''
      };
      const nextList = monitors.map((m) => (m.id === updated.id ? updated : m));
      await persistMonitors(nextList);
      addFlashMessage('تم حفظ الإعدادات الحالية للمراقبة.', 'success');
    } finally {
      setSavingMonitorConfig(false);
    }
  };

  /* -------------------- Chart Series & Sizing ----------------------- */
  const chartWrapRef = useRef<HTMLDivElement>(null);
  const [chartWidth, setChartWidth] = useState<number>(840);

  useEffect(() => {
    const el = chartWrapRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect?.width;
      if (width && width > 100) {
        setChartWidth(Math.round(width));
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [monitors.length]);

  const buckets = data?.buckets || [];
  const leaderboard = data?.worker_leaderboard || [];
  const availableWorkers = data?.available_workers || [];
  const availableStageTasks = data?.available_stage_tasks || [];

  const brandNames = useMemo(() => {
    const set = new Set<string>();
    (data?.available_brands || []).forEach((b) => {
      if (b) set.add(b);
    });
    (factories || []).forEach((f) => {
      if (f.is_active !== false && f.name) set.add(f.name);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'ar'));
  }, [data?.available_brands, factories]);

  // Assign stable color map for leaderboard workers so chart & leaderboard match 100%
  const workerColorMap = useMemo(() => {
    const map = new Map<string, string>();
    leaderboard.forEach((w, idx) => {
      map.set(w.key, getSeriesColor(idx, isDark));
    });
    selectedWorkers.forEach((wk, idx) => {
      if (!map.has(wk)) {
        map.set(wk, getSeriesColor(leaderboard.length + idx, isDark));
      }
    });
    return map;
  }, [leaderboard, selectedWorkers, isDark]);

  // Build active chart series
  const activeSeries = useMemo<ActiveSeriesDef[]>(() => {
    const workerNameByKey = new Map<string, string>();
    availableWorkers.forEach((w) => workerNameByKey.set(w.key, w.name));
    leaderboard.forEach((w) => workerNameByKey.set(w.key, w.name));

    // 1) Multi-worker or split-all-workers mode
    if (selectedWorkers.length >= 2) {
      return selectedWorkers.map((wk, idx) => ({
        key: wk,
        dataKey: `s_${idx}`,
        label: workerNameByKey.get(wk) || wk.replace(/^name:/, ''),
        color: workerColorMap.get(wk) || getSeriesColor(idx, isDark),
        kind: 'worker' as const,
        workerKey: wk
      }));
    }

    if (splitAllWorkers && leaderboard.length > 0) {
      return leaderboard.slice(0, 8).map((w, idx) => ({
        key: w.key,
        dataKey: `s_${idx}`,
        label: w.name,
        color: workerColorMap.get(w.key) || getSeriesColor(idx, isDark),
        kind: 'worker' as const,
        workerKey: w.key
      }));
    }

    // 2) Single selected worker
    if (selectedWorkers.length === 1) {
      const wk = selectedWorkers[0];
      const deptMeta = SPEED_DEPARTMENT_MAP[activeDepartments[0] || 'finishing'];
      return [
        {
          key: wk,
          dataKey: 's_0',
          label: workerNameByKey.get(wk) || wk.replace(/^name:/, ''),
          color: workerColorMap.get(wk) || (isDark ? deptMeta.darkColor : deptMeta.color),
          kind: 'worker',
          workerKey: wk
        }
      ];
    }

    // 3) Multi-monitor / multi-department comparison
    if (activeDepartments.length >= 2) {
      return activeDepartments.map((dept, idx) => {
        const matchingMonitors = activeMonitors.filter((m) => m.department === dept);
        const deptMeta = SPEED_DEPARTMENT_MAP[dept] || SPEED_DEPARTMENTS[0];
        const label =
          matchingMonitors.length === 1 && matchingMonitors[0].name
            ? matchingMonitors[0].name
            : deptMeta.label;
        return {
          key: dept,
          dataKey: `s_${idx}`,
          label,
          color: isDark ? deptMeta.darkColor : deptMeta.color,
          kind: 'department' as const
        };
      });
    }

    // 4) Single department / monitor
    const singleDept = activeDepartments[0] || 'cutting';
    const meta = SPEED_DEPARTMENT_MAP[singleDept] || SPEED_DEPARTMENTS[0];
    return [
      {
        key: singleDept,
        dataKey: 's_0',
        label: singleMonitor?.name || meta.label,
        color: isDark ? meta.darkColor : meta.color,
        kind: 'total'
      }
    ];
  }, [
    selectedWorkers,
    splitAllWorkers,
    leaderboard,
    availableWorkers,
    activeDepartments,
    activeMonitors,
    singleMonitor,
    workerColorMap,
    isDark
  ]);

  // Build Recharts row array with normalized series keys + stack total
  const chartRows = useMemo(() => {
    return buckets.map((b) => {
      const row: Record<string, any> = {
        key: b.key,
        short_label: toLatinDigits(b.short_label),
        label: toLatinDigits(b.label),
        start_date: b.start_date,
        end_date: b.end_date,
        bucketTotal: b.total
      };
      let seriesSum = 0;
      activeSeries.forEach((s) => {
        let val = 0;
        if (s.kind === 'worker' && s.workerKey) {
          val = Number(b.by_worker?.[s.workerKey] || 0);
        } else if (s.kind === 'department') {
          val = Number(b.by_department?.[s.key] || 0);
        } else {
          val = Number(b.total || 0);
        }
        row[s.dataKey] = val;
        seriesSum += val;
      });
      row._stackTotal = Number(seriesSum.toFixed(2));
      return row;
    });
  }, [buckets, activeSeries]);

  const hasAnyChartData = useMemo(
    () => chartRows.some((r) => Number(r._stackTotal || 0) > 0 || Number(r.bucketTotal || 0) > 0),
    [chartRows]
  );

  // Collision-free label visibility indices computed mathematically from live chartWidth
  const labelPlan = useMemo(() => {
    const plotWidth = Math.max(220, chartWidth - 70);
    const count = Math.max(1, chartRows.length);
    const slotPx = plotWidth / count;
    const isMultiSeries = activeSeries.length > 1;
    const totals = chartRows.map((r) => Number(r._stackTotal || 0));
    const maxVal = Math.max(...totals, 0);
    const maxChars = Math.max(2, fmt(maxVal).length);
    const minLabelPx = Math.max(38, Math.ceil(maxChars * 7.2) + 8);

    // Stacked or Single-series: ONE label per bucket, strictly collision-free
    if (!isMultiSeries || chartMode === 'stacked') {
      const allowedIndices = computeCollisionFreeLabelIndices(totals, slotPx, minLabelPx);
      return {
        showTopLabelOnSeriesIndex: activeSeries.length - 1,
        useStackTotal: chartMode === 'stacked' && isMultiSeries,
        allowedIndices,
        allowGroupedBarLabels: false
      };
    }

    // Grouped multi-series bars: only show per-bar labels when every single individual bar has ample space
    const perBarPx = slotPx / Math.max(1, activeSeries.length);
    const allowGrouped = chartRows.length <= 10 && perBarPx >= minLabelPx + 4;
    return {
      showTopLabelOnSeriesIndex: -1,
      useStackTotal: false,
      allowedIndices: new Set<number>(),
      allowGroupedBarLabels: allowGrouped
    };
  }, [chartWidth, chartRows, activeSeries.length, chartMode]);

  const makeCollisionFreeLabelRenderer = useCallback(
    (seriesIdx: number) => {
      return (props: any) => {
        const { x, y, width, height, index, value } = props;
        const row = chartRows[index];
        if (!row) return null;

        if (labelPlan.useStackTotal) {
          if (seriesIdx !== labelPlan.showTopLabelOnSeriesIndex) return null;
          if (!labelPlan.allowedIndices.has(index)) return null;
          const total = Number(row._stackTotal || 0);
          if (total <= 0) return null;
          const cx = Number(x || 0) + Number(width || 0) / 2;
          const ty = Math.max(12, Number(y || 0) - 6);
          return (
            <text
              x={cx}
              y={ty}
              fill={isDark ? '#e3e3e3' : '#1e293b'}
              textAnchor="middle"
              fontSize={10.5}
              fontWeight={800}
              style={{ pointerEvents: 'none', fontVariantNumeric: 'tabular-nums' }}
            >
              {fmt(total)}
            </text>
          );
        }

        if (activeSeries.length === 1) {
          if (!labelPlan.allowedIndices.has(index)) return null;
          const num = Number(value || 0);
          if (num <= 0) return null;
          const text = fmt(num);
          const cx = Number(x || 0) + Number(width || 0) / 2;
          const barH = Number(height || 0);
          const barW = Number(width || 0);
          const fitsInside = barH >= 24 && barW >= Math.max(28, text.length * 7.2);
          const ty = fitsInside ? Number(y || 0) + 15 : Math.max(12, Number(y || 0) - 6);
          const fill = fitsInside ? '#ffffff' : isDark ? '#e3e3e3' : '#1e293b';
          return (
            <text
              x={cx}
              y={ty}
              fill={fill}
              textAnchor="middle"
              fontSize={10.5}
              fontWeight={800}
              style={{ pointerEvents: 'none', fontVariantNumeric: 'tabular-nums' }}
            >
              {text}
            </text>
          );
        }

        // Grouped multi-series
        if (!labelPlan.allowGroupedBarLabels) return null;
        const num = Number(value || 0);
        if (num <= 0) return null;
        const cx = Number(x || 0) + Number(width || 0) / 2;
        const ty = Math.max(12, Number(y || 0) - 5);
        return (
          <text
            x={cx}
            y={ty}
            fill={isDark ? '#c4c7c5' : '#334155'}
            textAnchor="middle"
            fontSize={10}
            fontWeight={700}
            style={{ pointerEvents: 'none', fontVariantNumeric: 'tabular-nums' }}
          >
            {fmt(num)}
          </text>
        );
      };
    },
    [chartRows, labelPlan, activeSeries.length, isDark]
  );

  // Interactive Hover Tooltip with exact date, total, and every series color dot, name, value & % share
  const renderCustomTooltip = useCallback(
    ({ active, payload }: any) => {
      if (!active || !payload || !payload.length) return null;
      const row = payload[0]?.payload;
      if (!row) return null;

      const items = activeSeries
        .map((s) => ({
          ...s,
          val: Number(row[s.dataKey] || 0)
        }))
        .sort((a, b) => b.val - a.val);

      const sumVal = items.reduce((acc, it) => acc + it.val, 0);
      const displayTotal = activeSeries.length > 1 ? sumVal : Number(row.bucketTotal || sumVal);
      const unitLbl = data?.unit_label || 'قطعة';

      return (
        <div
          dir="rtl"
          className="min-w-[210px] max-w-[300px] rounded-2xl border border-slate-200 dark:border-[#3c4043] bg-white/95 dark:bg-[#1e1f20]/95 backdrop-blur-xs p-3 shadow-2xl text-xs"
        >
          <div className="flex items-center justify-between gap-3 border-b border-slate-100 dark:border-[#3c4043] pb-2 mb-2">
            <span className="font-bold text-slate-900 dark:text-[#e3e3e3] truncate">
              {toLatinDigits(row.label)}
            </span>
            <span className="font-mono font-black text-indigo-600 dark:text-[#8ab4f8] tabular-nums shrink-0">
              {fmt(displayTotal)} {unitLbl}
            </span>
          </div>
          <div className="space-y-1.5">
            {items.map((it) => {
              const pct = sumVal > 0 ? Math.round((it.val / sumVal) * 1000) / 10 : 0;
              return (
                <div key={it.key} className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 min-w-0">
                    <span
                      className="h-2.5 w-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: it.color }}
                    />
                    <span className="truncate font-semibold text-slate-700 dark:text-[#c4c7c5]">
                      {toLatinDigits(it.label)}
                    </span>
                  </span>
                  <span className="font-mono font-bold tabular-nums text-slate-900 dark:text-[#e3e3e3] shrink-0">
                    {fmt(it.val)}
                    {items.length > 1 ? (
                      <span className="ms-1 text-[10px] font-semibold text-slate-500 dark:text-[#9aa0a6]">
                        ({toLatinDigits(pct)}%)
                      </span>
                    ) : null}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      );
    },
    [activeSeries, data?.unit_label]
  );

  const handleChartPointClick = (entry: any) => {
    const key = entry?.key || entry?.payload?.key || entry?.activePayload?.[0]?.payload?.key;
    if (!key) return;
    setSelectedBucketKey((prev) => {
      if (prev === key) return null;
      setDrilldownOpen(true);
      return key;
    });
  };

  /* -------------------- Drill-Down Rows & Export -------------------- */
  const drilldownRows = data?.drilldown_rows || [];
  const selectedBucket = useMemo(
    () => buckets.find((b) => b.key === selectedBucketKey) || null,
    [buckets, selectedBucketKey]
  );

  const visibleDrilldown = useMemo(() => {
    if (!selectedBucketKey) return drilldownRows;
    return drilldownRows.filter((r) => r.bucket_key === selectedBucketKey);
  }, [drilldownRows, selectedBucketKey]);

  const handleExportCsv = () => {
    if (!visibleDrilldown.length) {
      addFlashMessage('لا توجد صفوف تفاصيل لتصديرها.', 'warning');
      return;
    }
    const unitLbl = data?.unit_label || 'قطعة';
    const headers = [
      'التاريخ',
      'القسم',
      'الموظف / الجهة',
      'كود الموديل',
      'نوع الموديل',
      'البراند',
      'القطعة',
      'اللون',
      'المقاس',
      'المرحلة الفرعية',
      `القيمة (${unitLbl})`,
      'قطع فعلية',
      'ملاحظات'
    ];
    const rows = visibleDrilldown.map((r) => [
      toLatinDigits(r.date),
      r.department_label,
      toLatinDigits(r.worker_name || '—'),
      toLatinDigits(r.model_code),
      toLatinDigits(r.model_type || ''),
      toLatinDigits(r.brand || ''),
      toLatinDigits(r.piece_label || ''),
      toLatinDigits(r.color_name || '—'),
      toLatinDigits(r.size_name || '—'),
      toLatinDigits(r.stage_task || '—'),
      fmt(r.value),
      fmt(r.raw_pieces),
      toLatinDigits(r.notes || '')
    ]);
    exportCsv(datedFileName('تقرير_الإنتاج_والسرعة'), headers, rows);
    logAction('التقارير', `تصدير تفاصيل الإنتاج والسرعة (${visibleDrilldown.length} عملية) إلى Excel`, {
      actionType: 'export'
    });
  };

  /* --------------- Pure #ffffff / #000000 A4 Printing --------------- */
  const printRef = useRef<() => void>(() => {});
  printRef.current = () => {
    if (!data) {
      addFlashMessage('لا توجد بيانات إنتاج وسرعة لطباعتها حالياً.', 'warning');
      return;
    }

    const activeNames = activeMonitors.map((m) => m.name || SPEED_DEPARTMENT_MAP[m.department]?.label).join(' + ');
    const unitLbl = data.unit_label;

    const kpiHtml = `
      <table style="margin-bottom:12px;">
        <thead>
          <tr>
            <th>الإجمالي (${escapeHtml(unitLbl)})</th>
            <th>المتوسط اليومي</th>
            <th>أعلى ذروة</th>
            <th>الفترة السابقة</th>
            <th>التغير %</th>
            <th>عدد الموديلات</th>
            <th>العمليات</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td class="num"><strong>${escapeHtml(fmt(data.kpis.total))}</strong></td>
            <td class="num">${escapeHtml(fmt(data.kpis.daily_average))}</td>
            <td class="num">${escapeHtml(fmt(data.kpis.peak_value))}${data.kpis.peak_label ? ` (${escapeHtml(toLatinDigits(data.kpis.peak_label))})` : ''}</td>
            <td class="num">${escapeHtml(fmt(data.kpis.previous_period_total))}</td>
            <td class="num">${data.kpis.change_pct != null ? escapeHtml(toLatinDigits(`${data.kpis.change_pct > 0 ? '+' : ''}${data.kpis.change_pct}%`)) : '—'}</td>
            <td class="num">${escapeHtml(fmt(data.kpis.distinct_models_count))}</td>
            <td class="num">${escapeHtml(fmt(data.kpis.operations_count))}</td>
          </tr>
        </tbody>
      </table>
    `;

    const deptSummaryHtml =
      data.department_summaries.length >= 2
        ? `<h3 style="margin:12px 0 6px;">مقارنة الأقسام / المراقبات</h3>
           <table style="margin-bottom:12px;">
             <thead>
               <tr>
                 <th>القسم</th>
                 <th>الإجمالي (${escapeHtml(unitLbl)})</th>
                 <th>المتوسط اليومي</th>
                 <th>الذروة</th>
                 <th>الموديلات</th>
                 <th>العمليات</th>
                 <th>النسبة %</th>
               </tr>
             </thead>
             <tbody>
               ${data.department_summaries
                 .map(
                   (ds) => `<tr>
                     <td>${escapeHtml(ds.department_label)}</td>
                     <td class="num"><strong>${escapeHtml(fmt(ds.total))}</strong></td>
                     <td class="num">${escapeHtml(fmt(ds.daily_average))}</td>
                     <td class="num">${escapeHtml(fmt(ds.peak_value))}</td>
                     <td class="num">${escapeHtml(fmt(ds.distinct_models_count))}</td>
                     <td class="num">${escapeHtml(fmt(ds.operations_count))}</td>
                     <td class="num">${escapeHtml(toLatinDigits(`${ds.share_pct}%`))}</td>
                   </tr>`
                 )
                 .join('')}
             </tbody>
           </table>`
        : '';

    const leaderboardHtml =
      data.worker_leaderboard.length > 0
        ? `<h3 style="margin:12px 0 6px;">ترتيب وإنتاجية الموظفين</h3>
           <table style="margin-bottom:12px;">
             <thead>
               <tr>
                 <th>#</th>
                 <th>الموظف</th>
                 <th>القسم / الدور</th>
                 <th>الإجمالي (${escapeHtml(unitLbl)})</th>
                 <th>المتوسط اليومي</th>
                 <th>أيام الإنتاج</th>
                 <th>أعلى ذروة يومية</th>
                 <th>الموديلات</th>
                 <th>النسبة %</th>
               </tr>
             </thead>
             <tbody>
               ${data.worker_leaderboard
                 .map(
                   (w) => `<tr>
                     <td class="num">${escapeHtml(toLatinDigits(w.rank))}</td>
                     <td>${escapeHtml(toLatinDigits(w.name))}${w.employee_code ? ` (${escapeHtml(toLatinDigits(w.employee_code))})` : ''}</td>
                     <td>${escapeHtml(w.role_hint || w.department_label)}</td>
                     <td class="num"><strong>${escapeHtml(fmt(w.total))}</strong></td>
                     <td class="num">${escapeHtml(fmt(w.daily_average))}</td>
                     <td class="num">${escapeHtml(fmt(w.active_days))}</td>
                     <td class="num">${escapeHtml(fmt(w.peak_value))}${w.peak_date ? ` (${escapeHtml(toLatinDigits(w.peak_date))})` : ''}</td>
                     <td class="num">${escapeHtml(fmt(w.models_count))}</td>
                     <td class="num">${escapeHtml(toLatinDigits(`${w.share_pct}%`))}</td>
                   </tr>`
                 )
                 .join('')}
             </tbody>
           </table>`
        : '';

    const nonZeroBuckets = data.buckets.filter((b) => b.total > 0);
    const seriesHeaderCols = activeSeries.map((s) => `<th>${escapeHtml(toLatinDigits(s.label))}</th>`).join('');
    const seriesRowsHtml = nonZeroBuckets
      .map((b) => {
        const cols = activeSeries
          .map((s) => {
            const val =
              s.kind === 'worker' && s.workerKey
                ? b.by_worker?.[s.workerKey] || 0
                : s.kind === 'department'
                ? b.by_department?.[s.key] || 0
                : b.total;
            return `<td class="num">${escapeHtml(fmt(val))}</td>`;
          })
          .join('');
        return `<tr>
          <td>${escapeHtml(toLatinDigits(b.label))}</td>
          ${cols}
          <td class="num"><strong>${escapeHtml(fmt(b.total))}</strong></td>
        </tr>`;
      })
      .join('');

    const timelineHtml = `
      <h3 style="margin:12px 0 6px;">التوزيع الزمني للإنتاج (${escapeHtml(toLatinDigits(data.date_from))} — ${escapeHtml(toLatinDigits(data.date_to))})</h3>
      <table style="margin-bottom:12px;">
        <thead>
          <tr>
            <th>الفترة</th>
            ${seriesHeaderCols}
            <th>الإجمالي (${escapeHtml(unitLbl)})</th>
          </tr>
        </thead>
        <tbody>
          ${seriesRowsHtml || `<tr><td colspan="${activeSeries.length + 2}">لا يوجد إنتاج مسجّل في هذه الفترة</td></tr>`}
        </tbody>
      </table>
    `;

    const drillHtml =
      visibleDrilldown.length > 0
        ? `<h3 style="margin:12px 0 6px;">تفاصيل العمليات (${escapeHtml(fmt(visibleDrilldown.length))} عملية${selectedBucket ? ` — ${escapeHtml(toLatinDigits(selectedBucket.label))}` : ''})</h3>
           <table>
             <thead>
               <tr>
                 <th>التاريخ</th>
                 <th>القسم</th>
                 <th>الموظف / الجهة</th>
                 <th>الموديل</th>
                 <th>القطعة</th>
                 <th>اللون / المقاس</th>
                 <th>المرحلة الفرعية</th>
                 <th>الكمية (${escapeHtml(unitLbl)})</th>
               </tr>
             </thead>
             <tbody>
               ${visibleDrilldown
                 .slice(0, 150)
                 .map(
                   (r) => `<tr>
                     <td class="num">${escapeHtml(toLatinDigits(r.date))}</td>
                     <td>${escapeHtml(r.department_label)}</td>
                     <td>${escapeHtml(toLatinDigits(r.worker_name || '—'))}</td>
                     <td>${escapeHtml(toLatinDigits(r.model_code))}${r.brand ? ` (${escapeHtml(toLatinDigits(r.brand))})` : ''}</td>
                     <td>${escapeHtml(toLatinDigits(r.piece_label || '—'))}</td>
                     <td>${escapeHtml(toLatinDigits([r.color_name, r.size_name].filter(Boolean).join(' / ') || '—'))}</td>
                     <td>${escapeHtml(toLatinDigits(r.stage_task || '—'))}</td>
                     <td class="num"><strong>${escapeHtml(fmt(r.value))}</strong></td>
                   </tr>`
                 )
                 .join('')}
             </tbody>
           </table>`
        : '';

    const opened = openUnifiedPrintWindow({
      documentTitle: `تقرير الإنتاج والسرعة — ${activeNames || 'المصنع'}`,
      mode: 'multi-page-table',
      orientation: 'landscape',
      header: {
        siteName: globalSettings?.site_name || 'نظام إدارة المصنع',
        logo: globalSettings?.logo,
        title: `تقرير الإنتاج والسرعة — ${toLatinDigits(activeNames || 'المراقبات')}`,
        subtitle: `الفترة: ${toLatinDigits(data.date_from)} إلى ${toLatinDigits(data.date_to)} • الوحدة: ${data.unit_phrase}${data.brand ? ` • البراند: ${data.brand}` : ''}`
      },
      extraCss: `
        body, html { background: #ffffff !important; color: #000000 !important; }
        table { border-collapse: collapse; width: 100%; background: #ffffff !important; color: #000000 !important; }
        th, td { border: 1px solid #000000 !important; color: #000000 !important; background: #ffffff !important; }
        thead th { background: #f2f2f2 !important; color: #000000 !important; font-weight: 800; }
        h3 { color: #000000 !important; font-size: 13px; font-weight: 800; }
      `,
      bodyHtml: `${kpiHtml}${deptSummaryHtml}${leaderboardHtml}${timelineHtml}${drillHtml}${renderSignatureBar(['إعداد التقارير', 'مدير الإنتاج', 'اعتماد الإدارة'], true)}`,
      onPopupBlocked: () => addFlashMessage('يرجى السماح بالنوافذ المنبثقة لإتمام الطباعة.', 'warning')
    });
    if (opened) {
      logClientPrintAction('التقارير', `طباعة تقرير الإنتاج والسرعة: ${activeNames}`, activeNames);
    }
  };

  useEffect(() => {
    const handler = () => printRef.current();
    window.addEventListener('erp:print-velocity-monitors', handler);
    return () => window.removeEventListener('erp:print-velocity-monitors', handler);
  }, []);

  /* -------------------- Dropdown Options Memos ---------------------- */
  const unitDropdownOptions = useMemo(
    () => SPEED_UNIT_OPTIONS.map((u) => ({ value: u.key, label: u.fullLabel })),
    []
  );

  const periodDropdownOptions = useMemo(
    () => SPEED_PERIOD_OPTIONS.map((p) => ({ value: p.key, label: p.label })),
    []
  );

  const granularityDropdownOptions = useMemo(
    () => SPEED_GRANULARITY_OPTIONS.map((g) => ({ value: g.key, label: g.label })),
    []
  );

  const brandDropdownOptions = useMemo(
    () => [
      { value: '', label: 'كل البراندات' },
      ...brandNames.map((b) => ({ value: b, label: b, icon: Building2 }))
    ],
    [brandNames]
  );

  const modalDepartmentOptions = useMemo(
    () =>
      SPEED_DEPARTMENTS.map((d) => ({
        value: d.key,
        label: d.label,
        hint: d.workerTracked ? 'يدعم تحليل ومقارنة العمال' : 'تحليل على مستوى القسم والورش',
        badgeText: d.workerTracked ? 'عمال' : undefined,
        badgeClass: d.badgeClass,
        icon: d.icon
      })),
    []
  );

  const handleToggleLeaderboardWorker = (workerKey: string) => {
    setSplitAllWorkers(false);
    setSelectedWorkers((prev) =>
      prev.includes(workerKey) ? prev.filter((k) => k !== workerKey) : [...prev, workerKey]
    );
  };

  const handlePeriodSelect = (nextPeriod: ProductionSpeedPeriodKey) => {
    if (nextPeriod === 'custom' && (!customFrom || !customTo)) {
      const def = defaultCustomDates();
      setCustomFrom(customFrom || def.from);
      setCustomTo(customTo || def.to);
    }
    setPeriod(nextPeriod);
  };

  /* --------------------------- Render ------------------------------- */
  const kpis = data?.kpis;
  const delta = kpis?.change_pct ?? null;
  const unitLabel = data?.unit_label || SPEED_UNIT_OPTIONS.find((u) => u.key === unit)?.label || 'قطعة';

  return (
    <div className="space-y-5 min-w-0" dir="rtl">
      {/* Top Studio Header Bar */}
      <div className="rounded-2xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] p-4 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-indigo-50 dark:bg-[#8ab4f8]/15 text-indigo-600 dark:text-[#8ab4f8] border border-indigo-200 dark:border-[#8ab4f8]/30">
              <Gauge className="h-5 w-5" />
            </span>
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-[#e3e3e3]">
                استوديو مراقبة الإنتاج والسرعة
              </h2>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-[#9aa0a6]">
                قارن بين المراقبات المحفوظة وأداء العمال عبر الأقسام السبعة بدقة فورية.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {hasUnsavedMonitorChanges && singleMonitor && (
              <button
                type="button"
                onClick={() => void handleSaveCurrentFiltersToMonitor()}
                disabled={savingMonitorConfig}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 px-3.5 py-2 text-xs font-bold text-white shadow-xs transition cursor-pointer"
              >
                {savingMonitorConfig ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="h-3.5 w-3.5" />
                )}
                <span>حفظ الإعدادات للمراقبة</span>
              </button>
            )}
            <button
              type="button"
              onClick={openAddModal}
              className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 px-4 py-2 text-xs font-bold text-white shadow-sm transition cursor-pointer"
            >
              <Plus className="h-4 w-4" />
              <span>إضافة مراقبة جديدة</span>
            </button>
          </div>
        </div>

        {/* Saved Monitors Quick Chips Strip */}
        {monitors.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100 dark:border-[#3c4043]">
            <span className="text-[11px] font-bold text-slate-500 dark:text-[#9aa0a6] shrink-0">
              المراقبات المحفوظة ({toLatinDigits(monitors.length)}):
            </span>
            {monitors.map((mon) => {
              const isActive = selectedMonitorIds.includes(mon.id);
              const meta = SPEED_DEPARTMENT_MAP[mon.department] || SPEED_DEPARTMENTS[0];
              const DeptIcon = meta.icon;
              return (
                <div
                  key={mon.id}
                  className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1 text-xs font-bold transition ${
                    isActive
                      ? 'bg-indigo-50 dark:bg-[#8ab4f8]/15 border-indigo-300 dark:border-[#8ab4f8]/50 text-indigo-800 dark:text-[#8ab4f8]'
                      : 'bg-slate-50 dark:bg-[#28292c] border-slate-200 dark:border-[#3c4043] text-slate-700 dark:text-[#c4c7c5] hover:border-indigo-300 dark:hover:border-[#8ab4f8]/40'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      lastAppliedSingleIdRef.current = null;
                      setSelectedMonitorIds([mon.id]);
                    }}
                    className="inline-flex items-center gap-1.5 cursor-pointer"
                    title="عرض هذه المراقبة"
                  >
                    <DeptIcon className="h-3.5 w-3.5 shrink-0" />
                    <span className="max-w-[160px] truncate">{toLatinDigits(mon.name || meta.label)}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => openEditModal(mon)}
                    title="تعديل"
                    className="p-0.5 rounded hover:bg-indigo-200/60 dark:hover:bg-[#323438] text-slate-500 dark:text-[#9aa0a6] cursor-pointer"
                  >
                    <Pencil className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDeleteMonitor(mon)}
                    title="حذف"
                    className="p-0.5 rounded hover:bg-rose-100 dark:hover:bg-rose-950/60 text-rose-500 dark:text-rose-400 cursor-pointer"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Empty State when 0 Saved Monitors */}
      {monitorsHydrating ? (
        <div className="flex items-center justify-center gap-2 rounded-2xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] py-16 text-sm text-slate-500 dark:text-[#9aa0a6]">
          <Loader2 className="h-5 w-5 animate-spin text-indigo-600 dark:text-[#8ab4f8]" />
          <span>جارٍ تحميل مراقباتك المحفوظة...</span>
        </div>
      ) : monitors.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-4 rounded-2xl border border-dashed border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] px-6 py-16 text-center shadow-sm">
          <span className="flex h-16 w-16 items-center justify-center rounded-2xl bg-indigo-50 dark:bg-[#8ab4f8]/15 text-indigo-600 dark:text-[#8ab4f8] border border-indigo-200 dark:border-[#8ab4f8]/30">
            <Gauge className="h-8 w-8" />
          </span>
          <div className="space-y-1 max-w-md">
            <h3 className="text-base font-bold text-slate-900 dark:text-[#e3e3e3]">
              ابدأ بإضافة أول مراقبة للإنتاج والسرعة
            </h3>
            <p className="text-xs sm:text-sm text-slate-500 dark:text-[#9aa0a6]">
              أنشئ مراقبة مخصصة لأي قسم من أقسام المصنع السبعة (القص، المطابع، المكن، التشطيب، المكواة، التعبئة والتغليف، الدَست)، وقارن أداء العمال والأقسام في رسم بياني واحد محفوظ بحسابك.
            </p>
          </div>
          <button
            type="button"
            onClick={openAddModal}
            className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 px-5 py-2.5 text-sm font-bold text-white shadow-md transition cursor-pointer"
          >
            <Plus className="h-4 w-4" />
            <span>إضافة مراقبة جديدة</span>
          </button>
        </div>
      ) : (
        <>
          {/* Saved Monitor & Comparison Filter Bar (100% Custom Joneer Dropdowns — Zero <select>) */}
          <div className="rounded-2xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] p-4 shadow-sm space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 items-end">
              <SavedMonitorsMultiPicker
                monitors={monitors}
                selectedIds={selectedMonitorIds}
                onChange={(ids) => setSelectedMonitorIds(ids)}
                onAddNew={openAddModal}
                onEditMonitor={openEditModal}
                onDeleteMonitor={(m) => void handleDeleteMonitor(m)}
              />

              <SpeedSingleSelect
                label="وحدة القياس"
                value={unit}
                options={unitDropdownOptions}
                onChange={(v) => setUnit(v)}
              />

              <SpeedSingleSelect
                label="الفترة الزمنية"
                value={period}
                options={periodDropdownOptions}
                onChange={handlePeriodSelect}
              />

              <SpeedSingleSelect
                label="التجميع"
                value={granularity}
                options={granularityDropdownOptions}
                onChange={(v) => setGranularity(v)}
              />

              <SpeedSingleSelect
                label="البراند"
                value={brand}
                options={brandDropdownOptions}
                onChange={(v) => setBrand(v)}
                searchable
                searchPlaceholder="ابحث عن براند..."
              />

              <WorkerMultiPicker
                label="الموظف / العامل"
                workers={availableWorkers}
                selectedKeys={selectedWorkers}
                onChange={(keys) => {
                  setSelectedWorkers(keys);
                  if (keys.length > 0) setSplitAllWorkers(false);
                }}
                disabled={!hasWorkerTrackedDept}
                disabledHint="متاح للقص/التشطيب/المكواة/التغليف"
              />
            </div>

            {/* Conditional Row: Custom Date Range + Sub-Stage Picker + 1-Click Split All Workers Toggle */}
            <div className="flex flex-wrap items-end justify-between gap-3 pt-1">
              <div className="flex flex-wrap items-end gap-3 flex-1 min-w-0">
                {period === 'custom' && (
                  <>
                    <label className="block min-w-[150px]">
                      <span className="mb-1 block text-[11px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                        من تاريخ
                      </span>
                      <input
                        type="date"
                        value={customFrom}
                        onChange={(e) => setCustomFrom(e.target.value)}
                        className="h-10 w-full rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] px-3 text-xs font-mono text-slate-900 dark:text-[#e3e3e3] focus:border-indigo-500 dark:focus:border-[#8ab4f8] focus:outline-none"
                      />
                    </label>
                    <label className="block min-w-[150px]">
                      <span className="mb-1 block text-[11px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                        إلى تاريخ
                      </span>
                      <input
                        type="date"
                        value={customTo}
                        onChange={(e) => setCustomTo(e.target.value)}
                        className="h-10 w-full rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] px-3 text-xs font-mono text-slate-900 dark:text-[#e3e3e3] focus:border-indigo-500 dark:focus:border-[#8ab4f8] focus:outline-none"
                      />
                    </label>
                  </>
                )}

                {availableStageTasks.length > 0 && (
                  <div className="w-full sm:w-64">
                    <StageTaskMultiPicker
                      tasks={availableStageTasks}
                      selectedTasks={selectedStageTasks}
                      onChange={setSelectedStageTasks}
                    />
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {hasWorkerTrackedDept && (leaderboard.length > 0 || availableWorkers.length > 0) && (
                  <button
                    type="button"
                    onClick={() => {
                      setSplitAllWorkers((prev) => {
                        const next = !prev;
                        if (next) setSelectedWorkers([]);
                        return next;
                      });
                    }}
                    className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold transition cursor-pointer ${
                      splitAllWorkers
                        ? 'bg-indigo-600 border-indigo-600 text-white shadow-xs'
                        : 'bg-slate-50 dark:bg-[#28292c] border-slate-200 dark:border-[#3c4043] text-slate-700 dark:text-[#e3e3e3] hover:border-indigo-300 dark:hover:border-[#8ab4f8]/60'
                    }`}
                  >
                    <Users className="h-3.5 w-3.5" />
                    <span>تفصيل كل الموظفين</span>
                  </button>
                )}

                {(selectedWorkers.length > 0 || selectedStageTasks.length > 0 || brand || splitAllWorkers) && (
                  <button
                    type="button"
                    onClick={() => {
                      setBrand('');
                      setSelectedWorkers([]);
                      setSelectedStageTasks([]);
                      setSplitAllWorkers(false);
                    }}
                    className="inline-flex items-center gap-1 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] px-3 py-2 text-xs font-bold text-slate-600 dark:text-[#c4c7c5] transition cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                    <span>تصفير الفلاتر</span>
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Error Banner */}
          {error && (
            <div className="flex items-center justify-between gap-3 rounded-xl border border-rose-200 dark:border-rose-800/60 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-sm text-rose-700 dark:text-rose-300">
              <span>{error}</span>
              <button
                type="button"
                onClick={() => {
                  invalidateCache('reports:velocity:speed:');
                  void loadAnalytics(true);
                }}
                className="rounded-lg border border-rose-300 dark:border-rose-800 bg-white dark:bg-[#1e1f20] px-3 py-1 text-xs font-semibold cursor-pointer"
              >
                إعادة المحاولة
              </button>
            </div>
          )}

          {/* KPI Executive Cards */}
          {loading && !data ? (
            <div className="flex items-center justify-center gap-2 rounded-2xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] py-16 text-sm text-slate-500 dark:text-[#9aa0a6]">
              <Loader2 className="h-5 w-5 animate-spin text-indigo-600 dark:text-[#8ab4f8]" />
              <span>جارٍ حساب تحليلات الإنتاج والسرعة...</span>
            </div>
          ) : data && kpis ? (
            <>
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <div className="rounded-2xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] p-4 shadow-sm">
                  <div className="flex items-center justify-between gap-1 text-xs font-bold text-slate-500 dark:text-[#9aa0a6]">
                    <span>الإجمالي ({unitLabel})</span>
                    <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-50 dark:bg-[#8ab4f8]/15 text-indigo-600 dark:text-[#8ab4f8]">
                      <Layers className="h-3.5 w-3.5" />
                    </span>
                  </div>
                  <p className="mt-2 text-2xl font-black tabular-nums text-slate-900 dark:text-[#e3e3e3]">
                    {fmt(kpis.total)}
                  </p>
                  <p className="mt-1 text-[11px] text-slate-500 dark:text-[#9aa0a6] tabular-nums">
                    {fmt(kpis.distinct_models_count)} موديل • {fmt(kpis.operations_count)} عملية
                  </p>
                </div>

                <div className="rounded-2xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] p-4 shadow-sm">
                  <div className="flex items-center justify-between gap-1 text-xs font-bold text-slate-500 dark:text-[#9aa0a6]">
                    <span>المتوسط اليومي</span>
                    <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400">
                      <Activity className="h-3.5 w-3.5" />
                    </span>
                  </div>
                  <p className="mt-2 text-2xl font-black tabular-nums text-slate-900 dark:text-[#e3e3e3]">
                    {fmt(kpis.daily_average)}
                  </p>
                  <p className="mt-1 text-[11px] text-slate-500 dark:text-[#9aa0a6]">
                    {unitLabel} / يوم
                  </p>
                </div>

                <div className="rounded-2xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] p-4 shadow-sm">
                  <div className="flex items-center justify-between gap-1 text-xs font-bold text-slate-500 dark:text-[#9aa0a6]">
                    <span>أعلى ذروة</span>
                    <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-amber-50 dark:bg-amber-950/40 text-amber-600 dark:text-amber-400">
                      <Flame className="h-3.5 w-3.5" />
                    </span>
                  </div>
                  <p className="mt-2 text-2xl font-black tabular-nums text-slate-900 dark:text-[#e3e3e3]">
                    {fmt(kpis.peak_value)}
                  </p>
                  <p className="mt-1 truncate text-[11px] text-slate-500 dark:text-[#9aa0a6]">
                    {kpis.peak_label ? toLatinDigits(kpis.peak_label) : 'لا توجد ذروة مسجلة'}
                  </p>
                </div>

                <div className="rounded-2xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] p-4 shadow-sm">
                  <div className="flex items-center justify-between gap-1 text-xs font-bold text-slate-500 dark:text-[#9aa0a6]">
                    <span>مقارنة بالفترة السابقة</span>
                    <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-slate-100 dark:bg-[#28292c]">
                      {delta !== null && delta >= 0 ? (
                        <TrendingUp className="h-3.5 w-3.5 text-emerald-500" />
                      ) : delta !== null && delta < 0 ? (
                        <TrendingDown className="h-3.5 w-3.5 text-rose-500" />
                      ) : (
                        <Calendar className="h-3.5 w-3.5 text-slate-400 dark:text-[#9aa0a6]" />
                      )}
                    </span>
                  </div>
                  <p
                    className={`mt-2 text-2xl font-black tabular-nums ${
                      delta === null
                        ? 'text-slate-500 dark:text-[#9aa0a6]'
                        : delta >= 0
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-rose-600 dark:text-rose-400'
                    }`}
                  >
                    {delta === null
                      ? '—'
                      : toLatinDigits(`${delta > 0 ? '+' : ''}${delta}%`)}
                  </p>
                  <p className="mt-1 text-[11px] text-slate-500 dark:text-[#9aa0a6] tabular-nums">
                    السابق: {fmt(kpis.previous_period_total)} {unitLabel}
                  </p>
                </div>
              </div>

              {/* Department Comparison Strip (when 2+ departments are compared) */}
              {data.department_summaries.length >= 2 && (
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                  {data.department_summaries.map((ds) => {
                    const meta = SPEED_DEPARTMENT_MAP[ds.department] || SPEED_DEPARTMENTS[0];
                    const DeptIcon = meta.icon;
                    const barClr = isDark ? meta.darkColor : meta.color;
                    return (
                      <div
                        key={ds.department}
                        className="rounded-2xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] p-3.5 shadow-xs space-y-2"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-900 dark:text-[#e3e3e3]">
                            <span
                              className="h-2.5 w-2.5 rounded-full shrink-0"
                              style={{ backgroundColor: barClr }}
                            />
                            <DeptIcon className="h-3.5 w-3.5 text-slate-500 dark:text-[#9aa0a6]" />
                            {ds.department_label}
                          </span>
                          <span className="text-[11px] font-mono font-bold text-slate-500 dark:text-[#9aa0a6] tabular-nums">
                            {toLatinDigits(ds.share_pct)}%
                          </span>
                        </div>
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="text-lg font-black tabular-nums text-slate-900 dark:text-[#e3e3e3]">
                            {fmt(ds.total)} <span className="text-[11px] font-semibold text-slate-500 dark:text-[#9aa0a6]">{unitLabel}</span>
                          </span>
                          <span className="text-[11px] text-slate-500 dark:text-[#9aa0a6] tabular-nums">
                            متوسط {fmt(ds.daily_average)}/يوم
                          </span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-[#28292c]">
                          <div
                            className="h-full rounded-full transition-all"
                            style={{
                              width: `${Math.min(100, Math.max(0, ds.share_pct))}%`,
                              backgroundColor: barClr
                            }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Main Chart Card with Chart Mode Switcher (جنب بعض / فوق بعض / منحنى خطي) */}
              <section className="rounded-2xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] shadow-sm overflow-hidden">
                <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 dark:border-[#3c4043] px-4 sm:px-5 py-3.5">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h3 className="text-sm sm:text-base font-bold text-slate-900 dark:text-[#e3e3e3]">
                        {activeMonitors.length === 1
                          ? toLatinDigits(activeMonitors[0].name || SPEED_DEPARTMENT_MAP[activeMonitors[0].department]?.label)
                          : `مقارنة ${toLatinDigits(activeMonitors.length)} مراقبات`}
                      </h3>
                      {revalidating && (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-500 dark:text-[#8ab4f8]" />
                      )}
                    </div>
                    <p className="mt-0.5 text-[11px] text-slate-500 dark:text-[#9aa0a6] tabular-nums">
                      {toLatinDigits(data.date_from)} — {toLatinDigits(data.date_to)} • {data.unit_phrase}
                      {data.brand ? ` • البراند: ${toLatinDigits(data.brand)}` : ''}
                      {selectedStageTasks.length > 0 ? ` • المراحل: ${selectedStageTasks.join('، ')}` : ''}
                    </p>
                  </div>

                  {/* Chart Mode Segmented Switcher */}
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="inline-flex items-center rounded-xl border border-slate-200 dark:border-[#3c4043] bg-slate-100 dark:bg-[#28292c] p-1 gap-1">
                      {(
                        [
                          { key: 'grouped' as const, label: 'جنب بعض', icon: BarChart3 },
                          { key: 'stacked' as const, label: 'فوق بعض', icon: Layers },
                          { key: 'line' as const, label: 'منحنى خطي', icon: LineChartIcon }
                        ] as const
                      ).map((mode) => {
                        const Icon = mode.icon;
                        const active = chartMode === mode.key;
                        return (
                          <button
                            key={mode.key}
                            type="button"
                            onClick={() => setChartMode(mode.key)}
                            className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-bold transition cursor-pointer ${
                              active
                                ? 'bg-white dark:bg-[#1e1f20] text-indigo-700 dark:text-[#8ab4f8] shadow-xs'
                                : 'text-slate-600 dark:text-[#c4c7c5] hover:text-slate-900 dark:hover:text-[#e3e3e3]'
                            }`}
                          >
                            <Icon className="h-3.5 w-3.5" />
                            <span>{mode.label}</span>
                          </button>
                        );
                      })}
                    </div>

                    <button
                      type="button"
                      onClick={() => printRef.current()}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] hover:bg-slate-50 dark:hover:bg-[#323438] px-3 py-2 text-xs font-bold text-slate-700 dark:text-[#e3e3e3] transition cursor-pointer"
                      title="طباعة التقرير بالأبيض والأسود A4"
                    >
                      <Printer className="h-3.5 w-3.5" />
                      <span className="hidden sm:inline">طباعة</span>
                    </button>
                  </div>
                </header>

                <div className="p-4 sm:p-5 space-y-3">
                  {/* Series Color Legend + Drill-Down Hint */}
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      {activeSeries.map((s) => (
                        <span
                          key={s.key}
                          className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] px-2.5 py-0.5 text-[11px] font-bold text-slate-700 dark:text-[#e3e3e3]"
                        >
                          <span
                            className="h-2.5 w-2.5 rounded-full shrink-0"
                            style={{ backgroundColor: s.color }}
                          />
                          <span>{toLatinDigits(s.label)}</span>
                        </span>
                      ))}
                    </div>

                    {selectedBucket ? (
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-indigo-200 dark:border-[#8ab4f8]/40 bg-indigo-50 dark:bg-[#8ab4f8]/15 px-2.5 py-0.5 text-[11px] font-bold text-indigo-700 dark:text-[#8ab4f8]">
                        مفلتر على: {toLatinDigits(selectedBucket.label)} ({fmt(selectedBucket.total)} {unitLabel})
                        <button
                          type="button"
                          onClick={() => setSelectedBucketKey(null)}
                          className="rounded-full p-0.5 hover:bg-indigo-200/60 dark:hover:bg-[#323438] cursor-pointer"
                          title="إلغاء فلتر اليوم"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </span>
                    ) : (
                      <span className="text-[11px] text-slate-500 dark:text-[#9aa0a6]">
                        اضغط على أي عمود أو نقطة لفلترة جدول التفاصيل على ذلك اليوم
                      </span>
                    )}
                  </div>

                  {/* Chart Canvas */}
                  {!hasAnyChartData ? (
                    <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-slate-200 dark:border-[#3c4043] bg-slate-50/50 dark:bg-[#28292c]/50 py-12 text-center">
                      <BarChart3 className="h-6 w-6 text-slate-400 dark:text-[#9aa0a6]" />
                      <p className="text-sm font-semibold text-slate-700 dark:text-[#e3e3e3]">
                        لا يوجد إنتاج مسجّل في هذا النطاق
                      </p>
                      <p className="text-xs text-slate-500 dark:text-[#9aa0a6]">
                        جرّب توسيع الفترة الزمنية أو تعديل فلتر البراند أو الموظفين.
                      </p>
                    </div>
                  ) : (
                    <div ref={chartWrapRef} className="h-[300px] sm:h-[340px] w-full" dir="ltr">
                      <ResponsiveContainer width="100%" height="100%">
                        {chartMode === 'line' ? (
                          <LineChart
                            data={chartRows}
                            margin={{ top: 22, right: 16, left: -10, bottom: 6 }}
                            onClick={handleChartPointClick}
                          >
                            <CartesianGrid
                              strokeDasharray="3 3"
                              stroke={isDark ? '#3c4043' : '#e2e8f0'}
                              vertical={false}
                            />
                            <XAxis
                              dataKey="short_label"
                              tick={{ fontSize: 11, fill: isDark ? '#c4c7c5' : '#475569' }}
                              axisLine={{ stroke: isDark ? '#3c4043' : '#cbd5e1' }}
                              tickLine={{ stroke: isDark ? '#3c4043' : '#cbd5e1' }}
                              interval={
                                chartRows.length > 14
                                  ? Math.max(0, Math.ceil(chartRows.length / Math.max(6, Math.floor(chartWidth / 72))) - 1)
                                  : 0
                              }
                            />
                            <YAxis
                              tick={{ fontSize: 11, fill: isDark ? '#c4c7c5' : '#475569' }}
                              axisLine={{ stroke: isDark ? '#3c4043' : '#cbd5e1' }}
                              tickLine={{ stroke: isDark ? '#3c4043' : '#cbd5e1' }}
                              tickFormatter={(v) => fmt(v)}
                              allowDecimals={unit === 'dozen' || unit === 'set'}
                            />
                            <Tooltip content={renderCustomTooltip} />
                            {activeSeries.map((s) => (
                              <Line
                                key={s.key}
                                type="monotone"
                                dataKey={s.dataKey}
                                name={s.label}
                                stroke={s.color}
                                strokeWidth={2.5}
                                dot={chartRows.length <= 20 ? { r: 3.5, fill: s.color, strokeWidth: 0 } : false}
                                activeDot={{ r: 5.5, strokeWidth: 2, stroke: isDark ? '#1e1f20' : '#ffffff' }}
                              />
                            ))}
                          </LineChart>
                        ) : (
                          <BarChart
                            data={chartRows}
                            margin={{ top: 26, right: 12, left: -10, bottom: 6 }}
                            barGap={2}
                          >
                            <CartesianGrid
                              strokeDasharray="3 3"
                              stroke={isDark ? '#3c4043' : '#e2e8f0'}
                              vertical={false}
                            />
                            <XAxis
                              dataKey="short_label"
                              tick={{ fontSize: 11, fill: isDark ? '#c4c7c5' : '#475569' }}
                              axisLine={{ stroke: isDark ? '#3c4043' : '#cbd5e1' }}
                              tickLine={{ stroke: isDark ? '#3c4043' : '#cbd5e1' }}
                              interval={
                                chartRows.length > 14
                                  ? Math.max(0, Math.ceil(chartRows.length / Math.max(6, Math.floor(chartWidth / 72))) - 1)
                                  : 0
                              }
                            />
                            <YAxis
                              tick={{ fontSize: 11, fill: isDark ? '#c4c7c5' : '#475569' }}
                              axisLine={{ stroke: isDark ? '#3c4043' : '#cbd5e1' }}
                              tickLine={{ stroke: isDark ? '#3c4043' : '#cbd5e1' }}
                              tickFormatter={(v) => fmt(v)}
                              allowDecimals={unit === 'dozen' || unit === 'set'}
                            />
                            <Tooltip
                              cursor={{
                                fill: isDark
                                  ? 'rgba(138, 180, 248, 0.10)'
                                  : 'rgba(79, 70, 229, 0.08)'
                              }}
                              content={renderCustomTooltip}
                            />
                            {activeSeries.map((s, sIdx) => {
                              const isStacked = chartMode === 'stacked' && activeSeries.length > 1;
                              const isTopOfStack = isStacked && sIdx === activeSeries.length - 1;
                              return (
                                <Bar
                                  key={s.key}
                                  dataKey={s.dataKey}
                                  name={s.label}
                                  stackId={isStacked ? 'speedStack' : undefined}
                                  fill={s.color}
                                  radius={isStacked && !isTopOfStack ? [0, 0, 0, 0] : [5, 5, 0, 0]}
                                  maxBarSize={activeSeries.length > 2 && !isStacked ? 26 : 44}
                                  className="cursor-pointer"
                                  onClick={(entry) => handleChartPointClick(entry)}
                                >
                                  {activeSeries.length === 1 &&
                                    chartRows.map((pt) => {
                                      const isSelected = selectedBucketKey === pt.key;
                                      const dimmed = selectedBucketKey !== null && !isSelected;
                                      return (
                                        <Cell
                                          key={pt.key}
                                          fill={s.color}
                                          fillOpacity={dimmed ? 0.35 : 1}
                                          stroke={
                                            isSelected ? (isDark ? '#e3e3e3' : '#0f172a') : 'none'
                                          }
                                          strokeWidth={isSelected ? 1.5 : 0}
                                        />
                                      );
                                    })}
                                  <LabelList
                                    dataKey={s.dataKey}
                                    content={makeCollisionFreeLabelRenderer(sIdx)}
                                  />
                                </Bar>
                              );
                            })}
                          </BarChart>
                        )}
                      </ResponsiveContainer>
                    </div>
                  )}
                </div>
              </section>

              {/* Ranked Worker Productivity Leaderboard (ترتيب وإنتاجية الموظفين) */}
              {leaderboard.length > 0 && (
                <section className="rounded-2xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] shadow-sm overflow-hidden">
                  <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 dark:border-[#3c4043] px-4 sm:px-5 py-3.5">
                    <div className="flex items-center gap-2">
                      <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-amber-50 dark:bg-amber-950/40 text-amber-600 dark:text-amber-400">
                        <Award className="h-4 w-4" />
                      </span>
                      <div>
                        <h3 className="text-sm font-bold text-slate-900 dark:text-[#e3e3e3]">
                          ترتيب وإنتاجية الموظفين ({toLatinDigits(leaderboard.length)})
                        </h3>
                        <p className="text-[11px] text-slate-500 dark:text-[#9aa0a6]">
                          اضغط على أي موظف لتحديده ومقارنته مباشرة على الرسم البياني
                        </p>
                      </div>
                    </div>
                    {selectedWorkers.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setSelectedWorkers([])}
                        className="rounded-lg bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] px-2.5 py-1 text-[11px] font-bold text-slate-600 dark:text-[#c4c7c5] cursor-pointer"
                      >
                        عرض جميع الموظفين
                      </button>
                    )}
                  </header>

                  <div className="divide-y divide-slate-100 dark:divide-[#3c4043]/70">
                    {leaderboard.map((w) => {
                      const color = workerColorMap.get(w.key) || getSeriesColor(w.rank - 1, isDark);
                      const isPicked = selectedWorkers.includes(w.key);
                      const deptMeta = SPEED_DEPARTMENT_MAP[w.department];
                      return (
                        <button
                          key={w.key}
                          type="button"
                          onClick={() => handleToggleLeaderboardWorker(w.key)}
                          className={`w-full px-4 sm:px-5 py-3 text-start transition cursor-pointer ${
                            isPicked
                              ? 'bg-indigo-50/70 dark:bg-[#8ab4f8]/12'
                              : 'hover:bg-slate-50/80 dark:hover:bg-[#28292c]/70'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <span
                                className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg font-mono text-xs font-black tabular-nums ${
                                  w.rank === 1
                                    ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300'
                                    : w.rank === 2
                                    ? 'bg-slate-200 dark:bg-[#323438] text-slate-700 dark:text-[#e3e3e3]'
                                    : w.rank === 3
                                    ? 'bg-orange-100 dark:bg-orange-950/50 text-orange-800 dark:text-orange-300'
                                    : 'bg-slate-100 dark:bg-[#28292c] text-slate-500 dark:text-[#9aa0a6]'
                                }`}
                              >
                                #{toLatinDigits(w.rank)}
                              </span>
                              <span
                                className="h-3 w-3 rounded-full shrink-0"
                                style={{ backgroundColor: color }}
                              />
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="text-xs sm:text-sm font-bold text-slate-900 dark:text-[#e3e3e3] truncate">
                                    {toLatinDigits(w.name)}
                                  </span>
                                  {w.employee_code ? (
                                    <span
                                      dir="ltr"
                                      className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-[#28292c] text-[10px] font-mono font-bold text-slate-600 dark:text-[#c4c7c5]"
                                    >
                                      {toLatinDigits(w.employee_code)}
                                    </span>
                                  ) : null}
                                  <span
                                    className={`px-2 py-0.2 rounded-full border text-[10px] font-bold ${
                                      deptMeta?.badgeClass ||
                                      'bg-slate-100 dark:bg-[#28292c] border-slate-200 dark:border-[#3c4043] text-slate-600 dark:text-[#c4c7c5]'
                                    }`}
                                  >
                                    {w.role_hint || w.department_label}
                                  </span>
                                </div>
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-4 text-xs tabular-nums">
                              <div className="text-end">
                                <span className="block text-[10px] text-slate-500 dark:text-[#9aa0a6]">
                                  الإجمالي
                                </span>
                                <span className="font-mono font-black text-slate-900 dark:text-[#e3e3e3]">
                                  {fmt(w.total)} {unitLabel}
                                </span>
                              </div>
                              <div className="text-end">
                                <span className="block text-[10px] text-slate-500 dark:text-[#9aa0a6]">
                                  المتوسط اليومي
                                </span>
                                <span className="font-mono font-bold text-slate-700 dark:text-[#c4c7c5]">
                                  {fmt(w.daily_average)}
                                </span>
                              </div>
                              <div className="text-end hidden sm:block">
                                <span className="block text-[10px] text-slate-500 dark:text-[#9aa0a6]">
                                  أيام الإنتاج
                                </span>
                                <span className="font-mono font-bold text-slate-700 dark:text-[#c4c7c5]">
                                  {fmt(w.active_days)} يوم
                                </span>
                              </div>
                              <div className="text-end hidden md:block">
                                <span className="block text-[10px] text-slate-500 dark:text-[#9aa0a6]">
                                  أعلى ذروة
                                </span>
                                <span className="font-mono font-bold text-slate-700 dark:text-[#c4c7c5]">
                                  {fmt(w.peak_value)}
                                  {w.peak_date ? ` (${toLatinDigits(w.peak_date.slice(5))})` : ''}
                                </span>
                              </div>
                              <div className="text-end min-w-[46px]">
                                <span className="block text-[10px] text-slate-500 dark:text-[#9aa0a6]">
                                  الحصة
                                </span>
                                <span className="font-mono font-black text-indigo-600 dark:text-[#8ab4f8]">
                                  {toLatinDigits(w.share_pct)}%
                                </span>
                              </div>
                            </div>
                          </div>

                          {/* Visual Share Progress Bar */}
                          <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-[#28292c]">
                            <div
                              className="h-full rounded-full transition-all"
                              style={{
                                width: `${Math.min(100, Math.max(2, w.share_pct))}%`,
                                backgroundColor: color
                              }}
                            />
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </section>
              )}

              {/* Drill-Down Operations Table (التفاصيل والـ Drill-down) */}
              <section className="rounded-2xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] shadow-sm overflow-hidden">
                <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 dark:bg-[#28292c] px-4 py-3 border-b border-slate-200 dark:border-[#3c4043]">
                  <button
                    type="button"
                    onClick={() => setDrilldownOpen((prev) => !prev)}
                    className="flex items-center gap-2 text-xs sm:text-sm font-bold text-slate-800 dark:text-[#e3e3e3] cursor-pointer"
                  >
                    <span>التفاصيل والـ Drill-down</span>
                    <span className="rounded-full bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] px-2 py-0.5 text-[11px] font-mono font-bold tabular-nums text-slate-600 dark:text-[#c4c7c5]">
                      {fmt(visibleDrilldown.length)} عملية
                    </span>
                    {selectedBucket && (
                      <span className="text-[11px] font-bold text-indigo-600 dark:text-[#8ab4f8]">
                        ({toLatinDigits(selectedBucket.short_label)})
                      </span>
                    )}
                    {drilldownOpen ? (
                      <ChevronUp className="h-4 w-4 text-slate-400 dark:text-[#9aa0a6]" />
                    ) : (
                      <ChevronDown className="h-4 w-4 text-slate-400 dark:text-[#9aa0a6]" />
                    )}
                  </button>

                  <div className="flex items-center gap-2">
                    {selectedBucket && (
                      <button
                        type="button"
                        onClick={() => setSelectedBucketKey(null)}
                        className="rounded-lg bg-indigo-50 dark:bg-[#8ab4f8]/15 px-2.5 py-1 text-[11px] font-bold text-indigo-700 dark:text-[#8ab4f8] cursor-pointer"
                      >
                        عرض كل الأيام
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={handleExportCsv}
                      disabled={visibleDrilldown.length === 0}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-white dark:bg-[#1e1f20] border border-slate-300 dark:border-[#3c4043] hover:bg-slate-50 dark:hover:bg-[#323438] disabled:opacity-50 px-3 py-1.5 text-xs font-bold text-slate-700 dark:text-[#e3e3e3] transition cursor-pointer"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>تصدير Excel</span>
                    </button>
                  </div>
                </div>

                {drilldownOpen && (
                  <div className="bg-white dark:bg-[#1e1f20]">
                    {visibleDrilldown.length === 0 ? (
                      <p className="py-8 text-center text-xs text-slate-500 dark:text-[#9aa0a6]">
                        لا توجد عمليات مسجلة في هذا النطاق.
                      </p>
                    ) : (
                      <div className="overflow-x-auto max-h-[380px] overflow-y-auto">
                        <table className="w-full text-xs text-right">
                          <thead className="sticky top-0 bg-slate-50 dark:bg-[#28292c] text-slate-500 dark:text-[#9aa0a6] border-b border-slate-200 dark:border-[#3c4043]">
                            <tr>
                              <th className="px-3 py-2.5 font-bold">التاريخ</th>
                              {activeDepartments.length >= 2 && (
                                <th className="px-3 py-2.5 font-bold">القسم</th>
                              )}
                              <th className="px-3 py-2.5 font-bold">الموظف / الجهة</th>
                              <th className="px-3 py-2.5 font-bold">كود الموديل</th>
                              <th className="px-3 py-2.5 font-bold">القطعة</th>
                              <th className="px-3 py-2.5 font-bold">اللون</th>
                              <th className="px-3 py-2.5 font-bold">المقاس</th>
                              <th className="px-3 py-2.5 font-bold">المرحلة</th>
                              <th className="px-3 py-2.5 text-center font-bold">
                                الكمية ({unitLabel})
                              </th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 dark:divide-[#3c4043]/70">
                            {visibleDrilldown.map((row) => {
                              const dMeta = SPEED_DEPARTMENT_MAP[row.department];
                              return (
                                <tr
                                  key={row.id}
                                  className="hover:bg-slate-50/80 dark:hover:bg-[#28292c]/80 text-slate-700 dark:text-[#e3e3e3]"
                                >
                                  <td className="px-3 py-2 font-mono tabular-nums whitespace-nowrap text-slate-500 dark:text-[#9aa0a6]">
                                    {toLatinDigits(row.date)}
                                  </td>
                                  {activeDepartments.length >= 2 && (
                                    <td className="px-3 py-2 whitespace-nowrap">
                                      <span
                                        className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                                          dMeta?.badgeClass || ''
                                        }`}
                                      >
                                        {row.department_label}
                                      </span>
                                    </td>
                                  )}
                                  <td className="px-3 py-2 whitespace-nowrap font-semibold text-slate-800 dark:text-[#e3e3e3]">
                                    {toLatinDigits(row.worker_name || '—')}
                                  </td>
                                  <td className="px-3 py-2 whitespace-nowrap">
                                    <div className="flex items-center gap-1.5">
                                      <span className="font-bold text-slate-900 dark:text-[#e3e3e3]">
                                        {toLatinDigits(row.model_code)}
                                      </span>
                                      {onOpenUnifiedModelCard && (
                                        <button
                                          type="button"
                                          onClick={() =>
                                            onOpenUnifiedModelCard(
                                              row.model_client_id || String(row.model_id)
                                            )
                                          }
                                          className="rounded p-0.5 text-indigo-600 dark:text-[#8ab4f8] hover:bg-indigo-50 dark:hover:bg-[#8ab4f8]/15 cursor-pointer"
                                          title="فتح بطاقة الموديل الشاملة"
                                        >
                                          <ExternalLink className="h-3 w-3" />
                                        </button>
                                      )}
                                    </div>
                                    {(row.model_type || row.brand) && (
                                      <span className="block text-[10px] text-slate-400 dark:text-[#9aa0a6]">
                                        {[row.model_type, row.brand].filter(Boolean).join(' • ')}
                                      </span>
                                    )}
                                  </td>
                                  <td className="px-3 py-2 whitespace-nowrap text-slate-600 dark:text-[#c4c7c5]">
                                    {toLatinDigits(row.piece_label || '—')}
                                  </td>
                                  <td className="px-3 py-2 whitespace-nowrap text-slate-600 dark:text-[#c4c7c5]">
                                    {toLatinDigits(row.color_name || '—')}
                                  </td>
                                  <td className="px-3 py-2 whitespace-nowrap font-mono text-slate-600 dark:text-[#c4c7c5]">
                                    {toLatinDigits(row.size_name || '—')}
                                  </td>
                                  <td className="px-3 py-2 whitespace-nowrap text-slate-600 dark:text-[#c4c7c5]">
                                    {row.stage_task ? (
                                      <span className="rounded-md bg-violet-50 dark:bg-violet-950/40 border border-violet-200 dark:border-violet-800/60 px-2 py-0.5 text-[10px] font-bold text-violet-700 dark:text-violet-300">
                                        {toLatinDigits(row.stage_task)}
                                      </span>
                                    ) : (
                                      '—'
                                    )}
                                  </td>
                                  <td className="px-3 py-2 text-center font-mono font-black tabular-nums text-indigo-700 dark:text-[#8ab4f8]">
                                    {fmt(row.value)}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}
              </section>
            </>
          ) : null}
        </>
      )}

      {/* Add / Edit Monitor Modal (100% Custom Joneer Dropdowns — Zero native <select>) */}
      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 dark:bg-black/75 backdrop-blur-xs p-3 sm:p-4"
          dir="rtl"
          onClick={() => setModalOpen(false)}
        >
          <div
            className="w-full max-w-xl rounded-2xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] shadow-2xl overflow-visible"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-[#3c4043] px-5 py-4">
              <div className="flex items-center gap-2.5">
                <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-50 dark:bg-[#8ab4f8]/15 text-indigo-600 dark:text-[#8ab4f8]">
                  <Gauge className="h-4 w-4" />
                </span>
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-[#e3e3e3]">
                    {editingMonitor ? 'تعديل مراقبة محفوظة' : 'إضافة مراقبة جديدة'}
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-[#9aa0a6]">
                    اختر القسم وإعدادات العرض الافتراضية لحفظها ومزامنتها مع حسابك.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="rounded-lg p-1.5 text-slate-400 dark:text-[#9aa0a6] hover:bg-slate-100 dark:hover:bg-[#28292c] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSaveModal} className="p-5 space-y-4">
              <label className="block">
                <span className="mb-1 block text-[11px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                  اسم المراقبة (اختياري — يُولَّد تلقائياً إذا تُرك فارغاً)
                </span>
                <input
                  type="text"
                  value={modalForm.name}
                  onChange={(e) =>
                    setModalForm((prev) => ({ ...prev, name: toLatinDigits(e.target.value) }))
                  }
                  placeholder="مثال: تشطيب العمال، سرعة القص، مراقبة المكواة"
                  maxLength={120}
                  className="h-10 w-full rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] px-3 text-sm text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#9aa0a6] focus:border-indigo-500 dark:focus:border-[#8ab4f8] focus:outline-none focus:ring-2 focus:ring-indigo-100 dark:focus:ring-[#8ab4f8]/25"
                />
              </label>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <SpeedSingleSelect
                  label="القسم (كل أقسام المصنع الـ 7)"
                  value={modalForm.department}
                  options={modalDepartmentOptions}
                  onChange={(dept) =>
                    setModalForm((prev) => ({
                      ...prev,
                      department: dept,
                      workers: dept === prev.department ? prev.workers : []
                    }))
                  }
                />

                <SpeedSingleSelect
                  label="وحدة القياس الافتراضية"
                  value={modalForm.unit}
                  options={unitDropdownOptions}
                  onChange={(u) => setModalForm((prev) => ({ ...prev, unit: u }))}
                />

                <SpeedSingleSelect
                  label="الفترة الزمنية الافتراضية"
                  value={modalForm.period}
                  options={periodDropdownOptions}
                  onChange={(p) => {
                    setModalForm((prev) => {
                      const next = { ...prev, period: p };
                      if (p === 'custom' && (!next.custom_date_from || !next.custom_date_to)) {
                        const def = defaultCustomDates();
                        next.custom_date_from = next.custom_date_from || def.from;
                        next.custom_date_to = next.custom_date_to || def.to;
                      }
                      return next;
                    });
                  }}
                />

                <SpeedSingleSelect
                  label="التجميع الزمني"
                  value={modalForm.granularity}
                  options={granularityDropdownOptions}
                  onChange={(g) => setModalForm((prev) => ({ ...prev, granularity: g }))}
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <SpeedSingleSelect
                  label="البراند / المصنع (اختياري)"
                  value={modalForm.brand}
                  options={brandDropdownOptions}
                  onChange={(b) => setModalForm((prev) => ({ ...prev, brand: b }))}
                  searchable
                  searchPlaceholder="ابحث عن براند..."
                />

                <WorkerMultiPicker
                  label={
                    modalWorkersLoading
                      ? 'الموظفون المحددون مسبقاً (جارٍ التحميل...)'
                      : 'الموظفون المحددون مسبقاً (اختياري)'
                  }
                  workers={modalWorkers}
                  selectedKeys={modalForm.workers}
                  onChange={(wks) => setModalForm((prev) => ({ ...prev, workers: wks }))}
                  disabled={!WORKER_TRACKED_DEPTS.has(modalForm.department)}
                  disabledHint="القسم لا يتتبع عمالاً منفردين"
                />
              </div>

              {modalForm.period === 'custom' && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className="block">
                    <span className="mb-1 block text-[11px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                      من تاريخ
                    </span>
                    <input
                      type="date"
                      value={modalForm.custom_date_from}
                      onChange={(e) =>
                        setModalForm((prev) => ({ ...prev, custom_date_from: e.target.value }))
                      }
                      required
                      className="h-10 w-full rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] px-3 text-sm font-mono text-slate-900 dark:text-[#e3e3e3] focus:border-indigo-500 dark:focus:border-[#8ab4f8] focus:outline-none"
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-[11px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                      إلى تاريخ
                    </span>
                    <input
                      type="date"
                      value={modalForm.custom_date_to}
                      onChange={(e) =>
                        setModalForm((prev) => ({ ...prev, custom_date_to: e.target.value }))
                      }
                      required
                      className="h-10 w-full rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] px-3 text-sm font-mono text-slate-900 dark:text-[#e3e3e3] focus:border-indigo-500 dark:focus:border-[#8ab4f8] focus:outline-none"
                    />
                  </label>
                </div>
              )}

              <div className="flex items-center justify-end gap-2 border-t border-slate-100 dark:border-[#3c4043] pt-4">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] px-4 py-2 text-xs font-bold text-slate-700 dark:text-[#e3e3e3] transition cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={modalSaving}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 px-5 py-2 text-xs font-bold text-white shadow-sm transition cursor-pointer"
                >
                  {modalSaving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  <span>{editingMonitor ? 'حفظ التعديلات' : 'حفظ المراقبة'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
