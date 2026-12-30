import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Award,
  BarChart3,
  Boxes,
  Building2,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Download,
  ExternalLink,
  Factory,
  Gauge,
  Layers,
  Loader2,
  Package,
  Printer,
  RefreshCw,
  Scissors,
  Search,
  Shirt,
  Sparkles,
  Star,
  X
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  LabelList,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from 'recharts';
import { api } from '../api/client';
import { useApp } from '../context/AppContext';
import { useTheme } from '../context/ThemeContext';
import { MaterialsReportSection } from './MaterialsAndModelConsumptionReports';
import { ProductionSpeedStudio } from './reports/ProductionSpeedStudio';
import type { StageNavigateFn } from '../utils/stageNavigation';
import { datedFileName, exportCsv } from '../utils/exportExcel';
import {
  escapeHtml,
  logClientPrintAction,
  openUnifiedPrintWindow,
  renderSignatureBar
} from '../utils/printShared';
import type {
  FilteredModelItem,
  ModelsReportResponse,
  ReportMilestoneKey,
  WorkshopEvaluationReportRow,
  WorkshopEvaluationStage,
  WorkshopEvaluationsReportResponse
} from '../types';
import { WORKSHOP_EVALUATION_CRITERIA } from '../types';
import { toLatinDigits } from '../utils/latinDigits';
import {
  fetchWithCache,
  getCached,
  invalidateCache,
  isCacheStale
} from '../utils/viewDataCache';
import { ThumbImage } from './ZoomableImage';

const REPORTS_SWR_TTL_MS = 45_000;

/* ------------------------------------------------------------------ */
/* Types & constants                                                   */
/* ------------------------------------------------------------------ */

type ReportTab = 'models' | 'production' | 'materials' | 'workshop_evaluations';
type MetricMode = 'models' | 'pieces';
type ModelsPeriodKey = 'all' | 'this_month' | '30d' | 'custom';
type EvalCategoryFilter = 'all' | 'printing' | 'sewing' | 'finishing';
type EvalSortKey = 'rating' | 'least_delay' | 'least_shortage' | 'most_dispatches';

const BOYS_COLOR = '#3B82F6';
const GIRLS_COLOR = '#EC4899';

const TAB_META: Array<{
  key: ReportTab;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { key: 'models', label: 'توزيع الموديلات', icon: Boxes },
  { key: 'production', label: 'الإنتاج والسرعة', icon: Gauge },
  { key: 'materials', label: 'الخامات والاستهلاك', icon: Layers },
  { key: 'workshop_evaluations', label: 'تقييم الورش', icon: Star }
];

const MODELS_PERIOD_OPTIONS: Array<{ key: ModelsPeriodKey; label: string }> = [
  { key: 'all', label: 'كل الوقت' },
  { key: 'this_month', label: 'الشهر الحالي' },
  { key: '30d', label: 'آخر 30 يوم' },
  { key: 'custom', label: 'فترة مخصصة' }
];

const EVAL_SORT_OPTIONS: Array<{ key: EvalSortKey; label: string }> = [
  { key: 'rating', label: 'الأعلى تقييماً' },
  { key: 'least_delay', label: 'الأقل تأخيراً' },
  { key: 'least_shortage', label: 'الأقل عجزاً' },
  { key: 'most_dispatches', label: 'الأكثر تشغيلات' }
];

const COMPOSITION_FILTER_LABELS: Record<string, string> = {
  one_piece: 'قطعة واحدة',
  tshirt_only: 'تيشيرت فقط',
  pants_only: 'بنطلون فقط',
  two_pieces: 'قطعتان',
  three_pieces: 'ثلاث قطع'
};

const MILESTONE_ICONS: Record<ReportMilestoneKey, React.ComponentType<{ className?: string }>> = {
  design: Sparkles,
  cut: Scissors,
  printed: Printer,
  sewn: Shirt,
  dozens: Package
};

const MILESTONE_COLORS: Record<ReportMilestoneKey, string> = {
  design: '#6366F1',
  cut: '#0EA5E9',
  printed: '#8B5CF6',
  sewn: '#F59E0B',
  dozens: '#10B981'
};

const EMPTY_TOTALS = {
  models: 0,
  boys_models: 0,
  girls_models: 0,
  pieces: 0,
  boys_pieces: 0,
  girls_pieces: 0,
  size_categories: 0
};

const numberFormatter = new Intl.NumberFormat('en-US');
const fmt = (value: number | null | undefined): string =>
  numberFormatter.format(Number(value || 0));

const toneClasses: Record<string, { wrap: string; text: string }> = {
  slate: {
    wrap: 'bg-slate-100 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5]',
    text: 'text-slate-900 dark:text-[#e3e3e3]'
  },
  blue: {
    wrap: 'bg-blue-50 dark:bg-blue-950/40 text-blue-600 dark:text-blue-400',
    text: 'text-blue-700 dark:text-blue-300'
  },
  pink: {
    wrap: 'bg-pink-50 dark:bg-pink-950/40 text-pink-600 dark:text-pink-400',
    text: 'text-pink-700 dark:text-pink-300'
  },
  emerald: {
    wrap: 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400',
    text: 'text-emerald-700 dark:text-emerald-300'
  },
  amber: {
    wrap: 'bg-amber-50 dark:bg-amber-950/40 text-amber-600 dark:text-amber-400',
    text: 'text-amber-700 dark:text-amber-300'
  },
  rose: {
    wrap: 'bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-400',
    text: 'text-rose-700 dark:text-rose-300'
  },
  indigo: {
    wrap: 'bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600 dark:text-indigo-400',
    text: 'text-indigo-700 dark:text-indigo-300'
  }
};

const inputClass =
  'h-10 w-full rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] px-3 text-sm text-slate-900 dark:text-[#e3e3e3] dark:placeholder-[#8e918f] focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-100 dark:focus:ring-indigo-900/40';

/* ------------------------------------------------------------------ */
/* Presentational helpers                                              */
/* ------------------------------------------------------------------ */

