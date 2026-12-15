import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  BarChart3,
  Building2,
  Calendar,
  ChevronDown,
  ChevronUp,
  Compass,
  ExternalLink,
  Flame,
  Layers,
  Loader2,
  Package,
  Pencil,
  Pin,
  Plus,
  Printer,
  Scissors,
  Shirt,
  Sparkles,
  Trash2,
  TrendingDown,
  TrendingUp,
  X
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  LabelList,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from 'recharts';
import { api } from '../api/client';
import { useApp } from '../context/AppContext';
import { useTheme } from '../context/ThemeContext';
import {
  escapeHtml,
  logClientPrintAction,
  openUnifiedPrintWindow,
  renderSignatureBar
} from '../utils/printShared';
import type {
  PinnedVelocityMonitor,
  VelocityDepartmentKey,
  VelocityGranularityKey,
  VelocityMonitorAnalytics,
  VelocityPeriodKey,
  VelocityUnitKey
} from '../types';
import {
  fetchWithCache,
  getCached,
  invalidateCache,
  isCacheStale,
  setCached
} from '../utils/viewDataCache';

const VELOCITY_SWR_TTL_MS = 45_000;
const VELOCITY_PINNED_CACHE_KEY = 'reports:velocity:pinned';

/* ------------------------------------------------------------------ */
/* Constants & Helpers                                                 */
/* ------------------------------------------------------------------ */

const numberFormatter = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const fmt = (value: number | null | undefined): string =>
  numberFormatter.format(Number(value || 0));

const DEPARTMENT_OPTIONS: Array<{
  key: VelocityDepartmentKey;
  label: string;
  sectionLabel: string;
  color: string;
  darkColor: string;
  badgeClass: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  {
    key: 'cutting',
    label: 'القص',
    sectionLabel: 'قسم القص',
    color: '#4F46E5',
    darkColor: '#8ab4f8',
    badgeClass:
      'bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800/60',
    icon: Scissors
  },
  {
    key: 'printing',
    label: 'المطابع والتطريز',
    sectionLabel: 'قسم المطابع والتطريز',
    color: '#0284C7',
    darkColor: '#60a5fa',
    badgeClass:
      'bg-sky-50 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-800/60',
    icon: Printer
  },
  {
    key: 'sewing',
    label: 'المكن والخياطة',
    sectionLabel: 'قسم المكن',
    color: '#D97706',
    darkColor: '#fbbf24',
    badgeClass:
      'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800/60',
    icon: Shirt
  },
  {
    key: 'finishing',
    label: 'التشطيب',
    sectionLabel: 'قسم التشطيب',
    color: '#7C3AED',
    darkColor: '#c084fc',
    badgeClass:
      'bg-violet-50 dark:bg-violet-950/40 text-violet-700 dark:text-violet-300 border-violet-200 dark:border-violet-800/60',
    icon: Sparkles
  },
  {
    key: 'dozens',
    label: 'الدَست',
    sectionLabel: 'قسم الدَست',
    color: '#059669',
    darkColor: '#34d399',
    badgeClass:
      'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60',
    icon: Package
  }
];

const DEPARTMENT_MAP = Object.fromEntries(
  DEPARTMENT_OPTIONS.map((d) => [d.key, d])
) as Record<VelocityDepartmentKey, (typeof DEPARTMENT_OPTIONS)[number]>;

const UNIT_OPTIONS: Array<{
  key: VelocityUnitKey;
  label: string;
  phrase: string;
  dozensOnly?: boolean;
}> = [
  { key: 'pieces', label: 'قطعة', phrase: 'بالقطعة' },
  { key: 'sets', label: 'طقم', phrase: 'بالطقم' },
  { key: 'models', label: 'موديل', phrase: 'بالموديل' },
  { key: 'dozens', label: 'دستة', phrase: 'بالدستة', dozensOnly: true }
];

const PERIOD_OPTIONS: Array<{ key: VelocityPeriodKey; label: string }> = [
  { key: 'today', label: 'اليوم' },
  { key: '7d', label: 'آخر 7 أيام' },
  { key: '30d', label: 'آخر 30 يوم' },
  { key: 'this_month', label: 'الشهر الحالي' },
  { key: 'custom', label: 'فترة مخصصة' }
];

const GRANULARITY_OPTIONS: Array<{ key: VelocityGranularityKey; label: string }> = [
  { key: 'daily', label: 'يومي' },
  { key: 'weekly', label: 'أسبوعي' },
  { key: 'monthly', label: 'شهري' }
];

const inputClass =
  'h-10 w-full rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] px-3 text-sm text-slate-900 dark:text-[#e3e3e3] focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-100 dark:focus:ring-indigo-900/40';

interface MonitorFormState {
  title: string;
  department: VelocityDepartmentKey;
  unit: VelocityUnitKey;
  period: VelocityPeriodKey;
  granularity: VelocityGranularityKey;
  brand_id: string;
  custom_date_from: string;
  custom_date_to: string;
}

const defaultDates = (): { from: string; to: string } => {
  const pad = (v: number) => String(v).padStart(2, '0');
  const toIso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const today = new Date();
  const start = new Date(today.getFullYear(), today.getMonth(), 1);
  return { from: toIso(start), to: toIso(today) };
};

const DEFAULT_FORM: MonitorFormState = {
  title: '',
  department: 'cutting',
  unit: 'pieces',
  period: '30d',
  granularity: 'daily',
  brand_id: '',
  custom_date_from: '',
  custom_date_to: ''
};

/* ------------------------------------------------------------------ */
/* Smart Permanent Bar Label Renderer                                  */
/* ------------------------------------------------------------------ */

const makeBarLabelRenderer = (isDark: boolean) => {
  return (props: any) => {
    const { x, y, width, height, value } = props;
    const num = Number(value || 0);
    if (num <= 0) return null;
    const text = fmt(num);
    const cx = Number(x || 0) + Number(width || 0) / 2;
    const barH = Number(height || 0);
    const barW = Number(width || 0);
    const fitsInside = barH >= 24 && barW >= Math.max(22, text.length * 6.5);
    const ty = fitsInside ? Number(y || 0) + 15 : Number(y || 0) - 6;
    const fill = fitsInside ? '#ffffff' : isDark ? '#e3e3e3' : '#1e293b';
    return (
      <text
        x={cx}
        y={ty}
        fill={fill}
        textAnchor="middle"
        fontSize={11}
        fontWeight={700}
        style={{ pointerEvents: 'none', fontVariantNumeric: 'tabular-nums' }}
      >
        {text}
      </text>
    );
  };
};

