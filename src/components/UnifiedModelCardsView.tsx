import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpLeft,
  Camera,
  CheckCircle2,
  ClipboardCheck,
  FileText,
  Filter,
  Flame,
  Layers,
  Package,
  PackageCheck,
  Printer,
  QrCode,
  Scissors,
  Search,
  ShieldAlert,
  Shirt,
  Sparkles,
  Tag,
  X
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { useBranding } from '../context/BrandingContext';
import { ThumbImage, ZoomableImage } from './ZoomableImage';
import { ModelQrCodeBadge } from './ModelQrCodeBadge';
import { ModelChatterPanel } from './ModelChatterPanel';
import { AccessoriesReadinessBanner } from './AccessoriesReadinessBanner';
import {
  ModelRoutingCardGroupsBreakdown,
  ModelRoutingLiveTrackerPanel
} from './ModelRoutingLiveTrackerSection';
import {
  DesignModel,
  GarmentPart,
  PART_EMOJI,
  QCStageType,
  getPartLabel,
  partsForComposition
} from '../types';
import { modelPackagingPieces } from '../utils/packagingMaterials';
import { printUnifiedModelCard } from '../utils/printUnifiedModelCard';
import { printModelQrSticker } from '../utils/printModelQrSticker';
import { toLatinDigits } from '../utils/latinDigits';
import { SortBySelect, compareNatural, toTimestamp } from './SortBySelect';
import { useModalBackHandler } from '../utils/mobileBackNav';
import {
  getPartStageNavigationTarget,
  resolveEffectivePartStage,
  type StageNavigateFn
} from '../utils/stageNavigation';

type UnifiedSortKey =
  | 'newest'
  | 'oldest'
  | 'code_asc'
  | 'code_desc'
  | 'qty_desc'
  | 'qty_asc'
  | 'shortage_desc';

const UNIFIED_SORT_OPTIONS: { value: UnifiedSortKey; label: string }[] = [
  { value: 'newest', label: 'الأحدث أولاً' },
  { value: 'oldest', label: 'الأقدم أولاً' },
  { value: 'code_asc', label: 'الكود (تصاعدي)' },
  { value: 'code_desc', label: 'الكود (تنازلي)' },
  { value: 'qty_desc', label: 'المقصوص (الأكثر أولاً)' },
  { value: 'qty_asc', label: 'المقصوص (الأقل أولاً)' },
  { value: 'shortage_desc', label: 'العجز/الهالك (الأكثر)' }
];

type CoarseStageKey =
  | 'design'
  | 'cutting'
  | 'qc_before_print'
  | 'printing'
  | 'qc_after_print'
  | 'sewing'
  | 'qc_after_sewing'
  | 'finishing'
  | 'ironing'
  | 'packaging'
  | 'dest'
  | 'completed';

const STAGE_OPTIONS: { key: CoarseStageKey; label: string }[] = [
  { key: 'design', label: 'التصميم' },
  { key: 'cutting', label: 'القص' },
  { key: 'qc_before_print', label: 'العد قبل الطباعة' },
  { key: 'printing', label: 'المطابع والتطريز' },
  { key: 'qc_after_print', label: 'العد بعد الطباعة' },
  { key: 'sewing', label: 'المكن والخياطة' },
  { key: 'qc_after_sewing', label: 'العد بعد المكن' },
  { key: 'finishing', label: 'التشطيب' },
  { key: 'ironing', label: 'المكواة' },
  { key: 'packaging', label: 'التعبئة والتغليف' },
  { key: 'dest', label: 'الدَست' },
  { key: 'completed', label: 'مخزن الإنتاج التام' }
];

const QC_STAGE_LABELS: Record<QCStageType, string> = {
  before_print: 'العد قبل الطباعة',
  after_print: 'العد بعد الطباعة',
  after_sewing: 'العد بعد المكن'
};

const fmtInt = (val: unknown): string => {
  const n = Number(val || 0);
  return Math.round(Number.isFinite(n) ? n : 0).toLocaleString('en-US');
};

const fmtNum = (val: unknown): string => {
  const n = Number(val || 0);
  return (Number.isFinite(n) ? Number(n.toFixed(2)) : 0).toLocaleString('en-US', {
    maximumFractionDigits: 2
  });
};

const fmtDate = (val?: string | null): string => (val ? String(val).slice(0, 10) : '—');

const getModelParts = (model: DesignModel): GarmentPart[] => {
  if (model.garment_parts && model.garment_parts.length) {
    return model.garment_parts.filter((p) => ['shirt', 'pants', 'jacket', 'single'].includes(p));
  }
  return partsForComposition(model.garment_composition);
};

const inferCoarseStage = (status?: string): CoarseStageKey => {
  const s = (status || '').trim();
  if (s.includes('مخزن الإنتاج التام') || s.includes('مكتمل')) return 'completed';
  if (s.includes('دَست') || s.includes('دست')) return 'dest';
  if (s.includes('تعبئة') || s.includes('تغليف')) return 'packaging';
  if (s.includes('مكواة')) return 'ironing';
  if (s.includes('تشطيب')) return 'finishing';
  if (s.includes('بعد المكن')) return 'qc_after_sewing';
  if (s.includes('مكن')) return 'sewing';
  if (s.includes('بعد الطباعة')) return 'qc_after_print';
  if (s.includes('مطبعة') || s.includes('طباعة') || s.includes('تطريز')) return 'printing';
  if (s.includes('قبل الطباعة') || s.includes('فرز وكنترول')) return 'qc_before_print';
  if (s.includes('قص')) return 'cutting';
  return 'design';
};

const isModelCompleted = (status?: string): boolean => {
  const s = (status || '').trim();
  return s.includes('مخزن الإنتاج التام') || s.includes('مكتمل');
};