const StatCard: React.FC<{
  label: string;
  value: string;
  hint?: string;
  icon: React.ReactNode;
  tone?: keyof typeof toneClasses;
}> = ({ label, value, hint, icon, tone = 'slate' }) => {
  const cls = toneClasses[tone] || toneClasses.slate;
  return (
    <div className="rounded-2xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] p-4 shadow-sm">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-slate-500 dark:text-[#9aa0a6]">{label}</span>
        <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${cls.wrap}`}>
          {icon}
        </span>
      </div>
      <p className={`mt-2 text-2xl font-bold tabular-nums ${cls.text}`}>{value}</p>
      {hint ? <p className="mt-1 text-xs text-slate-500 dark:text-[#9aa0a6]">{hint}</p> : null}
    </div>
  );
};

const SectionCard: React.FC<{
  title: string;
  subtitle?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}> = ({ title, subtitle, action, children, className = '' }) => (
  <section
    className={`rounded-2xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] shadow-sm ${className}`}
  >
    <header className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 dark:border-[#3c4043] px-4 sm:px-5 pb-3 pt-4">
      <div className="min-w-0">
        <h2 className="text-sm font-bold text-slate-800 dark:text-[#e3e3e3]">{title}</h2>
        {subtitle ? (
          <p className="mt-0.5 text-xs text-slate-500 dark:text-[#9aa0a6]">{subtitle}</p>
        ) : null}
      </div>
      {action}
    </header>
    <div className="p-4 sm:p-5">{children}</div>
  </section>
);

const LoadingBlock: React.FC<{ label?: string }> = ({ label = 'جارٍ تحميل البيانات...' }) => (
  <div className="flex items-center justify-center gap-2 py-12 text-sm text-slate-500 dark:text-[#9aa0a6]">
    <Loader2 className="h-4 w-4 animate-spin" />
    <span>{label}</span>
  </div>
);

const EmptyState: React.FC<{ title: string; hint?: string; icon?: React.ReactNode }> = ({
  title,
  hint,
  icon
}) => (
  <div className="flex flex-col items-center justify-center gap-2 py-12 text-center">
    <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-slate-100 dark:bg-[#28292c] text-slate-400">
      {icon || <BarChart3 className="h-5 w-5" />}
    </span>
    <p className="text-sm font-semibold text-slate-700 dark:text-[#e3e3e3]">{title}</p>
    {hint ? <p className="max-w-sm text-xs text-slate-500 dark:text-[#9aa0a6]">{hint}</p> : null}
  </div>
);

const ErrorBanner: React.FC<{ message: string; onRetry: () => void }> = ({ message, onRetry }) => (
  <div className="flex items-center justify-between gap-3 rounded-xl border border-rose-200 dark:border-rose-800/60 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-sm text-rose-700 dark:text-rose-300">
    <span className="flex items-center gap-2">
      <AlertTriangle className="h-4 w-4 shrink-0" />
      {message}
    </span>
    <button
      type="button"
      onClick={onRetry}
      className="rounded-lg border border-rose-300 dark:border-rose-800/60 bg-white dark:bg-[#1e1f20] px-3 py-1 text-xs font-semibold text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-950/70 cursor-pointer shrink-0"
    >
      إعادة المحاولة
    </button>
  </div>
);

const ProgressBar: React.FC<{ value: number; color: string; trackClassName?: string }> = ({
  value,
  color,
  trackClassName = 'bg-slate-100 dark:bg-[#28292c]'
}) => (
  <div className={`h-2 w-full overflow-hidden rounded-full ${trackClassName}`}>
    <div
      className="h-full rounded-full transition-all"
      style={{ width: `${Math.min(100, Math.max(0, value))}%`, backgroundColor: color }}
    />
  </div>
);

/** Smart Permanent Bar Label: crisp white inside tall bars, theme-aware above short bars. */
const makeModelsBarLabelRenderer = (isDark: boolean) => {
  return (props: any) => {
    const { x, y, width, height, value } = props;
    const num = Number(value || 0);
    if (num <= 0) return null;
    const text = fmt(num);
    const cx = Number(x || 0) + Number(width || 0) / 2;
    const barH = Number(height || 0);
    const barW = Number(width || 0);
    const fitsInside = barH >= 24 && barW >= Math.max(20, text.length * 6.5);
    const ty = fitsInside ? Number(y || 0) + 15 : Number(y || 0) - 6;
    const fill = fitsInside ? '#ffffff' : isDark ? '#e3e3e3' : '#1e293b';
    return (
      <text
        x={cx}
        y={ty}
        fill={fill}
        textAnchor="middle"
        fontSize={11}
        fontWeight={800}
        style={{ pointerEvents: 'none', fontVariantNumeric: 'tabular-nums' }}
      >
        {text}
      </text>
    );
  };
};

/* ------------------------------------------------------------------ */
/* Main component                                                      */
/* ------------------------------------------------------------------ */

export const ReportsView: React.FC<{
  onNavigateToStage?: StageNavigateFn;
  onOpenUnifiedModelCard?: (modelId: string) => void;
}> = ({ onOpenUnifiedModelCard }) => {
  const {
    hasPermission,
    addFlashMessage,
    globalSettings,
    factories,
    refreshState,
    logAction
  } = useApp();
  const { isDark } = useTheme();

  const canViewReports = hasPermission('reports');
  const [activeTab, setActiveTab] = useState<ReportTab>('models');
  const [materialsRefreshTick, setMaterialsRefreshTick] = useState(0);
  const [velocityRefreshTick, setVelocityRefreshTick] = useState(0);

  /* ---------- Tab 1: توزيع الموديلات ---------- */
  const [metric, setMetric] = useState<MetricMode>('models');
  const [brandId, setBrandId] = useState('all');
  const [modelsPeriod, setModelsPeriod] = useState<ModelsPeriodKey>('all');
  const [modelsFrom, setModelsFrom] = useState('');
  const [modelsTo, setModelsTo] = useState('');
  const [composition, setComposition] = useState('all');
  const [modelType, setModelType] = useState('all');
  const [activeMilestone, setActiveMilestone] = useState<ReportMilestoneKey>('design');
  const [modelsReport, setModelsReport] = useState<ModelsReportResponse | null>(null);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsRevalidating, setModelsRevalidating] = useState(false);
  const [modelsError, setModelsError] = useState('');
  const [drilldownBucket, setDrilldownBucket] = useState<{
    sizeId: string;
    sizeName: string;
    gender: 'boys' | 'girls';
  } | null>(null);

  /* ---------- Tab 4: تقييم الورش ---------- */
  const [evalCategory, setEvalCategory] = useState<EvalCategoryFilter>('all');
  const [evalSearch, setEvalSearch] = useState('');
  const [debouncedEvalSearch, setDebouncedEvalSearch] = useState('');
  const [evalFrom, setEvalFrom] = useState('');
  const [evalTo, setEvalTo] = useState('');
  const [evalSort, setEvalSort] = useState<EvalSortKey>('rating');
  const [evalReport, setEvalReport] = useState<WorkshopEvaluationsReportResponse | null>(null);
  const [evalLoading, setEvalLoading] = useState(false);
  const [evalRevalidating, setEvalRevalidating] = useState(false);
  const [evalError, setEvalError] = useState('');
  const [expandedWorkshopKey, setExpandedWorkshopKey] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedEvalSearch(evalSearch.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [evalSearch]);

  const loadModels = useCallback(
    async (opts?: { force?: boolean }) => {
      const params = {
        metric,
        brand_id: brandId === 'all' ? undefined : brandId,
        period: modelsPeriod,
        date_from: modelsPeriod === 'custom' ? modelsFrom || undefined : undefined,
        date_to: modelsPeriod === 'custom' ? modelsTo || undefined : undefined,
        composition: composition === 'all' ? undefined : composition,
        model_type: modelType === 'all' ? undefined : modelType,
        milestone: activeMilestone
      };
      const cacheKey = `reports:models:${JSON.stringify(params)}`;
      const cached = getCached<ModelsReportResponse>(cacheKey);

      if (cached) {
        setModelsReport(cached.data);
        setModelsLoading(false);
        if (!opts?.force && !isCacheStale(cacheKey, REPORTS_SWR_TTL_MS)) {
          return;
        }
        setModelsRevalidating(true);
      } else {
        setModelsLoading(true);
      }
      setModelsError('');
      try {
        const data = await fetchWithCache(cacheKey, () => api.getModelsReport(params), {
          force: Boolean(opts?.force)
        });
        setModelsReport(data);
      } catch (error) {
        if (!cached) {
          setModelsError(error instanceof Error ? error.message : 'تعذّر تحميل تقرير الموديلات.');
        }
      } finally {
        setModelsLoading(false);
        setModelsRevalidating(false);
      }
    },
    [
      metric,
      brandId,
      modelsPeriod,
      modelsFrom,
      modelsTo,
      composition,
      modelType,
      activeMilestone
    ]
  );

  const loadWorkshopEvaluations = useCallback(
    async (opts?: { force?: boolean }) => {
      const params = {
        category: evalCategory === 'all' ? undefined : evalCategory,
        search: debouncedEvalSearch || undefined,
        sort: evalSort,
        date_from: evalFrom || undefined,
        date_to: evalTo || undefined
      };
      const cacheKey = `reports:workshop_evaluations:${JSON.stringify(params)}`;
      const cached = getCached<WorkshopEvaluationsReportResponse>(cacheKey);

      if (cached) {
        setEvalReport(cached.data);
        setEvalLoading(false);
        if (!opts?.force && !isCacheStale(cacheKey, REPORTS_SWR_TTL_MS)) {
          return;
        }
        setEvalRevalidating(true);
      } else {
        setEvalLoading(true);
      }
      setEvalError('');
      try {
        const data = await fetchWithCache(
          cacheKey,
          () => api.getWorkshopEvaluationsReport(params),
          { force: Boolean(opts?.force) }
        );
        setEvalReport(data);
      } catch (error) {
        if (!cached) {
          setEvalError(error instanceof Error ? error.message : 'تعذّر تحميل تقرير تقييم الورش.');
        }
      } finally {
        setEvalLoading(false);
        setEvalRevalidating(false);
      }
    },
    [debouncedEvalSearch, evalCategory, evalSort, evalFrom, evalTo]
  );

  useEffect(() => {
    if (!canViewReports || activeTab !== 'models') return;
    void loadModels();
  }, [activeTab, canViewReports, loadModels]);

  useEffect(() => {
    if (!canViewReports || activeTab !== 'workshop_evaluations') return;
    void loadWorkshopEvaluations();
  }, [activeTab, canViewReports, loadWorkshopEvaluations]);

  const selectModelsPeriod = (nextPeriod: ModelsPeriodKey) => {
    if (nextPeriod === 'custom' && (!modelsFrom || !modelsTo)) {
      const pad = (v: number) => String(v).padStart(2, '0');
      const toIso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
      const today = new Date();
      const monthStart = new Date(today.getFullYear(), today.getMonth(), 1);
      setModelsFrom(modelsFrom || toIso(monthStart));
      setModelsTo(modelsTo || toIso(today));
    }
    setModelsPeriod(nextPeriod);
  };

  const toggleComposition = (key: string) =>
    setComposition((prev) => (prev === key ? 'all' : key));

  const clearModelsFilters = () => {
    setActiveMilestone('design');
    setComposition('all');
    setModelType('all');
    setBrandId('all');
    setModelsPeriod('all');
    setModelsFrom('');
    setModelsTo('');
  };

  const refreshActiveTab = () => {
    if (activeTab === 'models') {
      invalidateCache('reports:models:');
      void loadModels({ force: true });
    } else if (activeTab === 'production') {
      invalidateCache('reports:velocity:');
      setVelocityRefreshTick((n) => n + 1);
    } else if (activeTab === 'workshop_evaluations') {
      invalidateCache('reports:workshop_evaluations:');
      void loadWorkshopEvaluations({ force: true });
    } else {
      invalidateCache('reports:materials:');
      void refreshState();
      setMaterialsRefreshTick((n) => n + 1);
    }
  };

  /* ----------------------------- printing ---------------------------- */
  const openPrintWindow = (title: string, bodyHtml: string, subtitle?: string) => {
    const siteName = globalSettings?.site_name || 'نظام إدارة المصنع';
    const opened = openUnifiedPrintWindow({
      documentTitle: title,
      mode: 'multi-page-table',
      orientation: 'landscape',
      header: {
        siteName,
        logo: globalSettings?.logo,
        title,
        subtitle: subtitle || 'مركز التقارير والإحصائيات التنفيذية'
      },
      bodyHtml: `${bodyHtml}${renderSignatureBar(['إعداد التقارير', 'مدير الإنتاج', 'اعتماد الإدارة'], true)}`,
      onPopupBlocked: () => addFlashMessage('يرجى السماح بالنوافذ المنبثقة لإتمام الطباعة.', 'warning')
    });
    if (opened) {
      logClientPrintAction('التقارير', `طباعة تقرير: ${title}`, title);
    }
  };

  const printModelsReport = () => {
    if (!modelsReport) return;
    const rows = modelsReport.size_categories
      .map(
        (row) => `<tr>
          <td>${escapeHtml(row.size_name)}</td>
          <td class="num">${fmt(row.boys_value)}</td>
          <td class="num">${fmt(row.girls_value)}</td>
          <td class="num">${fmt(row.boys_pieces)}</td>
          <td class="num">${fmt(row.girls_pieces)}</td>
          <td class="num">${fmt(row.total_models)}</td>
        </tr>`
      )
      .join('');
    const metricLabel = modelsReport.metric === 'pieces' ? 'عدد القطع' : 'عدد الموديلات';
    const boysTotal =
      modelsReport.metric === 'pieces'
        ? modelsReport.totals.boys_pieces
        : modelsReport.totals.boys_models;
    const girlsTotal =
      modelsReport.metric === 'pieces'
        ? modelsReport.totals.girls_pieces
        : modelsReport.totals.girls_models;
    const activeMilestoneLabel =
      (modelsReport.milestones || []).find((m) => m.key === activeMilestone)?.label || 'التصميم';

    openPrintWindow(
      `تقرير توزيع الموديلات — ${activeMilestoneLabel}`,
      `<table>
        <thead><tr>
          <th>فئة المقاس</th><th>ولادي (${metricLabel})</th><th>بناتي (${metricLabel})</th>
          <th>قطع ولادي</th><th>قطع بناتي</th><th>إجمالي الموديلات</th>
        </tr></thead>
        <tbody>${rows || '<tr><td colspan="6">لا توجد بيانات</td></tr>'}</tbody>
        <tfoot><tr class="total">
          <td>الإجمالي</td>
          <td class="num">${fmt(boysTotal)}</td>
          <td class="num">${fmt(girlsTotal)}</td>
          <td class="num">${fmt(modelsReport.totals.boys_pieces)}</td>
          <td class="num">${fmt(modelsReport.totals.girls_pieces)}</td>
          <td class="num">${fmt(modelsReport.totals.models)}</td>
        </tr></tfoot>
      </table>`
    );
  };

  const printWorkshopEvaluationsReport = () => {
    if (!evalReport) return;
    const renderStageTable = (
      stageKey: WorkshopEvaluationStage,
      title: string,
      list: WorkshopEvaluationReportRow[]
    ) => {
      if (!list.length) return '';
      if (stageKey === 'sewing') {
        const bodyRows = list
          .map((row) => {
            const hasRating = row.evaluations_count > 0 || Boolean(row.is_auto_rated);
            const scrapCell =
              row.scrap_score != null
                ? `${toLatinDigits(row.scrap_score.toFixed(1))} / 5 (${toLatinDigits((row.scrap_rate_pct ?? 0).toFixed(2))}%)`
                : '—';
            const repairsCell =
              row.repairs_score != null
                ? `${toLatinDigits(row.repairs_score.toFixed(1))} / 5 (${toLatinDigits((row.repairs_rate_pct ?? 0).toFixed(2))}%)`
                : '—';
            const timeScore = row.auto_timeliness_score ?? (row.evaluations_count > 0 ? row.avg_delivery : null);
            const timeCell =
              timeScore != null
                ? `${toLatinDigits(timeScore.toFixed(1))} / 5${
                    row.on_time_percent != null
                      ? ` (${toLatinDigits(row.on_time_percent.toFixed(1))}%)`
                      : ''
                  }`
                : '—';
            return `<tr>
              <td>${escapeHtml(row.workshop_name)}</td>
              <td class="num">${scrapCell}</td>
              <td class="num">${repairsCell}</td>
              <td class="num">${timeCell}</td>
              <td class="num"><strong>${hasRating ? `${toLatinDigits(row.overall_avg.toFixed(2))} / 5` : 'غير مُقيّم'}</strong></td>
              <td class="num">${fmt(row.total_dispatches)}</td>
              <td class="num">${fmt((row.finishing_shortages_pieces ?? 0) + (row.shortage_pieces ?? 0))}</td>
            </tr>`;
          })
          .join('');
        return `<h3 style="margin:14px 0 6px;">${escapeHtml(title)}</h3>
        <table>
          <thead><tr>
            <th>الورشة</th><th>نسبة الهالك (45%)</th><th>نسبة التصاليح (30%)</th>
            <th>الالتزام بالمواعيد (25%)</th><th>التقييم العام الموزون</th>
            <th>التشغيلات</th><th>العواجز / العجز</th>
          </tr></thead>
          <tbody>${bodyRows}</tbody>
        </table>`;
      }
      const defs =
        evalReport.criteria_definitions?.[stageKey] || WORKSHOP_EVALUATION_CRITERIA[stageKey] || [];
      const headerCols = defs.map((d) => `<th>${escapeHtml(d.label)}</th>`).join('');
      const bodyRows = list
        .map((row) => {
          const hasRating = row.evaluations_count > 0 || Boolean(row.is_auto_rated);
          const scoreCols = defs
            .map((d) => {
              const val = row.criteria_averages?.[d.key];
              const isAutoTime = d.key === 'delivery_timeliness' && row.auto_timeliness_score != null;
              const eff = isAutoTime ? row.auto_timeliness_score : val;
              return `<td class="num">${(row.evaluations_count > 0 || isAutoTime) && eff != null && eff > 0 ? toLatinDigits(eff.toFixed(2)) : '—'}</td>`;
            })
            .join('');
          const delayPct =
            row.delay_percent != null
              ? row.delay_percent
              : row.on_time_percent != null
              ? Math.max(0, 100 - row.on_time_percent)
              : null;
          const lossPct = row.shortage_defect_percent ?? row.defect_percent;
          return `<tr>
            <td>${escapeHtml(row.workshop_name)}</td>
            ${scoreCols}
            <td class="num"><strong>${hasRating ? `${toLatinDigits(row.overall_avg.toFixed(2))} / 5` : 'غير مُقيّم'}</strong></td>
            <td class="num">${fmt(row.evaluations_count)}</td>
            <td class="num">${fmt(row.total_dispatches)}</td>
            <td class="num">${delayPct != null ? `${toLatinDigits(delayPct.toFixed(1))}%` : '—'}</td>
            <td class="num">${lossPct != null ? `${toLatinDigits(lossPct.toFixed(1))}%` : '—'}</td>
          </tr>`;
        })
        .join('');
      return `<h3 style="margin:14px 0 6px;">${escapeHtml(title)}</h3>
      <table>
        <thead><tr>
          <th>الجهة</th>${headerCols}<th>المتوسط العام</th><th>التقييمات</th>
          <th>التشغيلات</th><th>نسبة التأخير %</th><th>العجز والهالك %</th>
        </tr></thead>
        <tbody>${bodyRows}</tbody>
      </table>`;
    };

    const printingList = evalReport.workshops.filter((w) => w.category === 'printing');
    const sewingList = evalReport.workshops.filter((w) => w.category === 'sewing');
    const finishingList = evalReport.workshops.filter((w) => w.category === 'finishing');
    const html =
      renderStageTable('printing', 'المطابع والتطريز', printingList) +
      renderStageTable('sewing', 'ورش المكن والخياطة', sewingList) +
      renderStageTable('finishing', 'ورش التشطيب', finishingList);

    openPrintWindow('تقرير مقارنة أداء المطابع والورش', html || '<p>لا توجد بيانات</p>');
  };

  const exportWorkshopEvaluationsExcel = () => {
    const list = evalReport?.workshops || [];
    if (!list.length) {
      addFlashMessage('لا توجد بيانات تقييم ورش لتصديرها.', 'warning');
      return;
    }
    const headers = [
      'اسم الجهة',
      'التخصص',
      'عدد التقييمات',
      'تفاصيل المعايير (من 5)',
      'المتوسط العام (من 5)',
      'إجمالي التشغيلات',
      'نسبة الالتزام بالمواعيد %',
      'نسبة التأخير في التسليم %',
      'نسبة التصاليح %',
      'نجوم التصاليح (من 5)',
      'نسبة الهالك %',
      'نجوم الهالك (من 5)',
      'نسبة العجز والهالك %',
      'قطع العجز',
      'قطع الهالك'
    ];
    const rows = list.map((w) => {
      const defs =
        evalReport?.criteria_definitions?.[w.category] ||
        WORKSHOP_EVALUATION_CRITERIA[w.category] ||
        [];
      const hasRating = w.evaluations_count > 0 || Boolean(w.is_auto_rated);
      const criteriaSummary =
        w.evaluations_count > 0
          ? defs
              .map((d) => `${d.label}: ${toLatinDigits((w.criteria_averages?.[d.key] ?? 0).toFixed(2))}`)
              .join(' | ')
          : w.is_auto_rated
          ? 'تقييم تلقائي'
          : '—';
      const delayPct =
        w.delay_percent != null
          ? w.delay_percent
          : w.on_time_percent != null
          ? Math.max(0, 100 - w.on_time_percent)
          : null;
      const lossPct = w.shortage_defect_percent ?? w.defect_percent;
      return [
        w.workshop_name,
        w.category_label || '—',
        w.evaluations_count,
        criteriaSummary,
        hasRating ? toLatinDigits(w.overall_avg.toFixed(2)) : '—',
        w.total_dispatches,
        w.on_time_percent != null ? `${toLatinDigits(w.on_time_percent.toFixed(1))}%` : '—',
        delayPct != null ? `${toLatinDigits(delayPct.toFixed(1))}%` : '—',
        w.repairs_rate_pct != null ? `${toLatinDigits(w.repairs_rate_pct.toFixed(2))}%` : '—',
        w.repairs_score != null ? toLatinDigits(w.repairs_score.toFixed(2)) : '—',
        w.scrap_rate_pct != null ? `${toLatinDigits(w.scrap_rate_pct.toFixed(2))}%` : '—',
        w.scrap_score != null ? toLatinDigits(w.scrap_score.toFixed(2)) : '—',
        lossPct != null ? `${toLatinDigits(lossPct.toFixed(1))}%` : '—',
        w.shortage_pieces ?? 0,
        w.defect_pieces ?? 0
      ];
    });
    exportCsv(datedFileName('مقارنة_أداء_المطابع_والورش'), headers, rows);
    logAction('التقارير', `تصدير تقرير مقارنة أداء المطابع والورش (${list.length} جهة) إلى Excel`, {
      actionType: 'export'
    });
  };

  const printActiveTab = () => {
    if (activeTab === 'models') printModelsReport();
    else if (activeTab === 'production') window.dispatchEvent(new CustomEvent('erp:print-velocity-monitors'));
    else if (activeTab === 'workshop_evaluations') printWorkshopEvaluationsReport();
    else if (activeTab === 'materials') window.dispatchEvent(new CustomEvent('erp:print-materials-report'));
  };

  /* --------------------------- derived data -------------------------- */
  const modelTotals = modelsReport?.totals || EMPTY_TOTALS;
  const sizeRows = modelsReport?.size_categories || [];
  const milestones = modelsReport?.milestones || [];
  const brandOptions = useMemo(() => {
    if (modelsReport?.brands && modelsReport.brands.length > 0) {
      return modelsReport.brands.map((b) => ({ id: b.id, name: b.name }));
    }
    return (factories || [])
      .filter((f) => f.is_active !== false)
      .map((f) => ({ id: f.id, name: f.name }));
  }, [modelsReport?.brands, factories]);

  const chartData = useMemo(
    () =>
      sizeRows.map((row) => {
        const combined = metric === 'pieces' ? row.total_pieces : row.total_models;
        return {
          size_id: row.size_id,
          size_name: row.size_name,
          axisLabel: `${row.size_name} (${fmt(combined)})`,
          boys: row.boys_value,
          girls: row.girls_value
        };
      }),
    [sizeRows, metric]
  );

  const compositionRows = (modelsReport?.composition_breakdown || []).filter(
    (item) => item.models_count > 0 || item.pieces_count > 0
  );
  const compositionMax = Math.max(
    ...compositionRows.map((item) => (metric === 'pieces' ? item.pieces_count : item.models_count)),
    1
  );

  const activeMilestoneMeta = milestones.find((m) => m.key === activeMilestone);
  const hasActiveModelsFilter =
    activeMilestone !== 'design' ||
    composition !== 'all' ||
    modelType !== 'all' ||
    brandId !== 'all' ||
    modelsPeriod !== 'all';

  const drilldownModels = useMemo<FilteredModelItem[]>(() => {
    if (!drilldownBucket || !modelsReport?.filtered_models) return [];
    return modelsReport.filtered_models.filter(
      (m) =>
        (m.size_id === drilldownBucket.sizeId || m.size_category === drilldownBucket.sizeName) &&
        m.gender === drilldownBucket.gender
    );
  }, [drilldownBucket, modelsReport?.filtered_models]);

  const renderModelsBarLabel = useMemo(() => makeModelsBarLabelRenderer(isDark), [isDark]);

  const handleSizeBarClick = (gender: 'boys' | 'girls') => (entry: any) => {
    const payload = entry?.payload || entry;
    if (!payload?.size_id) return;
    setDrilldownBucket({
      sizeId: payload.size_id,
      sizeName: payload.size_name,
      gender
    });
  };

  // Tab 4 executive highlights
  const evalWorkshops = evalReport?.workshops || [];
  const hasTopWorkshop =
    Boolean(evalReport?.summary.rated_workshops) &&
    Boolean(evalReport?.summary.top_workshop) &&
    evalReport?.summary.top_workshop !== '—';
  const worstDelayedPercent = Number(evalReport?.summary.worst_delayed_percent || 0);
  const hasWorstDelayed =
    worstDelayedPercent > 0 && Boolean(evalReport?.summary.worst_delayed_workshop);

  return (
    <div className="min-w-0 overflow-x-hidden space-y-5" dir="rtl">
      {/* Row 1: Two-Row Standard Page Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-blue-600 to-indigo-600 text-white shadow-lg shadow-blue-600/20">
            <BarChart3 className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-[#e3e3e3]">
              التقارير والإحصائيات
            </h1>
            <p className="mt-0.5 text-xs sm:text-sm text-slate-500 dark:text-[#9aa0a6]">
              لوحة تنفيذية واضحة للموديلات، سرعة الإنتاج، الخامات، وتقييم الورش.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0 max-w-full">
          <button
            type="button"
            onClick={refreshActiveTab}
            className="inline-flex items-center gap-1.5 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] px-3.5 py-2 text-xs sm:text-sm font-semibold text-slate-700 dark:text-[#e3e3e3] transition cursor-pointer"
          >
            <RefreshCw
              className={`h-4 w-4 ${modelsRevalidating || evalRevalidating ? 'animate-spin' : ''}`}
            />
            <span>تحديث</span>
          </button>
          <button
            type="button"
            onClick={printActiveTab}
            className="inline-flex items-center gap-1.5 rounded-xl bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] px-3.5 py-2 text-xs sm:text-sm font-semibold text-slate-800 dark:text-[#e3e3e3] shadow-sm transition hover:bg-slate-50 dark:hover:bg-[#323438] cursor-pointer"
          >
            <Printer className="h-4 w-4" />
            <span>طباعة</span>
          </button>
        </div>
      </div>

      {!canViewReports ? (
        <div className="rounded-2xl border border-amber-200 dark:border-amber-800/60 bg-amber-50 dark:bg-amber-950/40 p-6 text-sm text-amber-800 dark:text-amber-300">
          <div className="flex items-center gap-2 font-semibold">
            <AlertTriangle className="h-5 w-5" />
            لا تملك صلاحية عرض التقارير والإحصائيات.
          </div>
          <p className="mt-1 text-amber-700 dark:text-amber-300">
            يرجى مراجعة إدارة النظام لمنحك صلاحية عرض التقارير.
          </p>
        </div>
      ) : (
        <>
          {/* Row 2: 4 Clean Equal-Width Responsive Tabs (2x2 mobile, 4-col desktop, zero clipping) */}
          <div className="rounded-2xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] p-2 shadow-sm">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
              {TAB_META.map((tab) => {
                const Icon = tab.icon;
                const active = activeTab === tab.key;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => setActiveTab(tab.key)}
                    className={`flex items-center justify-center sm:justify-start gap-2.5 rounded-xl px-3.5 py-3 text-right transition cursor-pointer ${
                      active
                        ? 'bg-indigo-600 text-white shadow-sm'
                        : 'bg-slate-50/70 dark:bg-[#28292c]/70 text-slate-700 dark:text-[#e3e3e3] hover:bg-slate-100 dark:hover:bg-[#28292c]'
                    }`}
                  >
                    <span
                      className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                        active
                          ? 'bg-white/20 text-white'
                          : 'bg-white dark:bg-[#1e1f20] text-slate-600 dark:text-[#c4c7c5] border border-slate-200 dark:border-[#3c4043]'
                      }`}
                    >
                      <Icon className="h-4 w-4" />
                    </span>
                    <span className="text-xs sm:text-sm font-bold leading-snug">
                      {tab.label}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* ============================================================== */}
          {/* TAB 1: توزيع الموديلات                                          */}
          {/* ============================================================== */}
          {activeTab === 'models' && (
            <div className="space-y-5">
              {/* Brand + Period + Metric Filter Bar */}
              <div className="rounded-2xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] p-4 shadow-sm space-y-3">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5 items-end">
                  <div>
                    <span className="mb-1 block text-xs font-medium text-slate-500 dark:text-[#9aa0a6]">
                      المؤشر
                    </span>
                    <div className="flex h-10 items-center rounded-xl bg-slate-100 dark:bg-[#28292c] p-1">
                      <button
                        type="button"
                        onClick={() => setMetric('models')}
                        className={`flex-1 h-full rounded-lg px-2 text-xs font-bold transition cursor-pointer ${
                          metric === 'models'
                            ? 'bg-indigo-600 text-white shadow-sm'
                            : 'text-slate-600 dark:text-[#c4c7c5] hover:text-slate-900 dark:hover:text-[#e3e3e3]'
                        }`}
                      >
                        عدد الموديلات
                      </button>
                      <button
                        type="button"
                        onClick={() => setMetric('pieces')}
                        className={`flex-1 h-full rounded-lg px-2 text-xs font-bold transition cursor-pointer ${
                          metric === 'pieces'
                            ? 'bg-indigo-600 text-white shadow-sm'
                            : 'text-slate-600 dark:text-[#c4c7c5] hover:text-slate-900 dark:hover:text-[#e3e3e3]'
                        }`}
                      >
                        عدد القطع
                      </button>
                    </div>
                  </div>

                  <label className="block">
                    <span className="mb-1 flex items-center gap-1 text-xs font-medium text-slate-500 dark:text-[#9aa0a6]">
                      <Building2 className="h-3.5 w-3.5" />
                      البراند
                    </span>
                    <select
                      value={brandId}
                      onChange={(e) => setBrandId(e.target.value)}
                      className={inputClass}
                    >
                      <option value="all">كل البراندات</option>
                      {brandOptions.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="block">
                    <span className="mb-1 block text-xs font-medium text-slate-500 dark:text-[#9aa0a6]">
                      الفترة الزمنية
                    </span>
                    <select
                      value={modelsPeriod}
                      onChange={(e) => selectModelsPeriod(e.target.value as ModelsPeriodKey)}
                      className={inputClass}
                    >
                      {MODELS_PERIOD_OPTIONS.map((opt) => (
                        <option key={opt.key} value={opt.key}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="block">
                    <span className="mb-1 block text-xs font-medium text-slate-500 dark:text-[#9aa0a6]">
                      التكوين
                    </span>
                    <select
                      value={composition}
                      onChange={(e) => setComposition(e.target.value)}
                      className={inputClass}
                    >
                      <option value="all">كل التكوينات</option>
                      <option value="one_piece">قطعة واحدة</option>
                      <option value="tshirt_only">تيشيرت فقط</option>
                      <option value="pants_only">بنطلون فقط</option>
                      <option value="two_pieces">قطعتان</option>
                      <option value="three_pieces">ثلاث قطع</option>
                    </select>
                  </label>

                  <label className="block">
                    <span className="mb-1 block text-xs font-medium text-slate-500 dark:text-[#9aa0a6]">
                      نوع الموديل
                    </span>
                    <select
                      value={modelType}
                      onChange={(e) => setModelType(e.target.value)}
                      className={inputClass}
                    >
                      <option value="all">كل الأنواع</option>
                      {(modelsReport?.model_types || []).map((type) => (
                        <option key={type} value={type}>
                          {type}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                {modelsPeriod === 'custom' && (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 items-end pt-1">
                    <label className="block">
                      <span className="mb-1 block text-xs font-medium text-slate-500 dark:text-[#9aa0a6]">
                        من تاريخ
                      </span>
                      <input
                        type="date"
                        value={modelsFrom}
                        onChange={(e) => setModelsFrom(e.target.value)}
                        className={inputClass}
                      />
                    </label>
                    <label className="block">
                      <span className="mb-1 block text-xs font-medium text-slate-500 dark:text-[#9aa0a6]">
                        إلى تاريخ
                      </span>
                      <input
                        type="date"
                        value={modelsTo}
                        onChange={(e) => setModelsTo(e.target.value)}
                        className={inputClass}
                      />
                    </label>
                  </div>
                )}
              </div>

              {/* Top 4 KPI Cards (filtered by active milestone) */}
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <StatCard
                  label="إجمالي الموديلات"
                  value={fmt(modelTotals.models)}
                  hint={
                    activeMilestone !== 'design' && activeMilestoneMeta
                      ? `محطة: ${activeMilestoneMeta.label}`
                      : `${fmt(modelTotals.size_categories)} فئة مقاس`
                  }
                  icon={<Boxes className="h-4 w-4" />}
                  tone="slate"
                />
                <StatCard
                  label="موديلات ولادي"
                  value={fmt(modelTotals.boys_models)}
                  hint={`${fmt(modelTotals.boys_pieces)} قطعة`}
                  icon={<Shirt className="h-4 w-4" />}
                  tone="blue"
                />
                <StatCard
                  label="موديلات بناتي"
                  value={fmt(modelTotals.girls_models)}
                  hint={`${fmt(modelTotals.girls_pieces)} قطعة`}
                  icon={<Sparkles className="h-4 w-4" />}
                  tone="pink"
                />
                <StatCard
                  label="إجمالي القطع"
                  value={fmt(modelTotals.pieces)}
                  hint="مجموع القطع المقصوصة"
                  icon={<Layers className="h-4 w-4" />}
                  tone="indigo"
                />
              </div>

              {modelsError ? (
                <ErrorBanner message={modelsError} onRetry={() => void loadModels()} />
              ) : null}

              {/* Main Chart + Cumulative Milestones & Composition */}
              <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
                <SectionCard
                  className="xl:col-span-2"
                  title="الموديلات حسب فئة المقاس"
                  subtitle="اضغط على أي عمود لعرض قائمة الموديلات وفتح بطاقة الموديل الشاملة"
                  action={
                    <div className="flex items-center gap-3 text-xs font-semibold text-slate-600 dark:text-[#c4c7c5]">
                      <span className="inline-flex items-center gap-1.5">
                        <span
                          className="h-2.5 w-2.5 rounded-full"
                          style={{ backgroundColor: BOYS_COLOR }}
                        />
                        ولادي
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <span
                          className="h-2.5 w-2.5 rounded-full"
                          style={{ backgroundColor: GIRLS_COLOR }}
                        />
                        بناتي
                      </span>
                    </div>
                  }
                >
                  {modelsLoading && !modelsReport ? (
                    <LoadingBlock />
                  ) : sizeRows.length === 0 ? (
                    <EmptyState
                      title="لا توجد موديلات مطابقة"
                      hint="جرّب اختيار محطة إنجاز أخرى أو تغيير البراند والفترة الزمنية."
                      icon={<Boxes className="h-5 w-5" />}
                    />
                  ) : (
                    <>
                      {hasActiveModelsFilter && (
                        <div className="mb-3 flex flex-wrap items-center gap-2">
                          {activeMilestone !== 'design' && activeMilestoneMeta && (
                            <span className="inline-flex items-center gap-1.5 rounded-full border border-indigo-200 dark:border-indigo-800/60 bg-indigo-50 dark:bg-indigo-950/40 px-3 py-1 text-xs font-bold text-indigo-700 dark:text-[#8ab4f8]">
                              المحطة: {activeMilestoneMeta.label}
                              <button
                                type="button"
                                onClick={() => setActiveMilestone('design')}
                                className="rounded-full p-0.5 hover:bg-indigo-200/60 dark:hover:bg-indigo-900/60 cursor-pointer"
                                title="العودة لكل الموديلات"
                              >
                                <X className="h-3 w-3" />
                              </button>
                            </span>
                          )}
                          {composition !== 'all' && (
                            <span className="inline-flex items-center gap-1.5 rounded-full border border-blue-200 dark:border-blue-800/60 bg-blue-50 dark:bg-blue-950/40 px-3 py-1 text-xs font-semibold text-blue-700 dark:text-blue-300">
                              التكوين: {COMPOSITION_FILTER_LABELS[composition] || composition}
                              <button
                                type="button"
                                onClick={() => setComposition('all')}
                                className="rounded-full p-0.5 hover:bg-blue-200/60 dark:hover:bg-blue-900/60 cursor-pointer"
                              >
                                <X className="h-3 w-3" />
                              </button>
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={clearModelsFilters}
                            className="rounded-full border border-slate-200 dark:border-[#3c4043] px-3 py-1 text-xs font-semibold text-slate-600 dark:text-[#c4c7c5] hover:bg-slate-50 dark:hover:bg-[#28292c] cursor-pointer"
                          >
                            عرض الكل
                          </button>
                        </div>
                      )}

                      <div className="h-[340px] sm:h-[360px] w-full" dir="ltr">
                        <ResponsiveContainer width="100%" height="100%">
                          <BarChart
                            data={chartData}
                            margin={{ top: 26, right: 12, left: -12, bottom: 10 }}
                            barGap={6}
                          >
                            <CartesianGrid
                              strokeDasharray="3 3"
                              stroke={isDark ? '#3c4043' : '#e2e8f0'}
                              vertical={false}
                            />
                            <XAxis
                              dataKey="axisLabel"
                              tick={{ fontSize: 11.5, fill: isDark ? '#c4c7c5' : '#475569' }}
                              axisLine={{ stroke: isDark ? '#3c4043' : '#cbd5e1' }}
                              tickLine={{ stroke: isDark ? '#3c4043' : '#cbd5e1' }}
                              interval={0}
                            />
                            <YAxis
                              tick={{ fontSize: 11.5, fill: isDark ? '#c4c7c5' : '#475569' }}
                              axisLine={{ stroke: isDark ? '#3c4043' : '#cbd5e1' }}
                              tickLine={{ stroke: isDark ? '#3c4043' : '#cbd5e1' }}
                              allowDecimals={false}
                            />
                            <Tooltip
                              cursor={{
                                fill: isDark
                                  ? 'rgba(138, 180, 248, 0.10)'
                                  : 'rgba(148, 163, 184, 0.14)'
                              }}
                              contentStyle={{
                                borderRadius: 12,
                                backgroundColor: isDark ? '#1e1f20' : '#ffffff',
                                borderColor: isDark ? '#3c4043' : '#e2e8f0',
                                color: isDark ? '#e3e3e3' : '#0f172a',
                                fontSize: 12,
                                direction: 'rtl'
                              }}
                              itemStyle={{ color: isDark ? '#e3e3e3' : '#334155' }}
                              labelStyle={{
                                color: isDark ? '#e3e3e3' : '#0f172a',
                                fontWeight: 700
                              }}
                            />
                            <Bar
                              dataKey="boys"
                              name="ولادي"
                              fill={BOYS_COLOR}
                              radius={[6, 6, 0, 0]}
                              maxBarSize={42}
                              className="cursor-pointer"
                              onClick={handleSizeBarClick('boys')}
                            >
                              <LabelList dataKey="boys" content={renderModelsBarLabel} />
                            </Bar>
                            <Bar
                              dataKey="girls"
                              name="بناتي"
                              fill={GIRLS_COLOR}
                              radius={[6, 6, 0, 0]}
                              maxBarSize={42}
                              className="cursor-pointer"
                              onClick={handleSizeBarClick('girls')}
                            >
                              <LabelList dataKey="girls" content={renderModelsBarLabel} />
                            </Bar>
                          </BarChart>
                        </ResponsiveContainer>
                      </div>
                    </>
                  )}
                </SectionCard>

                {/* Right Column: 5 Cumulative Achievement Milestones + Composition */}
                <div className="space-y-5">
                  <SectionCard
                    title="محطات الإنجاز التراكمية"
                    subtitle="اضغط على أي محطة لفلترة الأرقام والرسم البياني فوراً"
                  >
                    {milestones.length === 0 ? (
                      <EmptyState title="لا توجد بيانات" icon={<Gauge className="h-5 w-5" />} />
                    ) : (
                      <div className="space-y-2.5">
                        {milestones.map((ms) => {
                          const active = activeMilestone === ms.key;
                          const Icon = MILESTONE_ICONS[ms.key] || CheckCircle2;
                          const color = MILESTONE_COLORS[ms.key] || '#6366F1';
                          const showApplicableSub =
                            ms.key === 'printed' && ms.applicable_count < ms.total_models;
                          return (
                            <button
                              key={ms.key}
                              type="button"
                              onClick={() => setActiveMilestone(ms.key)}
                              className={`w-full rounded-xl border p-3 text-right transition cursor-pointer ${
                                active
                                  ? 'border-indigo-600 bg-indigo-600 text-white shadow-sm ring-2 ring-indigo-200 dark:ring-indigo-900/60'
                                  : 'border-slate-200 dark:border-[#3c4043] bg-slate-50/60 dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] hover:border-slate-300 dark:hover:border-[#3c4043] hover:bg-slate-50 dark:hover:bg-[#28292c]'
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-2 min-w-0">
                                  <span
                                    className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${
                                      active
                                        ? 'bg-white/20 text-white'
                                        : 'bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] text-slate-600 dark:text-[#c4c7c5]'
                                    }`}
                                  >
                                    <Icon className="h-3.5 w-3.5" />
                                  </span>
                                  <div className="min-w-0">
                                    <span className="block text-xs font-bold leading-tight">
                                      {ms.label}
                                    </span>
                                    {showApplicableSub && (
                                      <span
                                        className={`block text-[10.5px] mt-0.5 tabular-nums ${
                                          active
                                            ? 'text-indigo-100'
                                            : 'text-slate-500 dark:text-[#9aa0a6]'
                                        }`}
                                      >
                                        من أصل {fmt(ms.applicable_count)} له طباعة
                                      </span>
                                    )}
                                  </div>
                                </div>
                                <span
                                  className={`shrink-0 rounded-lg px-2 py-0.5 text-[11px] font-bold tabular-nums ${
                                    active
                                      ? 'bg-white/20 text-white'
                                      : 'bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] text-slate-800 dark:text-[#e3e3e3]'
                                  }`}
                                >
                                  {fmt(ms.completed_count)} / {fmt(ms.applicable_count)} · {ms.percent}%
                                </span>
                              </div>
                              <div className="mt-2">
                                <ProgressBar
                                  value={ms.percent}
                                  color={active ? '#ffffff' : color}
                                  trackClassName={active ? 'bg-white/25' : undefined}
                                />
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </SectionCard>

                  <SectionCard
                    title="التكوين"
                    subtitle={
                      metric === 'pieces' ? 'عدد القطع لكل تكوين' : 'عدد الموديلات لكل تكوين'
                    }
                  >
                    {compositionRows.length === 0 ? (
                      <EmptyState title="لا توجد بيانات" icon={<Scissors className="h-5 w-5" />} />
                    ) : (
                      <div className="space-y-2.5">
                        {compositionRows.map((item) => {
                          const value =
                            metric === 'pieces' ? item.pieces_count : item.models_count;
                          const active = composition === item.key;
                          return (
                            <button
                              key={item.key}
                              type="button"
                              onClick={() => toggleComposition(item.key)}
                              className={`w-full rounded-xl px-3 py-2 text-right transition cursor-pointer ${
                                active
                                  ? 'bg-indigo-600 ring-2 ring-indigo-200 dark:ring-indigo-800/60'
                                  : 'hover:bg-slate-50 dark:hover:bg-[#28292c]/80'
                              }`}
                            >
                              <div className="mb-1 flex items-center justify-between text-xs">
                                <span
                                  className={
                                    active ? 'text-white font-semibold' : 'text-slate-600 dark:text-[#c4c7c5]'
                                  }
                                >
                                  {item.label}
                                </span>
                                <span
                                  className={`font-bold tabular-nums ${
                                    active ? 'text-white' : 'text-slate-800 dark:text-[#e3e3e3]'
                                  }`}
                                >
                                  {fmt(value)}
                                </span>
                              </div>
                              <ProgressBar
                                value={(value / compositionMax) * 100}
                                color={active ? '#ffffff' : '#6366F1'}
                                trackClassName={active ? 'bg-white/25' : undefined}
                              />
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </SectionCard>
                </div>
              </div>
            </div>
          )}

          {/* ============================================================== */}
          {/* TAB 2: الإنتاج والسرعة                                          */}
          {/* ============================================================== */}
          {activeTab === 'production' && (
            <ProductionSpeedStudio
              refreshTick={velocityRefreshTick}
              onOpenUnifiedModelCard={onOpenUnifiedModelCard}
            />
          )}

          {/* ============================================================== */}
          {/* TAB 3: الخامات والاستهلاك                                      */}
          {/* ============================================================== */}
          {activeTab === 'materials' && (
            <MaterialsReportSection refreshTick={materialsRefreshTick} />
          )}

          {/* ============================================================== */}
          {/* TAB 4: تقييم الورش                                              */}
          {/* ============================================================== */}
          {activeTab === 'workshop_evaluations' && (
            <div className="space-y-5">
              {/* Filters + Excel Export (Aligned Baseline with items-end & h-10) */}
              <div className="rounded-2xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] p-4 shadow-sm space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap gap-1.5">
                    {(
                      [
                        { key: 'all', label: 'كل الورش' },
                        { key: 'printing', label: 'مطابع وتطريز' },
                        { key: 'sewing', label: 'مكن وخياطة' },
                        { key: 'finishing', label: 'تشطيب' }
                      ] as { key: EvalCategoryFilter; label: string }[]
                    ).map((cat) => (
                      <button
                        key={cat.key}
                        type="button"
                        onClick={() => setEvalCategory(cat.key)}
                        className={`rounded-xl px-3.5 py-2 text-xs font-bold transition cursor-pointer ${
                          evalCategory === cat.key
                            ? 'bg-indigo-600 text-white shadow-sm'
                            : 'bg-slate-100 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] hover:bg-slate-200 dark:hover:bg-[#323438]'
                        }`}
                      >
                        {cat.label}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={exportWorkshopEvaluationsExcel}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-800 dark:text-[#e3e3e3] hover:bg-slate-50 dark:hover:bg-[#323438] px-3.5 py-2 text-xs font-bold shadow-sm transition cursor-pointer"
                  >
                    <Download className="h-4 w-4" />
                    <span>تصدير Excel</span>
                  </button>
                </div>

                {/* Fixed Alignment Row: label on search + items-end + unified h-10 */}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 items-end min-w-0">
                  <label className="block min-w-0">
                    <span className="mb-1 block text-xs font-medium text-slate-500 dark:text-[#9aa0a6]">
                      بحث باسم الورشة
                    </span>
                    <div className="relative">
                      <Search className="h-4 w-4 text-slate-400 absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none" />
                      <input
                        type="text"
                        value={evalSearch}
                        onChange={(e) => setEvalSearch(e.target.value)}
                        placeholder="بحث باسم الورشة..."
                        className={`${inputClass} ps-9`}
                      />
                    </div>
                  </label>

                  <label className="block">
                    <span className="mb-1 block text-xs font-medium text-slate-500 dark:text-[#9aa0a6]">
                      من تاريخ
                    </span>
                    <input
                      type="date"
                      value={evalFrom}
                      onChange={(e) => setEvalFrom(e.target.value)}
                      className={inputClass}
                    />
                  </label>

                  <label className="block">
                    <span className="mb-1 block text-xs font-medium text-slate-500 dark:text-[#9aa0a6]">
                      إلى تاريخ
                    </span>
                    <input
                      type="date"
                      value={evalTo}
                      onChange={(e) => setEvalTo(e.target.value)}
                      className={inputClass}
                    />
                  </label>

                  <label className="block">
                    <span className="mb-1 block text-xs font-medium text-slate-500 dark:text-[#9aa0a6]">
                      ترتيب حسب
                    </span>
                    <select
                      value={evalSort}
                      onChange={(e) => setEvalSort(e.target.value as EvalSortKey)}
                      className={inputClass}
                    >
                      {EVAL_SORT_OPTIONS.map((opt) => (
                        <option key={opt.key} value={opt.key}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              </div>

              {/* Summary KPIs */}
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <StatCard
                  label="إجمالي الورش"
                  value={fmt(evalReport?.summary.total_workshops)}
                  hint={`${fmt(evalReport?.summary.rated_workshops)} ورشة مُقيّمة`}
                  icon={<Factory className="h-4 w-4" />}
                  tone="slate"
                />
                <StatCard
                  label="إجمالي التقييمات"
                  value={fmt(evalReport?.summary.total_evaluations)}
                  hint="تقييمات مسجّلة في الفترة"
                  icon={<Award className="h-4 w-4" />}
                  tone="indigo"
                />
                <StatCard
                  label="متوسط التقييم العام"
                  value={
                    evalReport?.summary.avg_overall
                      ? `${evalReport.summary.avg_overall.toFixed(2)} / 5`
                      : '—'
                  }
                  hint="متوسط جميع المعايير"
                  icon={<Star className="h-4 w-4" />}
                  tone="amber"
                />
                <StatCard
                  label="متوسط الالتزام بالمواعيد"
                  value={
                    evalReport?.summary.avg_on_time_percent != null
                      ? `${evalReport.summary.avg_on_time_percent.toFixed(1)}%`
                      : '—'
                  }
                  hint="نسبة التسليم في الموعد المحدد"
                  icon={<CheckCircle2 className="h-4 w-4" />}
                  tone="emerald"
                />
              </div>

              {/* Executive Highlight Mini-Cards */}
              {(hasTopWorkshop || hasWorstDelayed) && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {hasTopWorkshop && (
                    <div className="flex items-center justify-between gap-3 rounded-2xl border border-emerald-200 dark:border-emerald-800/60 bg-emerald-50/70 dark:bg-emerald-950/30 px-4 py-3.5 shadow-xs">
                      <div className="flex items-center gap-3 min-w-0">
                        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-600 text-white shadow-xs">
                          <Award className="h-5 w-5" />
                        </span>
                        <div className="min-w-0">
                          <p className="text-[11px] font-bold text-emerald-700 dark:text-emerald-300">
                            أفضل ورشة في الفترة
                          </p>
                          <p className="truncate text-sm sm:text-base font-black text-slate-900 dark:text-[#e3e3e3]">
                            {evalReport?.summary.top_workshop}
                          </p>
                          {evalReport?.summary.top_workshop_category_label ? (
                            <p className="text-[11px] text-slate-600 dark:text-[#9aa0a6]">
                              {evalReport.summary.top_workshop_category_label}
                            </p>
                          ) : null}
                        </div>
                      </div>
                      <span className="shrink-0 inline-flex items-center gap-1 rounded-xl bg-white dark:bg-[#1e1f20] border border-emerald-200 dark:border-emerald-800/60 px-3 py-1.5 text-sm font-black tabular-nums text-emerald-700 dark:text-emerald-300">
                        <Star className="h-4 w-4 fill-amber-400 text-amber-500" />
                        {(evalReport?.summary.top_workshop_score ?? 0).toFixed(2)} / 5
                      </span>
                    </div>
                  )}

                  {hasWorstDelayed && (
                    <div className="flex items-center justify-between gap-3 rounded-2xl border border-rose-200 dark:border-rose-800/60 bg-rose-50/70 dark:bg-rose-950/30 px-4 py-3.5 shadow-xs">
                      <div className="flex items-center gap-3 min-w-0">
                        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-rose-600 text-white shadow-xs">
                          <Clock className="h-5 w-5" />
                        </span>
                        <div className="min-w-0">
                          <p className="text-[11px] font-bold text-rose-700 dark:text-rose-300">
                            الأكثر تأخيراً
                          </p>
                          <p className="truncate text-sm sm:text-base font-black text-slate-900 dark:text-[#e3e3e3]">
                            {evalReport?.summary.worst_delayed_workshop}
                          </p>
                          <p className="text-[11px] text-slate-600 dark:text-[#9aa0a6] tabular-nums">
                            {evalReport?.summary.worst_delayed_category_label
                              ? `${evalReport.summary.worst_delayed_category_label} • `
                              : ''}
                            {fmt(evalReport?.summary.worst_delayed_count)} تشغيلة متأخرة
                          </p>
                        </div>
                      </div>
                      <span className="shrink-0 inline-flex items-center gap-1 rounded-xl bg-white dark:bg-[#1e1f20] border border-rose-200 dark:border-rose-800/60 px-3 py-1.5 text-sm font-black tabular-nums text-rose-700 dark:text-rose-300">
                        {worstDelayedPercent.toFixed(1)}%
                      </span>
                    </div>
                  )}
                </div>
              )}

              {evalError ? (
                <ErrorBanner
                  message={evalError}
                  onRetry={() => void loadWorkshopEvaluations()}
                />
              ) : null}

              <SectionCard
                title="مقارنة أداء المطابع والورش (بمعايير مخصصة لكل نوع جهة)"
                subtitle="عرض مفصول للمطابع وورش المكن والتشطيب: متوسط كل معيار، نسبة التأخير %، ونسبة العجز والهالك %"
              >
                {evalLoading && !evalReport ? (
                  <LoadingBlock />
                ) : !evalWorkshops.length ? (
                  <EmptyState
                    title="لا توجد مطابع أو ورش مطابقة للبحث"
                    hint="يمكنك تقييم أي مطبعة أو ورشة عند استلام تشغيلاتها من أقسام المطابع أو المكن أو التشطيب."
                    icon={<Star className="h-5 w-5" />}
                  />
                ) : (
                  <div className="space-y-6">
                    {(
                      [
                        {
                          stage: 'printing' as WorkshopEvaluationStage,
                          title: '🖨️ مقارنة أداء المطابع والتطريز',
                          badgeClass:
                            'bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800/60'
                        },
                        {
                          stage: 'sewing' as WorkshopEvaluationStage,
                          title: '🧵 مقارنة أداء ورش المكن والخياطة',
                          badgeClass:
                            'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800/60'
                        },
                        {
                          stage: 'finishing' as WorkshopEvaluationStage,
                          title: '✨ مقارنة أداء ورش التشطيب',
                          badgeClass:
                            'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                        }
                      ] as const
                    ).map((group) => {
                      const groupRows = evalWorkshops.filter((w) => w.category === group.stage);
                      if (!groupRows.length) return null;
                      const isSewingGroup = group.stage === 'sewing';
                      const criteriaDefs =
                        evalReport?.criteria_definitions?.[group.stage] ||
                        WORKSHOP_EVALUATION_CRITERIA[group.stage] ||
                        [];
                      const totalCols = isSewingGroup ? 8 : criteriaDefs.length + 6;

                      return (
                        <div
                          key={group.stage}
                          className="rounded-2xl border border-slate-200 dark:border-[#3c4043] overflow-hidden bg-white dark:bg-[#1e1f20]"
                        >
                          <div className="px-4 py-3 bg-slate-50 dark:bg-[#28292c]/80 border-b border-slate-200 dark:border-[#3c4043] flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <h4 className="text-sm font-black text-slate-900 dark:text-[#e3e3e3]">
                                {group.title}
                              </h4>
                              <span
                                className={`px-2 py-0.5 rounded-full border text-[11px] font-black tabular-nums ${group.badgeClass}`}
                              >
                                {fmt(groupRows.length)} جهة
                              </span>
                            </div>
                            <span className="text-[11px] text-slate-500 dark:text-[#9aa0a6] font-semibold">
                              {isSewingGroup
                                ? toLatinDigits(
                                    'تقييم تلقائي موزون: الهالك (45%) • التصاليح (30%) • الالتزام بالمواعيد (25%)'
                                  )
                                : `المعايير: ${criteriaDefs.map((d) => d.label).join(' • ')}`}
                            </span>
                          </div>

                          <div className="overflow-x-auto">
                            <table className="w-full text-sm">
                              <thead>
                                <tr className="border-b border-slate-200 dark:border-[#3c4043] text-xs text-slate-500 dark:text-[#9aa0a6] bg-slate-50/40 dark:bg-[#28292c]">
                                  <th className="py-2.5 w-8" />
                                  <th className="py-2.5 text-right font-semibold">
                                    {group.stage === 'printing' ? 'المطبعة' : 'الورشة'}
                                  </th>
                                  {isSewingGroup ? (
                                    <>
                                      <th className="py-2.5 text-center font-semibold">
                                        {toLatinDigits('نسبة الهالك % (45%)')}
                                      </th>
                                      <th className="py-2.5 text-center font-semibold">
                                        {toLatinDigits('نسبة التصاليح % (30%)')}
                                      </th>
                                      <th className="py-2.5 text-center font-semibold">
                                        {toLatinDigits('الالتزام بالمواعيد % (25%)')}
                                      </th>
                                      <th className="py-2.5 text-center font-semibold">
                                        التقييم العام
                                      </th>
                                      <th className="py-2.5 text-center font-semibold">
                                        التشغيلات
                                      </th>
                                      <th className="py-2.5 text-center font-semibold">
                                        العجز والعواجز
                                      </th>
                                    </>
                                  ) : (
                                    <>
                                      {criteriaDefs.map((def) => (
                                        <th
                                          key={def.key}
                                          className="py-2.5 text-center font-semibold"
                                        >
                                          {def.label}
                                        </th>
                                      ))}
                                      <th className="py-2.5 text-center font-semibold">
                                        المتوسط العام
                                      </th>
                                      <th className="py-2.5 text-center font-semibold">التشغيلات</th>
                                      <th className="py-2.5 text-center font-semibold">
                                        نسبة التأخير %
                                      </th>
                                      <th className="py-2.5 text-center font-semibold">
                                        العجز والهالك %
                                      </th>
                                    </>
                                  )}
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-100 dark:divide-[#3c4043]/70">
                                {groupRows.map((row) => {
                                  const rowKey = `${group.stage}-${row.workshop_id || row.workshop_name}`;
                                  const isExpanded = expandedWorkshopKey === rowKey;
                                  const hasEval = row.evaluations_count > 0;
                                  const hasRating = hasEval || Boolean(row.is_auto_rated);
                                  const delayPct =
                                    row.delay_percent != null
                                      ? row.delay_percent
                                      : row.on_time_percent != null
                                      ? Math.max(0, 100 - row.on_time_percent)
                                      : null;
                                  const lossPct =
                                    row.shortage_defect_percent ?? row.defect_percent;
                                  const shortageCount = row.shortage_pieces ?? 0;
                                  const defectCount = row.defect_pieces ?? 0;

                                  const renderStarsBlock = (
                                    score?: number | null,
                                    pctLabel?: string | null,
                                    subDetail?: string | null,
                                    pctToneClass?: string
                                  ) =>
                                    score != null ? (
                                      <div className="inline-flex flex-col items-center gap-0.5">
                                        <div className="flex items-center gap-1.5 tabular-nums">
                                          <span className="font-black text-slate-800 dark:text-[#e3e3e3]">
                                            {toLatinDigits(`${score.toFixed(1)}/5`)}
                                          </span>
                                          {pctLabel && (
                                            <span
                                              className={`px-1.5 py-0.5 rounded-full text-[10px] font-black font-mono ${
                                                pctToneClass ||
                                                'bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#c4c7c5]'
                                              }`}
                                            >
                                              {pctLabel}
                                            </span>
                                          )}
                                        </div>
                                        <span className="flex items-center gap-0.5">
                                          {[1, 2, 3, 4, 5].map((s) => (
                                            <Star
                                              key={s}
                                              className={`h-3 w-3 ${
                                                s <= Math.round(score)
                                                  ? 'fill-amber-400 text-amber-500'
                                                  : 'fill-slate-100 dark:fill-[#28292c] text-slate-300 dark:text-[#8e918f]'
                                              }`}
                                            />
                                          ))}
                                        </span>
                                        {subDetail && (
                                          <span className="text-[10px] text-slate-400 tabular-nums">
                                            {subDetail}
                                          </span>
                                        )}
                                      </div>
                                    ) : (
                                      <span className="text-xs text-slate-400">—</span>
                                    );

                                  const renderScoreCell = (
                                    score?: number,
                                    forceShow = false,
                                    pctBadge?: string | null
                                  ) =>
                                    (hasEval || forceShow) && score != null && score > 0
                                      ? renderStarsBlock(score, pctBadge)
                                      : <span className="text-xs text-slate-400">—</span>;

                                  const sewingTimelinessScore =
                                    row.auto_timeliness_score ??
                                    (hasEval && (row.criteria_averages?.delivery_timeliness ?? 0) > 0
                                      ? row.criteria_averages?.delivery_timeliness
                                      : null);

                                  return (
                                    <React.Fragment key={rowKey}>
                                      <tr
                                        onClick={() =>
                                          setExpandedWorkshopKey(isExpanded ? null : rowKey)
                                        }
                                        className={`cursor-pointer transition hover:bg-slate-50/80 dark:hover:bg-[#28292c]/80 ${
                                          isExpanded ? 'bg-amber-50/40 dark:bg-amber-950/40' : ''
                                        }`}
                                      >
                                        <td className="py-3 text-center text-slate-400">
                                          {row.recent_evaluations.length > 0 ? (
                                            isExpanded ? (
                                              <ChevronUp className="mx-auto h-4 w-4" />
                                            ) : (
                                              <ChevronDown className="mx-auto h-4 w-4" />
                                            )
                                          ) : null}
                                        </td>
                                        <td className="py-3 pr-1 text-right">
                                          <p className="font-bold text-slate-900 dark:text-[#e3e3e3]">
                                            {row.workshop_name}
                                          </p>
                                          <div className="flex flex-wrap items-center gap-1 mt-0.5">
                                            {row.is_auto_rated && (
                                              <span className="px-1.5 py-0.5 rounded-full text-[9.5px] font-bold bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 border border-indigo-200/70 dark:border-indigo-800/60">
                                                تقييم تلقائي
                                              </span>
                                            )}
                                            <span className="text-[10px] text-slate-400 tabular-nums">
                                              ({fmt(row.evaluations_count)} تقييم)
                                            </span>
                                          </div>
                                        </td>

                                        {isSewingGroup ? (
                                          <>
                                            {/* نسبة الهالك % + نجوم */}
                                            <td className="py-3 text-center">
                                              {renderStarsBlock(
                                                row.scrap_score,
                                                row.scrap_rate_pct != null
                                                  ? `${toLatinDigits(row.scrap_rate_pct.toFixed(2))}%`
                                                  : null,
                                                (row.finishing_delivered_pieces ?? 0) > 0
                                                  ? toLatinDigits(
                                                      `${fmt(row.scrap_pieces ?? 0)} من ${fmt(row.finishing_delivered_pieces ?? 0)}`
                                                    )
                                                  : null,
                                                (row.scrap_rate_pct ?? 0) <= 0.5
                                                  ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300'
                                                  : (row.scrap_rate_pct ?? 0) <= 3
                                                  ? 'bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300'
                                                  : 'bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300'
                                              )}
                                            </td>
                                            {/* نسبة التصاليح % + نجوم */}
                                            <td className="py-3 text-center">
                                              {renderStarsBlock(
                                                row.repairs_score,
                                                row.repairs_rate_pct != null
                                                  ? `${toLatinDigits(row.repairs_rate_pct.toFixed(2))}%`
                                                  : null,
                                                (row.finishing_delivered_pieces ?? 0) > 0
                                                  ? toLatinDigits(
                                                      `${fmt(row.repairs_pieces ?? 0)} من ${fmt(row.finishing_delivered_pieces ?? 0)}`
                                                    )
                                                  : null,
                                                (row.repairs_rate_pct ?? 0) <= 2
                                                  ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300'
                                                  : (row.repairs_rate_pct ?? 0) <= 10
                                                  ? 'bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300'
                                                  : 'bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300'
                                              )}
                                            </td>
                                            {/* الالتزام بالمواعيد % + نجوم */}
                                            <td className="py-3 text-center">
                                              {renderStarsBlock(
                                                sewingTimelinessScore,
                                                row.on_time_percent != null
                                                  ? `${toLatinDigits(row.on_time_percent.toFixed(1))}%`
                                                  : null,
                                                row.timed_dispatches > 0
                                                  ? toLatinDigits(
                                                      `في الموعد ${fmt(row.on_time_count)}/${fmt(row.timed_dispatches)}`
                                                    )
                                                  : null,
                                                (row.on_time_percent ?? 0) >= 85
                                                  ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300'
                                                  : (row.on_time_percent ?? 0) >= 60
                                                  ? 'bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300'
                                                  : 'bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300'
                                              )}
                                            </td>
                                            {/* التقييم العام الموزون */}
                                            <td className="py-3 text-center">
                                              {hasRating ? (
                                                <span
                                                  className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-black tabular-nums ${
                                                    row.overall_avg >= 4
                                                      ? 'border-emerald-200 dark:border-emerald-800/60 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'
                                                      : row.overall_avg >= 3
                                                      ? 'border-amber-200 dark:border-amber-800/60 bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300'
                                                      : 'border-rose-200 dark:border-rose-800/60 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300'
                                                  }`}
                                                >
                                                  <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-500" />
                                                  {toLatinDigits(`${row.overall_avg.toFixed(2)} / 5`)}
                                                </span>
                                              ) : (
                                                <span className="rounded-full bg-slate-100 dark:bg-[#28292c] px-2.5 py-1 text-[11px] font-semibold text-slate-400">
                                                  بانتظار البيانات
                                                </span>
                                              )}
                                            </td>
                                            <td className="py-3 text-center font-semibold tabular-nums text-slate-700 dark:text-[#e3e3e3]">
                                              {fmt(row.total_dispatches)}
                                            </td>
                                            <td className="py-3 text-center tabular-nums text-xs">
                                              {(row.finishing_shortages_pieces ?? 0) > 0 ||
                                              shortageCount > 0 ? (
                                                <div className="inline-flex flex-col items-center">
                                                  <span className="font-black text-purple-700 dark:text-purple-300">
                                                    {fmt(
                                                      (row.finishing_shortages_pieces ?? 0) +
                                                        shortageCount
                                                    )}{' '}
                                                    قطعة
                                                  </span>
                                                  <span className="text-[10px] text-slate-400">
                                                    عواجز {fmt(row.finishing_shortages_pieces ?? 0)} •
                                                    عجز {fmt(shortageCount)}
                                                  </span>
                                                </div>
                                              ) : (
                                                <span className="text-emerald-600 dark:text-emerald-400 font-bold">
                                                  0
                                                </span>
                                              )}
                                            </td>
                                          </>
                                        ) : (
                                          <>
                                            {criteriaDefs.map((def) => {
                                              const isAutoTime =
                                                def.key === 'delivery_timeliness' &&
                                                row.auto_timeliness_score != null;
                                              const cellScore = isAutoTime
                                                ? (row.auto_timeliness_score ?? undefined)
                                                : row.criteria_averages?.[def.key];
                                              const pctBadge =
                                                def.key === 'delivery_timeliness' &&
                                                row.on_time_percent != null
                                                  ? `${toLatinDigits(row.on_time_percent.toFixed(1))}%`
                                                  : null;
                                              return (
                                                <td key={def.key} className="py-3 text-center">
                                                  {renderScoreCell(cellScore, isAutoTime, pctBadge)}
                                                </td>
                                              );
                                            })}
                                            <td className="py-3 text-center">
                                              {hasRating ? (
                                                <span
                                                  className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-black tabular-nums ${
                                                    row.overall_avg >= 4
                                                      ? 'border-emerald-200 dark:border-emerald-800/60 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'
                                                      : row.overall_avg >= 3
                                                      ? 'border-amber-200 dark:border-amber-800/60 bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300'
                                                      : 'border-rose-200 dark:border-rose-800/60 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300'
                                                  }`}
                                                >
                                                  <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-500" />
                                                  {toLatinDigits(`${row.overall_avg.toFixed(2)} / 5`)}
                                                </span>
                                              ) : (
                                                <span className="rounded-full bg-slate-100 dark:bg-[#28292c] px-2.5 py-1 text-[11px] font-semibold text-slate-400">
                                                  لم تُقيّم بعد
                                                </span>
                                              )}
                                            </td>
                                            <td className="py-3 text-center font-semibold tabular-nums text-slate-700 dark:text-[#e3e3e3]">
                                              {fmt(row.total_dispatches)}
                                            </td>
                                            <td className="py-3 text-center tabular-nums">
                                              {delayPct != null ? (
                                                <div className="inline-flex flex-col items-center">
                                                  <span
                                                    className={`font-black ${
                                                      delayPct <= 10
                                                        ? 'text-emerald-600 dark:text-emerald-400'
                                                        : delayPct <= 30
                                                        ? 'text-amber-600 dark:text-amber-400'
                                                        : 'text-rose-600 dark:text-rose-400'
                                                    }`}
                                                  >
                                                    {toLatinDigits(`${delayPct.toFixed(1)}%`)}
                                                  </span>
                                                  {row.timed_dispatches > 0 && (
                                                    <span className="text-[10px] text-slate-400">
                                                      متأخر {fmt(row.delayed_count ?? 0)}/
                                                      {fmt(row.timed_dispatches)}
                                                    </span>
                                                  )}
                                                </div>
                                              ) : (
                                                <span className="text-slate-400">—</span>
                                              )}
                                            </td>
                                            <td className="py-3 text-center tabular-nums">
                                              {lossPct != null ? (
                                                <div className="inline-flex flex-col items-center">
                                                  <span
                                                    className={`font-black ${
                                                      lossPct <= 3
                                                        ? 'text-emerald-600 dark:text-emerald-400'
                                                        : lossPct <= 8
                                                        ? 'text-amber-600 dark:text-amber-400'
                                                        : 'text-rose-600 dark:text-rose-400'
                                                    }`}
                                                  >
                                                    {toLatinDigits(`${lossPct.toFixed(1)}%`)}
                                                  </span>
                                                  {(shortageCount > 0 || defectCount > 0) && (
                                                    <span className="text-[10px] text-slate-400">
                                                      عجز {fmt(shortageCount)} • هالك{' '}
                                                      {fmt(defectCount)}
                                                    </span>
                                                  )}
                                                </div>
                                              ) : (
                                                <span className="text-slate-400">—</span>
                                              )}
                                            </td>
                                          </>
                                        )}
                                      </tr>
                                      {isExpanded && row.recent_evaluations.length > 0 && (
                                        <tr>
                                          <td
                                            colSpan={totalCols}
                                            className="bg-slate-50/70 dark:bg-[#28292c] px-4 py-3"
                                          >
                                            <p className="text-xs font-bold text-slate-700 dark:text-[#e3e3e3] mb-2">
                                              أحدث التقييمات المسجّلة ({row.workshop_name}):
                                            </p>
                                            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                                              {row.recent_evaluations.map((ev) => (
                                                <div
                                                  key={ev.id}
                                                  className="rounded-xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] p-2.5 text-xs space-y-1.5"
                                                >
                                                  <div className="flex items-center justify-between gap-2">
                                                    <span className="font-bold text-slate-800 dark:text-[#e3e3e3]">
                                                      موديل {ev.model_code || '—'} •{' '}
                                                      {row.category_label}
                                                    </span>
                                                    <span className="font-black text-amber-700 dark:text-amber-300 tabular-nums">
                                                      ⭐ {ev.overall_score.toFixed(2)} / 5
                                                    </span>
                                                  </div>
                                                  <div className="flex flex-wrap gap-1.5 text-[10.5px] text-slate-600 dark:text-[#c4c7c5]">
                                                    {criteriaDefs.map((def) => {
                                                      const sc =
                                                        ev.criteria_scores?.[def.key] ??
                                                        (def.key === 'delivery_timeliness'
                                                          ? ev.delivery_timeliness
                                                          : def.key === 'finishing_quality'
                                                          ? ev.finishing_quality
                                                          : ev.work_quality);
                                                      return (
                                                        <span
                                                          key={def.key}
                                                          className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-[#28292c] font-bold tabular-nums"
                                                        >
                                                          {def.label}: {toLatinDigits(`${sc}/5`)}
                                                        </span>
                                                      );
                                                    })}
                                                  </div>
                                                  {ev.notes && (
                                                    <p className="text-[11px] text-slate-600 dark:text-[#c4c7c5] bg-slate-50 dark:bg-[#28292c]/80 rounded-lg px-2 py-1">
                                                      {ev.notes}
                                                    </p>
                                                  )}
                                                  <div className="flex items-center justify-between text-[10px] text-slate-400">
                                                    <span>بواسطة: {ev.evaluated_by || '—'}</span>
                                                    <span className="font-mono">
                                                      {ev.created_at
                                                        ? ev.created_at.slice(0, 10)
                                                        : ''}
                                                    </span>
                                                  </div>
                                                </div>
                                              ))}
                                            </div>
                                          </td>
                                        </tr>
                                      )}
                                    </React.Fragment>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </SectionCard>
            </div>
          )}

          {/* ============================================================== */}
          {/* Tab 1 Bar Drill-Down Modal (Click-to-Inspect Models)            */}
          {/* ============================================================== */}
          {drilldownBucket && (
            <div
              className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/50 dark:bg-black/75 backdrop-blur-xs p-0 sm:p-4"
              dir="rtl"
              onClick={() => setDrilldownBucket(null)}
            >
              <div
                className="w-full sm:max-w-2xl max-h-[85vh] flex flex-col overflow-hidden rounded-t-2xl sm:rounded-2xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] shadow-2xl"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="flex items-center justify-between gap-3 border-b border-slate-100 dark:border-[#3c4043] px-5 py-4">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-white"
                      style={{
                        backgroundColor:
                          drilldownBucket.gender === 'girls' ? GIRLS_COLOR : BOYS_COLOR
                      }}
                    >
                      <Boxes className="h-4 w-4" />
                    </span>
                    <div className="min-w-0">
                      <h3 className="text-sm sm:text-base font-bold text-slate-900 dark:text-[#e3e3e3] truncate">
                        {drilldownBucket.gender === 'girls' ? 'بناتي' : 'ولادي'} —{' '}
                        {drilldownBucket.sizeName}
                      </h3>
                      <p className="text-xs text-slate-500 dark:text-[#9aa0a6] tabular-nums">
                        {fmt(drilldownModels.length)} موديل مطابق
                        {activeMilestoneMeta ? ` • محطة: ${activeMilestoneMeta.label}` : ''}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setDrilldownBucket(null)}
                    className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-[#28292c] cursor-pointer"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>

                <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-2.5">
                  {drilldownModels.length === 0 ? (
                    <EmptyState
                      title="لا توجد موديلات في هذه الفئة"
                      icon={<Boxes className="h-5 w-5" />}
                    />
                  ) : (
                    drilldownModels.map((item) => (
                      <div
                        key={item.model_id}
                        className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 dark:border-[#3c4043] bg-slate-50/60 dark:bg-[#28292c] p-3"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <ThumbImage
                            src={item.image}
                            alt={item.model_code}
                            placeholderVariant="model"
                            compactPlaceholder
                            className="h-12 w-12 shrink-0 rounded-xl object-cover border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20]"
                          />
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-sm font-black text-slate-900 dark:text-[#e3e3e3]">
                                {item.model_code}
                              </span>
                              {item.brand_name ? (
                                <span className="rounded-md bg-indigo-50 dark:bg-indigo-950/50 border border-indigo-200 dark:border-indigo-800/60 px-1.5 py-0.5 text-[10px] font-bold text-indigo-700 dark:text-[#8ab4f8]">
                                  {item.brand_name}
                                </span>
                              ) : null}
                            </div>
                            <p className="text-xs text-slate-600 dark:text-[#c4c7c5] truncate">
                              {item.model_type || 'بدون تصنيف'} • {item.composition_label}
                            </p>
                            <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-slate-500 dark:text-[#9aa0a6] tabular-nums">
                              <span className="rounded-md bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] px-1.5 py-0.5 font-semibold text-slate-700 dark:text-[#e3e3e3]">
                                {item.stage_label}
                              </span>
                              <span>المقصوص: {fmt(item.cut_pieces)} قطعة</span>
                            </div>
                          </div>
                        </div>

                        {onOpenUnifiedModelCard && (
                          <button
                            type="button"
                            onClick={() => {
                              setDrilldownBucket(null);
                              onOpenUnifiedModelCard(item.client_id || String(item.model_id));
                            }}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 px-3 py-2 text-xs font-bold text-white shadow-xs transition cursor-pointer shrink-0"
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                            <span>بطاقة الموديل الشاملة</span>
                          </button>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
};
