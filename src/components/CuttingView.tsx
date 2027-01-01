import React, { useEffect, useMemo, useState } from 'react';
import { useApp } from '../context/AppContext';
import { Scissors, Lock, Search, Loader2, AlertTriangle, RefreshCw } from 'lucide-react';
import { CompletedModelsToggle, EndedModelBadge } from './CompletedModelsToggle';
import { currentStageLabel, stageBeyond } from '../utils/completedModels';
import { ZoomableImage } from './ZoomableImage';
import { SortBySelect, compareNatural, toTimestamp } from './SortBySelect';
import { DesignModel } from '../types';
import { toLatinDigits } from '../utils/latinDigits';

interface CuttingViewProps {
  onOpenCuttingDetails: (modelId: string) => void;
  initialModelId?: string;
  initialModelTrigger?: number;
  onClearInitialModel?: () => void;
}

type CuttingSortKey = 'newest' | 'oldest' | 'code_asc' | 'code_desc' | 'qty_desc' | 'qty_asc';

const CUTTING_SORT_OPTIONS: { value: CuttingSortKey; label: string }[] = [
  { value: 'newest', label: 'الأحدث أولاً' },
  { value: 'oldest', label: 'الأقدم أولاً' },
  { value: 'code_asc', label: 'الكود (تصاعدي)' },
  { value: 'code_desc', label: 'الكود (تنازلي)' },
  { value: 'qty_desc', label: 'الكمية (الأكثر أولاً)' },
  { value: 'qty_asc', label: 'الكمية (الأقل أولاً)' }
];

const DESIGN_STATUSES = ['مرحلة التصميم', 'تصميم'];

