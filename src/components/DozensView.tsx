import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  PackageCheck,
  Search,
  Printer,
  Play,
  Plus,
  ArrowDownCircle,
  RotateCcw,
  RefreshCw,
  X,
  Building2,
  Clock,
  CheckCircle2,
  AlertTriangle,
  History
} from 'lucide-react';
import { api } from '../api/client';
import { useApp } from '../context/AppContext';
import { ThumbImage, ZoomableImage } from './ZoomableImage';
import { SortBySelect, compareNatural, toTimestamp } from './SortBySelect';
import { CompletedModelsToggle } from './CompletedModelsToggle';
import { toLatinDigits } from '../utils/latinDigits';
import { printDozenSheet, formatDozensLabel } from '../utils/printDozenSheet';
import { resolveSewingWorkshopsForPrint } from '../utils/printFacilityResolver';
import { useModalBackHandler } from '../utils/mobileBackNav';
import type {
  DozensDashboardResponse,
  DozenProductionRunItem,
  DozenReadyModel
} from '../types';

type DozensSortKey = 'newest' | 'oldest' | 'code_asc' | 'code_desc' | 'qty_desc' | 'qty_asc';

const DOZENS_SORT_OPTIONS: { value: DozensSortKey; label: string }[] = [
  { value: 'newest', label: 'الأحدث أولاً' },
  { value: 'oldest', label: 'الأقدم أولاً' },
  { value: 'code_asc', label: 'الكود (تصاعدي)' },
  { value: 'code_desc', label: 'الكود (تنازلي)' },
  { value: 'qty_desc', label: 'العدد الفعلي (الأكثر)' },
  { value: 'qty_asc', label: 'العدد الفعلي (الأقل)' }
];

const ARABIC_DAYS = ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

const formatFullArabicDateTime = (iso?: string | null, fallback?: string): string => {
  if (!iso) return toLatinDigits(fallback || '—');
  try {
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return toLatinDigits(fallback || iso);
    const dayName = ARABIC_DAYS[dt.getDay()];
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, '0');
    const d = String(dt.getDate()).padStart(2, '0');
    const hh = String(dt.getHours()).padStart(2, '0');
    const mm = String(dt.getMinutes()).padStart(2, '0');
    return `${dayName} ${toLatinDigits(`${y}-${m}-${d} • ${hh}:${mm}`)}`;
  } catch {
    return toLatinDigits(fallback || iso);
  }
};

interface DozensViewProps {
  initialModelId?: string;
  initialModelTrigger?: number;
  onClearInitialModel?: () => void;
}