/* ------------------------------------------------------------------ */
/* Reusable Self-Contained Monitor Section Card                        */
/* ------------------------------------------------------------------ */

interface VelocityMonitorCardProps {
  title: string;
  analytics: VelocityMonitorAnalytics | null;
  loading?: boolean;
  isDark: boolean;
  headerActions?: React.ReactNode;
  showDividerHeader?: boolean;
  onOpenUnifiedModelCard?: (modelId: string) => void;
}

const VelocityMonitorCard: React.FC<VelocityMonitorCardProps> = ({
  title,
  analytics,
  loading = false,
  isDark,
  headerActions,
  showDividerHeader = true,
  onOpenUnifiedModelCard
}) => {
  const [selectedBucketKey, setSelectedBucketKey] = useState<string | null>(null);
  const [breakdownOpen, setBreakdownOpen] = useState(false);

  // مسح تحديد العمود عند تغير الفلاتر الأساسية
  useEffect(() => {
    setSelectedBucketKey(null);
  }, [
    analytics?.department,
    analytics?.unit,
    analytics?.period,
    analytics?.granularity,
    analytics?.date_from,
    analytics?.date_to,
    analytics?.brand_id
  ]);

  const deptMeta =
    DEPARTMENT_MAP[analytics?.department || 'cutting'] || DEPARTMENT_OPTIONS[0];
  const DeptIcon = deptMeta.icon;
  const barColor = isDark ? deptMeta.darkColor : deptMeta.color;

  const series = analytics?.series || [];
  const breakdown = analytics?.breakdown || [];

  const selectedPoint = useMemo(
    () => series.find((p) => p.key === selectedBucketKey) || null,
    [series, selectedBucketKey]
  );

  const visibleBreakdown = useMemo(() => {
    if (!selectedBucketKey) return breakdown;
    return breakdown.filter((row) => row.bucket_key === selectedBucketKey);
  }, [breakdown, selectedBucketKey]);

  const handleBarClick = (entry: any) => {
    const key = entry?.key || entry?.payload?.key;
    if (!key) return;
    setSelectedBucketKey((prev) => {
      if (prev === key) return null;
      setBreakdownOpen(true);
      return key;
    });
  };

  const renderLabel = useMemo(() => makeBarLabelRenderer(isDark), [isDark]);

  const delta = analytics?.summary.delta_percent ?? null;
  const prevTotal = analytics?.summary.previous_period_total ?? 0;

  return (
    <div className="space-y-3">
      {/* Subtle Section Divider Header */}
      {showDividerHeader && analytics && (
        <div className="flex items-center gap-3 pt-1">
          <div className="h-px flex-1 bg-slate-200 dark:bg-[#28292c]" />
          <div className="inline-flex flex-wrap items-center justify-center gap-1.5 rounded-full border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] px-3 py-1 text-xs font-bold text-slate-700 dark:text-[#e3e3e3] shadow-xs">
            <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-bold ${deptMeta.badgeClass}`}>
              <DeptIcon className="h-3 w-3" />
              {deptMeta.sectionLabel}
            </span>
            <span className="text-slate-400">•</span>
            <span>{analytics.unit_phrase}</span>
            <span className="text-slate-400">•</span>
            <span>{analytics.period_label}</span>
            {analytics.brand_name ? (
              <>
                <span className="text-slate-400">•</span>
                <span className="text-indigo-600 dark:text-[#8ab4f8]">{analytics.brand_name}</span>
              </>
            ) : null}
          </div>
          <div className="h-px flex-1 bg-slate-200 dark:bg-[#28292c]" />
        </div>
      )}

      {/* Main Analytical Card */}
      <section className="rounded-2xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] shadow-sm overflow-hidden">
        {/* Card Header */}
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 dark:border-[#3c4043] px-4 sm:px-5 py-3.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <span
              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border ${deptMeta.badgeClass}`}
            >
              <DeptIcon className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <h3 className="text-sm sm:text-base font-bold text-slate-900 dark:text-[#e3e3e3] truncate">
                {title}
              </h3>
              {analytics && (
                <p className="text-[11px] text-slate-500 dark:text-[#9aa0a6] tabular-nums">
                  {analytics.date_from} — {analytics.date_to} • تجميع {analytics.granularity_label}
                  {analytics.brand_name ? ` • براند: ${analytics.brand_name}` : ''}
                </p>
              )}
            </div>
          </div>
          {headerActions ? (
            <div className="flex items-center gap-1.5 shrink-0">{headerActions}</div>
          ) : null}
        </header>

        <div className="p-4 sm:p-5 space-y-4">
          {loading && !analytics ? (
            <div className="flex items-center justify-center gap-2 py-12 text-sm text-slate-500 dark:text-[#9aa0a6]">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>جارٍ حساب بيانات المراقبة...</span>
            </div>
          ) : !analytics ? (
            <div className="py-10 text-center text-sm text-slate-500 dark:text-[#9aa0a6]">
              لا توجد بيانات متاحة حالياً.
            </div>
          ) : (
            <>
              {/* 4 Compact Executive KPI Mini-Cards */}
              <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
                <div className="rounded-xl border border-slate-200 dark:border-[#3c4043] bg-slate-50/70 dark:bg-[#28292c]/70 p-3">
                  <div className="flex items-center justify-between gap-1 text-[11px] font-medium text-slate-500 dark:text-[#9aa0a6]">
                    <span>الإجمالي ({analytics.unit_label})</span>
                    <Layers className="h-3.5 w-3.5 text-indigo-500 dark:text-[#8ab4f8]" />
                  </div>
                  <p className="mt-1.5 text-xl sm:text-2xl font-black tabular-nums text-slate-900 dark:text-[#e3e3e3]">
                    {fmt(analytics.summary.total)}
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-500 dark:text-[#9aa0a6] tabular-nums">
                    {fmt(analytics.summary.distinct_models)} موديل • {fmt(analytics.summary.operations_count)} عملية
                  </p>
                </div>

                <div className="rounded-xl border border-slate-200 dark:border-[#3c4043] bg-slate-50/70 dark:bg-[#28292c]/70 p-3">
                  <div className="flex items-center justify-between gap-1 text-[11px] font-medium text-slate-500 dark:text-[#9aa0a6]">
                    <span>المتوسط اليومي</span>
                    <Activity className="h-3.5 w-3.5 text-emerald-500" />
                  </div>
                  <p className="mt-1.5 text-xl sm:text-2xl font-black tabular-nums text-slate-900 dark:text-[#e3e3e3]">
                    {fmt(analytics.summary.daily_average)}
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-500 dark:text-[#9aa0a6]">
                    {analytics.unit_label} / يوم
                  </p>
                </div>

                <div className="rounded-xl border border-slate-200 dark:border-[#3c4043] bg-slate-50/70 dark:bg-[#28292c]/70 p-3">
                  <div className="flex items-center justify-between gap-1 text-[11px] font-medium text-slate-500 dark:text-[#9aa0a6]">
                    <span>أعلى ذروة</span>
                    <Flame className="h-3.5 w-3.5 text-amber-500" />
                  </div>
                  <p className="mt-1.5 text-xl sm:text-2xl font-black tabular-nums text-slate-900 dark:text-[#e3e3e3]">
                    {analytics.summary.peak ? fmt(analytics.summary.peak.value) : '0'}
                  </p>
                  <p className="mt-0.5 truncate text-[11px] text-slate-500 dark:text-[#9aa0a6]">
                    {analytics.summary.peak
                      ? analytics.summary.peak.date_label
                      : 'لا توجد ذروة مسجلة'}
                  </p>
                </div>

                <div className="rounded-xl border border-slate-200 dark:border-[#3c4043] bg-slate-50/70 dark:bg-[#28292c]/70 p-3">
                  <div className="flex items-center justify-between gap-1 text-[11px] font-medium text-slate-500 dark:text-[#9aa0a6]">
                    <span>مقارنة بالفترة السابقة</span>
                    {delta !== null && delta >= 0 ? (
                      <TrendingUp className="h-3.5 w-3.5 text-emerald-500" />
                    ) : delta !== null && delta < 0 ? (
                      <TrendingDown className="h-3.5 w-3.5 text-rose-500" />
                    ) : (
                      <Calendar className="h-3.5 w-3.5 text-slate-400" />
                    )}
                  </div>
                  <p
                    className={`mt-1.5 text-xl sm:text-2xl font-black tabular-nums ${
                      delta === null
                        ? 'text-slate-500 dark:text-[#9aa0a6]'
                        : delta >= 0
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-rose-600 dark:text-rose-400'
                    }`}
                  >
                    {delta === null ? '—' : `${delta > 0 ? '+' : ''}${delta}%`}
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-500 dark:text-[#9aa0a6] tabular-nums">
                    السابق: {fmt(prevTotal)} {analytics.unit_label}
                  </p>
                </div>
              </div>

              {/* Bar Chart with Permanent Data Labels + Bar Click Drill-down */}
              <div>
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="text-slate-500 dark:text-[#9aa0a6]">
                    اضغط على أي عمود لفلترة جدول التفاصيل على ذلك اليوم / الفترة مباشرة
                  </span>
                  {selectedPoint ? (
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-indigo-200 dark:border-indigo-800/60 bg-indigo-50 dark:bg-indigo-950/40 px-2.5 py-0.5 text-[11px] font-bold text-indigo-700 dark:text-[#8ab4f8]">
                      مفلتر على: {selectedPoint.full_label} ({fmt(selectedPoint.value)} {analytics.unit_label})
                      <button
                        type="button"
                        onClick={() => setSelectedBucketKey(null)}
                        className="rounded-full p-0.5 hover:bg-indigo-200/60 dark:hover:bg-indigo-900/60 cursor-pointer"
                        title="إلغاء فلتر العمود"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  ) : null}
                </div>

                {series.every((pt) => pt.value === 0) ? (
                  <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-slate-200 dark:border-[#3c4043] bg-slate-50/50 dark:bg-[#28292c]/50 py-10 text-center">
                    <BarChart3 className="h-6 w-6 text-slate-400" />
                    <p className="text-sm font-semibold text-slate-700 dark:text-[#e3e3e3]">
                      لا يوجد إنتاج مسجّل في هذه الفترة
                    </p>
                    <p className="text-xs text-slate-500 dark:text-[#9aa0a6]">
                      جرّب تغيير الفترة الزمنية أو إزالة فلتر البراند.
                    </p>
                  </div>
                ) : (
                  <div className="h-[270px] sm:h-[300px] w-full" dir="ltr">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart
                        data={series}
                        margin={{ top: 24, right: 10, left: -14, bottom: 4 }}
                      >
                        <CartesianGrid
                          strokeDasharray="3 3"
                          stroke={isDark ? '#3c4043' : '#e2e8f0'}
                          vertical={false}
                        />
                        <XAxis
                          dataKey="label"
                          tick={{ fontSize: 11, fill: isDark ? '#c4c7c5' : '#475569' }}
                          axisLine={{ stroke: isDark ? '#3c4043' : '#cbd5e1' }}
                          tickLine={{ stroke: isDark ? '#3c4043' : '#cbd5e1' }}
                          interval={series.length > 16 ? Math.ceil(series.length / 10) - 1 : 0}
                        />
                        <YAxis
                          tick={{ fontSize: 11, fill: isDark ? '#c4c7c5' : '#475569' }}
                          axisLine={{ stroke: isDark ? '#3c4043' : '#cbd5e1' }}
                          tickLine={{ stroke: isDark ? '#3c4043' : '#cbd5e1' }}
                          allowDecimals={analytics.unit === 'dozens' || analytics.unit === 'sets'}
                        />
                        <Tooltip
                          cursor={{
                            fill: isDark ? 'rgba(138, 180, 248, 0.10)' : 'rgba(99, 102, 241, 0.08)'
                          }}
                          contentStyle={{
                            borderRadius: 12,
                            backgroundColor: isDark ? '#1e1f20' : '#ffffff',
                            borderColor: isDark ? '#3c4043' : '#e2e8f0',
                            color: isDark ? '#e3e3e3' : '#0f172a',
                            fontSize: 12,
                            direction: 'rtl'
                          }}
                          formatter={(val: any) => [
                            `${fmt(Number(val))} ${analytics.unit_label}`,
                            analytics.department_label
                          ]}
                          labelFormatter={(_label, payload) =>
                            payload?.[0]?.payload?.full_label || String(_label)
                          }
                        />
                        <Bar
                          dataKey="value"
                          name={analytics.unit_label}
                          radius={[6, 6, 0, 0]}
                          maxBarSize={42}
                          className="cursor-pointer"
                          onClick={(data) => handleBarClick(data)}
                        >
                          {series.map((point) => {
                            const isSelected = selectedBucketKey === point.key;
                            const dimmed = selectedBucketKey !== null && !isSelected;
                            return (
                              <Cell
                                key={point.key}
                                fill={barColor}
                                fillOpacity={dimmed ? 0.35 : 1}
                                stroke={isSelected ? (isDark ? '#e3e3e3' : '#0f172a') : 'none'}
                                strokeWidth={isSelected ? 1.5 : 0}
                              />
                            );
                          })}
                          <LabelList dataKey="value" content={renderLabel} />
                        </Bar>
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </div>

              {/* Collapsible Drill-Down Breakdown Table */}
              <div className="rounded-xl border border-slate-200 dark:border-[#3c4043] overflow-hidden">
                <button
                  type="button"
                  onClick={() => setBreakdownOpen((prev) => !prev)}
                  className="flex w-full items-center justify-between gap-2 bg-slate-50 dark:bg-[#28292c]/80 px-4 py-2.5 text-xs font-bold text-slate-700 dark:text-[#e3e3e3] hover:bg-slate-100 dark:hover:bg-[#28292c] transition cursor-pointer"
                >
                  <span className="flex items-center gap-2">
                    <span>التفاصيل والـ Drill-down</span>
                    <span className="rounded-full bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] px-2 py-0.5 text-[11px] font-bold tabular-nums text-slate-600 dark:text-[#c4c7c5]">
                      {fmt(visibleBreakdown.length)} عملية
                    </span>
                    {selectedPoint ? (
                      <span className="text-[11px] font-semibold text-indigo-600 dark:text-[#8ab4f8]">
                        ({selectedPoint.label})
                      </span>
                    ) : null}
                  </span>
                  {breakdownOpen ? (
                    <ChevronUp className="h-4 w-4 text-slate-400" />
                  ) : (
                    <ChevronDown className="h-4 w-4 text-slate-400" />
                  )}
                </button>

                {breakdownOpen && (
                  <div className="border-t border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20]">
                    {visibleBreakdown.length === 0 ? (
                      <p className="py-6 text-center text-xs text-slate-500 dark:text-[#9aa0a6]">
                        لا توجد عمليات مسجلة في هذا النطاق.
                      </p>
                    ) : (
                      <div className="overflow-x-auto max-h-[340px] overflow-y-auto">
                        <table className="w-full text-xs text-right">
                          <thead className="sticky top-0 bg-slate-50 dark:bg-[#28292c] text-slate-500 dark:text-[#9aa0a6] border-b border-slate-200 dark:border-[#3c4043]">
                            <tr>
                              <th className="px-3 py-2 font-semibold">التاريخ</th>
                              <th className="px-3 py-2 font-semibold">الموديل</th>
                              <th className="px-3 py-2 font-semibold">القطعة / الجزء</th>
                              <th className="px-3 py-2 font-semibold">الجهة / المسؤول</th>
                              <th className="px-3 py-2 text-center font-semibold">قطع</th>
                              <th className="px-3 py-2 text-center font-semibold">أطقم</th>
                              {analytics.department === 'dozens' && (
                                <th className="px-3 py-2 text-center font-semibold">دست</th>
                              )}
                              <th className="px-3 py-2 text-center font-semibold">
                                القيمة ({analytics.unit_label})
                              </th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 dark:divide-[#3c4043]/70">
                            {visibleBreakdown.map((row) => (
                              <tr
                                key={row.id}
                                className="hover:bg-slate-50/80 dark:hover:bg-[#28292c]/80 text-slate-700 dark:text-[#e3e3e3]"
                              >
                                <td className="px-3 py-2 font-mono tabular-nums whitespace-nowrap text-slate-500 dark:text-[#9aa0a6]">
                                  {row.date}
                                </td>
                                <td className="px-3 py-2 whitespace-nowrap">
                                  <div className="flex items-center gap-1.5">
                                    <span className="font-bold text-slate-900 dark:text-[#e3e3e3]">
                                      {row.model_code}
                                    </span>
                                    {onOpenUnifiedModelCard && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          onOpenUnifiedModelCard(row.model_client_id || String(row.model_id))
                                        }
                                        className="rounded p-0.5 text-indigo-600 dark:text-[#8ab4f8] hover:bg-indigo-50 dark:hover:bg-indigo-950/50 cursor-pointer"
                                        title="فتح بطاقة الموديل الشاملة"
                                      >
                                        <ExternalLink className="h-3 w-3" />
                                      </button>
                                    )}
                                  </div>
                                  <span className="block text-[10px] text-slate-400">
                                    {row.model_name}
                                    {row.brand_name ? ` • ${row.brand_name}` : ''}
                                  </span>
                                </td>
                                <td className="px-3 py-2 whitespace-nowrap text-slate-600 dark:text-[#c4c7c5]">
                                  {row.part_label || '—'}
                                </td>
                                <td className="px-3 py-2 whitespace-nowrap text-slate-600 dark:text-[#c4c7c5]">
                                  {row.workshop_or_actor || '—'}
                                </td>
                                <td className="px-3 py-2 text-center tabular-nums">
                                  {fmt(row.pieces)}
                                </td>
                                <td className="px-3 py-2 text-center tabular-nums">
                                  {fmt(row.sets)}
                                </td>
                                {analytics.department === 'dozens' && (
                                  <td className="px-3 py-2 text-center tabular-nums">
                                    {fmt(row.dozens)}
                                  </td>
                                )}
                                <td className="px-3 py-2 text-center font-bold tabular-nums text-indigo-700 dark:text-[#8ab4f8]">
                                  {fmt(row.display_value)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </section>
    </div>
  );
};

/* ------------------------------------------------------------------ */
/* Main Tab 2 Component: VelocityMonitorsTab                           */
/* ------------------------------------------------------------------ */

export const VelocityMonitorsTab: React.FC<{
  refreshTick?: number;
  onOpenUnifiedModelCard?: (modelId: string) => void;
}> = ({ refreshTick = 0, onOpenUnifiedModelCard }) => {
  const { factories, addFlashMessage, globalSettings } = useApp();
  const { isDark } = useTheme();

  const activeBrands = useMemo(
    () => (factories || []).filter((f) => f.is_active !== false),
    [factories]
  );

  // Pinned monitors state (hydrated synchronously from SWR cache for 0ms tab switching)
  const initialPinnedCache = getCached<PinnedVelocityMonitor[]>(VELOCITY_PINNED_CACHE_KEY)?.data;
  const [monitors, setMonitors] = useState<PinnedVelocityMonitor[]>(() => initialPinnedCache ?? []);
  const [monitorsLoading, setMonitorsLoading] = useState<boolean>(() => !initialPinnedCache);
  const [monitorsError, setMonitorsError] = useState('');

  // Live Explorer state
  const [explorerOpen, setExplorerOpen] = useState(false);
  const [explorerForm, setExplorerForm] = useState<MonitorFormState>({ ...DEFAULT_FORM });
  const [explorerData, setExplorerData] = useState<VelocityMonitorAnalytics | null>(null);
  const [explorerLoading, setExplorerLoading] = useState(false);
  const [pinningExplorer, setPinningExplorer] = useState(false);

  // Add / Edit Modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editingMonitor, setEditingMonitor] = useState<PinnedVelocityMonitor | null>(null);
  const [modalForm, setModalForm] = useState<MonitorFormState>({ ...DEFAULT_FORM });
  const [modalSaving, setModalSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<number | null>(null);

  const loadPinnedMonitors = useCallback(async (force = false) => {
    const cached = getCached<PinnedVelocityMonitor[]>(VELOCITY_PINNED_CACHE_KEY);
    if (cached) {
      setMonitors(cached.data);
      setMonitorsLoading(false);
      if (!force && !isCacheStale(VELOCITY_PINNED_CACHE_KEY, VELOCITY_SWR_TTL_MS)) {
        return;
      }
    } else {
      setMonitorsLoading(true);
    }
    setMonitorsError('');
    try {
      const list = await fetchWithCache(
        VELOCITY_PINNED_CACHE_KEY,
        async () => (await api.getVelocityMonitors(true)).monitors || [],
        { force }
      );
      setMonitors(list);
    } catch (error) {
      if (!cached) {
        setMonitorsError(
          error instanceof Error ? error.message : 'تعذّر تحميل المراقبات المثبّتة.'
        );
      }
    } finally {
      setMonitorsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadPinnedMonitors(refreshTick > 0);
  }, [loadPinnedMonitors, refreshTick]);

  // Show live explorer automatically when user has 0 pinned monitors
  const showExplorer = explorerOpen || (!monitorsLoading && monitors.length === 0);

  const loadExplorer = useCallback(async (force = false) => {
    const params = {
      department: explorerForm.department,
      unit: explorerForm.unit,
      period: explorerForm.period,
      granularity: explorerForm.granularity,
      date_from: explorerForm.period === 'custom' ? explorerForm.custom_date_from || undefined : undefined,
      date_to: explorerForm.period === 'custom' ? explorerForm.custom_date_to || undefined : undefined,
      brand_id: explorerForm.brand_id || undefined
    };
    const cacheKey = `reports:velocity:explorer:${JSON.stringify(params)}`;
    const cached = getCached<VelocityMonitorAnalytics>(cacheKey);
    if (cached) {
      setExplorerData(cached.data);
      setExplorerLoading(false);
      if (!force && !isCacheStale(cacheKey, VELOCITY_SWR_TTL_MS)) {
        return;
      }
    } else {
      setExplorerLoading(true);
    }
    try {
      const data = await fetchWithCache(cacheKey, () => api.getVelocityMonitor(params), {
        force
      });
      setExplorerData(data);
    } catch (error) {
      if (!cached) {
        addFlashMessage(
          error instanceof Error ? error.message : 'تعذّر تحميل بيانات الاستكشاف الفوري.',
          'danger'
        );
      }
    } finally {
      setExplorerLoading(false);
    }
  }, [explorerForm, addFlashMessage]);

  useEffect(() => {
    if (!showExplorer) return;
    void loadExplorer(refreshTick > 0);
  }, [showExplorer, loadExplorer, refreshTick]);

  const handleExplorerChange = <K extends keyof MonitorFormState>(
    field: K,
    value: MonitorFormState[K]
  ) => {
    setExplorerForm((prev) => {
      const next = { ...prev, [field]: value };
      if (field === 'department' && value !== 'dozens' && next.unit === 'dozens') {
        next.unit = 'pieces';
      }
      if (field === 'period' && value === 'custom' && (!next.custom_date_from || !next.custom_date_to)) {
        const d = defaultDates();
        next.custom_date_from = next.custom_date_from || d.from;
        next.custom_date_to = next.custom_date_to || d.to;
      }
      return next;
    });
  };

  const pinCurrentExplorer = async () => {
    setPinningExplorer(true);
    try {
      const created = await api.createVelocityMonitor({
        title: explorerForm.title.trim() || undefined,
        department: explorerForm.department,
        unit: explorerForm.unit,
        period: explorerForm.period,
        granularity: explorerForm.granularity,
        brand_id: explorerForm.brand_id || undefined,
        custom_date_from:
          explorerForm.period === 'custom' ? explorerForm.custom_date_from || undefined : undefined,
        custom_date_to:
          explorerForm.period === 'custom' ? explorerForm.custom_date_to || undefined : undefined
      });
      setMonitors((prev) => {
        const next = [...prev, created];
        setCached(VELOCITY_PINNED_CACHE_KEY, next);
        return next;
      });
      setExplorerOpen(false);
      addFlashMessage('تم تثبيت المراقبة ومزامنتها مع حسابك بنجاح.', 'success');
    } catch (error) {
      addFlashMessage(
        error instanceof Error ? error.message : 'تعذّر تثبيت المراقبة.',
        'danger'
      );
    } finally {
      setPinningExplorer(false);
    }
  };

  const openAddModal = () => {
    setEditingMonitor(null);
    setModalForm({ ...DEFAULT_FORM });
    setModalOpen(true);
  };

  const openEditModal = (mon: PinnedVelocityMonitor) => {
    setEditingMonitor(mon);
    setModalForm({
      title: mon.raw_title || '',
      department: mon.department,
      unit: mon.unit,
      period: mon.period,
      granularity: mon.granularity,
      brand_id: mon.brand_id || '',
      custom_date_from: mon.custom_date_from || '',
      custom_date_to: mon.custom_date_to || ''
    });
    setModalOpen(true);
  };

  const handleModalChange = <K extends keyof MonitorFormState>(
    field: K,
    value: MonitorFormState[K]
  ) => {
    setModalForm((prev) => {
      const next = { ...prev, [field]: value };
      if (field === 'department' && value !== 'dozens' && next.unit === 'dozens') {
        next.unit = 'pieces';
      }
      if (field === 'period' && value === 'custom' && (!next.custom_date_from || !next.custom_date_to)) {
        const d = defaultDates();
        next.custom_date_from = next.custom_date_from || d.from;
        next.custom_date_to = next.custom_date_to || d.to;
      }
      return next;
    });
  };

  const saveModal = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalSaving(true);
    try {
      const payload = {
        title: modalForm.title.trim(),
        department: modalForm.department,
        unit: modalForm.unit,
        period: modalForm.period,
        granularity: modalForm.granularity,
        brand_id: modalForm.brand_id || '',
        custom_date_from:
          modalForm.period === 'custom' ? modalForm.custom_date_from || '' : '',
        custom_date_to:
          modalForm.period === 'custom' ? modalForm.custom_date_to || '' : ''
      };
      if (editingMonitor) {
        const updated = await api.updateVelocityMonitor(editingMonitor.id, payload);
        setMonitors((prev) => {
          const next = prev.map((m) => (m.id === updated.id ? updated : m));
          setCached(VELOCITY_PINNED_CACHE_KEY, next);
          return next;
        });
        invalidateCache('reports:velocity:explorer:');
        addFlashMessage('تم تحديث المراقبة المثبّتة.', 'success');
      } else {
        const created = await api.createVelocityMonitor(payload);
        setMonitors((prev) => {
          const next = [...prev, created];
          setCached(VELOCITY_PINNED_CACHE_KEY, next);
          return next;
        });
        addFlashMessage('تمت إضافة وتثبيت المراقبة الجديدة بنجاح.', 'success');
      }
      setModalOpen(false);
    } catch (error) {
      addFlashMessage(
        error instanceof Error ? error.message : 'تعذّر حفظ المراقبة.',
        'danger'
      );
    } finally {
      setModalSaving(false);
    }
  };

  const handleDeleteMonitor = async (mon: PinnedVelocityMonitor) => {
    setDeletingId(mon.id);
    try {
      await api.deleteVelocityMonitor(mon.id);
      setMonitors((prev) => {
        const next = prev.filter((m) => m.id !== mon.id);
        setCached(VELOCITY_PINNED_CACHE_KEY, next);
        return next;
      });
      addFlashMessage('تم حذف المراقبة.', 'success');
    } catch (error) {
      addFlashMessage(
        error instanceof Error ? error.message : 'تعذّر حذف المراقبة.',
        'danger'
      );
    } finally {
      setDeletingId(null);
    }
  };

  // Print support from top ReportsView "طباعة" button
  const printRef = useRef<() => void>(() => {});
  printRef.current = () => {
    const blocks: Array<{ title: string; analytics: VelocityMonitorAnalytics }> = [];
    monitors.forEach((m) => {
      if (m.analytics) blocks.push({ title: m.title, analytics: m.analytics });
    });
    if (blocks.length === 0 && explorerData) {
      blocks.push({
        title: `${explorerData.department_label} • ${explorerData.unit_phrase} • ${explorerData.period_label}`,
        analytics: explorerData
      });
    }
    if (blocks.length === 0) {
      addFlashMessage('لا توجد بيانات إنتاج لطباعتها حالياً.', 'warning');
      return;
    }

    const html = blocks
      .map(({ title, analytics }) => {
        const rows = analytics.series
          .filter((s) => s.value > 0)
          .map(
            (s) => `<tr>
              <td>${escapeHtml(s.full_label)}</td>
              <td class="num">${fmt(s.value)}</td>
              <td class="num">${fmt(s.models_count)}</td>
            </tr>`
          )
          .join('');
        return `<h3 style="margin:14px 0 6px;">${escapeHtml(title)} (${escapeHtml(analytics.date_from)} — ${escapeHtml(analytics.date_to)})</h3>
        <p style="margin:0 0 8px;font-size:11px;">
          الإجمالي: <strong>${fmt(analytics.summary.total)} ${escapeHtml(analytics.unit_label)}</strong> •
          المتوسط اليومي: <strong>${fmt(analytics.summary.daily_average)}</strong> •
          السابق: <strong>${fmt(analytics.summary.previous_period_total)}</strong>
          ${analytics.summary.delta_percent != null ? ` (${analytics.summary.delta_percent > 0 ? '+' : ''}${analytics.summary.delta_percent}%)` : ''}
        </p>
        <table>
          <thead><tr><th>الفترة</th><th>الإنتاج (${escapeHtml(analytics.unit_label)})</th><th>عدد الموديلات</th></tr></thead>
          <tbody>${rows || '<tr><td colspan="3">لا يوجد إنتاج مسجّل في هذه الفترة</td></tr>'}</tbody>
        </table>`;
      })
      .join('');

    const opened = openUnifiedPrintWindow({
      documentTitle: 'تقرير الإنتاج والسرعة',
      mode: 'multi-page-table',
      orientation: 'landscape',
      header: {
        siteName: globalSettings?.site_name || 'نظام إدارة المصنع',
        logo: globalSettings?.logo,
        title: 'تقرير الإنتاج والسرعة',
        subtitle: 'مراقبة الأقسام والأداء التنفيذي'
      },
      bodyHtml: `${html}${renderSignatureBar(['إعداد التقارير', 'مدير الإنتاج', 'اعتماد الإدارة'], true)}`,
      onPopupBlocked: () => addFlashMessage('يرجى السماح بالنوافذ المنبثقة لإتمام الطباعة.', 'warning')
    });
    if (opened) {
      logClientPrintAction('التقارير', 'طباعة تقرير الإنتاج والسرعة', 'الإنتاج والسرعة');
    }
  };

  useEffect(() => {
    const handler = () => printRef.current();
    window.addEventListener('erp:print-velocity-monitors', handler);
    return () => window.removeEventListener('erp:print-velocity-monitors', handler);
  }, []);

  return (
    <div className="space-y-5">
      {/* Top Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] p-4 shadow-sm">
        <div className="min-w-0">
          <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-[#e3e3e3]">
            مراقبة الإنتاج والسرعة
          </h2>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-[#9aa0a6]">
            ثبّت مراقبات مخصصة لكل قسم (بالقطعة / بالطقم / بالموديل / بالدستة) وتُحفظ تلقائياً على موبايلك والكمبيوتر.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {monitors.length > 0 && (
            <button
              type="button"
              onClick={() => setExplorerOpen((prev) => !prev)}
              className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold transition cursor-pointer ${
                explorerOpen
                  ? 'bg-slate-200 dark:bg-[#323438] text-slate-900 dark:text-[#e3e3e3]'
                  : 'bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3]'
              }`}
            >
              <Compass className="h-4 w-4" />
              <span>{explorerOpen ? 'إغلاق الاستكشاف الفوري' : 'استكشاف فوري'}</span>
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

      {monitorsError && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-rose-200 dark:border-rose-800/60 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-sm text-rose-700 dark:text-rose-300">
          <span>{monitorsError}</span>
          <button
            type="button"
            onClick={() => void loadPinnedMonitors()}
            className="rounded-lg border border-rose-300 dark:border-rose-800 bg-white dark:bg-[#1e1f20] px-3 py-1 text-xs font-semibold cursor-pointer"
          >
            إعادة المحاولة
          </button>
        </div>
      )}

      {/* Live Explorer Panel */}
      {showExplorer && (
        <div className="space-y-4">
          <div className="rounded-2xl border border-indigo-200 dark:border-indigo-800/60 bg-white dark:bg-[#1e1f20] p-4 shadow-sm space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600 dark:text-[#8ab4f8]">
                  <Compass className="h-4 w-4" />
                </span>
                <div>
                  <p className="text-sm font-bold text-slate-900 dark:text-[#e3e3e3]">
                    استكشاف فوري
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-[#9aa0a6]">
                    جرّب أي قسم أو وحدة قياس أو فترة، ثم اضغط «تثبيت هذه المراقبة» لحفظها في لوحتك.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => void pinCurrentExplorer()}
                disabled={pinningExplorer}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 px-3.5 py-2 text-xs font-bold text-white shadow-sm transition cursor-pointer"
              >
                {pinningExplorer ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Pin className="h-3.5 w-3.5" />
                )}
                <span>تثبيت هذه المراقبة</span>
              </button>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5 items-end">
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-slate-500 dark:text-[#9aa0a6]">
                  القسم
                </span>
                <select
                  value={explorerForm.department}
                  onChange={(e) =>
                    handleExplorerChange('department', e.target.value as VelocityDepartmentKey)
                  }
                  className={inputClass}
                >
                  {DEPARTMENT_OPTIONS.map((d) => (
                    <option key={d.key} value={d.key}>
                      {d.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block">
                <span className="mb-1 block text-xs font-medium text-slate-500 dark:text-[#9aa0a6]">
                  وحدة القياس
                </span>
                <select
                  value={explorerForm.unit}
                  onChange={(e) => handleExplorerChange('unit', e.target.value as VelocityUnitKey)}
                  className={inputClass}
                >
                  {UNIT_OPTIONS.filter(
                    (u) => !u.dozensOnly || explorerForm.department === 'dozens'
                  ).map((u) => (
                    <option key={u.key} value={u.key}>
                      {u.phrase} ({u.label})
                    </option>
                  ))}
                </select>
              </label>

              <label className="block">
                <span className="mb-1 block text-xs font-medium text-slate-500 dark:text-[#9aa0a6]">
                  الفترة الزمنية
                </span>
                <select
                  value={explorerForm.period}
                  onChange={(e) =>
                    handleExplorerChange('period', e.target.value as VelocityPeriodKey)
                  }
                  className={inputClass}
                >
                  {PERIOD_OPTIONS.map((p) => (
                    <option key={p.key} value={p.key}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block">
                <span className="mb-1 block text-xs font-medium text-slate-500 dark:text-[#9aa0a6]">
                  التجميع
                </span>
                <select
                  value={explorerForm.granularity}
                  onChange={(e) =>
                    handleExplorerChange('granularity', e.target.value as VelocityGranularityKey)
                  }
                  className={inputClass}
                >
                  {GRANULARITY_OPTIONS.map((g) => (
                    <option key={g.key} value={g.key}>
                      {g.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block">
                <span className="mb-1 block text-xs font-medium text-slate-500 dark:text-[#9aa0a6]">
                  البراند
                </span>
                <select
                  value={explorerForm.brand_id}
                  onChange={(e) => handleExplorerChange('brand_id', e.target.value)}
                  className={inputClass}
                >
                  <option value="">كل البراندات</option>
                  {activeBrands.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {explorerForm.period === 'custom' && (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 items-end pt-1">
                <label className="block">
                  <span className="mb-1 block text-xs font-medium text-slate-500 dark:text-[#9aa0a6]">
                    من تاريخ
                  </span>
                  <input
                    type="date"
                    value={explorerForm.custom_date_from}
                    onChange={(e) => handleExplorerChange('custom_date_from', e.target.value)}
                    className={inputClass}
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block text-xs font-medium text-slate-500 dark:text-[#9aa0a6]">
                    إلى تاريخ
                  </span>
                  <input
                    type="date"
                    value={explorerForm.custom_date_to}
                    onChange={(e) => handleExplorerChange('custom_date_to', e.target.value)}
                    className={inputClass}
                  />
                </label>
              </div>
            )}
          </div>

          <VelocityMonitorCard
            title={
              explorerData
                ? `${explorerData.department_label} • ${explorerData.unit_phrase} • ${explorerData.period_label}`
                : 'الاستكشاف الفوري'
            }
            analytics={explorerData}
            loading={explorerLoading}
            isDark={isDark}
            showDividerHeader={false}
            onOpenUnifiedModelCard={onOpenUnifiedModelCard}
          />
        </div>
      )}

      {/* Pinned Monitors Stack */}
      {monitorsLoading ? (
        <div className="flex items-center justify-center gap-2 py-12 text-sm text-slate-500 dark:text-[#9aa0a6]">
          <Loader2 className="h-4 w-4 animate-spin" />
          <span>جارٍ تحميل المراقبات المثبّتة...</span>
        </div>
      ) : (
        monitors.length > 0 && (
          <div className="space-y-6">
            {monitors.map((mon) => (
              <VelocityMonitorCard
                key={mon.id}
                title={mon.title}
                analytics={mon.analytics || null}
                isDark={isDark}
                showDividerHeader={true}
                onOpenUnifiedModelCard={onOpenUnifiedModelCard}
                headerActions={
                  <>
                    <button
                      type="button"
                      onClick={() => openEditModal(mon)}
                      className="inline-flex items-center gap-1 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] px-2.5 py-1.5 text-xs font-semibold text-slate-700 dark:text-[#e3e3e3] transition cursor-pointer"
                      title="تعديل المراقبة"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                      <span className="hidden sm:inline">تعديل</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteMonitor(mon)}
                      disabled={deletingId === mon.id}
                      className="inline-flex items-center gap-1 rounded-xl bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 dark:hover:bg-rose-950/70 px-2.5 py-1.5 text-xs font-semibold text-rose-600 dark:text-rose-400 transition cursor-pointer disabled:opacity-50"
                      title="حذف المراقبة"
                    >
                      {deletingId === mon.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Trash2 className="h-3.5 w-3.5" />
                      )}
                      <span className="hidden sm:inline">حذف</span>
                    </button>
                  </>
                }
              />
            ))}
          </div>
        )
      )}

      {/* Add / Edit Monitor Modal */}
      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 dark:bg-black/75 backdrop-blur-xs p-3 sm:p-4"
          dir="rtl"
          onClick={() => setModalOpen(false)}
        >
          <div
            className="w-full max-w-lg rounded-2xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-[#3c4043] px-5 py-4">
              <div className="flex items-center gap-2.5">
                <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600 dark:text-[#8ab4f8]">
                  <Pin className="h-4 w-4" />
                </span>
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-[#e3e3e3]">
                    {editingMonitor ? 'تعديل المراقبة المثبّتة' : 'إضافة مراقبة جديدة'}
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-[#9aa0a6]">
                    تُحفظ تلقائياً وتظهر في حسابك على الموبايل والكمبيوتر.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-[#28292c] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={saveModal} className="p-5 space-y-4">
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-slate-500 dark:text-[#9aa0a6]">
                  عنوان مخصص (اختياري — يُولَّد تلقائياً إذا تُرك فارغاً)
                </span>
                <input
                  type="text"
                  value={modalForm.title}
                  onChange={(e) => handleModalChange('title', e.target.value)}
                  placeholder="مثال: سرعة القص اليومية"
                  className={inputClass}
                  maxLength={120}
                />
              </label>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block">
                  <span className="mb-1 block text-xs font-medium text-slate-500 dark:text-[#9aa0a6]">
                    القسم
                  </span>
                  <select
                    value={modalForm.department}
                    onChange={(e) =>
                      handleModalChange('department', e.target.value as VelocityDepartmentKey)
                    }
                    className={inputClass}
                  >
                    {DEPARTMENT_OPTIONS.map((d) => (
                      <option key={d.key} value={d.key}>
                        {d.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block">
                  <span className="mb-1 block text-xs font-medium text-slate-500 dark:text-[#9aa0a6]">
                    وحدة القياس
                  </span>
                  <select
                    value={modalForm.unit}
                    onChange={(e) => handleModalChange('unit', e.target.value as VelocityUnitKey)}
                    className={inputClass}
                  >
                    {UNIT_OPTIONS.filter(
                      (u) => !u.dozensOnly || modalForm.department === 'dozens'
                    ).map((u) => (
                      <option key={u.key} value={u.key}>
                        {u.phrase} ({u.label})
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block">
                  <span className="mb-1 block text-xs font-medium text-slate-500 dark:text-[#9aa0a6]">
                    الفترة الزمنية
                  </span>
                  <select
                    value={modalForm.period}
                    onChange={(e) =>
                      handleModalChange('period', e.target.value as VelocityPeriodKey)
                    }
                    className={inputClass}
                  >
                    {PERIOD_OPTIONS.map((p) => (
                      <option key={p.key} value={p.key}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block">
                  <span className="mb-1 block text-xs font-medium text-slate-500 dark:text-[#9aa0a6]">
                    التجميع الزمني
                  </span>
                  <select
                    value={modalForm.granularity}
                    onChange={(e) =>
                      handleModalChange('granularity', e.target.value as VelocityGranularityKey)
                    }
                    className={inputClass}
                  >
                    {GRANULARITY_OPTIONS.map((g) => (
                      <option key={g.key} value={g.key}>
                        {g.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <label className="block">
                <span className="mb-1 flex items-center gap-1 text-xs font-medium text-slate-500 dark:text-[#9aa0a6]">
                  <Building2 className="h-3.5 w-3.5" />
                  البراند / المصنع (اختياري)
                </span>
                <select
                  value={modalForm.brand_id}
                  onChange={(e) => handleModalChange('brand_id', e.target.value)}
                  className={inputClass}
                >
                  <option value="">كل البراندات</option>
                  {activeBrands.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </label>

              {modalForm.period === 'custom' && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className="block">
                    <span className="mb-1 block text-xs font-medium text-slate-500 dark:text-[#9aa0a6]">
                      من تاريخ
                    </span>
                    <input
                      type="date"
                      value={modalForm.custom_date_from}
                      onChange={(e) => handleModalChange('custom_date_from', e.target.value)}
                      className={inputClass}
                      required
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-xs font-medium text-slate-500 dark:text-[#9aa0a6]">
                      إلى تاريخ
                    </span>
                    <input
                      type="date"
                      value={modalForm.custom_date_to}
                      onChange={(e) => handleModalChange('custom_date_to', e.target.value)}
                      className={inputClass}
                      required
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
                  <span>{editingMonitor ? 'حفظ التعديلات' : 'تثبيت المراقبة'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
