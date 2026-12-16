import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Award,
  Coins,
  Factory,
  Filter,
  Lock,
  Percent,
  RefreshCw,
  Search,
  ShieldAlert,
  TrendingDown,
  TrendingUp,
  X
} from 'lucide-react';
import { api } from '../api/client';
import { useApp } from '../context/AppContext';
import type { ModelCostingReportPayload, ModelCostingRow } from '../types';
import { formatLatinNumber, toLatinDigits } from '../utils/latinDigits';
import { ThumbImage } from './ZoomableImage';

const fmtMoney = (val: number | null | undefined): string => {
  if (val === null || val === undefined) return '—';
  return formatLatinNumber(val, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};

const fmtPct = (val: number | null | undefined): string => {
  if (val === null || val === undefined) return '—';
  return `${formatLatinNumber(val, { minimumFractionDigits: 1, maximumFractionDigits: 2 })}%`;
};

export const ModelCostingProfitabilityView: React.FC = () => {
  const { canViewModelCostingProfitability } = useApp();
  const allowed = canViewModelCostingProfitability();

  const [data, setData] = useState<ModelCostingReportPayload | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string>('');

  const [factoryId, setFactoryId] = useState<string>('all');
  const [search, setSearch] = useState<string>('');
  const [pricingStatus, setPricingStatus] = useState<string>('all');
  const [sort, setSort] = useState<string>('profit_desc');

  const [selectedModel, setSelectedModel] = useState<ModelCostingRow | null>(null);

  const loadReport = useCallback(
    async (silent = false) => {
      if (!allowed) {
        setLoading(false);
        return;
      }
      if (silent) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setError('');
      try {
        const res = await api.getModelCostingReport({
          factory_id: factoryId !== 'all' ? factoryId : undefined,
          search: search.trim() || undefined,
          pricing_status: pricingStatus,
          sort
        });
        setData(res);
      } catch (err: any) {
        setError(err?.message || 'تعذر تحميل تقرير التكلفة والربحية للموديلات.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [allowed, factoryId, search, pricingStatus, sort]
  );

  useEffect(() => {
    const timer = setTimeout(() => {
      loadReport(Boolean(data));
    }, 200);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [factoryId, search, pricingStatus, sort, allowed]);

  if (!allowed) {
    return (
      <div className="p-6 lg:p-10">
        <div className="max-w-xl mx-auto bg-white dark:bg-[#1e1f20] rounded-3xl border border-rose-200 dark:border-rose-800/60 shadow-xs p-8 text-center space-y-3">
          <div className="w-16 h-16 mx-auto rounded-full bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 flex items-center justify-center">
            <Lock className="w-7 h-7 text-rose-600 dark:text-rose-400" />
          </div>
          <h2 className="text-lg font-black text-slate-900 dark:text-[#e3e3e3]">
            تقرير سري — يتطلب صلاحية عليا
          </h2>
          <p className="text-xs text-slate-500 dark:text-[#9aa0a6] leading-relaxed">
            ليس لديك صلاحية <strong className="text-slate-800 dark:text-[#e3e3e3]">«تقرير التكلفة والربحية للموديلات»</strong>.
            هذه الصلاحية مفعّلة افتراضياً لحساب الإدارة العليا (Sudo) فقط.
          </p>
        </div>
      </div>
    );
  }

  const summary = data?.summary;
  const models = data?.models || [];
  const factories = data?.factories || [];

  return (
    <div className="p-4 lg:p-6 max-w-[1600px] mx-auto space-y-5">
      {/* Header */}
      <div className="bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] rounded-2xl p-5 lg:p-6 shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-start gap-3.5">
          <div className="w-12 h-12 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 flex items-center justify-center shrink-0">
            <TrendingUp className="w-6 h-6 text-emerald-600 dark:text-emerald-400" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl lg:text-2xl font-black tracking-tight text-slate-900 dark:text-[#e3e3e3]">
                تقرير التكلفة والربحية لكل موديل
              </h1>
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-amber-700 dark:text-amber-300 text-[10px] font-black">
                <Lock className="w-3 h-3" />
                صلاحية عليا
              </span>
            </div>
            <p className="text-xs text-slate-600 dark:text-[#c4c7c5] mt-1">
              حساب دقيق لتكلفة القماش والإكسسوارات والطباعة والمكن والتغليف مقابل سعر البيع وصافي ربح القطعة
            </p>
            {data?.generated_at && (
              <p className="text-[11px] text-emerald-700 dark:text-emerald-400 mt-1 font-mono font-bold">
                آخر احتساب: {toLatinDigits(data.generated_at)}
              </p>
            )}
          </div>
        </div>

        <button
          type="button"
          onClick={() => loadReport(true)}
          disabled={refreshing}
          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black shadow-xs transition cursor-pointer self-start md:self-auto disabled:opacity-60"
        >
          <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
          <span>تحديث الحسابات</span>
        </button>
      </div>

      {error && (
        <div className="p-4 rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-rose-800 dark:text-rose-300 text-xs font-bold flex items-center justify-between">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => loadReport(false)}
            className="px-3 py-1 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-black transition cursor-pointer"
          >
            إعادة المحاولة
          </button>
        </div>
      )}

      {/* 4 Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
        <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] p-4 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-black text-slate-500 dark:text-[#9aa0a6]">متوسط تكلفة القطعة</span>
            <div className="w-9 h-9 rounded-xl bg-blue-50 dark:bg-blue-950/40 text-blue-600 dark:text-blue-400 flex items-center justify-center">
              <Coins className="w-4 h-4" />
            </div>
          </div>
          <div className="text-2xl font-black text-slate-900 dark:text-[#e3e3e3] font-mono mt-2">
            {fmtMoney(summary?.avg_cost_per_piece || 0)}{' '}
            <span className="text-xs font-bold text-slate-500 dark:text-[#9aa0a6]">ج.م</span>
          </div>
          <div className="text-[11px] text-slate-500 dark:text-[#9aa0a6] mt-1 font-mono">
            إجمالي {formatLatinNumber(summary?.models_count || 0)} موديل (تكلفة كلية:{' '}
            {fmtMoney(summary?.total_cost_all_models || 0)})
          </div>
        </div>

        <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] p-4 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-black text-slate-500 dark:text-[#9aa0a6]">متوسط هامش الربح %</span>
            <div className="w-9 h-9 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
              <Percent className="w-4 h-4" />
            </div>
          </div>
          <div
            className={`text-2xl font-black font-mono mt-2 ${
              (summary?.avg_profit_margin_percent || 0) < 0
                ? 'text-rose-600 dark:text-rose-400'
                : 'text-emerald-700 dark:text-emerald-300'
            }`}
          >
            {fmtPct(summary?.avg_profit_margin_percent || 0)}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-[#9aa0a6] mt-1 font-mono">
            مسعّر: {formatLatinNumber(summary?.priced_models_count || 0)} | غير مسعّر:{' '}
            {formatLatinNumber(summary?.unpriced_models_count || 0)}
          </div>
        </div>

        <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-emerald-200 dark:border-emerald-800/60 p-4 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-black text-emerald-700 dark:text-emerald-300">أعلى موديل ربحاً</span>
            <div className="w-9 h-9 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
              <Award className="w-4 h-4" />
            </div>
          </div>
          {summary?.top_profit_model ? (
            <>
              <div className="text-lg font-black text-slate-900 dark:text-[#e3e3e3] font-mono mt-1.5 truncate">
                موديل {toLatinDigits(summary.top_profit_model.model_code)}
              </div>
              <div className="text-[11px] text-emerald-700 dark:text-emerald-300 font-bold font-mono mt-1">
                إجمالي الربح: {fmtMoney(summary.top_profit_model.total_expected_profit)} ج.م (
                {fmtPct(summary.top_profit_model.profit_margin_percent)})
              </div>
            </>
          ) : (
            <div className="text-sm font-bold text-slate-400 mt-2">
              لا توجد موديلات مسعّرة بعد
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={() =>
            setPricingStatus((prev) => (prev === 'loss_or_low' ? 'all' : 'loss_or_low'))
          }
          className={`text-start rounded-2xl border p-4 shadow-2xs transition cursor-pointer ${
            (summary?.loss_or_low_margin_count || 0) > 0
              ? 'bg-rose-50 dark:bg-rose-950/40 border-rose-300 dark:border-rose-800/60 hover:border-rose-500'
              : 'bg-white dark:bg-[#1e1f20] border-slate-200 dark:border-[#3c4043] hover:border-slate-400 dark:hover:border-[#5f6368]'
          }`}
        >
          <div className="flex items-center justify-between">
            <span
              className={`text-xs font-black ${
                (summary?.loss_or_low_margin_count || 0) > 0
                  ? 'text-rose-700 dark:text-rose-300'
                  : 'text-slate-500 dark:text-[#9aa0a6]'
              }`}
            >
              خسارة أو هامش ضعيف (&lt;
              {formatLatinNumber(summary?.low_margin_threshold_percent || 15)}%)
            </span>
            <div className="w-9 h-9 rounded-xl bg-rose-100 dark:bg-rose-950/50 text-rose-600 dark:text-rose-400 flex items-center justify-center">
              <TrendingDown className="w-4 h-4" />
            </div>
          </div>
          <div
            className={`text-2xl font-black font-mono mt-2 ${
              (summary?.loss_or_low_margin_count || 0) > 0
                ? 'text-rose-700 dark:text-rose-300'
                : 'text-slate-900 dark:text-[#e3e3e3]'
            }`}
          >
            {formatLatinNumber(summary?.loss_or_low_margin_count || 0)}
          </div>
          <div className="text-[11px] text-rose-700/90 dark:text-rose-300 font-bold mt-1 font-mono">
            منها بخسارة فعلية: {formatLatinNumber(summary?.loss_models_count || 0)} موديل
          </div>
        </button>
      </div>

      {/* Filters & Sort Bar */}
      <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] p-3.5 flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(toLatinDigits(e.target.value))}
            placeholder="بحث بكود الموديل أو النوع أو المصنع..."
            className="w-full pr-9 pl-3 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] text-xs font-bold focus:outline-none focus:ring-2 focus:ring-indigo-400 text-slate-900 dark:text-[#e3e3e3] dark:placeholder-[#8e918f] bg-white dark:bg-[#28292c]"
          />
        </div>

        <div className="flex items-center gap-1.5">
          <Factory className="w-4 h-4 text-slate-400" />
          <select
            value={factoryId}
            onChange={(e) => setFactoryId(e.target.value)}
            className="px-3 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] text-xs font-bold bg-white dark:bg-[#28292c] focus:outline-none focus:ring-2 focus:ring-indigo-400 text-slate-900 dark:text-[#e3e3e3]"
          >
            <option value="all">كل المصانع</option>
            {factories.map((fb) => (
              <option key={fb.id} value={fb.id}>
                {fb.name}
              </option>
            ))}
            <option value="none">بدون مصنع</option>
          </select>
        </div>

        <div className="flex items-center gap-1.5">
          <Filter className="w-4 h-4 text-slate-400" />
          <select
            value={pricingStatus}
            onChange={(e) => setPricingStatus(e.target.value)}
            className="px-3 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] text-xs font-bold bg-white dark:bg-[#28292c] focus:outline-none focus:ring-2 focus:ring-indigo-400 text-slate-900 dark:text-[#e3e3e3]"
          >
            <option value="all">كل حالات التسعير</option>
            <option value="priced">مسعّرة فقط</option>
            <option value="unpriced">لم يُحدد سعر بيعها</option>
            <option value="loss_or_low">خسارة أو هامش ضعيف</option>
            <option value="loss">خسارة فعلية فقط</option>
          </select>
        </div>

        <select
          value={sort}
          onChange={(e) => setSort(e.target.value)}
          className="px-3 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] text-xs font-bold bg-white dark:bg-[#28292c] focus:outline-none focus:ring-2 focus:ring-indigo-400 text-slate-900 dark:text-[#e3e3e3]"
        >
          <option value="profit_desc">الترتيب: أعلى ربحاً</option>
          <option value="profit_asc">الترتيب: أقل ربحاً</option>
          <option value="cost_desc">الترتيب: أعلى تكلفة للقطعة</option>
          <option value="margin_desc">الترتيب: أعلى هامش ربح %</option>
          <option value="margin_asc">الترتيب: أقل هامش ربح %</option>
        </select>
      </div>

      {/* Detailed Costing Table */}
      <div className="bg-white dark:bg-[#1e1f20] rounded-3xl border border-slate-200 dark:border-[#3c4043] shadow-2xs overflow-hidden">
        {loading && !data ? (
          <div className="p-12 text-center space-y-2">
            <RefreshCw className="w-7 h-7 text-emerald-600 dark:text-emerald-400 animate-spin mx-auto" />
            <p className="text-xs font-black text-slate-600 dark:text-[#c4c7c5]">
              جارٍ احتساب تكلفة وربحية الموديلات...
            </p>
          </div>
        ) : models.length === 0 ? (
          <div className="p-12 text-center space-y-2">
            <Coins className="w-9 h-9 text-slate-300 dark:text-[#8e918f] mx-auto" />
            <p className="text-sm font-black text-slate-700 dark:text-[#e3e3e3]">
              لا توجد موديلات مطابقة للفلاتر الحالية
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs border-collapse">
              <thead>
                <tr className="bg-slate-50 dark:bg-[#28292c]/80 border-b border-slate-200 dark:border-[#3c4043] text-[11px] font-black text-slate-600 dark:text-[#c4c7c5]">
                  <th className="py-3 px-3 whitespace-nowrap">الموديل</th>
                  <th className="py-3 px-2 whitespace-nowrap">المصنع</th>
                  <th className="py-3 px-2 whitespace-nowrap text-center">العدد</th>
                  <th className="py-3 px-2 whitespace-nowrap">القماش</th>
                  <th className="py-3 px-2 whitespace-nowrap">الإكسسوارات</th>
                  <th className="py-3 px-2 whitespace-nowrap">الطباعة</th>
                  <th className="py-3 px-2 whitespace-nowrap">المكن</th>
                  <th className="py-3 px-2 whitespace-nowrap bg-blue-50/70 dark:bg-blue-950/40 text-blue-900 dark:text-blue-200">
                    تكلفة القطعة
                  </th>
                  <th className="py-3 px-2 whitespace-nowrap bg-slate-100/80 dark:bg-[#28292c]/80 text-slate-900 dark:text-[#e3e3e3]">
                    سعر البيع
                  </th>
                  <th className="py-3 px-2 whitespace-nowrap">ربح القطعة</th>
                  <th className="py-3 px-2 whitespace-nowrap text-center">هامش الربح %</th>
                  <th className="py-3 px-3 whitespace-nowrap">إجمالي الربح</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-[#3c4043]/70">
                {models.map((row) => {
                  const isLoss = row.profit_status === 'loss';
                  const isLow = row.profit_status === 'low_margin';
                  const isUnpriced = row.profit_status === 'unpriced';
                  return (
                    <tr
                      key={row.model_id}
                      onClick={() => setSelectedModel(row)}
                      className={`transition cursor-pointer ${
                        isLoss
                          ? 'bg-rose-50/60 dark:bg-rose-950/40 hover:bg-rose-100/60 dark:hover:bg-rose-950/70'
                          : isLow
                          ? 'bg-amber-50/40 dark:bg-amber-950/40 hover:bg-amber-100/40 dark:hover:bg-amber-950/70'
                          : 'hover:bg-slate-50 dark:hover:bg-[#28292c]/80'
                      }`}
                    >
                      <td className="py-2.5 px-3">
                        <div className="flex items-center gap-2.5">
                          {row.model_image ? (
                            <ThumbImage
                              src={row.model_image}
                              alt={row.model_code}
                              placeholderVariant="model"
                              compactPlaceholder
                              className="w-10 h-10 rounded-xl object-cover border border-slate-200 dark:border-[#3c4043] shrink-0"
                            />
                          ) : (
                            <div className="w-10 h-10 rounded-xl bg-slate-100 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] flex items-center justify-center text-[10px] font-black text-slate-600 dark:text-[#c4c7c5] shrink-0 font-mono">
                              {toLatinDigits(row.model_code)}
                            </div>
                          )}
                          <div className="min-w-0">
                            <div className="font-black text-slate-900 dark:text-[#e3e3e3] font-mono flex items-center gap-1">
                              <span>{toLatinDigits(row.model_code)}</span>
                              {row.missing_cost_warnings.length > 0 && (
                                <span
                                  title={`${row.missing_cost_warnings.length} تنبيه بنود غير مسعّرة`}
                                  className="inline-flex items-center text-amber-600 dark:text-amber-400"
                                >
                                  <AlertTriangle className="w-3.5 h-3.5" />
                                </span>
                              )}
                            </div>
                            <div className="text-[10px] text-slate-500 dark:text-[#9aa0a6] truncate max-w-[140px]">
                              {row.model_type || row.status}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="py-2.5 px-2 text-slate-700 dark:text-[#e3e3e3] font-bold whitespace-nowrap">
                        {row.factory_name || '—'}
                      </td>
                      <td className="py-2.5 px-2 text-center whitespace-nowrap">
                        <div className="font-black font-mono text-slate-900 dark:text-[#e3e3e3]">
                          {formatLatinNumber(row.actual_pieces)}
                        </div>
                        <div className="text-[9px] text-slate-400">{row.pieces_source}</div>
                      </td>
                      <td className="py-2.5 px-2 font-mono font-bold text-slate-700 dark:text-[#e3e3e3] whitespace-nowrap">
                        {fmtMoney(row.fabric_cost)}
                      </td>
                      <td className="py-2.5 px-2 font-mono font-bold text-slate-700 dark:text-[#e3e3e3] whitespace-nowrap">
                        {fmtMoney(row.accessories_cost)}
                      </td>
                      <td className="py-2.5 px-2 font-mono font-bold text-slate-700 dark:text-[#e3e3e3] whitespace-nowrap">
                        {fmtMoney(row.printing_cost)}
                      </td>
                      <td className="py-2.5 px-2 font-mono font-bold text-slate-700 dark:text-[#e3e3e3] whitespace-nowrap">
                        {fmtMoney(row.sewing_cost)}
                      </td>
                      <td className="py-2.5 px-2 font-mono font-black text-blue-800 dark:text-blue-300 bg-blue-50/40 dark:bg-blue-950/40 whitespace-nowrap">
                        {fmtMoney(row.cost_per_piece)}
                      </td>
                      <td className="py-2.5 px-2 font-mono font-black text-slate-900 dark:text-[#e3e3e3] bg-slate-50/60 dark:bg-[#28292c] whitespace-nowrap">
                        {isUnpriced ? (
                          <span className="text-[10px] px-2 py-0.5 rounded-full bg-slate-200 dark:bg-[#323438] text-slate-600 dark:text-[#c4c7c5] font-sans">
                            غير مسعّر
                          </span>
                        ) : (
                          fmtMoney(row.selling_price)
                        )}
                      </td>
                      <td
                        className={`py-2.5 px-2 font-mono font-black whitespace-nowrap ${
                          isUnpriced
                            ? 'text-slate-400'
                            : isLoss
                            ? 'text-rose-700 dark:text-rose-300'
                            : isLow
                            ? 'text-amber-700 dark:text-amber-300'
                            : 'text-emerald-700 dark:text-emerald-300'
                        }`}
                      >
                        {fmtMoney(row.profit_per_piece)}
                      </td>
                      <td className="py-2.5 px-2 text-center whitespace-nowrap">
                        {isUnpriced ? (
                          <span className="text-slate-400 font-mono">—</span>
                        ) : (
                          <span
                            className={`inline-block px-2 py-0.5 rounded-full text-[11px] font-black font-mono ${
                              isLoss
                                ? 'bg-rose-600 text-white'
                                : isLow
                                ? 'bg-amber-100 dark:bg-amber-950/50 text-amber-900 dark:text-amber-200 border border-amber-300 dark:border-amber-800/60'
                                : 'bg-emerald-100 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60'
                            }`}
                          >
                            {fmtPct(row.profit_margin_percent)}
                          </span>
                        )}
                      </td>
                      <td
                        className={`py-2.5 px-3 font-mono font-black whitespace-nowrap ${
                          isUnpriced
                            ? 'text-slate-400'
                            : isLoss
                            ? 'text-rose-700 dark:text-rose-300'
                            : 'text-emerald-800 dark:text-emerald-300'
                        }`}
                      >
                        {fmtMoney(row.total_expected_profit)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Quick Cost Breakdown Modal */}
      {selectedModel && (
        <div
          onClick={() => setSelectedModel(null)}
          className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white dark:bg-[#1e1f20] rounded-3xl border border-slate-200 dark:border-[#3c4043] shadow-2xl w-full max-w-2xl max-h-[88vh] flex flex-col overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-slate-100 dark:border-[#3c4043] flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                {selectedModel.model_image ? (
                  <ThumbImage
                    src={selectedModel.model_image}
                    alt={selectedModel.model_code}
                    placeholderVariant="model"
                    compactPlaceholder
                    className="w-12 h-12 rounded-2xl object-cover border border-slate-200 dark:border-[#3c4043] shrink-0"
                  />
                ) : (
                  <div className="w-12 h-12 rounded-2xl bg-slate-100 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] flex items-center justify-center font-black font-mono text-xs text-slate-700 dark:text-[#e3e3e3] shrink-0">
                    {toLatinDigits(selectedModel.model_code)}
                  </div>
                )}
                <div className="min-w-0">
                  <h3 className="text-base font-black text-slate-900 dark:text-[#e3e3e3] font-mono">
                    تحليل تكلفة موديل {toLatinDigits(selectedModel.model_code)}
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-[#9aa0a6]">
                    {selectedModel.factory_name || 'بدون مصنع'} • العدد الفعلي:{' '}
                    <strong className="font-mono text-slate-800 dark:text-[#e3e3e3]">
                      {formatLatinNumber(selectedModel.actual_pieces)}
                    </strong>{' '}
                    قطعة ({selectedModel.pieces_source})
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedModel(null)}
                className="p-2 rounded-xl text-slate-400 hover:bg-slate-100 dark:hover:bg-[#28292c] hover:text-slate-700 dark:hover:text-[#e3e3e3] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-5">
              {/* Warnings */}
              {selectedModel.missing_cost_warnings.length > 0 && (
                <div className="p-3.5 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800/60 space-y-1.5">
                  <div className="flex items-center gap-1.5 text-xs font-black text-amber-900 dark:text-amber-200">
                    <ShieldAlert className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                    <span>تنبيهات بنود غير مسعّرة أو تكلفتها 0 (للدقة المحاسبية):</span>
                  </div>
                  <ul className="list-disc pr-5 text-[11px] font-bold text-amber-900 dark:text-amber-200 space-y-0.5">
                    {selectedModel.missing_cost_warnings.map((w, idx) => (
                      <li key={idx}>{toLatinDigits(w)}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Financial KPI Strip */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-center">
                <div className="p-3 rounded-2xl bg-slate-50 dark:bg-[#28292c]/80 border border-slate-200 dark:border-[#3c4043]">
                  <div className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6]">إجمالي التكلفة</div>
                  <div className="text-sm font-black font-mono text-slate-900 dark:text-[#e3e3e3] mt-0.5">
                    {fmtMoney(selectedModel.total_cost)}
                  </div>
                </div>
                <div className="p-3 rounded-2xl bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800/60">
                  <div className="text-[10px] font-bold text-blue-700 dark:text-blue-300">تكلفة القطعة</div>
                  <div className="text-sm font-black font-mono text-blue-900 dark:text-blue-200 mt-0.5">
                    {fmtMoney(selectedModel.cost_per_piece)}
                  </div>
                </div>
                <div className="p-3 rounded-2xl bg-slate-50 dark:bg-[#28292c]/80 border border-slate-200 dark:border-[#3c4043]">
                  <div className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6]">سعر بيع القطعة</div>
                  <div className="text-sm font-black font-mono text-slate-900 dark:text-[#e3e3e3] mt-0.5">
                    {selectedModel.is_priced ? fmtMoney(selectedModel.selling_price) : 'غير محدد'}
                  </div>
                </div>
                <div
                  className={`p-3 rounded-2xl border ${
                    selectedModel.profit_status === 'loss'
                      ? 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800/60'
                      : 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800/60'
                  }`}
                >
                  <div className="text-[10px] font-bold text-slate-600 dark:text-[#c4c7c5]">صافي ربح القطعة</div>
                  <div
                    className={`text-sm font-black font-mono mt-0.5 ${
                      selectedModel.profit_status === 'loss'
                        ? 'text-rose-700 dark:text-rose-300'
                        : 'text-emerald-700 dark:text-emerald-300'
                    }`}
                  >
                    {fmtMoney(selectedModel.profit_per_piece)}{' '}
                    {selectedModel.is_priced && (
                      <span className="text-[10px]">
                        ({fmtPct(selectedModel.profit_margin_percent)})
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {/* Cost Component Percentages */}
              <div className="space-y-2.5">
                <h4 className="text-xs font-black text-slate-800 dark:text-[#e3e3e3]">
                  نسبة كل عنصر من إجمالي تكلفة الموديل
                </h4>
                {[
                  {
                    label: 'القماش',
                    amount: selectedModel.fabric_cost,
                    pct: selectedModel.cost_breakdown_pct.fabric,
                    barColor: 'bg-blue-500'
                  },
                  {
                    label: 'الإكسسوارات',
                    amount: selectedModel.accessories_cost,
                    pct: selectedModel.cost_breakdown_pct.accessories,
                    barColor: 'bg-pink-500'
                  },
                  {
                    label: 'الطباعة والتطريز',
                    amount: selectedModel.printing_cost,
                    pct: selectedModel.cost_breakdown_pct.printing,
                    barColor: 'bg-teal-500'
                  },
                  {
                    label: 'المكن والخياطة',
                    amount: selectedModel.sewing_cost,
                    pct: selectedModel.cost_breakdown_pct.sewing,
                    barColor: 'bg-emerald-500'
                  },
                  {
                    label: 'التغليف وخامات التشغيل',
                    amount: selectedModel.packaging_cost,
                    pct: selectedModel.cost_breakdown_pct.packaging,
                    barColor: 'bg-amber-500'
                  }
                ].map((c) => (
                  <div key={c.label} className="space-y-1">
                    <div className="flex items-center justify-between text-[11px] font-bold">
                      <span className="text-slate-700 dark:text-[#e3e3e3]">{c.label}</span>
                      <span className="font-mono text-slate-900 dark:text-[#e3e3e3]">
                        {fmtMoney(c.amount)} ج.م ({fmtPct(c.pct)})
                      </span>
                    </div>
                    <div className="w-full h-2.5 rounded-full bg-slate-100 dark:bg-[#28292c] overflow-hidden">
                      <div
                        className={`h-full rounded-full ${c.barColor}`}
                        style={{ width: `${Math.min(100, Math.max(0, c.pct))}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="px-5 py-3 bg-slate-50 dark:bg-[#28292c]/80 border-t border-slate-100 dark:border-[#3c4043] flex justify-end">
              <button
                type="button"
                onClick={() => setSelectedModel(null)}
                className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] text-xs font-black transition cursor-pointer"
              >
                إغلاق
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