export const DozensView: React.FC<DozensViewProps> = ({
  initialModelId,
  initialModelTrigger,
  onClearInitialModel
}) => {
  const {
    globalSettings,
    models,
    sewingDispatches,
    sizeDefs,
    getModelSizeList,
    canViewPreviousModels,
    addFlashMessage,
    refreshState
  } = useApp();

  const [dashboard, setDashboard] = useState<DozensDashboardResponse>({
    ready: [],
    in_progress: [],
    shelved: [],
    completed: [],
    summary: { ready_count: 0, in_progress_count: 0, shelved_count: 0, completed_count: 0 }
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [searchTerm, setSearchTerm] = useState('');
  const [sortBy, setSortBy] = useState<DozensSortKey>('newest');
  const [showCompleted, setShowCompleted] = useState(false);
  const [deepLinkCompletedOverride, setDeepLinkCompletedOverride] = useState(false);
  const effectiveShowCompleted =
    (showCompleted && canViewPreviousModels()) || deepLinkCompletedOverride;

  // Selected ready model card for preview/start
  const [selectedReadyModelId, setSelectedReadyModelId] = useState<string | null>(null);
  const [startingModelId, setStartingModelId] = useState<string | null>(null);

  // Batch recording modal
  const [batchModalRun, setBatchModalRun] = useState<DozenProductionRunItem | null>(null);
  const [batchDozens, setBatchDozens] = useState<string>('0');
  const [batchExtraPieces, setBatchExtraPieces] = useState<string>('0');
  const [batchNotes, setBatchNotes] = useState('');
  const [savingBatch, setSavingBatch] = useState(false);
  const [batchError, setBatchError] = useState('');

  // Temporary shelve modal
  const [shelveModalRun, setShelveModalRun] = useState<DozenProductionRunItem | null>(null);
  const [shelveNote, setShelveNote] = useState('');
  const [togglingShelveId, setTogglingShelveId] = useState<string | null>(null);

  useModalBackHandler(Boolean(batchModalRun), () => setBatchModalRun(null));
  useModalBackHandler(Boolean(shelveModalRun), () => setShelveModalRun(null));

  const fetchDashboard = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError('');
    try {
      const data = await api.getDozens();
      setDashboard(data);
    } catch (err: any) {
      setError(err?.message || 'تعذر تحميل بيانات قسم الدست');
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchDashboard();
  }, [fetchDashboard]);

  const lastHandledDozenDeepLinkRef = React.useRef<string>('');
  useEffect(() => {
    const key = String(initialModelId || '').trim();
    if (!key || loading) return;
    const token = `${key}#${initialModelTrigger || 0}`;
    if (lastHandledDozenDeepLinkRef.current === token) return;

    const matchFn = (item: { model_id: string; model_code: string }) =>
      String(item.model_id) === key || String(item.model_code || '').trim() === key;

    const inReady = (dashboard.ready || []).find(matchFn);
    const inProgress = (dashboard.in_progress || []).find(matchFn);
    const inShelved = (dashboard.shelved || []).find(matchFn);
    const inCompleted = (dashboard.completed || []).find(matchFn);

    const matched = inReady || inProgress || inShelved || inCompleted;
    if (!matched) return;
    lastHandledDozenDeepLinkRef.current = token;

    setSearchTerm(matched.model_code);
    if (inReady) {
      setShowCompleted(false);
      setDeepLinkCompletedOverride(false);
      setSelectedReadyModelId(inReady.model_id);
    } else if (inCompleted && !inProgress && !inShelved) {
      setShowCompleted(true);
      setDeepLinkCompletedOverride(true);
    } else {
      setShowCompleted(false);
      setDeepLinkCompletedOverride(false);
    }
    onClearInitialModel?.();
  }, [initialModelId, initialModelTrigger, loading, dashboard, onClearInitialModel]);

  const matchesSearch = useCallback(
    (item: {
      model_code: string;
      model_type?: string;
      model_description?: string;
      factory_name?: string;
    }) => {
      const q = toLatinDigits(searchTerm).trim().toLowerCase();
      if (!q) return true;
      return (
        (item.model_code || '').toLowerCase().includes(q) ||
        (item.model_type || '').toLowerCase().includes(q) ||
        (item.model_description || '').toLowerCase().includes(q) ||
        (item.factory_name || '').toLowerCase().includes(q)
      );
    },
    [searchTerm]
  );

  const sortItems = useCallback(
    <T extends { model_code: string; actual_pieces: number; started_at?: string; created_at?: string }>(
      list: T[]
    ): T[] =>
      [...list].sort((a, b) => {
        if (sortBy === 'code_asc') return compareNatural(a.model_code, b.model_code);
        if (sortBy === 'code_desc') return compareNatural(b.model_code, a.model_code);
        if (sortBy === 'qty_desc') return Number(b.actual_pieces || 0) - Number(a.actual_pieces || 0);
        if (sortBy === 'qty_asc') return Number(a.actual_pieces || 0) - Number(b.actual_pieces || 0);
        const ta = toTimestamp(a.started_at || a.created_at);
        const tb = toTimestamp(b.started_at || b.created_at);
        return sortBy === 'oldest' ? ta - tb : tb - ta;
      }),
    [sortBy]
  );

  const filteredReady = useMemo(
    () => sortItems((dashboard.ready || []).filter(matchesSearch)),
    [dashboard.ready, matchesSearch, sortItems]
  );
  const filteredInProgress = useMemo(
    () => sortItems((dashboard.in_progress || []).filter(matchesSearch)),
    [dashboard.in_progress, matchesSearch, sortItems]
  );
  const filteredShelved = useMemo(
    () => sortItems((dashboard.shelved || []).filter(matchesSearch)),
    [dashboard.shelved, matchesSearch, sortItems]
  );
  const filteredCompleted = useMemo(
    () => sortItems((dashboard.completed || []).filter(matchesSearch)),
    [dashboard.completed, matchesSearch, sortItems]
  );

  const selectedReadyModel = useMemo(
    () => filteredReady.find((m) => m.model_id === selectedReadyModelId) || null,
    [filteredReady, selectedReadyModelId]
  );

  const handlePrintSheet = (item: DozenReadyModel | DozenProductionRunItem) => {
    const sizeDef = sizeDefs.find((s) => s.id === item.size_category_id);
    const sizes =
      item.after_sewing_matrix?.sizes && item.after_sewing_matrix.sizes.length > 0
        ? item.after_sewing_matrix.sizes
        : getModelSizeList(item.model_id);
    const matchedModel = models.find((m) => m.id === item.model_id);
    const sewingWorkshopName = matchedModel
      ? resolveSewingWorkshopsForPrint({
          model: matchedModel,
          sewingDispatches,
          includePartSuffixWhenMultiple: true
        })
      : Array.from(
          new Set(
            sewingDispatches
              .filter((d) => d.model_id === item.model_id)
              .map((d) => String(d.workshop_name || '').trim())
              .filter(Boolean)
          )
        ).join(' / ');
    printDozenSheet({
      siteName: globalSettings.site_name,
      siteLogo: globalSettings.logo,
      modelId: item.model_id,
      modelCode: item.model_code,
      modelImage: item.model_image,
      factoryName: item.factory_name,
      factoryLogoUrl: item.factory_logo_url,
      factorySubtitle: item.factory_subtitle,
      factoryPhone: item.factory_phone,
      factoryAddress: item.factory_address,
      modelDescription: item.model_description,
      modelType: item.model_type,
      sizeCategoryName: sizeDef?.name || item.after_sewing_matrix?.size_category_name || '',
      sizes,
      actualPieces: item.actual_pieces,
      expectedDozens: item.expected_dozens,
      expectedRemainderPieces: item.expected_remainder_pieces,
      afterSewingMatrix: item.after_sewing_matrix,
      startedAtDisplay: 'started_at_display' in item ? item.started_at_display : '',
      sewingWorkshopName
    });
  };

  const handleStartRun = async (model: DozenReadyModel) => {
    if (startingModelId) return;
    setStartingModelId(model.model_id);
    try {
      await api.startDozenRun(model.model_id);
      addFlashMessage(`تم إدخال الموديل ${model.model_code} لتصنيع الدست بنجاح`);
      setSelectedReadyModelId(null);
      await fetchDashboard(true);
      refreshState();
    } catch (err: any) {
      addFlashMessage(err?.message || 'فشل إدخال الموديل لتصنيع الدست', 'danger');
    } finally {
      setStartingModelId(null);
    }
  };

  const openBatchModal = (run: DozenProductionRunItem) => {
    setBatchModalRun(run);
    setBatchDozens('0');
    setBatchExtraPieces('0');
    setBatchNotes('');
    setBatchError('');
  };

  const handleRecordBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!batchModalRun || savingBatch) return;
    const d = parseInt(toLatinDigits(batchDozens || '0'), 10);
    const extra = parseInt(toLatinDigits(batchExtraPieces || '0'), 10);

    if (Number.isNaN(d) || d < 0) {
      setBatchError('عدد الدست يجب أن يكون رقماً صحيحاً غير سالب');
      return;
    }
    if (Number.isNaN(extra) || extra < 0 || extra > 11) {
      setBatchError('القطع الإضافية يجب أن تكون بين 0 و 11 قطعة');
      return;
    }
    if (d * 12 + extra <= 0) {
      setBatchError('يرجى إدخال دستة واحدة أو قطعة إضافية واحدة على الأقل');
      return;
    }

    setBatchError('');
    setSavingBatch(true);
    try {
      const updated = await api.recordDozenBatch(batchModalRun.id, {
        dozens_count: d,
        extra_pieces: extra,
        notes: batchNotes.trim()
      });
      const addedPieces = d * 12 + extra;
      addFlashMessage(
        `تم تسجيل ${formatDozensLabel(d, extra)} (${addedPieces} قطعة) للموديل ${batchModalRun.model_code} وتغذية مخزن الإنتاج التام فوراً`
      );
      setBatchModalRun(updated);
      setBatchDozens('0');
      setBatchExtraPieces('0');
      setBatchNotes('');
      await fetchDashboard(true);
      refreshState();
    } catch (err: any) {
      setBatchError(err?.message || 'فشل تسجيل دفعة الدست');
    } finally {
      setSavingBatch(false);
    }
  };

  const handleConfirmShelve = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!shelveModalRun || togglingShelveId) return;
    setTogglingShelveId(shelveModalRun.id);
    try {
      await api.toggleDozenShelve(shelveModalRun.id, {
        shelved: true,
        note: shelveNote.trim()
      });
      addFlashMessage(`تم التنزيل المؤقت للموديل ${shelveModalRun.model_code}`);
      setShelveModalRun(null);
      setShelveNote('');
      await fetchDashboard(true);
    } catch (err: any) {
      addFlashMessage(err?.message || 'فشل تنفيذ التنزيل المؤقت', 'danger');
    } finally {
      setTogglingShelveId(null);
    }
  };

  const handleUnshelve = async (run: DozenProductionRunItem) => {
    if (togglingShelveId) return;
    setTogglingShelveId(run.id);
    try {
      await api.toggleDozenShelve(run.id, { shelved: false });
      addFlashMessage(`تمت إعادة الموديل ${run.model_code} للتشغيل في الدست`);
      await fetchDashboard(true);
    } catch (err: any) {
      addFlashMessage(err?.message || 'فشل إعادة الموديل للتشغيل', 'danger');
    } finally {
      setTogglingShelveId(null);
    }
  };

  const previewPieces =
    Math.max(0, parseInt(toLatinDigits(batchDozens || '0'), 10) || 0) * 12 +
    Math.max(0, parseInt(toLatinDigits(batchExtraPieces || '0'), 10) || 0);

  return (
    <div className="max-w-7xl mx-auto space-y-5 min-w-0 overflow-x-hidden">
      {/* Header */}
      <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] p-5 sm:p-6 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-12 h-12 rounded-2xl bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600 dark:text-indigo-400 border border-indigo-200 dark:border-indigo-800/60 flex items-center justify-center shrink-0">
              <PackageCheck className="w-6 h-6" />
            </div>
            <div className="min-w-0">
              <h2 className="text-xl font-black text-slate-900 dark:text-[#e3e3e3]">
                قسم الدَست (تقفيل الدست والترحيل التلقائي)
              </h2>
              <p className="text-[12px] text-slate-600 dark:text-[#c4c7c5] font-semibold mt-1 leading-relaxed">
                إدخال الموديلات الجاهزة بعد التغليف، طباعة ورقة الدست بمصفوفة العد بعد المكن، وتسجيل دفعات الدست (12 قطعة/دستة) مع تغذية فورية لمخزن الإنتاج التام.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="px-3 py-1.5 rounded-full bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60 text-[11px] font-black">
              جاهزة للدست: {dashboard.summary.ready_count}
            </div>
            <div className="px-3 py-1.5 rounded-full bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60 text-[11px] font-black">
              قيد التشغيل: {dashboard.summary.in_progress_count}
            </div>
            <div className="px-3 py-1.5 rounded-full bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60 text-[11px] font-black">
              منزّلة مؤقتاً: {dashboard.summary.shelved_count}
            </div>
            <button
              type="button"
              onClick={() => fetchDashboard()}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] text-[11px] font-black transition cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>تحديث</span>
            </button>
          </div>
        </div>
      </div>

      {/* Search + Sort + Completed Toggle */}
      <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] p-4 shadow-sm min-w-0 overflow-hidden">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <div className="relative flex-1 min-w-0 sm:min-w-[180px]">
            <Search className="w-4 h-4 text-slate-400 absolute top-1/2 -translate-y-1/2 start-3" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="بحث بكود الموديل، المصنع، أو الوصف..."
              className="w-full ps-9 pe-3 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
            />
          </div>
          <SortBySelect
            value={sortBy}
            onChange={(v) => setSortBy(v as DozensSortKey)}
            options={DOZENS_SORT_OPTIONS}
          />
          <CompletedModelsToggle
            enabled={effectiveShowCompleted}
            count={filteredCompleted.length}
            onChange={setShowCompleted}
            tone="purple"
          />
        </div>
      </div>

      {error && (
        <div className="bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-rose-700 dark:text-rose-300 rounded-2xl p-4 text-xs font-bold flex items-center justify-between gap-2">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => fetchDashboard()}
            className="px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-black transition cursor-pointer"
          >
            إعادة المحاولة
          </button>
        </div>
      )}

      {loading ? (
        <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] p-12 text-center text-xs font-bold text-slate-500 dark:text-[#9aa0a6] shadow-sm">
          جارٍ تحميل بيانات قسم الدست...
        </div>
      ) : effectiveShowCompleted ? (
        /* Completed / Previous Dozens Runs */
        <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] shadow-sm overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 dark:border-[#3c4043] flex items-center justify-between bg-slate-50/70 dark:bg-[#28292c]">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
              <h3 className="font-black text-sm text-slate-900 dark:text-[#e3e3e3]">
                الموديلات السابقة المكتملة في الدست ({filteredCompleted.length})
              </h3>
            </div>
          </div>

          {filteredCompleted.length === 0 ? (
            <div className="p-10 text-center text-xs font-bold text-slate-400 dark:text-[#9aa0a6]">
              لا توجد موديلات مكتملة في الدست مطابقة للبحث.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-right">
                <thead className="bg-slate-50 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] font-bold border-b border-slate-200 dark:border-[#3c4043]">
                  <tr>
                    <th className="px-4 py-3">تاريخ الدخول</th>
                    <th className="px-4 py-3">تاريخ الاكتمال</th>
                    <th className="px-4 py-3">الموديل</th>
                    <th className="px-4 py-3">المصنع</th>
                    <th className="px-4 py-3 text-center">العدد الفعلي</th>
                    <th className="px-4 py-3 text-center">الدست المنجزة</th>
                    <th className="px-4 py-3 text-center">إجراءات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-[#3c4043]/70">
                  {filteredCompleted.map((run) => (
                    <tr key={run.id} className="hover:bg-slate-50/80 dark:hover:bg-[#28292c]/80">
                      <td className="px-4 py-3 text-[11px] font-semibold text-slate-600 dark:text-[#c4c7c5] whitespace-nowrap">
                        {formatFullArabicDateTime(run.started_at, run.started_at_display)}
                      </td>
                      <td className="px-4 py-3 text-[11px] font-bold text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
                        {formatFullArabicDateTime(run.completed_at, run.completed_at_display)}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2.5">
                          <ZoomableImage
                            src={run.model_image}
                            thumbSrc={run.model_image_thumb}
                            alt={run.model_code}
                            className="w-10 h-10 rounded-xl object-contain bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] p-0.5 shrink-0"
                          />
                          <div>
                            <div className="font-black text-slate-900 dark:text-[#e3e3e3]">{run.model_code}</div>
                            <div className="text-[10px] text-slate-500 dark:text-[#9aa0a6]">{run.model_description}</div>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3 font-bold text-indigo-700 dark:text-indigo-300">
                        {run.factory_name || '—'}
                      </td>
                      <td className="px-4 py-3 text-center font-black text-slate-800 dark:text-[#e3e3e3]" dir="ltr">
                        {toLatinDigits(run.actual_pieces.toLocaleString('en-US'))}
                      </td>
                      <td className="px-4 py-3 text-center">
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60 font-black text-[11px]">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          {formatDozensLabel(run.completed_dozens, run.completed_remainder_pieces)}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-center">
                        <div className="flex items-center justify-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openBatchModal(run)}
                            className="px-2.5 py-1.5 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] font-bold text-[11px] transition cursor-pointer"
                          >
                            السجل ({run.logs.length})
                          </button>
                          <button
                            type="button"
                            onClick={() => handlePrintSheet(run)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-800 dark:text-[#e3e3e3] hover:bg-slate-50 dark:hover:bg-[#323438] font-bold text-[11px] transition cursor-pointer"
                          >
                            <Printer className="w-3.5 h-3.5" />
                            <span>طباعة</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : (
        <>
          {/* SECTION 1: Ready for Dozens */}
          <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] shadow-sm p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 dark:border-[#3c4043] pb-3">
              <div className="flex items-center gap-2">
                <span className="w-8 h-8 rounded-xl bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60 flex items-center justify-center font-black text-sm">
                  1
                </span>
                <div>
                  <h3 className="text-sm font-black text-slate-900 dark:text-[#e3e3e3]">
                    موديلات جاهزة للدَست ({filteredReady.length})
                  </h3>
                  <p className="text-[11px] text-slate-600 dark:text-[#9aa0a6] font-semibold">
                    اضغط على أي موديل لمراجعة تفاصيله وطباعة ورقة الدست أو إدخاله للتشغيل الفوري بالأسفل.
                  </p>
                </div>
              </div>
            </div>

            {filteredReady.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-slate-300 dark:border-[#3c4043] p-8 text-center">
                <PackageCheck className="w-9 h-9 text-slate-300 dark:text-[#8e918f] mx-auto mb-2" />
                <p className="text-xs font-black text-slate-600 dark:text-[#c4c7c5]">
                  لا توجد موديلات جديدة في قائمة انتظار الدست حالياً
                </p>
                <p className="text-[11px] text-slate-400 dark:text-[#9aa0a6] mt-1">
                  تظهر الموديلات هنا تلقائياً فور استلامها من مرحلة التعبئة والتغليف.
                </p>
              </div>
            ) : (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
                  {filteredReady.map((item) => {
                    const isSelected = selectedReadyModelId === item.model_id;
                    return (
                      <button
                        key={item.model_id}
                        type="button"
                        onClick={() =>
                          setSelectedReadyModelId(isSelected ? null : item.model_id)
                        }
                        className={`text-right rounded-2xl border p-3.5 transition cursor-pointer flex flex-col gap-2.5 shadow-sm ${
                          isSelected
                            ? 'border-indigo-600 dark:border-indigo-500 bg-indigo-50/70 dark:bg-indigo-950/40 ring-2 ring-indigo-300 dark:ring-indigo-500/40'
                            : 'border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] hover:border-indigo-300 dark:hover:border-indigo-500/50 hover:bg-slate-50/60 dark:hover:bg-[#28292c]/80'
                        }`}
                      >
                        <div className="w-full h-28 rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200/80 dark:border-[#3c4043] overflow-hidden flex items-center justify-center p-1">
                          <ThumbImage
                            src={item.model_image}
                            thumbSrc={item.model_image_thumb}
                            alt={item.model_code}
                            placeholderVariant="model"
                            className="w-full h-full object-contain"
                          />
                        </div>
                        <div className="space-y-1">
                          <div className="flex items-center justify-between gap-1">
                            <span className="font-black text-sm text-slate-900 dark:text-[#e3e3e3] truncate">
                              {item.model_code}
                            </span>
                            {item.factory_name && (
                              <span className="px-1.5 py-0.5 rounded-md bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 border border-indigo-200/80 dark:border-indigo-800/60 text-[9px] font-black truncate max-w-[95px]">
                                {item.factory_name}
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] font-bold text-slate-600 dark:text-[#c4c7c5]">
                            الفعلي: <strong className="text-slate-900 dark:text-[#e3e3e3]">{toLatinDigits(item.actual_pieces)}</strong> قطعة
                          </div>
                          <div className="text-[10px] font-black text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200/80 dark:border-indigo-800/60 rounded-xl px-2 py-0.5 text-center">
                            {formatDozensLabel(item.expected_dozens, item.expected_remainder_pieces)}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>

                {/* Expanded details bar for selected ready model */}
                {selectedReadyModel && (
                  <div className="rounded-2xl border-2 border-indigo-300 dark:border-indigo-700/70 bg-indigo-50/40 dark:bg-indigo-950/25 p-4 space-y-4">
                    <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                      <div className="flex items-center gap-3.5 min-w-0">
                        <ZoomableImage
                          src={selectedReadyModel.model_image}
                          thumbSrc={selectedReadyModel.model_image_thumb}
                          alt={selectedReadyModel.model_code}
                          className="w-20 h-20 rounded-xl object-contain bg-white dark:bg-[#28292c] border border-indigo-200 dark:border-indigo-800/60 p-1 shrink-0"
                        />
                        <div className="min-w-0 space-y-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <h4 className="text-lg font-black text-slate-900 dark:text-[#e3e3e3]">
                              موديل {selectedReadyModel.model_code}
                            </h4>
                            {selectedReadyModel.factory_name && (
                              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-indigo-600 text-white text-[11px] font-black">
                                <Building2 className="w-3 h-3" />
                                {selectedReadyModel.factory_name}
                              </span>
                            )}
                          </div>
                          <p className="text-xs font-semibold text-slate-600 dark:text-[#c4c7c5]">
                            {selectedReadyModel.model_description || selectedReadyModel.model_type || '—'}
                          </p>
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <span className="px-2.5 py-1 rounded-xl bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] font-bold text-slate-800 dark:text-[#e3e3e3]">
                              العدد الفعلي بعد المكن:{' '}
                              <strong className="text-indigo-700 dark:text-indigo-300">
                                {toLatinDigits(selectedReadyModel.actual_pieces.toLocaleString('en-US'))} قطعة
                              </strong>
                            </span>
                            <span className="px-2.5 py-1 rounded-xl bg-indigo-100 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-800/60 font-black text-indigo-900 dark:text-indigo-200">
                              الدست المتوقعة:{' '}
                              {formatDozensLabel(
                                selectedReadyModel.expected_dozens,
                                selectedReadyModel.expected_remainder_pieces
                              )}
                            </span>
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => handlePrintSheet(selectedReadyModel)}
                          className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-800 dark:text-[#e3e3e3] hover:bg-slate-50 dark:hover:bg-[#323438] font-black text-xs shadow-sm transition cursor-pointer"
                        >
                          <Printer className="w-4 h-4" />
                          <span>🖨️ طباعة ورقة الدست</span>
                        </button>
                        <button
                          type="button"
                          disabled={startingModelId === selectedReadyModel.model_id}
                          onClick={() => handleStartRun(selectedReadyModel)}
                          className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white font-black text-xs shadow-sm transition cursor-pointer"
                        >
                          <Play className="w-4 h-4" />
                          <span>
                            {startingModelId === selectedReadyModel.model_id
                              ? 'جارٍ الإدخال...'
                              : '🚀 إدخال لتصنيع الدست'}
                          </span>
                        </button>
                      </div>
                    </div>

                    {/* Mini matrix preview if after-sewing QC counts exist */}
                    {selectedReadyModel.after_sewing_matrix &&
                      selectedReadyModel.after_sewing_matrix.colors.length > 0 &&
                      selectedReadyModel.after_sewing_matrix.sizes.length > 0 && (
                        <div className="overflow-x-auto rounded-xl border border-indigo-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20]">
                          <table className="w-full text-[11px] text-center">
                            <thead className="bg-indigo-50 dark:bg-[#28292c] text-indigo-900 dark:text-[#e3e3e3] font-black border-b border-indigo-200 dark:border-[#3c4043]">
                              <tr>
                                <th className="px-3 py-1.5 text-right">اللون \ المقاس</th>
                                {selectedReadyModel.after_sewing_matrix.sizes.map((sz) => (
                                  <th key={sz} className="px-2 py-1.5" dir="ltr">
                                    {toLatinDigits(sz)}
                                  </th>
                                ))}
                                <th className="px-3 py-1.5">الإجمالي</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 dark:divide-[#3c4043]/70 text-slate-700 dark:text-[#c4c7c5]">
                              {selectedReadyModel.after_sewing_matrix.colors.map((c) => (
                                <tr key={c}>
                                  <td className="px-3 py-1.5 text-right font-bold text-slate-800 dark:text-[#e3e3e3]">{c}</td>
                                  {selectedReadyModel.after_sewing_matrix!.sizes.map((sz) => (
                                    <td key={sz} className="px-2 py-1.5 font-mono" dir="ltr">
                                      {toLatinDigits(
                                        selectedReadyModel.after_sewing_matrix!.cells[c]?.[sz] ?? 0
                                      )}
                                    </td>
                                  ))}
                                  <td className="px-3 py-1.5 font-black text-indigo-700 dark:text-indigo-300" dir="ltr">
                                    {toLatinDigits(
                                      selectedReadyModel.after_sewing_matrix!.row_totals[c] ?? 0
                                    )}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                  </div>
                )}
              </>
            )}
          </div>

          {/* SECTION 2: In Progress */}
          <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] shadow-sm overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-[#3c4043] flex flex-wrap items-center justify-between gap-2 bg-emerald-50/40 dark:bg-emerald-950/20">
              <div className="flex items-center gap-2">
                <span className="w-8 h-8 rounded-xl bg-emerald-600 text-white flex items-center justify-center font-black text-sm">
                  2
                </span>
                <div>
                  <h3 className="text-sm font-black text-slate-900 dark:text-[#e3e3e3]">
                    قيد التشغيل في الدست حالياً ({filteredInProgress.length})
                  </h3>
                  <p className="text-[11px] text-slate-600 dark:text-[#9aa0a6] font-semibold">
                    كل دستة تُسجّل هنا تُغذّي «مخزن الإنتاج التام» فوراً وتُحدّث العجز المتبقي تلقائياً.
                  </p>
                </div>
              </div>
            </div>

            {filteredInProgress.length === 0 ? (
              <div className="p-10 text-center text-xs font-bold text-slate-400 dark:text-[#9aa0a6]">
                لا توجد موديلات قيد التشغيل في الدست حالياً. اختر موديلاً من القسم العلوي واضغط «إدخال لتصنيع الدست».
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-right">
                  <thead className="bg-slate-50 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] font-bold border-b border-slate-200 dark:border-[#3c4043]">
                    <tr>
                      <th className="px-3 py-3 whitespace-nowrap">تاريخ وساعة الدخول</th>
                      <th className="px-3 py-3">رقم الموديل</th>
                      <th className="px-3 py-3">المصنع</th>
                      <th className="px-3 py-3">الوصف</th>
                      <th className="px-3 py-3 text-center">العدد الفعلي</th>
                      <th className="px-3 py-3 text-center">الدست المتوقعة</th>
                      <th className="px-3 py-3 text-center">دست تمّت</th>
                      <th className="px-3 py-3 text-center">العجز / المتبقي</th>
                      <th className="px-3 py-3 text-center">إجراءات</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-[#3c4043]/70">
                    {filteredInProgress.map((run) => {
                      const pct =
                        run.actual_pieces > 0
                          ? Math.min(100, Math.round((run.completed_pieces / run.actual_pieces) * 100))
                          : 0;
                      return (
                        <tr key={run.id} className="hover:bg-slate-50/80 dark:hover:bg-[#28292c]/80 align-middle">
                          <td className="px-3 py-3 text-[11px] font-bold text-slate-700 dark:text-[#c4c7c5] whitespace-nowrap">
                            <div className="flex items-center gap-1.5">
                              <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                              <span>{formatFullArabicDateTime(run.started_at, run.started_at_display)}</span>
                            </div>
                          </td>
                          <td className="px-3 py-3">
                            <div className="flex items-center gap-2">
                              <ZoomableImage
                                src={run.model_image}
                                thumbSrc={run.model_image_thumb}
                                alt={run.model_code}
                                className="w-11 h-11 rounded-xl object-contain bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] p-0.5 shrink-0"
                              />
                              <span className="font-black text-sm text-slate-900 dark:text-[#e3e3e3] whitespace-nowrap">
                                {run.model_code}
                              </span>
                            </div>
                          </td>
                          <td className="px-3 py-3">
                            {run.factory_name ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-950/40 text-indigo-800 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60 font-bold text-[11px] whitespace-nowrap">
                                {run.factory_name}
                              </span>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                          <td className="px-3 py-3 text-slate-600 dark:text-[#c4c7c5] font-semibold max-w-[180px] truncate">
                            {run.model_description || run.model_type || '—'}
                          </td>
                          <td className="px-3 py-3 text-center font-black text-slate-900 dark:text-[#e3e3e3] whitespace-nowrap" dir="ltr">
                            {toLatinDigits(run.actual_pieces.toLocaleString('en-US'))} قطعة
                          </td>
                          <td className="px-3 py-3 text-center font-extrabold text-indigo-800 dark:text-indigo-300 whitespace-nowrap">
                            {formatDozensLabel(run.expected_dozens, run.expected_remainder_pieces)}
                          </td>
                          <td className="px-3 py-3 text-center">
                            <div className="flex flex-col items-center gap-1">
                              <span className="font-black text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
                                {formatDozensLabel(run.completed_dozens, run.completed_remainder_pieces)}
                              </span>
                              <div className="w-24 h-1.5 bg-slate-100 dark:bg-[#28292c] rounded-full overflow-hidden">
                                <div
                                  className="h-full bg-emerald-500 rounded-full"
                                  style={{ width: `${pct}%` }}
                                />
                              </div>
                              <span className="text-[10px] text-slate-500 dark:text-[#9aa0a6] font-bold" dir="ltr">
                                {toLatinDigits(`${run.completed_pieces} قطعة (${pct}%)`)}
                              </span>
                            </div>
                          </td>
                          <td className="px-3 py-3 text-center whitespace-nowrap">
                            <span
                              className={`inline-block px-2.5 py-1 rounded-full font-black text-[11px] border ${
                                run.remaining_pieces > 0
                                  ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800/60'
                                  : 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                              }`}
                            >
                              {formatDozensLabel(run.remaining_dozens, run.remaining_remainder_pieces)}
                            </span>
                          </td>
                          <td className="px-3 py-3">
                            <div className="flex items-center justify-center gap-1.5 flex-wrap">
                              <button
                                type="button"
                                onClick={() => openBatchModal(run)}
                                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-black text-[11px] shadow-sm transition cursor-pointer whitespace-nowrap"
                              >
                                <Plus className="w-3.5 h-3.5" />
                                <span>تسجيل دست جديدة</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => handlePrintSheet(run)}
                                title="طباعة ورقة الدست"
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-800 dark:text-[#e3e3e3] hover:bg-slate-50 dark:hover:bg-[#323438] font-bold text-[11px] transition cursor-pointer whitespace-nowrap"
                              >
                                <Printer className="w-3.5 h-3.5" />
                                <span>ورقة الدست</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setShelveModalRun(run);
                                  setShelveNote(run.shelved_note || '');
                                }}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 hover:bg-amber-100 dark:hover:bg-amber-900/50 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60 font-bold text-[11px] transition cursor-pointer whitespace-nowrap"
                              >
                                <ArrowDownCircle className="w-3.5 h-3.5" />
                                <span>تنزيل مؤقت</span>
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* SECTION 3: Temporarily Shelved */}
          <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-amber-200 dark:border-amber-800/60 shadow-sm overflow-hidden">
            <div className="px-5 py-4 border-b border-amber-100 dark:border-amber-900/40 flex flex-wrap items-center justify-between gap-2 bg-amber-50/50 dark:bg-amber-950/25">
              <div className="flex items-center gap-2">
                <span className="w-8 h-8 rounded-xl bg-amber-500 text-white flex items-center justify-center font-black text-sm">
                  3
                </span>
                <div>
                  <h3 className="text-sm font-black text-slate-900 dark:text-[#e3e3e3]">
                    المنزّلة مؤقتاً — عجز معلّق ({filteredShelved.length})
                  </h3>
                  <p className="text-[11px] text-slate-600 dark:text-[#9aa0a6] font-semibold">
                    الموديلات التي تم تنزيلها مؤقتاً لحين استكمال العجز؛ يمكنك تسجيل دفعة دست لها مباشرة أو إعادتها للتشغيل.
                  </p>
                </div>
              </div>
            </div>

            {filteredShelved.length === 0 ? (
              <div className="p-8 text-center text-xs font-bold text-slate-400 dark:text-[#9aa0a6]">
                لا توجد موديلات منزّلة مؤقتاً حالياً.
              </div>
            ) : (
              <div className="divide-y divide-amber-100 dark:divide-[#3c4043]/70">
                {filteredShelved.map((run) => (
                  <div
                    key={run.id}
                    className="p-4 flex flex-col md:flex-row md:items-center justify-between gap-3 hover:bg-amber-50/30 dark:hover:bg-amber-950/20"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <ZoomableImage
                        src={run.model_image}
                        thumbSrc={run.model_image_thumb}
                        alt={run.model_code}
                        className="w-12 h-12 rounded-xl object-contain bg-slate-50 dark:bg-[#28292c] border border-amber-200 dark:border-amber-800/60 p-0.5 shrink-0"
                      />
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-black text-sm text-slate-900 dark:text-[#e3e3e3]">{run.model_code}</span>
                          {run.factory_name && (
                            <span className="px-2 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-950/40 text-indigo-800 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60 text-[10px] font-black">
                              {run.factory_name}
                            </span>
                          )}
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60 text-[10px] font-black">
                            <AlertTriangle className="w-3 h-3" />
                            العجز المتبقي: {formatDozensLabel(run.remaining_dozens, run.remaining_remainder_pieces)} (
                            {toLatinDigits(run.remaining_pieces)} قطعة)
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-600 dark:text-[#c4c7c5] font-semibold">
                          تم تنفيذ:{' '}
                          <strong>{formatDozensLabel(run.completed_dozens, run.completed_remainder_pieces)}</strong> من أصل{' '}
                          <strong>{formatDozensLabel(run.expected_dozens, run.expected_remainder_pieces)}</strong>
                        </div>
                        {run.shelved_note && (
                          <div className="text-[11px] text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 rounded-lg px-2 py-0.5 inline-block font-bold">
                            ملاحظة: {run.shelved_note}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 flex-wrap shrink-0">
                      <button
                        type="button"
                        onClick={() => openBatchModal(run)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-black text-[11px] transition cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>تسجيل دست</span>
                      </button>
                      <button
                        type="button"
                        disabled={togglingShelveId === run.id}
                        onClick={() => handleUnshelve(run)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white font-black text-[11px] transition cursor-pointer"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>إعادة للتشغيل</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handlePrintSheet(run)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-800 dark:text-[#e3e3e3] hover:bg-slate-50 dark:hover:bg-[#323438] font-bold text-[11px] transition cursor-pointer"
                      >
                        <Printer className="w-3.5 h-3.5" />
                        <span>طباعة</span>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}

      {/* Modal: Record New Dozens Batch + History Log */}
      {batchModalRun && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 dark:bg-black/75 backdrop-blur-xs flex items-center justify-center p-3 overflow-y-auto">
          <div className="bg-white dark:bg-[#1e1f20] rounded-2xl w-full max-w-2xl max-h-[90vh] overflow-y-auto p-5 sm:p-6 shadow-2xl border border-slate-200 dark:border-[#3c4043] space-y-5 my-auto">
            <div className="flex items-start justify-between gap-3 border-b border-slate-100 dark:border-[#3c4043] pb-4">
              <div className="flex items-center gap-3">
                <ThumbImage
                  src={batchModalRun.model_image}
                  thumbSrc={batchModalRun.model_image_thumb}
                  alt={batchModalRun.model_code}
                  placeholderVariant="model"
                  compactPlaceholder
                  className="w-12 h-12 rounded-xl object-contain bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] p-0.5"
                />
                <div>
                  <h3 className="text-base font-black text-slate-900 dark:text-[#e3e3e3]">
                    ➕ تسجيل دست جديدة — موديل {batchModalRun.model_code}
                  </h3>
                  <p className="text-[11px] text-slate-600 dark:text-[#c4c7c5] font-semibold mt-0.5">
                    المتوقع: <strong>{formatDozensLabel(batchModalRun.expected_dozens, batchModalRun.expected_remainder_pieces)}</strong> • تم:{' '}
                    <strong className="text-emerald-700 dark:text-emerald-400">
                      {formatDozensLabel(batchModalRun.completed_dozens, batchModalRun.completed_remainder_pieces)}
                    </strong>{' '}
                    • المتبقي:{' '}
                    <strong className="text-amber-700 dark:text-amber-400">
                      {formatDozensLabel(batchModalRun.remaining_dozens, batchModalRun.remaining_remainder_pieces)}
                    </strong>
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setBatchModalRun(null)}
                className="p-1.5 rounded-full text-slate-400 hover:text-slate-700 dark:hover:text-[#e3e3e3] hover:bg-slate-100 dark:hover:bg-[#28292c] transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {!batchModalRun.completed_at && (
              <form onSubmit={handleRecordBatch} className="bg-emerald-50/50 dark:bg-emerald-950/25 border border-emerald-200 dark:border-emerald-800/60 rounded-2xl p-4 space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs font-bold text-slate-700 dark:text-[#c4c7c5] mb-1">
                      عدد الدست (12 قطعة/دستة) *
                    </label>
                    <input
                      type="number"
                      min={0}
                      value={batchDozens}
                      onChange={(e) => setBatchDozens(e.target.value)}
                      className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-sm font-black text-slate-900 dark:text-[#e3e3e3] focus:ring-2 focus:ring-emerald-500 focus:outline-hidden"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-700 dark:text-[#c4c7c5] mb-1">
                      قطع إضافية فردية (0 – 11)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={11}
                      value={batchExtraPieces}
                      onChange={(e) => setBatchExtraPieces(e.target.value)}
                      className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-sm font-black text-slate-900 dark:text-[#e3e3e3] focus:ring-2 focus:ring-emerald-500 focus:outline-hidden"
                    />
                  </div>
                  <div className="flex flex-col justify-end">
                    <div className="px-3.5 py-2.5 rounded-xl bg-white dark:bg-[#1e1f20] border border-emerald-300 dark:border-emerald-800/60 text-center">
                      <span className="block text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6]">إجمالي هذه الدفعة</span>
                      <span className="text-sm font-black text-emerald-700 dark:text-emerald-400" dir="ltr">
                        {toLatinDigits(`${previewPieces.toLocaleString('en-US')} قطعة`)}
                      </span>
                    </div>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-[#c4c7c5] mb-1">
                    ملاحظة (اختياري)
                  </label>
                  <input
                    type="text"
                    value={batchNotes}
                    onChange={(e) => setBatchNotes(e.target.value)}
                    placeholder="مثال: دفعة أولى - رصة كاملة..."
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] text-xs font-semibold focus:ring-2 focus:ring-emerald-500 focus:outline-hidden"
                  />
                </div>

                {batchError && (
                  <p className="text-xs font-bold text-rose-600 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 rounded-xl px-3 py-2">
                    {batchError}
                  </p>
                )}

                <div className="flex items-center justify-end gap-2">
                  <button
                    type="submit"
                    disabled={savingBatch || previewPieces <= 0}
                    className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-black text-xs shadow-sm transition cursor-pointer"
                  >
                    {savingBatch ? 'جارٍ الحفظ والترحيل...' : 'حفظ الدفعة وتغذية مخزن الإنتاج التام'}
                  </button>
                </div>
              </form>
            )}

            {/* Previous Batches History Table */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-black text-slate-800 dark:text-[#e3e3e3] flex items-center gap-1.5">
                  <History className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                  <span>سجل التسجيلات السابقة لهذا الموديل ({batchModalRun.logs.length})</span>
                </h4>
                <span className="text-xs font-black text-indigo-700 dark:text-indigo-300">
                  الإجمالي المجمّع: {formatDozensLabel(batchModalRun.completed_dozens, batchModalRun.completed_remainder_pieces)} (
                  {toLatinDigits(batchModalRun.completed_pieces.toLocaleString('en-US'))} قطعة)
                </span>
              </div>

              {batchModalRun.logs.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-slate-200 dark:border-[#3c4043] p-6 text-center text-xs font-bold text-slate-400 dark:text-[#9aa0a6]">
                  لم تُسجّل أي دفعات دست لهذا الموديل بعد.
                </div>
              ) : (
                <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-[#3c4043]">
                  <table className="w-full text-xs text-right">
                    <thead className="bg-slate-50 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] font-bold border-b border-slate-200 dark:border-[#3c4043]">
                      <tr>
                        <th className="px-3 py-2">التاريخ والساعة</th>
                        <th className="px-3 py-2 text-center">الدفعة (دست وقطع)</th>
                        <th className="px-3 py-2 text-center">إجمالي القطع</th>
                        <th className="px-3 py-2">المستخدم</th>
                        <th className="px-3 py-2">ملاحظة</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-[#3c4043]/70">
                      {batchModalRun.logs.map((log) => (
                        <tr key={log.id} className="hover:bg-slate-50 dark:hover:bg-[#28292c]/80">
                          <td className="px-3 py-2 text-[11px] font-semibold text-slate-700 dark:text-[#c4c7c5] whitespace-nowrap">
                            {formatFullArabicDateTime(log.recorded_at, log.recorded_at_display)}
                          </td>
                          <td className="px-3 py-2 text-center font-black text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
                            {formatDozensLabel(log.dozens_count, log.extra_pieces)}
                          </td>
                          <td className="px-3 py-2 text-center font-bold text-slate-900 dark:text-[#e3e3e3]" dir="ltr">
                            {toLatinDigits(log.total_pieces.toLocaleString('en-US'))}
                          </td>
                          <td className="px-3 py-2 font-semibold text-slate-700 dark:text-[#c4c7c5]">
                            {log.recorded_by_name}
                          </td>
                          <td className="px-3 py-2 text-slate-500 dark:text-[#9aa0a6]">{log.notes || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot className="bg-indigo-50/70 dark:bg-indigo-950/40 border-t-2 border-indigo-200 dark:border-indigo-800/60 font-black text-indigo-900 dark:text-indigo-200">
                      <tr>
                        <td className="px-3 py-2">الإجمالي المجمّع</td>
                        <td className="px-3 py-2 text-center">
                          {formatDozensLabel(batchModalRun.completed_dozens, batchModalRun.completed_remainder_pieces)}
                        </td>
                        <td className="px-3 py-2 text-center" dir="ltr">
                          {toLatinDigits(batchModalRun.completed_pieces.toLocaleString('en-US'))} قطعة
                        </td>
                        <td colSpan={2} className="px-3 py-2 text-left text-[11px]">
                          المتبقي: {formatDozensLabel(batchModalRun.remaining_dozens, batchModalRun.remaining_remainder_pieces)}
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Modal: Temporary Shelve */}
      {shelveModalRun && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 dark:bg-black/75 backdrop-blur-xs flex items-center justify-center p-3">
          <form
            onSubmit={handleConfirmShelve}
            className="bg-white dark:bg-[#1e1f20] rounded-2xl w-full max-w-md p-5 shadow-2xl border border-amber-200 dark:border-amber-800/60 space-y-4"
          >
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-[#3c4043] pb-3">
              <h3 className="text-sm font-black text-slate-900 dark:text-[#e3e3e3]">
                ⬇️ تنزيل مؤقت — موديل {shelveModalRun.model_code}
              </h3>
              <button
                type="button"
                onClick={() => setShelveModalRun(null)}
                className="p-1 rounded-full text-slate-400 hover:text-slate-700 dark:hover:text-[#e3e3e3] hover:bg-slate-100 dark:hover:bg-[#28292c] transition cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-600 dark:text-[#c4c7c5] font-semibold leading-relaxed">
              العجز المتبقي حالياً:{' '}
              <strong className="text-amber-700 dark:text-amber-400">
                {formatDozensLabel(shelveModalRun.remaining_dozens, shelveModalRun.remaining_remainder_pieces)}
              </strong>
              . سينتقل الموديل إلى قسم «المنزّلة مؤقتاً» بالأسفل مع إمكانية إعادته للتشغيل في أي وقت.
            </p>
            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-[#c4c7c5] mb-1">
                سبب / ملاحظة التنزيل المؤقت (اختياري)
              </label>
              <textarea
                rows={3}
                value={shelveNote}
                onChange={(e) => setShelveNote(e.target.value)}
                placeholder="مثال: بانتظار استكمال 8 قطع من التشطيب..."
                className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] text-xs font-semibold focus:ring-2 focus:ring-amber-400 focus:outline-hidden"
              />
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShelveModalRun(null)}
                className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] font-bold text-xs transition cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={Boolean(togglingShelveId)}
                className="px-5 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 disabled:opacity-50 text-white font-black text-xs transition cursor-pointer"
              >
                تأكيد التنزيل المؤقت
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};

export default DozensView;