export const UnifiedModelCardsView: React.FC<{
  initialModelId?: string;
  initialModelTrigger?: number;
  onClearInitialModel?: () => void;
  onNavigateToStage?: StageNavigateFn;
}> = ({ initialModelId, initialModelTrigger, onClearInitialModel, onNavigateToStage }) => {
  const {
    models,
    isLoadingState,
    factories,
    sizeDefs,
    fabrics,
    fabricColors,
    requirements,
    modelAccessories,
    cuttingRecords,
    qcRecords,
    printDispatches,
    sewingDispatches,
    finishingRecords,
    assemblyStageRecords,
    packagingRequirements,
    getModelColorList,
    canConfirmAccessoriesReady,
    toggleModelAccessoriesReady,
    getModelSizeList,
    getPartStages,
    hasPermission,
    hasAssemblyPackagingAccess,
    globalSettings
  } = useApp();
  const { branding } = useBranding();

  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState<UnifiedSortKey>('newest');
  const [stageFilter, setStageFilter] = useState<string>('all');
  const [workshopFilter, setWorkshopFilter] = useState<string>('all');
  const [shortageFilter, setShortageFilter] = useState<'all' | 'has_shortage' | 'no_shortage'>('all');
  const [completionFilter, setCompletionFilter] = useState<'all' | 'active' | 'completed'>('all');
  const [selectedModelId, setSelectedModelId] = useState<string | null>(initialModelId || null);

  const closeSelectedModel = () => {
    setSelectedModelId(null);
    onClearInitialModel?.();
  };

  useEffect(() => {
    if (initialModelId) {
      setSelectedModelId(initialModelId);
    } else {
      setSelectedModelId(null);
    }
  }, [initialModelId, initialModelTrigger]);

  useModalBackHandler(Boolean(selectedModelId), closeSelectedModel);

  const activeModels = useMemo(() => models.filter((m) => !m.is_deleted), [models]);

  // حساب الملخص لكل موديل مرة واحدة للبطاقات والفلاتر.
  const modelSummaries = useMemo(() => {
    return activeModels.map((model) => {
      const parts = getModelParts(model);
      const mCuts = cuttingRecords.filter((r) => r.model_id === model.id);
      const mPrint = printDispatches.filter((d) => d.model_id === model.id);
      const mSewing = sewingDispatches.filter((d) => d.model_id === model.id);
      const mQc = qcRecords.filter((q) => q.model_id === model.id);
      const mFin = finishingRecords.filter((r) => r.model_id === model.id);
      const mAsm = assemblyStageRecords.filter((r) => r.model_id === model.id);
      const mReq = packagingRequirements.find((r) => r.model_id === model.id) || null;

      const workshopNames = Array.from(
        new Set(
          [
            ...mPrint.map((d) => d.shop_name),
            ...mSewing.map((d) => d.workshop_name),
            ...mFin.map((r) => r.vendor_name || ''),
            ...mAsm.map((r) => r.vendor_name || ''),
            model.sewing_workshop || '',
            model.sewing_shirt_workshop || '',
            model.sewing_pants_workshop || ''
          ]
            .map((s) => s.trim())
            .filter(Boolean)
        )
      );

      // حساب إجمالي العجز عبر المراحل (طباعة + خياطة + هوالك QC + دَست + تصوير)
      const printShortage = mPrint.reduce((sum, d) => {
        const sent = Number(d.pieces_count || 0);
        const rec =
          d.status === 'تم الاستلام بالمصنع'
            ? Number(d.received_pieces ?? sent)
            : Number(d.received_pieces || 0);
        return sum + (d.status === 'تم الاستلام بالمصنع' ? Math.max(0, sent - rec) : 0);
      }, 0);
      const sewingShortage = mSewing.reduce((sum, d) => {
        const sent = Number(d.pieces_count || 0);
        const rec =
          d.status === 'تم الاستلام'
            ? Number(d.received_pieces ?? sent)
            : Number(d.received_pieces || 0);
        return sum + (d.status === 'تم الاستلام' ? Math.max(0, sent - rec) : 0);
      }, 0);
      const qcDefects = mQc.reduce((sum, q) => sum + Number(q.defect_qty ?? q.defect_pieces ?? 0), 0);
      const destRec = mAsm.find((r) => r.stage === 'dest');
      const destShortage = Number(destRec?.shortage_pieces || 0);
      const photoShortage = Number(mReq?.photography_shortage || 0);
      const totalShortage =
        printShortage + sewingShortage + qcDefects + destShortage + photoShortage;

      const coarseStage = inferCoarseStage(model.status);
      const completed = isModelCompleted(model.status);
      const totalCut = Number(model.total_cut_pieces || model.actual_cut_count || 0);
      const photoDone = Boolean(
        mReq?.steps?.received_from_photo || mReq?.received_from_photo_date
      );
      const cardsDone = Boolean(
        mReq?.steps?.received_printed_cards || mReq?.received_printed_cards_date
      );

      return {
        model,
        parts,
        coarseStage,
        completed,
        totalCut,
        workshopNames,
        totalShortage,
        printShortage,
        sewingShortage,
        qcDefects,
        destShortage,
        photoShortage,
        photoDone,
        cardsDone,
        mCuts,
        mPrint,
        mSewing,
        mQc,
        mFin,
        mAsm,
        mReq
      };
    });
  }, [
    activeModels,
    cuttingRecords,
    printDispatches,
    sewingDispatches,
    qcRecords,
    finishingRecords,
    assemblyStageRecords,
    packagingRequirements
  ]);

  const allWorkshopOptions = useMemo(() => {
    const names = new Set<string>();
    modelSummaries.forEach((item) => item.workshopNames.forEach((w) => names.add(w)));
    return Array.from(names).sort((a, b) => a.localeCompare(b, 'ar'));
  }, [modelSummaries]);

  const filteredSummaries = useMemo(() => {
    const q = toLatinDigits(search).trim().toLowerCase();
    const list = modelSummaries.filter((item) => {
      if (q) {
        const matchCode = toLatinDigits(item.model.model_code).toLowerCase().includes(q);
        const matchType = toLatinDigits(item.model.model_type || '').toLowerCase().includes(q);
        if (!matchCode && !matchType) return false;
      }
      if (stageFilter !== 'all' && item.coarseStage !== stageFilter) return false;
      if (workshopFilter !== 'all' && !item.workshopNames.includes(workshopFilter)) return false;
      if (shortageFilter === 'has_shortage' && item.totalShortage <= 0) return false;
      if (shortageFilter === 'no_shortage' && item.totalShortage > 0) return false;
      if (completionFilter === 'active' && item.completed) return false;
      if (completionFilter === 'completed' && !item.completed) return false;
      return true;
    });
    return [...list].sort((a, b) => {
      if (sortBy === 'code_asc') return compareNatural(a.model.model_code, b.model.model_code);
      if (sortBy === 'code_desc') return compareNatural(b.model.model_code, a.model.model_code);
      if (sortBy === 'qty_desc') return b.totalCut - a.totalCut;
      if (sortBy === 'qty_asc') return a.totalCut - b.totalCut;
      if (sortBy === 'shortage_desc') return b.totalShortage - a.totalShortage;
      if (sortBy === 'oldest') return toTimestamp(a.model.created_at) - toTimestamp(b.model.created_at);
      return toTimestamp(b.model.created_at) - toTimestamp(a.model.created_at);
    });
  }, [modelSummaries, search, stageFilter, workshopFilter, shortageFilter, completionFilter, sortBy]);

  const selectedSummary = useMemo(() => {
    if (!selectedModelId) return null;
    const key = String(selectedModelId).trim();
    return (
      modelSummaries.find(
        (item) =>
          String(item.model.id) === key ||
          String(item.model.model_code || '').trim() === key
      ) || null
    );
  }, [modelSummaries, selectedModelId]);

  const missingDeepLinkModel = Boolean(selectedModelId && !isLoadingState && !selectedSummary);

  const handlePrintSelectedQr = () => {
    if (!selectedSummary) return;
    const { model } = selectedSummary;
    const sizeDef = sizeDefs.find((s) => s.id === model.size_category_id);
    const matchedFactory = factories.find((f) => f.id === model.factory_id);
    const subBrand =
      model.factory_name || matchedFactory
        ? {
            name: model.factory_name || matchedFactory?.name,
            logoUrl: model.factory_logo_url || matchedFactory?.logo_url,
            subtitle: model.factory_subtitle || matchedFactory?.subtitle,
            phone: model.factory_phone || matchedFactory?.phone,
            address: model.factory_address || matchedFactory?.address
          }
        : null;
    printModelQrSticker({
      modelId: model.id,
      modelCode: model.model_code,
      modelName: model.model_type || '—',
      brandName: model.factory_name || matchedFactory?.name || branding.company_name || '—',
      subBrand,
      sizeCategoryName: sizeDef?.name || '—',
      siteName: branding.company_name || globalSettings.site_name,
      logo: branding.company_logo_light_url || branding.company_logo_url || globalSettings.logo
    });
  };

  const handlePrintSelected = () => {
    if (!selectedSummary) return;
    const { model, mCuts, mPrint, mSewing, mQc, mFin, mAsm, mReq } = selectedSummary;
    const sizeDef = sizeDefs.find((s) => s.id === model.size_category_id);
    const matchedFactory = factories.find((f) => f.id === model.factory_id);
    const subBrand =
      model.factory_name || matchedFactory
        ? {
            name: model.factory_name || matchedFactory?.name,
            logoUrl: model.factory_logo_url || matchedFactory?.logo_url,
            subtitle: model.factory_subtitle || matchedFactory?.subtitle,
            phone: model.factory_phone || matchedFactory?.phone,
            address: model.factory_address || matchedFactory?.address
          }
        : null;
    printUnifiedModelCard({
      siteName: branding.company_name || globalSettings.site_name,
      logo: branding.company_logo_light_url || branding.company_logo_url || globalSettings.logo,
      subBrand,
      model,
      sizeCategoryName: sizeDef?.name || '—',
      sizes: getModelSizeList(model.id),
      colors: getModelColorList(model.id),
      cuttingRecords: mCuts,
      requirements: requirements.filter((r) => r.model_id === model.id),
      fabrics,
      fabricColors,
      printDispatches: mPrint,
      sewingDispatches: mSewing,
      qcRecords: mQc,
      finishingRecords: mFin,
      assemblyStageRecords: mAsm,
      packagingRequirement: mReq
    });
  };

  return (
    <div className="max-w-7xl mx-auto space-y-5" dir="rtl">
      {/* Header */}
      <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] p-6 text-slate-900 dark:text-[#e3e3e3] shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="w-12 h-12 rounded-2xl bg-indigo-50 dark:bg-indigo-950/50 border border-indigo-200 dark:border-indigo-800/60 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
              <FileText className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-xl font-black text-slate-900 dark:text-[#e3e3e3]">بطاقة الموديل الشاملة (موديل بموديل)</h1>
              <p className="text-xs text-slate-600 dark:text-[#c4c7c5] font-semibold mt-1 leading-relaxed">
                عرض موحّد لكل موديل في بطاقة واحدة — اضغط على أي موديل لفتح الشيت التفصيلي الشامل
                مقسّماً حسب القطعة (القص، المطابع، المكن، الفرز، التشطيب، التغليف، الدَست، التصوير والباركود).
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <span className="px-3 py-1.5 rounded-full bg-slate-100 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] text-slate-700 dark:text-[#e3e3e3] text-xs font-black">
              إجمالي الموديلات: {fmtInt(activeModels.length)}
            </span>
            <span className="px-3 py-1.5 rounded-full bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800/60 text-indigo-700 dark:text-indigo-300 text-xs font-black">
              المعروض: {fmtInt(filteredSummaries.length)}
            </span>
          </div>
        </div>
      </div>

      {/* Missing / Deleted Model Notice (for scanned QR deep-links) */}
      {missingDeepLinkModel && (
        <div
          role="alert"
          className="rounded-2xl bg-amber-50 dark:bg-[#2b2213] border border-amber-300 dark:border-amber-500/60 p-4 flex flex-wrap items-center justify-between gap-3 shadow-sm"
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-amber-100 dark:bg-amber-900/50 text-amber-700 dark:text-amber-300 flex items-center justify-center shrink-0">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-black text-amber-950 dark:text-amber-100">
                الموديل غير موجود
              </h3>
              <p className="text-xs font-semibold text-amber-800 dark:text-amber-200/90 mt-0.5">
                تعذر العثور على بطاقة الموديل المطلوبة ({toLatinDigits(selectedModelId || '')}) — قد يكون الموديل محذوفاً أو غير متاح حالياً.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={closeSelectedModel}
            className="px-3.5 py-2 rounded-xl bg-white dark:bg-[#28292c] border border-amber-300 dark:border-[#3c4043] text-amber-900 dark:text-[#e3e3e3] hover:bg-amber-100 dark:hover:bg-[#333539] text-xs font-black transition cursor-pointer shrink-0"
          >
            إغلاق التنبيه
          </button>
        </div>
      )}

      {/* Search & Filters Bar */}
      <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] p-4 shadow-sm space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          <div className="relative lg:col-span-2">
            <Search className="w-4 h-4 text-slate-400 absolute top-1/2 -translate-y-1/2 start-3" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="بحث بكود الموديل أو النوع / الاسم..."
              className="w-full ps-9 pe-3 py-2 rounded-xl border border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#8e918f] text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-indigo-400"
            />
          </div>

          <select
            value={stageFilter}
            onChange={(e) => setStageFilter(e.target.value)}
            className="px-3 py-2 rounded-xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-semibold text-slate-700 dark:text-[#e3e3e3]"
          >
            <option value="all">كل المراحل (12 مرحلة)</option>
            {STAGE_OPTIONS.map((st) => (
              <option key={st.key} value={st.key}>
                {st.label}
              </option>
            ))}
          </select>

          <select
            value={workshopFilter}
            onChange={(e) => setWorkshopFilter(e.target.value)}
            className="px-3 py-2 rounded-xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-semibold text-slate-700 dark:text-[#e3e3e3]"
          >
            <option value="all">كل الورش والمطابع</option>
            {allWorkshopOptions.map((w) => (
              <option key={w} value={w}>
                {w}
              </option>
            ))}
          </select>

          <div className="flex gap-1.5">
            <select
              value={shortageFilter}
              onChange={(e) => setShortageFilter(e.target.value as any)}
              className="flex-1 px-2.5 py-2 rounded-xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-semibold text-slate-700 dark:text-[#e3e3e3]"
            >
              <option value="all">العجز: الكل</option>
              <option value="has_shortage">بها عجز / هالك</option>
              <option value="no_shortage">بدون عجز</option>
            </select>
            <select
              value={completionFilter}
              onChange={(e) => setCompletionFilter(e.target.value as any)}
              className="flex-1 px-2.5 py-2 rounded-xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-semibold text-slate-700 dark:text-[#e3e3e3]"
            >
              <option value="all">الحالة: الكل</option>
              <option value="active">نشط بالتشغيل</option>
              <option value="completed">مكتمل / مخزن التام</option>
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-100 dark:border-[#3c4043]">
          <SortBySelect
            value={sortBy}
            onChange={(v) => setSortBy(v as UnifiedSortKey)}
            options={UNIFIED_SORT_OPTIONS}
          />
        </div>

        {(search ||
          stageFilter !== 'all' ||
          workshopFilter !== 'all' ||
          shortageFilter !== 'all' ||
          completionFilter !== 'all') && (
          <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-[#9aa0a6] pt-1 border-t border-slate-100 dark:border-[#3c4043]">
            <span className="inline-flex items-center gap-1 font-semibold">
              <Filter className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
              نتائج التصفية: {fmtInt(filteredSummaries.length)} موديل
            </span>
            <button
              type="button"
              onClick={() => {
                setSearch('');
                setStageFilter('all');
                setWorkshopFilter('all');
                setShortageFilter('all');
                setCompletionFilter('all');
              }}
              className="text-indigo-600 dark:text-indigo-400 font-bold hover:underline cursor-pointer"
            >
              مسح كل الفلاتر
            </button>
          </div>
        )}
      </div>

      {/* Unified Model Cards Grid (1 card per model) */}
      {filteredSummaries.length === 0 ? (
        <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-dashed border-slate-300 dark:border-[#3c4043] p-12 text-center shadow-sm">
          <FileText className="w-10 h-10 text-slate-300 dark:text-[#8e918f] mx-auto mb-3" />
          <p className="text-sm font-black text-slate-700 dark:text-[#e3e3e3]">لا توجد موديلات مطابقة للبحث والفلاتر</p>
          <p className="text-xs text-slate-400 mt-1">جرّب تغيير البحث أو إزالة بعض الفلاتر.</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredSummaries.map((item) => {
            const { model, parts, totalCut, totalShortage, workshopNames, photoDone, cardsDone } =
              item;
            const sizeDef = sizeDefs.find((s) => s.id === model.size_category_id);
            const activeHolds = model.active_stage_holds || [];

            return (
              <div
                key={model.id}
                onClick={() => setSelectedModelId(model.id)}
                className={`group bg-white dark:bg-[#1e1f20] rounded-2xl border shadow-sm hover:shadow-md p-4 transition cursor-pointer flex flex-col gap-3 ${
                  activeHolds.length > 0
                    ? 'border-rose-300 dark:border-rose-700/80 hover:border-rose-500 dark:hover:border-rose-500'
                    : 'border-slate-200 dark:border-[#3c4043] hover:border-indigo-400 dark:hover:border-indigo-500/60'
                }`}
              >
                {activeHolds.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800/70 text-rose-700 dark:text-rose-300 text-[11px] font-black">
                    <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">
                      متوقف عند: {activeHolds[0].display_gate_label}
                      {activeHolds.length > 1
                        ? ` (+${toLatinDigits(activeHolds.length - 1)} إيقاف آخر)`
                        : ''}
                    </span>
                  </div>
                )}
                <div className="flex items-start gap-3">
                  <div className="w-16 h-16 rounded-xl border border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] p-1 shrink-0 overflow-hidden flex items-center justify-center">
                    <ThumbImage
                      src={model.image}
                      thumbSrc={model.image_thumb}
                      alt={model.model_code}
                      placeholderVariant="model"
                      compactPlaceholder
                      className="w-full h-full object-contain rounded-lg"
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="font-black text-base text-slate-900 dark:text-[#e3e3e3] truncate group-hover:text-indigo-600 dark:group-hover:text-indigo-400 transition">
                        {model.model_code}
                      </h3>
                      <span
                        className={`shrink-0 px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${
                          item.completed
                            ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                            : 'bg-indigo-50 dark:bg-indigo-950/40 text-indigo-800 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800/60'
                        }`}
                      >
                        {model.status || 'تصميم'}
                      </span>
                    </div>
                    <p className="text-xs text-slate-600 dark:text-[#9aa0a6] font-semibold truncate mt-0.5">
                      {model.model_type || 'بدون نوع'}
                      {sizeDef ? ` • ${sizeDef.name}` : ''}
                    </p>
                    <div className="flex flex-wrap gap-1 mt-1.5">
                      {model.routing_mode === 'custom' && model.routing_live_tracker && model.routing_live_tracker.total_pieces > 0 ? (
                        <span className="px-2 py-0.5 rounded-md bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60 text-[10px] font-black">
                          خط سير ديناميكي • {fmtInt(model.routing_live_tracker.total_pieces)} قطعة ({fmtInt(model.routing_live_tracker.overall_progress_pct)}%)
                        </span>
                      ) : (
                        parts.map((part) => (
                          <span
                            key={part}
                            className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#c4c7c5] text-[10px] font-bold"
                          >
                            {PART_EMOJI[part]} {getPartLabel(part)}
                          </span>
                        ))
                      )}
                    </div>
                  </div>
                </div>

                {/* Full Group & Sub-Piece Live Breakdown for Dynamic Routing Models */}
                {model.routing_mode === 'custom' &&
                  model.routing_live_tracker &&
                  model.routing_live_tracker.total_pieces > 0 && (
                    <ModelRoutingCardGroupsBreakdown model={model} />
                  )}

                {/* Quick metrics */}
                <div className="grid grid-cols-3 gap-1.5 text-center">
                  <div className="rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-100 dark:border-[#3c4043] py-1.5 px-1">
                    <span className="block text-[9px] font-bold text-slate-400">المستهدف</span>
                    <strong className="text-xs font-black text-slate-800 dark:text-[#e3e3e3] tabular-nums">
                      {fmtInt(model.target_cut_quantity)}
                    </strong>
                  </div>
                  <div className="rounded-xl bg-blue-50/70 dark:bg-blue-950/40 border border-blue-100 dark:border-blue-800/60 py-1.5 px-1">
                    <span className="block text-[9px] font-bold text-blue-600 dark:text-blue-400">المقصوص</span>
                    <strong className="text-xs font-black text-blue-800 dark:text-blue-200 tabular-nums">
                      {fmtInt(totalCut)}
                    </strong>
                  </div>
                  <div
                    className={`rounded-xl border py-1.5 px-1 ${
                      totalShortage > 0
                        ? 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800/60 text-rose-700 dark:text-rose-300'
                        : 'bg-emerald-50/70 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800/60 text-emerald-700 dark:text-emerald-300'
                    }`}
                  >
                    <span className="block text-[9px] font-bold">العجز / الهالك</span>
                    <strong className="text-xs font-black tabular-nums">
                      {totalShortage > 0 ? fmtInt(totalShortage) : '0'}
                    </strong>
                  </div>
                </div>

                {/* Workshops & Ambalage status */}
                <div className="space-y-1.5 pt-1 border-t border-slate-100 dark:border-[#3c4043] text-[11px]">
                  <p className="text-slate-500 dark:text-[#9aa0a6] truncate">
                    <span className="font-bold text-slate-700 dark:text-[#e3e3e3]">الورش: </span>
                    {workshopNames.length ? workshopNames.join(' • ') : 'لم تُحدد بعد'}
                  </p>
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                          photoDone
                            ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                            : 'bg-slate-50 dark:bg-[#28292c] text-slate-500 dark:text-[#9aa0a6] border-slate-200 dark:border-[#3c4043]'
                        }`}
                      >
                        <Camera className="w-3 h-3" />
                        {photoDone ? 'تم التصوير' : 'لم يُصوّر'}
                      </span>
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                          cardsDone
                            ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                            : 'bg-slate-50 dark:bg-[#28292c] text-slate-500 dark:text-[#9aa0a6] border-slate-200 dark:border-[#3c4043]'
                        }`}
                      >
                        <Tag className="w-3 h-3" />
                        {cardsDone ? 'الكارت جاهز' : 'بدون كارت'}
                      </span>
                    </div>
                    <span className="text-[11px] font-black text-indigo-600 dark:text-indigo-400 group-hover:translate-x-[-2px] transition">
                      فتح البطاقة ←
                    </span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Detailed Model Sheet Modal */}
      {selectedSummary && (() => {
        const { model, parts, mCuts, mPrint, mSewing, mQc, mFin, mAsm, mReq } = selectedSummary;
        const sizeDef = sizeDefs.find((s) => s.id === model.size_category_id);
        const sizes = getModelSizeList(model.id);
        const colors = getModelColorList(model.id);
        const modelReqs = requirements.filter((r) => r.model_id === model.id);
        const mAccessories =
          modelAccessories.filter((a) => a.model_id === model.id).length > 0
            ? modelAccessories.filter((a) => a.model_id === model.id)
            : model.accessories || [];
        const expectedSets = modelPackagingPieces(model);
        const packRec = mAsm.find((r) => r.stage === 'packaging');
        const destRec = mAsm.find((r) => r.stage === 'dest');
        const ironingRecs = mAsm.filter((r) => r.stage === 'ironing');

        const sentPhoto = mReq?.steps?.sent_to_photo || mReq?.sent_to_photo_date;
        const recvPhoto = mReq?.steps?.received_from_photo || mReq?.received_from_photo_date;
        const sentCards = mReq?.steps?.sent_to_print_cards || mReq?.sent_to_print_cards_date;
        const recvCards = mReq?.steps?.received_printed_cards || mReq?.received_printed_cards_date;

        return (
          <div
            className="fixed inset-0 z-50 bg-slate-900/65 dark:bg-black/75 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4"
            onClick={closeSelectedModel}
          >
            <div
              className="bg-white dark:bg-[#1e1f20] rounded-2xl w-full max-w-5xl max-h-[92vh] flex flex-col overflow-hidden shadow-2xl border border-slate-200 dark:border-[#3c4043] animate-in fade-in zoom-in-95 duration-150"
              dir="rtl"
              onClick={(e) => e.stopPropagation()}
            >
              {/* Modal sticky top bar */}
              <div className="px-5 py-4 bg-white dark:bg-[#1e1f20] border-b border-slate-200 dark:border-[#3c4043] text-slate-900 dark:text-[#e3e3e3] flex flex-wrap items-center justify-between gap-3 shrink-0">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-10 h-10 rounded-xl bg-indigo-50 dark:bg-indigo-950/50 border border-indigo-200 dark:border-indigo-800/60 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
                    <FileText className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <h2 className="text-base font-black text-slate-900 dark:text-[#e3e3e3] truncate">
                      بطاقة الموديل الشاملة — {model.model_code}
                    </h2>
                    <p className="text-xs text-slate-600 dark:text-[#9aa0a6] font-semibold truncate">
                      {model.model_type || 'بدون نوع'} • {sizeDef?.name || 'فئة مقاس غير محددة'} •{' '}
                      {model.status}
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handlePrintSelectedQr}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-800 dark:text-[#e3e3e3] hover:bg-slate-50 dark:hover:bg-[#333539] text-xs font-black shadow-sm transition cursor-pointer"
                    title="طباعة ملصق QR للموديل"
                  >
                    <QrCode className="w-4 h-4 text-indigo-600 dark:text-[#8ab4f8]" />
                    <span>طباعة QR الموديل</span>
                  </button>
                  <button
                    type="button"
                    onClick={handlePrintSelected}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-800 dark:text-[#e3e3e3] hover:bg-slate-50 dark:hover:bg-[#323438] text-xs font-black shadow-sm transition cursor-pointer"
                  >
                    <Printer className="w-4 h-4" />
                    <span>طباعة بطاقة الموديل</span>
                  </button>
                  <button
                    type="button"
                    onClick={closeSelectedModel}
                    className="p-2 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] transition cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {/* Scrollable Master Sheet Body */}
              <div className="p-5 overflow-y-auto space-y-5 flex-1 bg-slate-50 dark:bg-black/75">
                {/* Active Model Stage Gate Holds Banner */}
                {(model.active_stage_holds?.length || 0) > 0 && (
                  <section className="rounded-2xl bg-rose-50 dark:bg-rose-950/50 border-2 border-rose-300 dark:border-rose-700/80 p-4 space-y-2.5 shadow-sm">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-2 text-rose-800 dark:text-rose-200 font-black text-sm">
                        <ShieldAlert className="w-5 h-5 text-rose-600 dark:text-rose-400 shrink-0" />
                        <span>
                          تنبيه: الموديل موقوف حالياً عن التقدم ({toLatinDigits(model.active_stage_holds?.length || 0)})
                        </span>
                      </div>
                      <span className="px-2.5 py-0.5 rounded-full bg-rose-600 text-white text-[10px] font-black">
                        حاجز مرحلة نشط
                      </span>
                    </div>
                    <div className="space-y-2">
                      {(model.active_stage_holds || []).map((hold) => (
                        <div
                          key={hold.id}
                          className="rounded-xl bg-white/90 dark:bg-[#1e1f20] border border-rose-200 dark:border-rose-800/60 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                        >
                          <div className="space-y-0.5 min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="px-2 py-0.5 rounded-md bg-rose-100 dark:bg-rose-900/50 text-rose-800 dark:text-rose-200 text-[11px] font-black">
                                ⛔ متوقف عند: {hold.display_gate_label}
                              </span>
                              <span className="font-black text-slate-900 dark:text-[#e3e3e3]">
                                {hold.title}
                              </span>
                            </div>
                            <p className="text-[11px] text-slate-600 dark:text-[#9aa0a6]">
                              موكلة إلى: <strong className="text-slate-800 dark:text-[#e3e3e3]">{hold.assignee_name}</strong>
                              {' • '}
                              بواسطة: <strong className="text-slate-800 dark:text-[#e3e3e3]">{hold.created_by_name}</strong>
                              {hold.status === 'pending_approval'
                                ? ' • بانتظار موافقة الموكِّل لفك الإيقاف'
                                : hold.requires_manager_approval
                                ? ' • يتطلب موافقة الموكِّل بعد الإتمام'
                                : ''}
                            </p>
                          </div>
                          {hold.due_date && (
                            <span className="text-[11px] font-mono font-bold text-rose-700 dark:text-rose-300 shrink-0">
                              الموعد: {toLatinDigits(hold.due_date)}
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  </section>
                )}

                {/* 1. Header Card */}
                <section className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] p-4 shadow-sm">
                  <div className="flex flex-col sm:flex-row gap-4">
                    <div className="w-28 h-28 rounded-xl border border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] p-1.5 shrink-0 flex items-center justify-center mx-auto sm:mx-0">
                      <ZoomableImage
                        src={model.image}
                        thumbSrc={model.image_thumb}
                        alt={model.model_code}
                        downloadName={`${model.model_code}.jpg`}
                        className="w-full h-full object-contain"
                      />
                    </div>
                    <div className="flex-1 grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs">
                      <div className="rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-100 dark:border-[#3c4043] p-2.5">
                        <span className="block text-[10px] font-bold text-slate-400">كود الموديل</span>
                        <strong className="text-sm font-black text-slate-900 dark:text-[#e3e3e3]">{model.model_code}</strong>
                      </div>
                      <div className="rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-100 dark:border-[#3c4043] p-2.5">
                        <span className="block text-[10px] font-bold text-slate-400">النوع / الاسم</span>
                        <strong className="font-bold text-slate-800 dark:text-[#e3e3e3]">{model.model_type || '—'}</strong>
                      </div>
                      <div className="rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-100 dark:border-[#3c4043] p-2.5">
                        <span className="block text-[10px] font-bold text-slate-400">فئة المقاسات</span>
                        <strong className="font-bold text-slate-800 dark:text-[#e3e3e3]">{sizeDef?.name || '—'}</strong>
                      </div>
                      <div className="rounded-xl bg-indigo-50/70 dark:bg-indigo-950/40 border border-indigo-100 dark:border-indigo-800/60 p-2.5">
                        <span className="block text-[10px] font-bold text-indigo-600 dark:text-indigo-400">الكمية المستهدفة</span>
                        <strong className="text-sm font-black text-indigo-900 dark:text-indigo-200 tabular-nums">
                          {fmtInt(model.target_cut_quantity)} طقم
                        </strong>
                      </div>
                      <div className="rounded-xl bg-blue-50/70 dark:bg-blue-950/40 border border-blue-100 dark:border-blue-800/60 p-2.5">
                        <span className="block text-[10px] font-bold text-blue-600 dark:text-blue-400">إجمالي المقصوص</span>
                        <strong className="text-sm font-black text-blue-900 dark:text-blue-200 tabular-nums">
                          {fmtInt(selectedSummary.totalCut)} قطعة
                        </strong>
                      </div>
                      <div className="rounded-xl bg-violet-50/70 dark:bg-violet-950/40 border border-violet-100 dark:border-violet-800/60 p-2.5">
                        <span className="block text-[10px] font-bold text-violet-600 dark:text-violet-400">الحالة الحالية</span>
                        <strong className="font-black text-violet-900 dark:text-violet-200">{model.status || '—'}</strong>
                      </div>
                    </div>
                    <div className="flex flex-col items-center justify-center shrink-0 mx-auto sm:mx-0">
                      <ModelQrCodeBadge modelId={model.id} modelCode={model.model_code} size={90} />
                    </div>
                  </div>
                  {(sizes.length > 0 || colors.length > 0) && (
                    <div className="mt-3 pt-3 border-t border-slate-100 dark:border-[#3c4043] flex flex-wrap gap-4 text-[11px]">
                      <div>
                        <span className="font-bold text-slate-500 dark:text-[#9aa0a6] me-1.5">المقاسات:</span>
                        {sizes.length ? (
                          sizes.map((s) => (
                            <span
                              key={s}
                              className="inline-block me-1 px-2 py-0.5 rounded-md bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] font-bold"
                            >
                              {s}
                            </span>
                          ))
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </div>
                      <div>
                        <span className="font-bold text-slate-500 dark:text-[#9aa0a6] me-1.5">الألوان:</span>
                        {colors.length ? (
                          colors.map((c) => (
                            <span
                              key={c}
                              className="inline-block me-1 px-2 py-0.5 rounded-md bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] font-bold"
                            >
                              {c}
                            </span>
                          ))
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </div>
                    </div>
                  )}

                  {/* المرحلة الحالية لكل قطعة + أزرار الانتقال السريع (للموديلات التقليدية؛ الموديلات الديناميكية تعرض تفصيل المجموعات والقطع الفرعية أدناه) */}
                  {model.routing_mode !== 'custom' && (() => {
                    const partStages = getPartStages(model.id);
                    return (
                      <div className="mt-3 pt-3 border-t border-slate-100 dark:border-[#3c4043]">
                        <p className="text-[11px] font-black text-slate-600 dark:text-[#c4c7c5] mb-2">
                          المرحلة الحالية لكل قطعة والانتقال السريع:
                        </p>
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                          {parts.map((part) => {
                            const effectiveStage = resolveEffectivePartStage(
                              model,
                              part,
                              partStages
                            );
                            const target = getPartStageNavigationTarget(effectiveStage);
                            const canJump =
                              Boolean(onNavigateToStage) &&
                              (target.permissionSection === 'assembly_packaging'
                                ? hasAssemblyPackagingAccess()
                                : hasPermission(target.permissionSection));

                            return (
                              <div
                                key={part}
                                className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 dark:border-[#3c4043] bg-slate-50/70 dark:bg-[#28292c] px-3 py-2"
                              >
                                <div className="min-w-0">
                                  <span className="block text-xs font-black text-slate-800 dark:text-[#e3e3e3]">
                                    {PART_EMOJI[part]} {getPartLabel(part)}
                                  </span>
                                  <span
                                    className={`mt-1 inline-flex items-center rounded-md border px-2 py-0.5 text-[10px] font-bold ${target.badgeClass}`}
                                  >
                                    {target.stageLabel}
                                  </span>
                                </div>
                                {canJump && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      closeSelectedModel();
                                      onNavigateToStage?.(
                                        target.tab,
                                        target.subTab,
                                        target.passModelId ? model.id : undefined
                                      );
                                    }}
                                    className={`inline-flex shrink-0 items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-bold shadow-xs transition cursor-pointer ${target.buttonClass}`}
                                    title={`الانتقال المباشر إلى ${target.sectionLabel}`}
                                  >
                                    <span>{target.sectionLabel}</span>
                                    <ArrowUpLeft className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })()}
                </section>

                {/* Dynamic Routing Live Tracker (موقف المجموعات وكل قطعة فرعية + الورشة النشطة + التجميع للمكن) */}
                {model.routing_mode === 'custom' && (
                  <ModelRoutingLiveTrackerPanel
                    model={model}
                    onNavigateToStage={onNavigateToStage}
                    canAccessStage={(sec) =>
                      sec === 'assembly_packaging'
                        ? hasAssemblyPackagingAccess()
                        : hasPermission(sec as any)
                    }
                    onBeforeNavigate={closeSelectedModel}
                  />
                )}

                {/* 2. Cutting & Fabric */}
                <section className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] p-4 shadow-sm space-y-3">
                  <h3 className="text-sm font-black text-slate-800 dark:text-[#e3e3e3] flex items-center gap-2">
                    <Scissors className="w-4 h-4 text-rose-600 dark:text-rose-400" />
                    <span>
                      {model.routing_mode === 'custom'
                        ? '1. القص والقماش (مقسّم حسب وحدات / مجموعات خط السير)'
                        : '1. القص والقماش (مقسّم حسب القطعة)'}
                    </span>
                  </h3>
                  {model.routing_mode === 'custom' &&
                  Array.isArray(model.routing_cutting_units) &&
                  model.routing_cutting_units.length > 0 ? (
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                      {model.routing_cutting_units.map((unit) => (
                        <div
                          key={unit.unit_key}
                          className="rounded-xl border border-slate-200 dark:border-[#3c4043] bg-slate-50/70 dark:bg-[#28292c] p-3 space-y-1.5 text-xs"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-black text-slate-800 dark:text-[#e3e3e3]">
                              {unit.name}
                            </span>
                            <span className="px-2 py-0.5 rounded-full bg-rose-100 dark:bg-rose-950/50 text-rose-800 dark:text-rose-300 font-black tabular-nums">
                              {fmtInt(unit.cut_pieces)} قطعة
                            </span>
                          </div>
                          {unit.piece_names.length > 0 && (
                            <div className="flex flex-wrap gap-1">
                              {unit.piece_names.map((pn) => (
                                <span
                                  key={pn}
                                  className="px-1.5 py-0.5 rounded bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] text-[10px] font-bold text-slate-700 dark:text-[#e3e3e3]"
                                >
                                  {pn}
                                </span>
                              ))}
                            </div>
                          )}
                          <p className="text-[11px] text-slate-500 dark:text-[#9aa0a6]">
                            الفرشات: <strong className="font-mono text-slate-800 dark:text-[#e3e3e3]">{fmtInt(unit.spreads_count)}</strong>
                            {' • '}
                            {unit.is_cutting_completed ? '✅ اكتمل القص' : '⏳ قيد القص'}
                          </p>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                      {parts.map((part) => {
                        const partCuts = mCuts.filter(
                          (r) =>
                            ((r.part_type || r.part || 'shirt') as string) === part && !r.is_sub_cut
                        );
                        const cutQty =
                          Number(model.cut_summary?.[part] || 0) ||
                          partCuts.reduce(
                            (s, r) => s + Number(r.pieces_count || r.cut_pieces || 0),
                            0
                          );
                        const layers = partCuts.reduce((s, r) => s + Number(r.layers_count || 0), 0);
                        const weight = partCuts.reduce((s, r) => s + Number(r.layer_weight || 0), 0);
                        const lastDate = partCuts[partCuts.length - 1]?.created_at || model.cut_at;
                        return (
                          <div
                            key={part}
                            className="rounded-xl border border-slate-200 dark:border-[#3c4043] bg-slate-50/70 dark:bg-[#28292c] p-3 space-y-1 text-xs"
                          >
                            <div className="flex items-center justify-between">
                              <span className="font-black text-slate-800 dark:text-[#e3e3e3]">
                                {PART_EMOJI[part]} {getPartLabel(part)}
                              </span>
                              <span className="px-2 py-0.5 rounded-full bg-rose-100 dark:bg-rose-950/50 text-rose-800 dark:text-rose-300 font-black tabular-nums">
                                {fmtInt(cutQty)} قطعة
                              </span>
                            </div>
                            <p className="text-[11px] text-slate-500 dark:text-[#9aa0a6]">
                              راقات: <strong className="text-slate-800 dark:text-[#e3e3e3]">{fmtInt(layers)}</strong>
                              {weight > 0 ? ` • وزن: ${fmtNum(weight)} كجم` : ''}
                            </p>
                            <p className="text-[11px] text-slate-500 dark:text-[#9aa0a6]">
                              تاريخ القص: <span className="font-mono">{fmtDate(lastDate)}</span>
                            </p>
                          </div>
                        );
                      })}
                    </div>
                  )}
                  <div className="rounded-xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 px-3 py-2 text-xs text-amber-900 dark:text-amber-200">
                    <strong className="me-1">ملخص القماش:</strong>
                    {modelReqs.length > 0 ? (
                      modelReqs
                        .map((req) => {
                          const fc = fabricColors.find((c) => c.id === req.color_id);
                          const fab = fc ? fabrics.find((f) => f.id === fc.fabric_id) : undefined;
                          const qty = Number(req.required_quantity ?? req.planned_quantity ?? 0);
                          return `${fab?.name || 'قماش'}${fc ? ` (${fc.color_name})` : ''}: ${fmtNum(qty)} ${fab?.unit || ''}`;
                        })
                        .join(' • ')
                    ) : model.withdrawn_fabric_qty ? (
                      <span>إجمالي المسحوب من مخزن القماش: {fmtNum(model.withdrawn_fabric_qty)}</span>
                    ) : (
                      <span className="text-amber-700 dark:text-amber-300">لا توجد بيانات صرف قماش مسجّلة بعد.</span>
                    )}
                  </div>
                </section>

                {/* 3. Print / Embroidery */}
                <section className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] p-4 shadow-sm space-y-3">
                  <h3 className="text-sm font-black text-slate-800 dark:text-[#e3e3e3] flex items-center gap-2">
                    <Layers className="w-4 h-4 text-teal-600 dark:text-teal-400" />
                    <span>2. المطابع والتطريز (انطبع فين — لكل قطعة)</span>
                  </h3>
                  {mPrint.length === 0 ? (
                    <p className="text-xs text-slate-400">
                      لا توجد تشغيلات مطابع أو تطريز مسجّلة لهذا الموديل.
                    </p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="border-b border-slate-200 dark:border-[#3c4043] text-slate-500 dark:text-[#9aa0a6]">
                            <th className="py-2 text-right">القطعة</th>
                            <th className="py-2 text-right">المطبعة / الورشة</th>
                            <th className="py-2 text-center">المرسل</th>
                            <th className="py-2 text-center">المستلم</th>
                            <th className="py-2 text-center">العجز</th>
                            <th className="py-2 text-center">تاريخ الإرسال</th>
                            <th className="py-2 text-center">تاريخ الاستلام</th>
                            <th className="py-2 text-center">الحالة</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-[#3c4043]/70">
                          {mPrint.map((d) => {
                            const sent = Number(d.pieces_count || 0);
                            const isFinalReceived = d.status === 'تم الاستلام بالمصنع';
                            const rec = isFinalReceived
                              ? Number(d.received_pieces ?? sent)
                              : Number(d.received_pieces || 0);
                            const shortage = isFinalReceived ? Math.max(0, sent - rec) : null;
                            return (
                              <tr key={d.id}>
                                <td className="py-2 font-bold text-slate-800 dark:text-[#e3e3e3]">
                                  {d.routing_piece_name || d.piece_label || getPartLabel(d.piece_type || 'shirt')}
                                  {Number(d.cycle_number || 1) > 1 ? ` (دورة ${d.cycle_number})` : ''}
                                </td>
                                <td className="py-2 font-bold text-teal-800 dark:text-teal-300">{d.shop_name}</td>
                                <td className="py-2 text-center tabular-nums text-slate-800 dark:text-[#e3e3e3]">{fmtInt(sent)}</td>
                                <td className="py-2 text-center tabular-nums text-emerald-700 dark:text-emerald-400 font-bold">
                                  {fmtInt(rec)}
                                </td>
                                <td
                                  className={`py-2 text-center tabular-nums font-black ${
                                    shortage === null
                                      ? 'text-slate-400'
                                      : shortage > 0
                                      ? 'text-rose-600 dark:text-rose-400'
                                      : 'text-emerald-600 dark:text-emerald-400'
                                  }`}
                                >
                                  {shortage === null ? '—' : fmtInt(shortage)}
                                </td>
                                <td className="py-2 text-center font-mono text-slate-500 dark:text-[#9aa0a6]">
                                  {fmtDate(d.dispatched_at)}
                                </td>
                                <td className="py-2 text-center font-mono text-slate-500 dark:text-[#9aa0a6]">
                                  {fmtDate(d.received_at || d.expected_delivery_date)}
                                </td>
                                <td className="py-2 text-center">
                                  <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] font-bold text-[10px]">
                                    {d.status}
                                  </span>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>

                {/* 3b. Accessories & Sewing Readiness Confirmation */}
                <section className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] p-4 shadow-sm space-y-3">
                  <h3 className="text-sm font-black text-slate-800 dark:text-[#e3e3e3] flex items-center gap-2">
                    <Sparkles className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                    <span>الإكسسوارات وجاهزية الدخول للمكن ({toLatinDigits(mAccessories.length)})</span>
                  </h3>

                  <AccessoriesReadinessBanner
                    model={model}
                    accessories={mAccessories}
                    canConfirm={canConfirmAccessoriesReady()}
                    onToggle={toggleModelAccessoriesReady}
                  />

                  {mAccessories.length > 0 && (
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="border-b border-slate-200 dark:border-[#3c4043] text-slate-500 dark:text-[#9aa0a6]">
                            <th className="py-2 text-right">الإكسسوار</th>
                            <th className="py-2 text-center">القطعة</th>
                            <th className="py-2 text-center">المطلوب</th>
                            <th className="py-2 text-center">المصروف</th>
                            <th className="py-2 text-center">الحالة</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-[#3c4043]/70">
                          {mAccessories.map((acc) => (
                            <tr key={acc.id}>
                              <td className="py-2 font-bold text-slate-800 dark:text-[#e3e3e3]">
                                {acc.accessory_name || acc.accessory_code || '—'}
                              </td>
                              <td className="py-2 text-center text-slate-600 dark:text-[#c4c7c5]">
                                {getPartLabel((acc.target_type as GarmentPart) || 'shirt')}
                              </td>
                              <td className="py-2 text-center tabular-nums font-bold text-slate-800 dark:text-[#e3e3e3]">
                                {fmtNum(acc.planned_quantity)} {acc.unit || ''}
                              </td>
                              <td className="py-2 text-center tabular-nums font-bold text-emerald-700 dark:text-emerald-400">
                                {fmtNum(acc.issued_quantity)} {acc.unit || ''}
                              </td>
                              <td className="py-2 text-center">
                                <span
                                  className={`px-2 py-0.5 rounded-full text-[10px] font-black ${
                                    acc.is_issued
                                      ? 'bg-emerald-100 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300'
                                      : 'bg-amber-100 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300'
                                  }`}
                                >
                                  {acc.is_issued ? 'تم الصرف ✓' : 'غير مصروف'}
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>

                {/* 4. Sewing */}
                <section className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] p-4 shadow-sm space-y-3">
                  <h3 className="text-sm font-black text-slate-800 dark:text-[#e3e3e3] flex items-center gap-2">
                    <Shirt className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                    <span>3. المكن والخياطة (لكل قطعة)</span>
                  </h3>
                  {mSewing.length === 0 ? (
                    <p className="text-xs text-slate-400">
                      لا توجد تشغيلات مكن أو خياطة مسجّلة لهذا الموديل.
                    </p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="border-b border-slate-200 dark:border-[#3c4043] text-slate-500 dark:text-[#9aa0a6]">
                            <th className="py-2 text-right">القطعة</th>
                            <th className="py-2 text-right">ورشة المكن</th>
                            <th className="py-2 text-center">المرسل</th>
                            <th className="py-2 text-center">المستلم</th>
                            <th className="py-2 text-center">العجز</th>
                            <th className="py-2 text-center">تاريخ الإرسال</th>
                            <th className="py-2 text-center">تاريخ الاستلام</th>
                            <th className="py-2 text-center">الحالة</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-[#3c4043]/70">
                          {mSewing.map((d) => {
                            const sent = Number(d.pieces_count || 0);
                            const isFinalReceived = d.status === 'تم الاستلام';
                            const rec = isFinalReceived
                              ? Number(d.received_pieces ?? sent)
                              : Number(d.received_pieces || 0);
                            const shortage = isFinalReceived ? Math.max(0, sent - rec) : null;
                            return (
                              <tr key={d.id}>
                                <td className="py-2 font-bold text-slate-800 dark:text-[#e3e3e3]">
                                  {d.routing_group_name || d.routing_piece_name || d.piece_label || getPartLabel(d.piece_type || 'shirt')}
                                </td>
                                <td className="py-2 font-bold text-emerald-800 dark:text-emerald-300">
                                  {d.workshop_name}
                                </td>
                                <td className="py-2 text-center tabular-nums text-slate-800 dark:text-[#e3e3e3]">{fmtInt(sent)}</td>
                                <td className="py-2 text-center tabular-nums text-emerald-700 dark:text-emerald-400 font-bold">
                                  {fmtInt(rec)}
                                </td>
                                <td
                                  className={`py-2 text-center tabular-nums font-black ${
                                    shortage === null
                                      ? 'text-slate-400'
                                      : shortage > 0
                                      ? 'text-rose-600 dark:text-rose-400'
                                      : 'text-emerald-600 dark:text-emerald-400'
                                  }`}
                                >
                                  {shortage === null ? '—' : fmtInt(shortage)}
                                </td>
                                <td className="py-2 text-center font-mono text-slate-500 dark:text-[#9aa0a6]">
                                  {fmtDate(d.dispatched_at)}
                                </td>
                                <td className="py-2 text-center font-mono text-slate-500 dark:text-[#9aa0a6]">
                                  {fmtDate(d.received_at || d.expected_delivery_date)}
                                </td>
                                <td className="py-2 text-center">
                                  <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] font-bold text-[10px]">
                                    {d.status}
                                  </span>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>

                {/* 5. QC & Defects */}
                <section className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] p-4 shadow-sm space-y-3">
                  <h3 className="text-sm font-black text-slate-800 dark:text-[#e3e3e3] flex items-center gap-2">
                    <ClipboardCheck className="w-4 h-4 text-purple-600 dark:text-purple-400" />
                    <span>4. الفرز والجودة والهوالك (لكل مرحلة وقطعة)</span>
                  </h3>
                  {mQc.length === 0 ? (
                    <p className="text-xs text-slate-400">لا توجد سجلات فرز أو جودة مسجّلة بعد.</p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="border-b border-slate-200 dark:border-[#3c4043] text-slate-500 dark:text-[#9aa0a6]">
                            <th className="py-2 text-right">مرحلة الفرز</th>
                            <th className="py-2 text-right">القطعة</th>
                            <th className="py-2 text-center">السليم</th>
                            <th className="py-2 text-center">الهالك / العيوب</th>
                            <th className="py-2 text-center">العجز</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-[#3c4043]/70">
                          {model.routing_mode === 'custom' &&
                          mQc.some((q) => Boolean(q.routing_piece_id || q.routing_piece_name))
                            ? (() => {
                                const groupedQc = new Map<
                                  string,
                                  {
                                    stage: QCStageType;
                                    pieceLabel: string;
                                    cycle: number;
                                    good: number;
                                    defect: number;
                                    refCut: number;
                                  }
                                >();
                                mQc.forEach((q) => {
                                  const st = q.stage as QCStageType;
                                  const cyc = Number(q.cycle_number || 1);
                                  const pLabel =
                                    q.routing_piece_name ||
                                    getPartLabel((q.part_type || q.partType || 'shirt') as GarmentPart);
                                  const grpPrefix = q.routing_group_name ? `${q.routing_group_name} ← ` : '';
                                  const fullLabel = `${grpPrefix}${pLabel}`;
                                  const key = `${st}|${q.routing_piece_id || pLabel}|${cyc}`;
                                  const cur = groupedQc.get(key) || {
                                    stage: st,
                                    pieceLabel: fullLabel,
                                    cycle: cyc,
                                    good: 0,
                                    defect: 0,
                                    refCut: 0
                                  };
                                  cur.good += Number(q.good_qty ?? q.counted_pieces ?? 0);
                                  cur.defect += Number(q.defect_qty ?? q.defect_pieces ?? 0);
                                  cur.refCut += Number(q.pieces_cut || q.cut_pieces_ref || 0);
                                  groupedQc.set(key, cur);
                                });
                                return Array.from(groupedQc.entries()).map(([key, row]) => {
                                  const shortage =
                                    row.refCut > 0 ? Math.max(0, row.refCut - (row.good + row.defect)) : 0;
                                  return (
                                    <tr key={key}>
                                      <td className="py-2 font-bold text-slate-800 dark:text-[#e3e3e3]">
                                        {QC_STAGE_LABELS[row.stage] || row.stage}
                                        {row.cycle > 1 ? ` (دورة ${fmtInt(row.cycle)})` : ''}
                                      </td>
                                      <td className="py-2 font-bold text-slate-700 dark:text-[#c4c7c5]">
                                        {row.pieceLabel}
                                      </td>
                                      <td className="py-2 text-center font-black text-emerald-700 dark:text-emerald-400 tabular-nums">
                                        {fmtInt(row.good)}
                                      </td>
                                      <td
                                        className={`py-2 text-center font-bold tabular-nums ${
                                          row.defect > 0
                                            ? 'text-rose-600 dark:text-rose-400'
                                            : 'text-slate-500 dark:text-[#9aa0a6]'
                                        }`}
                                      >
                                        {fmtInt(row.defect)}
                                      </td>
                                      <td
                                        className={`py-2 text-center font-bold tabular-nums ${
                                          shortage > 0
                                            ? 'text-rose-600 dark:text-rose-400'
                                            : 'text-emerald-600 dark:text-emerald-400'
                                        }`}
                                      >
                                        {fmtInt(shortage)}
                                      </td>
                                    </tr>
                                  );
                                });
                              })()
                            : (['before_print', 'after_print', 'after_sewing'] as QCStageType[]).flatMap(
                                (stage) =>
                                  parts.map((part) => {
                                    const recs = mQc.filter(
                                      (q) =>
                                        q.stage === stage &&
                                        ((q.part_type || q.partType || 'shirt') as string) === part
                                    );
                                    if (!recs.length) return null;
                                    const good = recs.reduce(
                                      (s, r) => s + Number(r.good_qty ?? r.counted_pieces ?? 0),
                                      0
                                    );
                                    const defect = recs.reduce(
                                      (s, r) => s + Number(r.defect_qty ?? r.defect_pieces ?? 0),
                                      0
                                    );
                                    const refCut =
                                      Number(model.cut_summary?.[part] || 0) ||
                                      recs.reduce(
                                        (s, r) => s + Number(r.pieces_cut || r.cut_pieces_ref || 0),
                                        0
                                      );
                                    const shortage =
                                      refCut > 0 ? Math.max(0, refCut - (good + defect)) : 0;
                                    return (
                                      <tr key={`${stage}-${part}`}>
                                        <td className="py-2 font-bold text-slate-800 dark:text-[#e3e3e3]">
                                          {QC_STAGE_LABELS[stage]}
                                        </td>
                                        <td className="py-2 text-slate-700 dark:text-[#c4c7c5]">
                                          {getPartLabel(part)}
                                        </td>
                                        <td className="py-2 text-center font-black text-emerald-700 dark:text-emerald-400 tabular-nums">
                                          {fmtInt(good)}
                                        </td>
                                        <td
                                          className={`py-2 text-center font-bold tabular-nums ${
                                            defect > 0
                                              ? 'text-rose-600 dark:text-rose-400'
                                              : 'text-slate-500 dark:text-[#9aa0a6]'
                                          }`}
                                        >
                                          {fmtInt(defect)}
                                        </td>
                                        <td
                                          className={`py-2 text-center font-bold tabular-nums ${
                                            shortage > 0
                                              ? 'text-rose-600 dark:text-rose-400'
                                              : 'text-emerald-600 dark:text-emerald-400'
                                          }`}
                                        >
                                          {fmtInt(shortage)}
                                        </td>
                                      </tr>
                                    );
                                  })
                              )}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>

                {/* 6. Assembly & Packaging */}
                <section className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] p-4 shadow-sm space-y-3">
                  <h3 className="text-sm font-black text-slate-800 dark:text-[#e3e3e3] flex items-center gap-2">
                    <Package className="w-4 h-4 text-orange-600 dark:text-orange-400" />
                    <span>5. التشطيب والمكواة والتعبئة والدَست</span>
                  </h3>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                    {/* التشطيب */}
                    <div className="rounded-xl border border-purple-200 dark:border-purple-800/60 bg-purple-50/40 dark:bg-purple-950/30 p-3 space-y-1.5">
                      <div className="flex items-center gap-1.5 font-black text-purple-900 dark:text-purple-200">
                        <Sparkles className="w-4 h-4" /> التشطيب
                      </div>
                      {mFin.length ? (
                        mFin.map((rec) => (
                          <div
                            key={rec.id}
                            className="rounded-lg bg-white dark:bg-[#1e1f20] border border-purple-100 dark:border-purple-800/50 p-2 space-y-0.5"
                          >
                            <div className="flex justify-between font-bold text-slate-800 dark:text-[#e3e3e3]">
                              <span>{rec.piece_label || getPartLabel(rec.part_type)}</span>
                              <span className={rec.is_received ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'}>
                                {rec.is_received ? '✅ مكتمل' : '⏳ قيد التنفيذ'}
                              </span>
                            </div>
                            <p className="text-[11px] text-slate-600 dark:text-[#c4c7c5]">
                              الورشة: <strong>{rec.vendor_name || '—'}</strong>
                            </p>
                            <p className="text-[10px] font-mono text-slate-500 dark:text-[#9aa0a6]">
                              دخول: {fmtDate(rec.entry_date)} • خروج:{' '}
                              {fmtDate(rec.actual_exit_date || rec.expected_exit_date)}
                            </p>
                          </div>
                        ))
                      ) : (
                        <p className="text-[11px] text-slate-400">لم يبدأ بعد.</p>
                      )}
                    </div>

                    {/* المكواة */}
                    <div className="rounded-xl border border-rose-200 dark:border-rose-800/60 bg-rose-50/40 dark:bg-rose-950/30 p-3 space-y-1.5">
                      <div className="flex items-center gap-1.5 font-black text-rose-900 dark:text-rose-200">
                        <Flame className="w-4 h-4" /> المكواة
                      </div>
                      {ironingRecs.length ? (
                        ironingRecs.map((rec) => (
                          <div
                            key={rec.id}
                            className="rounded-lg bg-white dark:bg-[#1e1f20] border border-rose-100 dark:border-rose-800/50 p-2 space-y-0.5"
                          >
                            <div className="flex justify-between font-bold text-slate-800 dark:text-[#e3e3e3]">
                              <span>{rec.part_label || getPartLabel(rec.part_type || 'shirt')}</span>
                              <span className={rec.is_completed ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'}>
                                {rec.is_completed ? '✅ مكتمل' : '⏳ قيد التنفيذ'}
                              </span>
                            </div>
                            <p className="text-[11px] text-slate-600 dark:text-[#c4c7c5]">
                              الورشة: <strong>{rec.vendor_name || '—'}</strong>
                            </p>
                            <p className="text-[10px] font-mono text-slate-500 dark:text-[#9aa0a6]">
                              دخول: {fmtDate(rec.entry_date)} • خروج:{' '}
                              {fmtDate(rec.actual_exit_date || rec.expected_exit_date)}
                            </p>
                          </div>
                        ))
                      ) : (
                        <p className="text-[11px] text-slate-400">لم يبدأ بعد.</p>
                      )}
                    </div>

                    {/* التعبئة والتغليف */}
                    <div className="rounded-xl border border-emerald-200 dark:border-emerald-800/60 bg-emerald-50/40 dark:bg-emerald-950/30 p-3 space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="flex items-center gap-1.5 font-black text-emerald-900 dark:text-emerald-200">
                          <Package className="w-4 h-4" /> التعبئة والتغليف
                        </span>
                        {packRec?.materials_deducted && (
                          <span className="px-2 py-0.5 rounded-full bg-emerald-600 text-white text-[10px] font-bold">
                            خامات مخصومة ✓
                          </span>
                        )}
                      </div>
                      {packRec ? (
                        <>
                          <p className="text-[11px] text-slate-600 dark:text-[#c4c7c5]">
                            الورشة: <strong>{packRec.vendor_name || '—'}</strong> •{' '}
                            {packRec.is_completed ? '✅ مكتملة' : '⏳ قيد التنفيذ'}
                          </p>
                          <p className="text-[10px] font-mono text-slate-500 dark:text-[#9aa0a6]">
                            دخول: {fmtDate(packRec.entry_date)} • خروج:{' '}
                            {fmtDate(packRec.actual_exit_date || packRec.expected_exit_date)}
                          </p>
                        </>
                      ) : (
                        <p className="text-[11px] text-slate-400">لم يبدأ بعد.</p>
                      )}
                    </div>

                    {/* الدَست */}
                    <div className="rounded-xl border border-indigo-200 dark:border-indigo-800/60 bg-indigo-50/40 dark:bg-indigo-950/30 p-3 space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="flex items-center gap-1.5 font-black text-indigo-900 dark:text-indigo-200">
                          <PackageCheck className="w-4 h-4" /> الدَست
                        </span>
                        {destRec && (destRec.shortage_pieces || 0) > 0 && (
                          <span className="px-2 py-0.5 rounded-full bg-rose-600 text-white text-[10px] font-bold">
                            عجز {fmtInt(destRec.shortage_pieces)}
                          </span>
                        )}
                      </div>
                      {destRec ? (
                        <>
                          <p className="text-[11px] text-slate-600 dark:text-[#c4c7c5]">
                            الورشة: <strong>{destRec.vendor_name || '—'}</strong> •{' '}
                            {destRec.is_completed ? '✅ مكتمل' : '⏳ قيد التنفيذ'}
                          </p>
                          <p className="text-[11px] font-bold text-indigo-900 dark:text-indigo-200">
                            المتوقع: {fmtInt(destRec.expected_pieces || expectedSets)} • المنفذ:{' '}
                            {destRec.completed_pieces != null
                              ? fmtInt(destRec.completed_pieces)
                              : '—'}{' '}
                            • العجز:{' '}
                            <span
                              className={
                                (destRec.shortage_pieces || 0) > 0
                                  ? 'text-rose-600 dark:text-rose-400'
                                  : 'text-emerald-700 dark:text-emerald-400'
                              }
                            >
                              {fmtInt(destRec.shortage_pieces || 0)}
                            </span>
                          </p>
                          <p className="text-[10px] font-mono text-slate-500 dark:text-[#9aa0a6]">
                            دخول: {fmtDate(destRec.entry_date)} • خروج:{' '}
                            {fmtDate(destRec.actual_exit_date || destRec.expected_exit_date)}
                          </p>
                        </>
                      ) : (
                        <p className="text-[11px] text-slate-400">لم يبدأ بعد.</p>
                      )}
                    </div>
                  </div>
                </section>

                {/* 7. Packaging Requirements (Photography & Barcode/Card) */}
                <section className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] p-4 shadow-sm space-y-3">
                  <h3 className="text-sm font-black text-slate-800 dark:text-[#e3e3e3] flex items-center gap-2">
                    <Camera className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                    <span>6. متطلبات الأمبالاج (التصوير والباركود / الكارت)</span>
                  </h3>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                    <div
                      className={`rounded-xl border p-3 space-y-1.5 ${
                        recvPhoto
                          ? 'bg-emerald-50/60 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800/60'
                          : sentPhoto
                          ? 'bg-amber-50/60 dark:bg-amber-950/30 border-amber-200 dark:border-amber-800/60'
                          : 'bg-slate-50 dark:bg-[#28292c] border-slate-200 dark:border-[#3c4043]'
                      }`}
                    >
                      <div className="flex items-center justify-between font-black text-slate-900 dark:text-[#e3e3e3]">
                        <span className="flex items-center gap-1.5">
                          <Camera className="w-4 h-4" /> حالة التصوير
                        </span>
                        <span>
                          {recvPhoto
                            ? '✅ اتصور وتم الاستلام'
                            : sentPhoto
                            ? '⏳ في التصوير'
                            : '❌ لم يُصوّر بعد'}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-600 dark:text-[#c4c7c5] font-mono">
                        إرسال: {fmtDate(sentPhoto)} • استلام: {fmtDate(recvPhoto)}
                      </p>
                      <p className="text-[11px] font-bold text-slate-700 dark:text-[#e3e3e3]">
                        عينات التصوير — مرسل: {fmtInt(mReq?.photography_sent_qty || 0)} • مستلم:{' '}
                        {fmtInt(mReq?.photography_received_qty || 0)} • عجز:{' '}
                        <span
                          className={
                            Number(mReq?.photography_shortage || 0) > 0
                              ? 'text-rose-600 dark:text-rose-400 font-black'
                              : 'text-emerald-700 dark:text-emerald-400'
                          }
                        >
                          {fmtInt(mReq?.photography_shortage || 0)}
                        </span>
                      </p>
                    </div>

                    <div
                      className={`rounded-xl border p-3 space-y-1.5 ${
                        recvCards
                          ? 'bg-emerald-50/60 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800/60'
                          : sentCards
                          ? 'bg-amber-50/60 dark:bg-amber-950/30 border-amber-200 dark:border-amber-800/60'
                          : 'bg-slate-50 dark:bg-[#28292c] border-slate-200 dark:border-[#3c4043]'
                      }`}
                    >
                      <div className="flex items-center justify-between font-black text-slate-900 dark:text-[#e3e3e3]">
                        <span className="flex items-center gap-1.5">
                          <Tag className="w-4 h-4" /> حالة الباركود والكارت
                        </span>
                        <span>
                          {recvCards
                            ? '✅ اتعمل وتم الاستلام'
                            : sentCards
                            ? '⏳ جاري الطباعة'
                            : '❌ لم يُطبع بعد'}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-600 dark:text-[#c4c7c5] font-mono">
                        إرسال لطباعة الكروت: {fmtDate(sentCards)}
                      </p>
                      <p className="text-[11px] text-slate-600 dark:text-[#c4c7c5] font-mono">
                        استلام الكروت والباركود: {fmtDate(recvCards)}
                      </p>
                    </div>
                  </div>
                </section>

                {/* 8. ملاحظات وتايم لاين الموديل (Odoo Chatter) */}
                <section>
                  <ModelChatterPanel
                    modelId={model.id}
                    modelCode={model.model_code}
                    compact
                  />
                </section>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
};

export default UnifiedModelCardsView;