export const CuttingView: React.FC<CuttingViewProps> = ({
  onOpenCuttingDetails,
  initialModelId,
  initialModelTrigger,
  onClearInitialModel
}) => {
  const {
    models,
    getModelParts,
    getPartStages,
    canViewPreviousModels,
    isInitialStateLoading,
    stateLoadError,
    refreshState
  } = useApp();
  const [showCompleted, setShowCompleted] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [sortBy, setSortBy] = useState<CuttingSortKey>('newest');
  const effectiveShowCompleted = showCompleted && canViewPreviousModels();

  useEffect(() => {
    const key = String(initialModelId || '').trim();
    if (!key || !models.length) return;
    const matched = models.find(
      (m) =>
        !m.is_deleted &&
        (String(m.id) === key || String(m.model_code || '').trim() === key)
    );
    if (matched) {
      onClearInitialModel?.();
      onOpenCuttingDetails(matched.id);
    }
  }, [initialModelId, initialModelTrigger, models, onOpenCuttingDetails, onClearInitialModel]);

  const sortModels = (list: DesignModel[]): DesignModel[] =>
    [...list].sort((a, b) => {
      if (sortBy === 'code_asc') return compareNatural(a.model_code, b.model_code);
      if (sortBy === 'code_desc') return compareNatural(b.model_code, a.model_code);
      if (sortBy === 'qty_desc') return Number(b.target_cut_quantity || 0) - Number(a.target_cut_quantity || 0);
      if (sortBy === 'qty_asc') return Number(a.target_cut_quantity || 0) - Number(b.target_cut_quantity || 0);
      if (sortBy === 'oldest') return toTimestamp(a.created_at) - toTimestamp(b.created_at);
      return toTimestamp(b.created_at) - toTimestamp(a.created_at);
    });

  const isModelInCutting = (m: DesignModel): boolean => {
    if (m.routing_mode === 'custom') {
      const pieces = m.routing_pieces || m.routing_pieces_summary || [];
      if (pieces.length > 0) {
        return pieces.some(
          (p) => (p.current_stage_key || 'design') === 'cutting' || (p.current_stage_key || 'design') === 'design'
        );
      }
    }
    return getModelParts(m.id).some(
      (part) => (getPartStages(m.id)[part] || 'cutting') === 'cutting'
    );
  };

  const isModelPastCutting = (m: DesignModel): boolean => {
    if (m.routing_mode === 'custom') {
      const pieces = m.routing_pieces || m.routing_pieces_summary || [];
      if (pieces.length > 0) {
        return pieces.every(
          (p) => (p.current_stage_key || 'design') !== 'cutting' && (p.current_stage_key || 'design') !== 'design'
        );
      }
    }
    return getModelParts(m.id).every((part) =>
      stageBeyond(getPartStages(m.id)[part], 'cutting')
    );
  };

  // تظهر في قسم القص فقط الموديلات التي لديها قطعة واحدة على الأقل ما زالت في القص.
  const cuttingModels = useMemo(() => {
    const q = toLatinDigits(searchTerm).trim().toLowerCase();
    const list = models.filter(
      (m) =>
        !m.is_deleted &&
        !DESIGN_STATUSES.includes(m.status) &&
        isModelInCutting(m) &&
        (!q ||
          (m.model_code || '').toLowerCase().includes(q) ||
          (m.model_type || '').toLowerCase().includes(q))
    );
    return sortModels(list);
  }, [models, searchTerm, sortBy]);

  // الموديلات التي تجاوزت *جميع* قطعها مرحلة القص (منتهية من هذا القسم).
  const endedModels = useMemo(() => {
    const q = toLatinDigits(searchTerm).trim().toLowerCase();
    const list = models.filter(
      (m) =>
        !m.is_deleted &&
        !DESIGN_STATUSES.includes(m.status) &&
        isModelPastCutting(m) &&
        (!q ||
          (m.model_code || '').toLowerCase().includes(q) ||
          (m.model_type || '').toLowerCase().includes(q))
    );
    return sortModels(list);
  }, [models, searchTerm, sortBy]);

  return (
    <div className="space-y-6 min-w-0 overflow-x-hidden animate-in fade-in duration-200">
      {/* Header — Two-Row Standard Page Header */}
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0">
            <h2 className="text-2xl font-black text-rose-600 dark:text-rose-400 tracking-tight flex items-center gap-2">
              <span>✂️ قسم القص</span>
            </h2>
            <p className="text-slate-600 dark:text-[#9aa0a6] text-sm mt-0.5">
              الموديلات الجاهزة للقص والتي تم صرف قماشها وتخصيصها على بنك القص.
            </p>
          </div>
        </div>

        {/* Search & Filters Bar */}
        <div className="bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] rounded-2xl p-3 shadow-sm flex flex-wrap items-center gap-3 min-w-0 overflow-hidden">
          <div className="relative flex-1 min-w-0 sm:min-w-[180px]">
            <Search className="w-4 h-4 text-slate-400 dark:text-[#9aa0a6] absolute start-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="بحث بكود الموديل أو النوع..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full ps-9 pe-3 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] text-xs font-semibold focus:outline-hidden focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
            />
          </div>
          <SortBySelect
            value={sortBy}
            onChange={(v) => setSortBy(v as CuttingSortKey)}
            options={CUTTING_SORT_OPTIONS}
          />
          <CompletedModelsToggle
            enabled={effectiveShowCompleted}
            count={endedModels.length}
            onChange={setShowCompleted}
            tone="rose"
          />
        </div>
      </div>

      {/* Grid of Active Models in Cutting — hidden exclusively when viewing previous models */}
      {!effectiveShowCompleted && (
      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-6">
        {cuttingModels.length > 0 ? (
          cuttingModels.map((model) => (
            <div
              key={model.id}
              className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] shadow-sm hover:shadow-md hover:border-indigo-300 dark:hover:border-indigo-500/50 transition-all duration-200 overflow-hidden flex flex-col justify-between group"
            >
              <div className="h-56 w-full overflow-hidden bg-slate-50 dark:bg-[#28292c] relative">
                <ZoomableImage
                  src={model.image}
                  thumbSrc={model.image_thumb}
                  alt={model.model_code}
                  downloadName={`${model.model_code}.jpg`}
                  placeholderVariant="model"
                  className="w-full h-full object-contain bg-white dark:bg-[#28292c] group-hover:scale-105 transition-transform duration-300"
                />
                <span className="absolute top-3 end-3 px-3 py-1 rounded-full text-xs font-bold bg-rose-600 text-white shadow-xs">
                  على بنك القص
                </span>
              </div>

              <div className="p-5 text-center flex flex-col justify-between flex-grow">
                <div>
                  <h3 className="text-xl font-extrabold text-slate-900 dark:text-[#e3e3e3] mb-1">
                    موديل: {model.model_code}
                  </h3>
                  <p className="text-xs text-slate-600 dark:text-[#9aa0a6] font-semibold mb-4">
                    النوع: {model.model_type || 'غير محدد'}
                  </p>
                </div>

                <button
                  onClick={() => onOpenCuttingDetails(model.id)}
                  className="w-full py-2.5 px-4 rounded-full bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs transition shadow-sm cursor-pointer"
                >
                  تسجيل القص
                </button>
              </div>
            </div>
          ))
        ) : isInitialStateLoading && models.length === 0 ? (
          <>
            <div className="col-span-full flex items-center justify-center gap-2.5 py-4 text-indigo-700 dark:text-indigo-300 font-bold text-sm">
              <Loader2 className="w-5 h-5 animate-spin" />
              <span>جارٍ تحميل البيانات...</span>
            </div>
            {[0, 1, 2, 3].map((idx) => (
              <div
                key={idx}
                className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] overflow-hidden p-4 space-y-3 animate-pulse"
              >
                <div className="h-44 rounded-xl bg-slate-100 dark:bg-[#28292c]" />
                <div className="h-5 w-2/3 mx-auto rounded-lg bg-slate-100 dark:bg-[#28292c]" />
                <div className="h-9 w-full rounded-full bg-slate-100 dark:bg-[#28292c]" />
              </div>
            ))}
          </>
        ) : stateLoadError && models.length === 0 ? (
          <div className="col-span-full py-14 text-center bg-rose-50/70 dark:bg-rose-950/30 rounded-2xl border border-rose-200 dark:border-rose-800/60 shadow-sm p-8">
            <AlertTriangle className="w-11 h-11 mx-auto mb-2.5 text-rose-500 dark:text-rose-400" />
            <p className="font-extrabold text-rose-900 dark:text-rose-200 text-base">
              تعذر تحميل الموديلات من السيرفر
            </p>
            <p className="text-xs text-rose-700 dark:text-rose-300 mt-1 max-w-md mx-auto">
              {stateLoadError}
            </p>
            <button
              type="button"
              onClick={() => void refreshState()}
              className="mt-4 inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs shadow-sm transition cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>إعادة المحاولة</span>
            </button>
          </div>
        ) : (
          <div className="col-span-full py-16 text-center bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] shadow-sm p-8 text-slate-400">
            <Scissors className="w-12 h-12 mx-auto mb-2 text-rose-300 dark:text-rose-700" />
            <p className="font-bold text-slate-700 dark:text-[#e3e3e3] text-base">لا توجد طلبيات جاهزة للقص حالياً.</p>
            <p className="text-xs text-slate-400 dark:text-[#9aa0a6] mt-1">
              يتم تحويل الموديلات إلى هذا القسم تلقائياً بمجرد صرف أقمشتها من شاشة تفاصيل الموديل.
            </p>
          </div>
        )}
      </div>
      )}

      {/* Ended models in this section (exclusive view when "الموديلات السابقة" is ON) */}
      {effectiveShowCompleted && (
        <div className="space-y-4 pt-2">
          <div className="flex items-center gap-3">
            <span className="h-px flex-grow bg-slate-200 dark:bg-[#28292c]" />
            <h3 className="text-sm font-black text-slate-700 dark:text-[#c4c7c5] whitespace-nowrap">
              الموديلات السابقة / المنتهية من قسم القص ({endedModels.length})
            </h3>
            <span className="h-px flex-grow bg-slate-200 dark:bg-[#28292c]" />
          </div>

          {endedModels.length > 0 ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-6">
              {endedModels.map((model) => (
                <div
                  key={model.id}
                  className="bg-slate-50/90 dark:bg-[#1e1f20]/70 rounded-2xl border-2 border-dashed border-slate-300 dark:border-[#3c4043] shadow-sm overflow-hidden flex flex-col justify-between"
                >
                  <div className="h-44 w-full overflow-hidden bg-slate-100 dark:bg-[#28292c] relative">
                    <ZoomableImage
                      src={model.image}
                      thumbSrc={model.image_thumb}
                      alt={model.model_code}
                      downloadName={`${model.model_code}.jpg`}
                      placeholderVariant="model"
                      className="w-full h-full object-contain bg-white dark:bg-[#28292c] grayscale-[55%] opacity-90"
                    />
                    <span className="absolute top-3 end-3 px-2.5 py-1 rounded-full text-[10px] font-bold bg-slate-700 dark:bg-[#28292c] text-white dark:text-[#e3e3e3] border border-slate-600 dark:border-[#3c4043]">
                      {model.status}
                    </span>
                  </div>
                  <div className="p-4 space-y-2 text-center">
                    <EndedModelBadge currentStage={currentStageLabel(model)} />
                    <h3 className="text-lg font-extrabold text-slate-900 dark:text-[#e3e3e3]">
                      موديل: {model.model_code}
                    </h3>
                    <p className="text-xs text-slate-600 dark:text-[#9aa0a6] font-semibold">
                      النوع: {model.model_type || 'غير محدد'}
                    </p>
                    <div className="pt-1 space-y-1.5">
                      <div className="w-full py-2 px-4 rounded-full bg-slate-200 dark:bg-[#28292c] text-slate-600 dark:text-[#9aa0a6] border border-slate-300 dark:border-[#3c4043] font-bold text-xs text-center cursor-not-allowed inline-flex items-center justify-center gap-1.5">
                        <Lock className="w-3.5 h-3.5" />
                        <span>تم الانتهاء وخرج بالفعل من هذه المرحلة</span>
                      </div>
                      <button
                        onClick={() => onOpenCuttingDetails(model.id)}
                        className="w-full py-2 px-4 rounded-full bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] border border-slate-300 dark:border-[#3c4043] font-bold text-xs transition cursor-pointer"
                      >
                        عرض التفاصيل
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="py-8 text-center bg-white dark:bg-[#1e1f20] rounded-2xl border border-dashed border-slate-300 dark:border-[#3c4043] text-slate-400 dark:text-[#9aa0a6] text-sm font-bold">
              لا توجد موديلات منتهية من قسم القص حالياً.
            </div>
          )}
        </div>
      )}
    </div>
  );
};
