import React, { useEffect, useMemo, useState } from 'react';
import { toLatinDigits } from '../utils/latinDigits';
import { useApp } from '../context/AppContext';
import {
  Boxes,
  ClipboardList,
  Sparkles,
  Flame,
  Package,
  PackageCheck,
  Search,
  CheckCircle2,
  AlertTriangle,
  Lock,
  Printer,
  Star
} from 'lucide-react';
import { ZoomableImage } from './ZoomableImage';
import { FinishingView } from './FinishingView';
import { IroningView } from './IroningView';
import { PackagingView } from './PackagingView';
import {
  DesignModel,
  GarmentPart,
  getPartLabel,
  partsForComposition,
  PackagingMaterialShortageItem,
  PackagingStepKey,
  PACKAGING_STEP_ORDER,
  PACKAGING_STEP_LABELS,
  PartStage,
  PART_STAGE_ORDER,
  PART_STAGE_LABELS,
  SewingDispatch,
  WorkshopType
} from '../types';
import { CompletedModelsToggle, EndedModelBadge } from './CompletedModelsToggle';
import { currentStageLabel } from '../utils/completedModels';
import { modelPackagingPieces } from '../utils/packagingMaterials';
import { printAssemblyProductionSheet } from '../utils/printAssemblySheet';
import { SortBySelect, compareNatural, toTimestamp } from './SortBySelect';
import {
  InlineEvaluationDraft,
  InlineWorkshopEvaluationBox,
  WorkshopEvaluationModal,
  WorkshopEvaluationTarget,
  createInitialEvaluationDraft
} from './WorkshopEvaluationModal';
import {
  EMPTY_OPERATIONS_LOG_FILTER,
  OperationsLogFilterBar,
  OperationsLogFilterState,
  buildFacilityOptionsWithCounts,
  buildPieceFilterOptions,
  matchesOperationsLogFilter
} from './OperationsLogFilterBar';
import {
  AdvancedFilterFunnelButton,
  AdvancedFilterFunnelPanel,
  AdvancedFunnelFilterState,
  EMPTY_ADVANCED_FUNNEL_STATE,
  countActiveAdvancedFilters,
  matchesAdvancedFunnelFilter
} from './AdvancedFilterFunnel';

type AssemblySortKey = 'code_asc' | 'code_desc' | 'qty_desc' | 'qty_asc' | 'newest' | 'oldest';

const ASSEMBLY_SORT_OPTIONS: { value: AssemblySortKey; label: string }[] = [
  { value: 'code_asc', label: 'الكود (تصاعدي)' },
  { value: 'code_desc', label: 'الكود (تنازلي)' },
  { value: 'qty_desc', label: 'الكمية (الأكثر أولاً)' },
  { value: 'qty_asc', label: 'الكمية (الأقل أولاً)' },
  { value: 'newest', label: 'الأحدث أولاً' },
  { value: 'oldest', label: 'الأقدم أولاً' }
];

const CUSTOM_WORKSHOP_OPTION = '__custom__';

/**
 * يستخرج اسم ورشة المكن (الخياطة) التي عملت على الموديل (أو القطعة المحددة)
 * لاختيارها تلقائياً كجهة افتراضية في التشطيب والمكواة والتعبئة والدَست.
 */
const getDefaultSewingWorkshop = (
  model: DesignModel,
  part: GarmentPart | null,
  sewingDispatches: SewingDispatch[]
): string => {
  const modelDispatches = sewingDispatches.filter(
    (d) => d.model_id === model.id && Boolean(d.workshop_name && d.workshop_name.trim())
  );
  if (part) {
    const partMatch = [...modelDispatches].reverse().find((d) => d.piece_type === part);
    if (partMatch?.workshop_name) return partMatch.workshop_name.trim();
  }
  const latestAny = modelDispatches[modelDispatches.length - 1];
  if (latestAny?.workshop_name) return latestAny.workshop_name.trim();

  if (part === 'shirt' && model.sewing_shirt_workshop) return model.sewing_shirt_workshop.trim();
  if (part === 'pants' && model.sewing_pants_workshop) return model.sewing_pants_workshop.trim();
  return (
    model.sewing_workshop ||
    model.sewing_shirt_workshop ||
    model.sewing_pants_workshop ||
    ''
  ).trim();
};

/**
 * قائمة منسدلة مفلترة حسب تخصص الورشة + ورشة المكن المقترحة تلقائياً + خيار "أخرى/كتابة يدوية".
 * عند اختيار ورشة مسجّلة بها رقم أو رابط جروب يظهر زر واتساب لإرسال الطلب.
 */
const WorkshopPicker: React.FC<{
  value: string;
  onChange: (name: string) => void;
  workshopType: WorkshopType;
  placeholder: string;
  whatsappMessage: string;
  suggestedWorkshop?: string;
}> = ({ value, onChange, workshopType, placeholder, whatsappMessage, suggestedWorkshop }) => {
  const { workshops, openWhatsAppOrder } = useApp();
  const options = workshops.filter((w) => (w.workshop_type || []).includes(workshopType));
  const cleanSuggested = (suggestedWorkshop || '').trim();
  const suggestedInOptions = Boolean(cleanSuggested && options.some((w) => w.name === cleanSuggested));
  const knownNames = new Set([
    ...options.map((w) => w.name),
    ...(cleanSuggested ? [cleanSuggested] : [])
  ]);
  const isKnownValue = Boolean(value && knownNames.has(value));
  const matched = workshops.find((w) => w.name === value) || null;
  const [customMode, setCustomMode] = useState(Boolean(value) && !isKnownValue);

  useEffect(() => {
    if (value && knownNames.has(value)) {
      setCustomMode(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, cleanSuggested]);

  const selectValue = customMode ? CUSTOM_WORKSHOP_OPTION : isKnownValue ? value : '';

  return (
    <div className="space-y-1">
      <div className="flex items-center gap-1.5">
        <select
          value={selectValue}
          onChange={(event) => {
            const next = event.target.value;
            if (next === CUSTOM_WORKSHOP_OPTION) {
              setCustomMode(true);
              onChange('');
            } else {
              setCustomMode(false);
              onChange(next);
            }
          }}
          className="flex-1 min-w-0 px-2 py-1 rounded-xl border border-slate-300 dark:border-[#3c4043] text-[11px] font-semibold bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
        >
          <option value="">{placeholder}</option>
          {cleanSuggested && !suggestedInOptions && (
            <option value={cleanSuggested}>{cleanSuggested} (ورشة المكن — تلقائي)</option>
          )}
          {options.map((w) => (
            <option key={w.id} value={w.name}>
              {w.name}
              {cleanSuggested && w.name === cleanSuggested ? ' (ورشة المكن — تلقائي)' : ''}
            </option>
          ))}
          <option value={CUSTOM_WORKSHOP_OPTION}>أخرى / كتابة يدوية</option>
        </select>
        {matched && (matched.phone || matched.whatsapp_group_link) && (
          <button
            type="button"
            onClick={() =>
              openWhatsAppOrder(matched.phone, matched.whatsapp_group_link, whatsappMessage)
            }
            className="shrink-0 px-2 py-1 rounded-xl bg-emerald-600 text-white text-[11px] font-bold hover:bg-emerald-700 transition cursor-pointer"
            title={
              matched.whatsapp_group_link
                ? 'فتح جروب الواتساب (سيتم نسخ نص الطلب تلقائياً)'
                : 'إرسال الطلب عبر واتساب'
            }
          >
            💬
          </button>
        )}
      </div>
      {cleanSuggested && value === cleanSuggested && (
        <p className="text-[10px] font-bold text-indigo-700 dark:text-indigo-300 bg-indigo-50/70 dark:bg-indigo-950/40 border border-indigo-200/80 dark:border-indigo-800/60 rounded-xl px-2 py-0.5">
          ✨ تم اختيار جهة المكن ({cleanSuggested}) تلقائياً — يمكنك تغييرها يدوياً
        </p>
      )}
      {customMode && (
        <input
          type="text"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholder}
          className="w-full px-2.5 py-1.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] text-[11px] font-semibold focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
        />
      )}
    </div>
  );
};

type TabKey = 'finishing' | 'ironing' | 'packaging' | 'dest';

/** الحالات التي تدخل فيها الموديلات إلى قسم الأسمبلي والأمبالاج (بعد اعتماد العد بعد المكن). */
const ELIGIBLE_STATUSES: string[] = [
  'في التشطيب',
  'في المكواة',
  'في التعبئة والتغليف',
  'جاهز للدَست',
  'مخزن الإنتاج التام',
  'مكتمل الإنتاج'
];

/** المرحلة الحالية الفعلية للموديل أثناء قسم الأسمبلي والأمبالاج. */
const CURRENT_ASSEMBLY_STAGE: Record<string, { label: string; tone: string }> = {
  'في التشطيب': {
    label: 'قسم التشطيب',
    tone: 'bg-purple-50 dark:bg-purple-950/40 text-purple-800 dark:text-purple-300 border-purple-200 dark:border-purple-800/60'
  },
  'في المكواة': {
    label: 'قسم المكواة',
    tone: 'bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-300 border-rose-200 dark:border-rose-800/60'
  },
  'في التعبئة والتغليف': {
    label: 'قسم التعبئة والتغليف',
    tone: 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
  },
  'جاهز للدَست': {
    label: 'قسم الدَست',
    tone: 'bg-indigo-50 dark:bg-indigo-950/40 text-indigo-800 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800/60'
  }
};

/** الحالة التي يجب أن يكون عليها الموديل قبل بدء المرحلة (تسلسل إلزامي). */
const todayStr = () => new Date().toISOString().slice(0, 10);

const formatDate = (value?: string | null) => (value ? String(value).slice(0, 10) : '—');

const TABS: { key: TabKey; label: string; icon: React.ReactNode; accent: string }[] = [
  {
    key: 'finishing',
    label: 'التشطيب',
    icon: <Sparkles className="w-4 h-4" />,
    accent: 'bg-purple-50 dark:bg-purple-950/40 text-purple-800 dark:text-purple-300 border-purple-200 dark:border-purple-800/60'
  },
  {
    key: 'ironing',
    label: 'المكواة',
    icon: <Flame className="w-4 h-4" />,
    accent: 'bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-300 border-rose-200 dark:border-rose-800/60'
  },
  {
    key: 'packaging',
    label: 'التعبئة والتغليف',
    icon: <Package className="w-4 h-4" />,
    accent: 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
  },
  {
    key: 'dest',
    label: 'الدَست',
    icon: <PackageCheck className="w-4 h-4" />,
    accent: 'bg-indigo-50 dark:bg-indigo-950/40 text-indigo-800 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800/60'
  }
];

const modelParts = (model: DesignModel): GarmentPart[] => {
  if (model.garment_parts && model.garment_parts.length) {
    return model.garment_parts.filter((part) => ['shirt', 'pants', 'jacket'].includes(part));
  }
  return partsForComposition(model.garment_composition).filter((part) =>
    ['shirt', 'pants', 'jacket'].includes(part)
  );
};

const StatusBadge: React.FC<{ status?: string }> = ({ status }) => {
  const value = status || '';
  const tone = value.includes('مخزن') || value.includes('مكتمل')
    ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
    : value.includes('جاهز')
    ? 'bg-indigo-50 dark:bg-indigo-950/40 text-indigo-800 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800/60'
    : value.includes('مكواة')
    ? 'bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-300 border-rose-200 dark:border-rose-800/60'
    : value.includes('تعبئة')
    ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
    : value.includes('تشطيب')
    ? 'bg-purple-50 dark:bg-purple-950/40 text-purple-800 dark:text-purple-300 border-purple-200 dark:border-purple-800/60'
    : 'bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#c4c7c5] border-slate-200 dark:border-[#3c4043]';
  return (
    <span className={`inline-block px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${tone}`}>
      {value || 'غير محدد'}
    </span>
  );
};

const CurrentStageBadge: React.FC<{ status?: string }> = ({ status }) => {
  const stage = status ? CURRENT_ASSEMBLY_STAGE[status] : undefined;
  if (!stage) return null;
  return (
    <div className="flex items-center gap-2 flex-wrap">
      <span className="text-[10px] font-bold text-slate-600 dark:text-[#9aa0a6]">المرحلة الحالية للموديل:</span>
      <span
        className={`inline-block px-2.5 py-0.5 rounded-full text-[10px] font-black border ${stage.tone}`}
      >
        {stage.label}
      </span>
    </div>
  );
};

const ModelHeader: React.FC<{ model: DesignModel }> = ({ model }) => {
  const {
    globalSettings,
    sizeDefs,
    getModelColorList,
    getModelSizeList,
    sewingDispatches,
    finishingRecords,
    assemblyStageRecords,
    getPackagingRequirement,
    packagingMaterialRules
  } = useApp();

  const handlePrintProductionSheet = () => {
    const sizeDef = sizeDefs.find((s) => s.id === model.size_category_id);
    const inferredTargetTab =
      model.status === 'في المكواة'
        ? 'ironing'
        : model.status === 'في التعبئة والتغليف'
          ? 'packing'
          : model.status === 'جاهز للدَست'
            ? 'dozens'
            : 'finishing';
    printAssemblyProductionSheet({
      siteName: globalSettings.site_name,
      logo: globalSettings.logo,
      targetTab: inferredTargetTab,
      model,
      sizeCategoryName: sizeDef?.name || '—',
      sizes: getModelSizeList(model.id),
      colors: getModelColorList(model.id),
      sewingDispatches: sewingDispatches.filter((d) => d.model_id === model.id),
      finishingRecords: finishingRecords.filter((r) => r.model_id === model.id),
      assemblyStageRecords: assemblyStageRecords.filter((r) => r.model_id === model.id),
      packagingRequirement: getPackagingRequirement(model.id),
      packagingMaterialRules
    });
  };

  return (
    <div className="flex items-start justify-between gap-2 pb-3 border-b border-slate-100 dark:border-[#3c4043]">
      <div className="flex items-center gap-3 min-w-0">
        <ZoomableImage
          src={model.image}
          alt={model.model_code}
          downloadName={`${model.model_code}.jpg`}
          className="w-11 h-11 rounded-xl object-contain bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] p-0.5 shrink-0"
        />
        <div className="min-w-0">
          <h4 className="font-black text-sm text-slate-900 dark:text-[#e3e3e3] truncate">{model.model_code}</h4>
          <p className="text-[11px] text-slate-600 dark:text-[#9aa0a6] font-semibold truncate">
            {model.model_type || 'غير محدد'} • {modelParts(model).map((part) => getPartLabel(part)).join(' / ')}
          </p>
        </div>
      </div>
      <div className="flex flex-col items-end gap-1.5 shrink-0">
        <StatusBadge status={model.status} />
        <button
          type="button"
          onClick={handlePrintProductionSheet}
          title="طباعة ورقة إنتاج التشطيب والتغليف والكارت"
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-800 dark:text-[#e3e3e3] hover:bg-slate-50 dark:hover:bg-[#323438] text-[10px] font-black transition cursor-pointer"
        >
          <Printer className="w-3 h-3" />
          <span>ورقة الإنتاج</span>
        </button>
      </div>
    </div>
  );
};


const stepDate = (
  requirement: ReturnType<typeof useApp>['packagingRequirements'][number] | undefined,
  step: PackagingStepKey
): string | null => {
  if (!requirement) return null;
  const fromSteps = requirement.steps?.[step];
  if (fromSteps) return fromSteps;
  const map: Record<PackagingStepKey, string | null | undefined> = {
    sent_to_photo: requirement.sent_to_photo_date,
    received_from_photo: requirement.received_from_photo_date,
    sent_to_print_cards: requirement.sent_to_print_cards_date,
    received_printed_cards: requirement.received_printed_cards_date
  };
  return map[step] || null;
};

const RequirementsCard: React.FC<{ model: DesignModel; canEdit: boolean }> = ({
  model,
  canEdit
}) => {
  const { getPackagingRequirement, setPackagingStep } = useApp();
  const requirement = getPackagingRequirement(model.id);
  const [draftDates, setDraftDates] = useState<Record<string, string>>({});
  const [draftQty, setDraftQty] = useState<Record<string, string>>({
    sent_to_photo: String(requirement?.photography_sent_qty ?? 0),
    received_from_photo: String(requirement?.photography_received_qty ?? 0)
  });
  const [notes, setNotes] = useState('');

  useEffect(() => {
    setDraftQty({
      sent_to_photo: String(requirement?.photography_sent_qty ?? 0),
      received_from_photo: String(requirement?.photography_received_qty ?? 0)
    });
  }, [requirement?.photography_sent_qty, requirement?.photography_received_qty]);

  const sentQty = Number(requirement?.photography_sent_qty || 0);
  const receivedQty = Number(requirement?.photography_received_qty || 0);
  const outstandingQty = Math.max(0, sentQty - receivedQty);
  const shortageQty = Number(requirement?.photography_shortage || 0);

  const completedCount = PACKAGING_STEP_ORDER.filter((step) =>
    Boolean(stepDate(requirement, step))
  ).length;
  const isComplete = completedCount === PACKAGING_STEP_ORDER.length;
  const missing = PACKAGING_STEP_ORDER.filter((step) => !stepDate(requirement, step)).map(
    (step) => PACKAGING_STEP_LABELS[step]
  );
  const progress = Math.round((completedCount / PACKAGING_STEP_ORDER.length) * 100);

  return (
    <div
      className={`bg-white dark:bg-[#1e1f20] rounded-2xl border p-4 shadow-sm flex flex-col gap-3 transition hover:border-indigo-300 dark:hover:border-indigo-500/50 ${
        isComplete
          ? 'border-emerald-300 dark:border-emerald-800/60'
          : 'border-slate-200 dark:border-[#3c4043]'
      }`}
    >
      <ModelHeader model={model} />
      <CurrentStageBadge status={model.status} />

      <div className="flex items-center justify-between text-[11px] font-bold">
        <span className="text-slate-600 dark:text-[#c4c7c5]">
          مكتمل {completedCount} من {PACKAGING_STEP_ORDER.length} خطوات
        </span>
        <span className={isComplete ? 'text-emerald-700 dark:text-emerald-300' : 'text-amber-700 dark:text-amber-300'}>
          {progress}%
        </span>
      </div>
      <div className="h-1.5 w-full bg-slate-100 dark:bg-[#28292c] rounded-full overflow-hidden">
        <div
          className={`h-full rounded-full transition-all ${
            isComplete ? 'bg-emerald-500' : 'bg-amber-500'
          }`}
          style={{ width: `${progress}%` }}
        />
      </div>

      <div className="space-y-2">
        {PACKAGING_STEP_ORDER.map((step, index) => {
          const value = stepDate(requirement, step);
          return (
            <div
              key={step}
              className={`p-2.5 rounded-xl border ${
                value
                  ? 'bg-emerald-50/60 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800/60'
                  : 'bg-slate-50 dark:bg-[#28292c] border-slate-200 dark:border-[#3c4043]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span
                    className={`w-6 h-6 rounded-full flex items-center justify-center text-[10px] font-black ${
                      value
                        ? 'bg-emerald-600 text-white'
                        : 'bg-slate-200 dark:bg-[#323438] text-slate-600 dark:text-[#c4c7c5]'
                    }`}
                  >
                    {value ? <CheckCircle2 className="w-3.5 h-3.5" /> : index + 1}
                  </span>
                  <span className="text-[11px] font-bold text-slate-800 dark:text-[#e3e3e3]">
                    {PACKAGING_STEP_LABELS[step]}
                  </span>
                </div>
                <span className="font-mono text-[10px] font-black text-slate-700 dark:text-[#c4c7c5]">
                  {formatDate(value)}
                </span>
              </div>

              {canEdit && (
                <div className="space-y-1.5 mt-2">
                  <div className="flex items-center gap-1.5">
                    <input
                      type="date"
                      value={draftDates[step] ?? value ?? todayStr()}
                      onChange={(event) =>
                        setDraftDates((prev) => ({ ...prev, [step]: event.target.value }))
                      }
                      className="flex-1 px-2 py-1 rounded-xl border border-slate-300 dark:border-[#3c4043] text-[11px] font-mono bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setPackagingStep(
                          model.id,
                          step,
                          draftDates[step] ?? value ?? todayStr(),
                          notes,
                          step === 'sent_to_photo' || step === 'received_from_photo'
                            ? Number(draftQty[step] || 0)
                            : undefined
                        )
                      }
                      className="px-2.5 py-1 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-[10px] font-bold transition cursor-pointer"
                    >
                      {value ? 'تحديث' : 'تسجيل'}
                    </button>
                  </div>
                  {(step === 'sent_to_photo' || step === 'received_from_photo') && (
                    <div className="flex items-center gap-1.5">
                      <label className="text-[10px] font-bold text-slate-600 dark:text-[#c4c7c5] shrink-0">
                        {step === 'sent_to_photo' ? 'عدد القطع المرسلة' : 'عدد القطع المستلمة'}
                      </label>
                      <input
                        type="number"
                        min={0}
                        value={draftQty[step] ?? ''}
                        onChange={(event) =>
                          setDraftQty((prev) => ({ ...prev, [step]: event.target.value }))
                        }
                        className="w-20 px-2 py-1 rounded-xl border border-slate-300 dark:border-[#3c4043] text-[11px] font-mono bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3]"
                      />
                      <span className="text-[9px] font-bold text-slate-400 dark:text-[#9aa0a6]">قطعة</span>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {sentQty > 0 && (
        <div className="rounded-xl border border-indigo-200 dark:border-indigo-800/60 bg-indigo-50/70 dark:bg-indigo-950/40 p-2.5 space-y-1.5">
          <div className="flex items-center justify-between text-[11px] font-black text-indigo-900 dark:text-indigo-200">
            <span>📸 قطع العينة في التصوير</span>
            <span className="font-mono">{outstandingQty} قطعة</span>
          </div>
          <div className="grid grid-cols-3 gap-1 text-center text-[10px] font-bold">
            <div className="rounded-xl bg-white/80 dark:bg-[#1e1f20]/80 border border-indigo-100 dark:border-indigo-800/50 py-1">
              <span className="block text-[9px] text-slate-500 dark:text-[#9aa0a6]">مرسل</span>
              <strong className="text-indigo-900 dark:text-indigo-200">{sentQty}</strong>
            </div>
            <div className="rounded-xl bg-white/80 dark:bg-[#1e1f20]/80 border border-indigo-100 dark:border-indigo-800/50 py-1">
              <span className="block text-[9px] text-slate-500 dark:text-[#9aa0a6]">مستلم</span>
              <strong className="text-emerald-700 dark:text-emerald-300">{receivedQty}</strong>
            </div>
            <div className="rounded-xl bg-white/80 dark:bg-[#1e1f20]/80 border border-indigo-100 dark:border-indigo-800/50 py-1">
              <span className="block text-[9px] text-slate-500 dark:text-[#9aa0a6]">متبقي بالتصوير</span>
              <strong className="text-amber-700 dark:text-amber-300">{outstandingQty}</strong>
            </div>
          </div>
          {outstandingQty > 0 ? (
            <p className="text-[10px] font-bold text-indigo-800 dark:text-indigo-300 leading-relaxed">
              ⏳ {outstandingQty} قطعة مخصومة مؤقتاً من الإنتاج حتى رجوعها من التصوير.
            </p>
          ) : (
            <p className="text-[10px] font-bold text-emerald-700 dark:text-emerald-300">
              ✅ تم إرجاع كل قطع العينة إلى الخط الإنتاجي.
            </p>
          )}
          {shortageQty > 0 && (
            <p className="text-[10px] font-black text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 rounded-xl px-2 py-1">
              ⚠️ عجز {shortageQty} قطعة: تم استلام الصور ولم تُرجع كل القطع للخط الإنتاجي.
            </p>
          )}
        </div>
      )}

      {canEdit && (
        <input
          type="text"
          value={notes}
          onChange={(event) => setNotes(event.target.value)}
          placeholder="ملاحظات الأمبالاج (اختياري)"
          className="w-full px-2.5 py-1.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] text-[11px] font-semibold focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
        />
      )}

      {isComplete ? (
        <p className="text-[11px] font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 rounded-xl px-2.5 py-1.5">
          ✅ متطلبات الأمبالاج مكتملة — الموديل جاهز لمرحلة الدَست.
        </p>
      ) : (
        <p className="text-[11px] font-bold text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 rounded-xl px-2.5 py-1.5 leading-relaxed">
          ⚠️ متطلبات ناقصة: {missing.join(' / ')}
        </p>
      )}
    </div>
  );
};



/* ------------------------------------------------------------------ */
/* Finishing (per part)                                               */
/* ------------------------------------------------------------------ */

const PartFinishingRow: React.FC<{
  model: DesignModel;
  part: GarmentPart;
  canEdit: boolean;
}> = ({ model, part, canEdit }) => {
  const {
    finishingRecords,
    sewingDispatches,
    workshops,
    workshopEvaluations,
    startFinishing,
    receiveFinishing,
    submitWorkshopEvaluation,
    getPartStages,
    canEditAssemblyPrices,
    canViewAssemblyPrices
  } = useApp();
  const record = finishingRecords.find(
    (item) => item.model_id === model.id && item.part_type === part
  );
  const defaultSewingWorkshop = getDefaultSewingWorkshop(model, part, sewingDispatches);
  const existingEval = record
    ? workshopEvaluations.find(
        (ev) => ev.finishing_record_id === record.id && ev.stage === 'finishing'
      ) || null
    : null;
  const stage = getPartStages(model.id)[part] || 'cutting';
  const stageIndex = PART_STAGE_ORDER.indexOf(stage);
  const finishingIndex = PART_STAGE_ORDER.indexOf('finishing');
  const ironingIndex = PART_STAGE_ORDER.indexOf('ironing');

  const [expectedExit, setExpectedExit] = useState(
    record?.expected_exit_date?.slice(0, 10) || todayStr()
  );
  const [vendor, setVendor] = useState(record?.vendor_name || defaultSewingWorkshop);
  const [notes, setNotes] = useState('');
  const [cost, setCost] = useState(
    record?.cost_per_piece != null ? String(record.cost_per_piece) : ''
  );
  const [evalDraft, setEvalDraft] = useState<InlineEvaluationDraft>(() =>
    createInitialEvaluationDraft(record?.expected_exit_date, undefined, undefined, 'finishing')
  );
  const [evalModalTarget, setEvalModalTarget] = useState<WorkshopEvaluationTarget | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!record && !vendor && defaultSewingWorkshop) {
      setVendor(defaultSewingWorkshop);
    }
  }, [record, vendor, defaultSewingWorkshop]);

  useEffect(() => {
    if (record?.expected_exit_date) {
      setEvalDraft(createInitialEvaluationDraft(record.expected_exit_date, undefined, undefined, 'finishing'));
    }
  }, [record?.id, record?.expected_exit_date]);

  const inFinishing = stageIndex === finishingIndex;
  const completed = Boolean(record?.is_received) || stageIndex >= ironingIndex;
  const canStart = !completed && stageIndex <= finishingIndex;

  const tone = completed
    ? 'bg-emerald-50/60 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800/60'
    : inFinishing
    ? 'bg-purple-50/50 dark:bg-purple-950/30 border-purple-200 dark:border-purple-800/60'
    : 'bg-slate-50 dark:bg-[#28292c] border-slate-200 dark:border-[#3c4043]';

  const openEvalModal = () => {
    if (!record || !record.vendor_name) return;
    const matchedWorkshop = workshops.find((w) => w.name === record.vendor_name);
    setEvalModalTarget({
      workshopId: matchedWorkshop?.id,
      workshopName: record.vendor_name,
      stage: 'finishing',
      modelId: model.id,
      modelCode: model.model_code,
      finishingRecordId: record.id,
      expectedDate: record.expected_exit_date,
      actualDate: record.actual_exit_date || todayStr(),
      existing: existingEval
    });
  };

  return (
    <div className={`p-2.5 rounded-xl border ${tone}`}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-black text-slate-900 dark:text-[#e3e3e3]">{getPartLabel(part)}</span>
        <div className="flex items-center gap-1.5">
          {record?.vendor_name && (
            <button
              type="button"
              onClick={openEvalModal}
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black border transition cursor-pointer ${
                existingEval
                  ? 'bg-amber-100 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border-amber-300 dark:border-amber-800/60 hover:bg-amber-200 dark:hover:bg-amber-900/50'
                  : 'bg-white dark:bg-[#28292c] text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800/60 hover:bg-amber-50 dark:hover:bg-amber-950/40'
              }`}
              title={existingEval ? 'تعديل تقييم ورشة التشطيب' : 'تقييم ورشة التشطيب'}
            >
              <Star className="w-3 h-3 fill-amber-400 text-amber-500" />
              <span>{existingEval ? `${existingEval.overall_score}/5` : 'تقييم'}</span>
            </button>
          )}
          <span
            className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
              completed
                ? 'bg-emerald-600 text-white border-emerald-600'
                : inFinishing
                ? 'bg-white dark:bg-[#1e1f20] text-purple-800 dark:text-purple-300 border-purple-300 dark:border-purple-800/60'
                : 'bg-white dark:bg-[#1e1f20] text-slate-600 dark:text-[#c4c7c5] border-slate-300 dark:border-[#3c4043]'
            }`}
          >
            {completed ? 'تم الاستلام' : PART_STAGE_LABELS[stage]}
          </span>
        </div>
      </div>

      <div className="grid grid-cols-3 gap-1 mt-1.5 text-[10px] font-mono text-slate-600 dark:text-[#c4c7c5]">
        <span>دخول: {formatDate(record?.entry_date)}</span>
        <span>متوقع: {formatDate(record?.expected_exit_date)}</span>
        <span>فعلي: {formatDate(record?.actual_exit_date)}</span>
      </div>
      {record?.vendor_name ? (
        <p className="mt-1 text-[10px] font-bold text-slate-600 dark:text-[#9aa0a6]">الجهة: {record.vendor_name}</p>
      ) : null}
      {record?.cost_per_piece != null && canViewAssemblyPrices() ? (
        <p className="mt-1 text-[10px] font-bold text-emerald-700 dark:text-emerald-400">
          سعر التشطيب: {record.cost_per_piece} ج.م
          {record.total_cost ? ` • الإجمالي: ${record.total_cost} ج.م` : ''}
        </p>
      ) : null}

      {!completed && canEdit && (
        <div className="mt-2 space-y-1.5">
          {!record && (
            <>
              <div className="flex items-center gap-1.5">
                <label className="text-[10px] font-bold text-slate-600 dark:text-[#c4c7c5]">الخروج المتوقع</label>
                <input
                  type="date"
                  value={expectedExit}
                  onChange={(event) => setExpectedExit(event.target.value)}
                  className="flex-1 px-2 py-1 rounded-xl border border-slate-300 dark:border-[#3c4043] text-[11px] font-mono bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                />
              </div>
              <WorkshopPicker
                value={vendor}
                onChange={setVendor}
                workshopType="finishing"
                suggestedWorkshop={defaultSewingWorkshop}
                placeholder="الجهة / ورشة التشطيب (اختياري)"
                whatsappMessage={`طلب تشطيب - موديل ${model.model_code} - قطعة ${getPartLabel(part)}`}
              />
              {canEditAssemblyPrices() && (
                <div className="flex items-center gap-1.5">
                  <label className="text-[10px] font-bold text-slate-600 dark:text-[#c4c7c5]">سعر القطعة</label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={cost}
                    onChange={(event) => setCost(event.target.value)}
                    placeholder="0.00"
                    className="flex-1 px-2 py-1 rounded-xl border border-slate-300 dark:border-[#3c4043] text-[11px] font-mono bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] text-center focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                  />
                </div>
              )}
            </>
          )}
          <input
            type="text"
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
            placeholder={record ? 'ملاحظات استلام التشطيب (اختياري)' : 'ملاحظات التشطيب (اختياري)'}
            className="w-full px-2.5 py-1.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] text-[11px] font-semibold focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
          />
          {record && record.vendor_name && (
            <InlineWorkshopEvaluationBox
              workshopName={record.vendor_name}
              stage="finishing"
              expectedDate={record.expected_exit_date}
              draft={evalDraft}
              onChange={setEvalDraft}
            />
          )}
          {!record ? (
            <button
              type="button"
              disabled={!canStart}
              onClick={() => {
                startFinishing({
                  modelId: model.id,
                  parts: [part],
                  expectedExitDate: expectedExit,
                  vendorName: vendor,
                  notes,
                  costPerPiece: canEditAssemblyPrices()
                    ? Math.max(0, parseFloat(cost) || 0)
                    : undefined
                });
                setNotes('');
              }}
              className="w-full py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-[10px] font-black transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            >
              تسجيل دخول {getPartLabel(part)} للتشطيب
            </button>
          ) : (
            <button
              type="button"
              disabled={submitting}
              onClick={async () => {
                if (submitting) return;
                setSubmitting(true);
                try {
                  receiveFinishing(record.id, todayStr(), notes);
                  if (evalDraft.enabled && record.vendor_name) {
                    const matchedWorkshop = workshops.find((w) => w.name === record.vendor_name);
                    await submitWorkshopEvaluation({
                      workshopId: matchedWorkshop?.id,
                      workshopName: record.vendor_name,
                      stage: 'finishing',
                      modelId: model.id,
                      finishingRecordId: record.id,
                      deliveryTimeliness: evalDraft.deliveryTimeliness,
                      workQuality: evalDraft.workQuality,
                      finishingQuality: evalDraft.finishingQuality,
                      criteriaScores: evalDraft.criteriaScores,
                      notes: evalDraft.notes
                    });
                  }
                  setNotes('');
                } finally {
                  setSubmitting(false);
                }
              }}
              className="w-full py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] font-black transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {submitting ? 'جارٍ تسجيل الاستلام...' : `تسجيل استلام ${getPartLabel(part)}`}
            </button>
          )}
        </div>
      )}

      <WorkshopEvaluationModal target={evalModalTarget} onClose={() => setEvalModalTarget(null)} />
    </div>
  );
};

const FinishingCard: React.FC<{ model: DesignModel; canEdit: boolean }> = ({ model, canEdit }) => {
  const { finishingRecords } = useApp();
  const parts = modelParts(model);
  const records = finishingRecords.filter((record) => record.model_id === model.id);
  const allReceived = parts.every((part) =>
    records.some((record) => record.part_type === part && record.is_received)
  );

  return (
    <div
      className={`bg-white dark:bg-[#1e1f20] rounded-2xl border p-4 shadow-sm flex flex-col gap-3 transition hover:border-indigo-300 dark:hover:border-indigo-500/50 ${
        allReceived
          ? 'border-emerald-300 dark:border-emerald-800/60'
          : 'border-slate-200 dark:border-[#3c4043]'
      }`}
    >
      <ModelHeader model={model} />

      <div className="space-y-2">
        {parts.map((part) => (
          <PartFinishingRow key={part} model={model} part={part} canEdit={canEdit} />
        ))}
      </div>

      <p
        className={`text-[11px] font-bold rounded-xl px-2.5 py-1.5 border ${
          allReceived
            ? 'text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800/60'
            : 'text-purple-800 dark:text-purple-300 bg-purple-50 dark:bg-purple-950/40 border-purple-200 dark:border-purple-800/60'
        }`}
      >
        {allReceived
          ? '✅ تم استلام كل القطع من التشطيب — يمكن بدء المكواة لكل قطعة على حدة.'
          : '⏳ كل قطعة تُستلم على حدة؛ ولا تُفتح المكواة إلا بعد استلام القطعة من التشطيب.'}
      </p>
    </div>
  );
};


/* ------------------------------------------------------------------ */
/* Ironing (per part)                                                 */
/* ------------------------------------------------------------------ */

const PartIroningRow: React.FC<{
  model: DesignModel;
  part: GarmentPart;
  canEdit: boolean;
}> = ({ model, part, canEdit }) => {
  const {
    assemblyStageRecords,
    sewingDispatches,
    startIroning,
    receiveIroning,
    getPartStages,
    canEditAssemblyPrices,
    canViewAssemblyPrices
  } = useApp();
  const record = assemblyStageRecords.find(
    (item) => item.model_id === model.id && item.stage === 'ironing' && item.part_type === part
  );
  const defaultSewingWorkshop = getDefaultSewingWorkshop(model, part, sewingDispatches);
  const stage = getPartStages(model.id)[part] || 'cutting';
  const stageIndex = PART_STAGE_ORDER.indexOf(stage);
  const ironingIndex = PART_STAGE_ORDER.indexOf('ironing');

  const [expectedExit, setExpectedExit] = useState(
    record?.expected_exit_date?.slice(0, 10) || todayStr()
  );
  const [vendor, setVendor] = useState(record?.vendor_name || defaultSewingWorkshop);
  const [notes, setNotes] = useState('');
  const [cost, setCost] = useState(
    record?.cost_per_piece != null ? String(record.cost_per_piece) : ''
  );

  useEffect(() => {
    if (!record && !vendor && defaultSewingWorkshop) {
      setVendor(defaultSewingWorkshop);
    }
  }, [record, vendor, defaultSewingWorkshop]);

  const readyForIroning = stageIndex === ironingIndex;
  const completed = Boolean(record?.is_completed) || stageIndex > ironingIndex;
  const waitingFinishing = stageIndex < ironingIndex;

  const tone = completed
    ? 'bg-emerald-50/60 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800/60'
    : readyForIroning
    ? 'bg-rose-50/50 dark:bg-rose-950/30 border-rose-200 dark:border-rose-800/60'
    : 'bg-slate-50 dark:bg-[#28292c] border-slate-200 dark:border-[#3c4043]';

  return (
    <div className={`p-2.5 rounded-xl border ${tone}`}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-black text-slate-900 dark:text-[#e3e3e3]">{getPartLabel(part)}</span>
        <span
          className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
            completed
              ? 'bg-emerald-600 text-white border-emerald-600'
              : readyForIroning
              ? 'bg-white dark:bg-[#1e1f20] text-rose-800 dark:text-rose-300 border-rose-300 dark:border-rose-800/60'
              : 'bg-white dark:bg-[#1e1f20] text-slate-600 dark:text-[#c4c7c5] border-slate-300 dark:border-[#3c4043]'
          }`}
        >
          {completed ? 'تمت المكواة' : PART_STAGE_LABELS[stage]}
        </span>
      </div>

      <div className="grid grid-cols-3 gap-1 mt-1.5 text-[10px] font-mono text-slate-600 dark:text-[#c4c7c5]">
        <span>دخول: {formatDate(record?.entry_date)}</span>
        <span>متوقع: {formatDate(record?.expected_exit_date)}</span>
        <span>فعلي: {formatDate(record?.actual_exit_date)}</span>
      </div>
      {record?.vendor_name ? (
        <p className="mt-1 text-[10px] font-bold text-slate-600 dark:text-[#9aa0a6]">الجهة: {record.vendor_name}</p>
      ) : null}

      {record?.cost_per_piece != null && canViewAssemblyPrices() ? (
        <p className="mt-1 text-[10px] font-bold text-emerald-700 dark:text-emerald-400">
          سعر المكواة: {record.cost_per_piece} ج.م
          {record.total_cost ? ` • الإجمالي: ${record.total_cost} ج.م` : ''}
        </p>
      ) : null}

      {waitingFinishing && (
        <p className="mt-2 text-[10px] font-bold text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 rounded-xl px-2 py-1.5">
          ⏳ بانتظار استلام هذه القطعة من التشطيب أولاً.
        </p>
      )}

      {readyForIroning && !completed && canEdit && (
        <div className="mt-2 space-y-1.5">
          {!record ? (
            <>
              <div className="flex items-center gap-1.5">
                <label className="text-[10px] font-bold text-slate-600 dark:text-[#c4c7c5]">الخروج المتوقع</label>
                <input
                  type="date"
                  value={expectedExit}
                  onChange={(event) => setExpectedExit(event.target.value)}
                  className="flex-1 px-2 py-1 rounded-xl border border-slate-300 dark:border-[#3c4043] text-[11px] font-mono bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                />
              </div>
              <WorkshopPicker
                value={vendor}
                onChange={setVendor}
                workshopType="ironing"
                suggestedWorkshop={defaultSewingWorkshop}
                placeholder="الجهة / ورشة المكواة (اختياري)"
                whatsappMessage={`طلب مكواة - موديل ${model.model_code} - قطعة ${getPartLabel(part)}`}
              />
              {canEditAssemblyPrices() && (
                <div className="flex items-center gap-1.5">
                  <label className="text-[10px] font-bold text-slate-600 dark:text-[#c4c7c5]">سعر القطعة</label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={cost}
                    onChange={(event) => setCost(event.target.value)}
                    placeholder="0.00"
                    className="flex-1 px-2 py-1 rounded-xl border border-slate-300 dark:border-[#3c4043] text-[11px] font-mono bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] text-center focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                  />
                </div>
              )}
              <input
                type="text"
                value={notes}
                onChange={(event) => setNotes(event.target.value)}
                placeholder="ملاحظات المكواة (اختياري)"
                className="w-full px-2.5 py-1.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] text-[11px] font-semibold focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
              />
              <button
                type="button"
                onClick={() => {
                  startIroning({
                    modelId: model.id,
                    partType: part,
                    expectedExitDate: expectedExit,
                    vendorName: vendor,
                    notes,
                    costPerPiece: canEditAssemblyPrices()
                      ? Math.max(0, parseFloat(cost) || 0)
                      : undefined
                  });
                  setNotes('');
                }}
                className="w-full py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-[10px] font-black transition cursor-pointer"
              >
                تسجيل دخول {getPartLabel(part)} للمكواة
              </button>
            </>
          ) : (
            <>
              <input
                type="text"
                value={notes}
                onChange={(event) => setNotes(event.target.value)}
                placeholder="ملاحظات استلام المكواة (اختياري)"
                className="w-full px-2.5 py-1.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] text-[11px] font-semibold focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
              />
              <button
                type="button"
                onClick={() => {
                  receiveIroning(record.id, todayStr(), notes);
                  setNotes('');
                }}
                className="w-full py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] font-black transition cursor-pointer"
              >
                تسجيل استلام {getPartLabel(part)} من المكواة
              </button>
            </>
          )}
        </div>
      )}

      {completed && (
        <p className="mt-2 text-[10px] font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 rounded-xl px-2 py-1.5">
          ✅ وصلت القطعة إلى التعبئة والتغليف.
        </p>
      )}
    </div>
  );
};

const IroningCard: React.FC<{ model: DesignModel; canEdit: boolean }> = ({ model, canEdit }) => {
  const { getPartStages } = useApp();
  const parts = modelParts(model);
  const stages = getPartStages(model.id);
  const ironingIndex = PART_STAGE_ORDER.indexOf('ironing');
  const allDone = parts.every(
    (part) => PART_STAGE_ORDER.indexOf(stages[part] || 'cutting') > ironingIndex
  );

  return (
    <div
      className={`bg-white dark:bg-[#1e1f20] rounded-2xl border p-4 shadow-sm flex flex-col gap-3 transition hover:border-indigo-300 dark:hover:border-indigo-500/50 ${
        allDone
          ? 'border-emerald-300 dark:border-emerald-800/60'
          : 'border-slate-200 dark:border-[#3c4043]'
      }`}
    >
      <ModelHeader model={model} />

      <div className="space-y-2">
        {parts.map((part) => (
          <PartIroningRow key={part} model={model} part={part} canEdit={canEdit} />
        ))}
      </div>

      <p
        className={`text-[11px] font-bold rounded-xl px-2.5 py-1.5 border ${
          allDone
            ? 'text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800/60'
            : 'text-rose-800 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800/60'
        }`}
      >
        {allDone
          ? '✅ كل القطع انتهت من المكواة ووصلت إلى التعبئة والتغليف.'
          : '🧺 كل قطعة تُستلم من المكواة على حدة؛ التعبئة لا تُفتح إلا بعد اكتمال كل القطع.'}
      </p>
    </div>
  );
};
/* ------------------------------------------------------------------ */
/* Packaging (single card, locked until every part arrives)           */
/* ------------------------------------------------------------------ */

const PackagingCard: React.FC<{ model: DesignModel; canEdit: boolean }> = ({ model, canEdit }) => {
  const {
    assemblyStageRecords,
    sewingDispatches,
    startAssemblyStage,
    receiveAssemblyStage,
    getPartStages,
    canEditAssemblyPrices,
    canViewAssemblyPrices
  } = useApp();
  const parts = modelParts(model);
  const stages = getPartStages(model.id);
  const packagingIndex = PART_STAGE_ORDER.indexOf('packaging');

  const waitingParts = parts.filter(
    (part) => PART_STAGE_ORDER.indexOf(stages[part] || 'cutting') < packagingIndex
  );
  const arrivedParts = parts.filter((part) => !waitingParts.includes(part));
  const allReady = waitingParts.length === 0;

  const record = assemblyStageRecords.find(
    (item) => item.model_id === model.id && item.stage === 'packaging'
  );
  const completed = Boolean(record?.is_completed);
  const defaultSewingWorkshop = getDefaultSewingWorkshop(model, null, sewingDispatches);

  const [expectedExit, setExpectedExit] = useState(
    record?.expected_exit_date?.slice(0, 10) || todayStr()
  );
  const [vendor, setVendor] = useState(record?.vendor_name || defaultSewingWorkshop);
  const [notes, setNotes] = useState('');
  const [cost, setCost] = useState(
    record?.cost_per_piece != null ? String(record.cost_per_piece) : ''
  );
  const [submitting, setSubmitting] = useState(false);
  const [shortageError, setShortageError] = useState<{
    message: string;
    shortages?: PackagingMaterialShortageItem[];
  } | null>(null);

  useEffect(() => {
    if (!record && !vendor && defaultSewingWorkshop) {
      setVendor(defaultSewingWorkshop);
    }
  }, [record, vendor, defaultSewingWorkshop]);

  useEffect(() => {
    if (record?.expected_exit_date) {
      setExpectedExit(record.expected_exit_date.slice(0, 10));
    }
  }, [record?.expected_exit_date]);

  return (
    <div
      className={`bg-white dark:bg-[#1e1f20] rounded-2xl border p-4 shadow-sm flex flex-col gap-3 transition hover:border-indigo-300 dark:hover:border-indigo-500/50 ${
        completed
          ? 'border-emerald-300 dark:border-emerald-800/60'
          : allReady
          ? 'border-slate-200 dark:border-[#3c4043]'
          : 'border-rose-200 dark:border-rose-800/60'
      }`}
    >
      <ModelHeader model={model} />

      <div className="flex flex-wrap gap-1.5">
        {parts.map((part) => {
          const arrived = PART_STAGE_ORDER.indexOf(stages[part] || 'cutting') >= packagingIndex;
          return (
            <span
              key={part}
              className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                arrived
                  ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                  : 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800/60'
              }`}
            >
              {arrived ? '✓' : '⏳'} {getPartLabel(part)} — {PART_STAGE_LABELS[stages[part] || 'cutting']}
            </span>
          );
        })}
      </div>

      {!allReady && (
        <div className="text-[11px] font-bold text-rose-800 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 rounded-xl px-2.5 py-2 leading-relaxed flex items-start gap-1.5">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <span>
            {`🔒 التعبئة والتغليف مقفولة حتى تصل كل القطع (${arrivedParts.length} من ${parts.length}). `}
            {`في الانتظار: ${waitingParts.map((part) => getPartLabel(part)).join(' / ')}`}
          </span>
        </div>
      )}

      {record?.materials_deducted && (
        <div className="rounded-xl border border-emerald-200 dark:border-emerald-800/60 bg-emerald-50/80 dark:bg-emerald-950/40 px-2.5 py-2 space-y-1">
          <div className="flex items-center gap-1.5 text-[11px] font-black text-emerald-800 dark:text-emerald-300">
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            <span>✅ تم خصم خامات التغليف تلقائياً من المخزن</span>
          </div>
          {Array.isArray(record.materials_deducted_details) &&
            record.materials_deducted_details.length > 0 && (
              <div className="flex flex-wrap gap-1 pt-0.5">
                {record.materials_deducted_details.map((d, idx) => (
                  <span
                    key={`${d.size_rule_id}-${idx}`}
                    className="inline-block px-2 py-0.5 rounded-md bg-white dark:bg-[#1e1f20] border border-emerald-200 dark:border-emerald-800/60 text-[10px] font-bold text-emerald-900 dark:text-emerald-200"
                  >
                    {d.material_name}: {d.amount} {d.unit}
                  </span>
                ))}
              </div>
            )}
        </div>
      )}

      {shortageError && (
        <div className="rounded-xl border-2 border-rose-300 dark:border-rose-800/70 bg-rose-50 dark:bg-rose-950/40 p-2.5 space-y-1.5">
          <div className="flex items-start gap-1.5 text-[11px] font-black text-rose-800 dark:text-rose-300">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600 dark:text-rose-400" />
            <span className="leading-relaxed whitespace-pre-line">{shortageError.message}</span>
          </div>
          {shortageError.shortages && shortageError.shortages.length > 0 && (
            <div className="space-y-1 pt-1 border-t border-rose-200 dark:border-rose-800/60">
              {shortageError.shortages.map((item, idx) => (
                <div
                  key={`${item.size_rule_id}-${idx}`}
                  className="flex flex-wrap items-center justify-between gap-1 bg-white dark:bg-[#1e1f20] rounded-lg px-2 py-1 border border-rose-200 dark:border-rose-800/60 text-[10px] font-bold"
                >
                  <span className="text-slate-800 dark:text-[#e3e3e3]">
                    {item.material_name}
                    {item.size_group_name ? ` (${item.size_group_name})` : ''}
                  </span>
                  <span className="text-rose-700 dark:text-rose-300 font-mono">
                    مطلوب {item.required} • متاح {item.available} • عجز {item.shortage} {item.unit}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="grid grid-cols-3 gap-1.5 text-[10px] font-mono">
        <div className="p-2 rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043]">
          <span className="block text-[9px] font-bold text-slate-500 dark:text-[#9aa0a6]">دخول</span>
          <strong className="text-slate-900 dark:text-[#e3e3e3]">{formatDate(record?.entry_date)}</strong>
        </div>
        <div className="p-2 rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043]">
          <span className="block text-[9px] font-bold text-slate-500 dark:text-[#9aa0a6]">خروج متوقع</span>
          <strong className="text-slate-900 dark:text-[#e3e3e3]">{formatDate(record?.expected_exit_date)}</strong>
        </div>
        <div className="p-2 rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043]">
          <span className="block text-[9px] font-bold text-slate-500 dark:text-[#9aa0a6]">خروج فعلي</span>
          <strong className="text-slate-900 dark:text-[#e3e3e3]">{formatDate(record?.actual_exit_date)}</strong>
        </div>
      </div>

      {record?.vendor_name ? (
        <p className="text-[10px] font-bold text-slate-600 dark:text-[#9aa0a6]">الجهة: {record.vendor_name}</p>
      ) : null}
      {record?.cost_per_piece != null && canViewAssemblyPrices() ? (
        <p className="text-[10px] font-bold text-emerald-700 dark:text-emerald-400">
          سعر التعبئة: {record.cost_per_piece} ج.م
          {record.total_cost ? ` • الإجمالي: ${record.total_cost} ج.م` : ''}
        </p>
      ) : null}

      {canEdit && !completed && (
        <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-[#3c4043]">
          {!record && (
            <>
              <div className="flex items-center gap-1.5">
                <label className="text-[10px] font-bold text-slate-600 dark:text-[#c4c7c5]">الخروج المتوقع</label>
                <input
                  type="date"
                  value={expectedExit}
                  onChange={(event) => setExpectedExit(event.target.value)}
                  className="flex-1 px-2 py-1 rounded-xl border border-slate-300 dark:border-[#3c4043] text-[11px] font-mono bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                />
              </div>
              <WorkshopPicker
                value={vendor}
                onChange={setVendor}
                workshopType="packaging"
                suggestedWorkshop={defaultSewingWorkshop}
                placeholder="الجهة / ورشة التغليف (اختياري)"
                whatsappMessage={`طلب تعبئة وتغليف - موديل ${model.model_code}`}
              />
              {canEditAssemblyPrices() && (
                <div className="flex items-center gap-1.5">
                  <label className="text-[10px] font-bold text-slate-600 dark:text-[#c4c7c5]">سعر التعبئة</label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={cost}
                    onChange={(event) => setCost(event.target.value)}
                    placeholder="0.00"
                    className="flex-1 px-2 py-1 rounded-xl border border-slate-300 dark:border-[#3c4043] text-[11px] font-mono bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] text-center focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                  />
                </div>
              )}
              <input
                type="text"
                value={notes}
                onChange={(event) => setNotes(event.target.value)}
                placeholder="ملاحظات التعبئة والتغليف (اختياري)"
                className="w-full px-2.5 py-1.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] text-[11px] font-semibold focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
              />
              <button
                type="button"
                disabled={!allReady || submitting}
                onClick={async () => {
                  setShortageError(null);
                  setSubmitting(true);
                  const res = await startAssemblyStage({
                    modelId: model.id,
                    stage: 'packaging',
                    expectedExitDate: expectedExit,
                    vendorName: vendor,
                    notes,
                    costPerPiece: canEditAssemblyPrices()
                      ? Math.max(0, parseFloat(cost) || 0)
                      : undefined
                  });
                  setSubmitting(false);
                  if (!res.success) {
                    setShortageError({
                      message:
                        res.message ||
                        'لا يمكن بدء التعبئة والتغليف لعدم كفاية رصيد خامات التغليف.',
                      shortages: res.shortages
                    });
                    return;
                  }
                  setNotes('');
                }}
                className="w-full py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-[10px] font-black transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {submitting ? 'جارٍ فحص المخزون وبدء التعبئة...' : 'بدء التعبئة والتغليف'}
              </button>
            </>
          )}
          {record && (
            <>
              <input
                type="text"
                value={notes}
                onChange={(event) => setNotes(event.target.value)}
                placeholder="ملاحظات استلام التعبئة (اختياري)"
                className="w-full px-2.5 py-1.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] text-[11px] font-semibold focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
              />
              <button
                type="button"
                onClick={() => {
                  receiveAssemblyStage(record.id, todayStr(), notes);
                  setNotes('');
                }}
                className="w-full py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] font-black transition cursor-pointer"
              >
                تسجيل استلام التعبئة
              </button>
            </>
          )}
        </div>
      )}

      {completed && (
        <p className="text-[10px] font-bold text-slate-600 dark:text-[#c4c7c5] bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] rounded-xl px-2.5 py-1.5 text-center">
          ✅ التعبئة والتغليف مكتملة — الموديل انتقل إلى قسم الدَست.
        </p>
      )}
    </div>
  );
};
/* ------------------------------------------------------------------ */
/* Dest (model-level, gated by packaging requirements + all parts)    */
/* ------------------------------------------------------------------ */

const DestCard: React.FC<{ model: DesignModel; canEdit: boolean }> = ({ model, canEdit }) => {
  const {
    assemblyStageRecords,
    sewingDispatches,
    startAssemblyStage,
    receiveAssemblyStage,
    getPackagingRequirement,
    getPartStages,
    canEditAssemblyPrices,
    canViewAssemblyPrices
  } = useApp();
  const record = assemblyStageRecords.find(
    (item) => item.model_id === model.id && item.stage === 'dest'
  );
  const requirement = getPackagingRequirement(model.id);
  const stages = getPartStages(model.id);
  const parts = modelParts(model);
  const destIndex = PART_STAGE_ORDER.indexOf('dest');
  const waitingDest = parts.filter(
    (part) => PART_STAGE_ORDER.indexOf(stages[part] || 'cutting') < destIndex
  );
  const defaultSewingWorkshop = getDefaultSewingWorkshop(model, null, sewingDispatches);
  const expectedCount =
    record?.expected_pieces && record.expected_pieces > 0
      ? record.expected_pieces
      : modelPackagingPieces(model);

  const [expectedExit, setExpectedExit] = useState(
    record?.expected_exit_date?.slice(0, 10) || todayStr()
  );
  const [vendor, setVendor] = useState(record?.vendor_name || defaultSewingWorkshop);
  const [notes, setNotes] = useState('');
  const [cost, setCost] = useState(
    record?.cost_per_piece != null ? String(record.cost_per_piece) : ''
  );
  const [completedInput, setCompletedInput] = useState<string>(
    record?.completed_pieces !== null && record?.completed_pieces !== undefined
      ? String(record.completed_pieces)
      : String(expectedCount)
  );
  const [destSubmitting, setDestSubmitting] = useState(false);

  useEffect(() => {
    if (!record && !vendor && defaultSewingWorkshop) {
      setVendor(defaultSewingWorkshop);
    }
  }, [record, vendor, defaultSewingWorkshop]);

  useEffect(() => {
    if (record?.expected_exit_date) {
      setExpectedExit(record.expected_exit_date.slice(0, 10));
    }
  }, [record?.expected_exit_date]);

  useEffect(() => {
    if (record?.completed_pieces !== null && record?.completed_pieces !== undefined) {
      setCompletedInput(String(record.completed_pieces));
    } else if (!record) {
      setCompletedInput(String(expectedCount));
    }
  }, [record?.completed_pieces, record, expectedCount]);

  const parsedCompleted =
    completedInput.trim() === ''
      ? null
      : Math.max(0, Math.floor(Number(completedInput) || 0));
  const displayCompleted = record?.is_completed
    ? record.completed_pieces ?? expectedCount
    : parsedCompleted;
  const liveShortage =
    record?.is_completed
      ? record.shortage_pieces ?? Math.max(0, expectedCount - (displayCompleted ?? expectedCount))
      : displayCompleted !== null
      ? Math.max(0, expectedCount - displayCompleted)
      : 0;

  const requirementComplete = Boolean(requirement?.is_complete);
  const allArrived = waitingDest.length === 0;
  // التسلسل الإلزامي: لا يبدأ الدَست إلا بعد اكتمال التعبئة لكل القطع والمتطلبات.
  const outOfSequence = !record && !allArrived;
  const blocked = !requirementComplete || outOfSequence;

  return (
    <div
      className={`bg-white dark:bg-[#1e1f20] rounded-2xl border p-4 shadow-sm flex flex-col gap-3 transition hover:border-indigo-300 dark:hover:border-indigo-500/50 ${
        record?.is_completed
          ? 'border-emerald-300 dark:border-emerald-800/60'
          : blocked
          ? 'border-rose-200 dark:border-rose-800/60'
          : 'border-slate-200 dark:border-[#3c4043]'
      }`}
    >
      <ModelHeader model={model} />

      <div className="grid grid-cols-3 gap-1.5 text-[10px] font-mono">
        <div className="p-2 rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043]">
          <span className="block text-[9px] font-bold text-slate-500 dark:text-[#9aa0a6]">دخول</span>
          <strong className="text-slate-900 dark:text-[#e3e3e3]">{formatDate(record?.entry_date)}</strong>
        </div>
        <div className="p-2 rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043]">
          <span className="block text-[9px] font-bold text-slate-500 dark:text-[#9aa0a6]">خروج متوقع</span>
          <strong className="text-slate-900 dark:text-[#e3e3e3]">{formatDate(record?.expected_exit_date)}</strong>
        </div>
        <div className="p-2 rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043]">
          <span className="block text-[9px] font-bold text-slate-500 dark:text-[#9aa0a6]">خروج فعلي</span>
          <strong className="text-slate-900 dark:text-[#e3e3e3]">{formatDate(record?.actual_exit_date)}</strong>
        </div>
      </div>

      {/* ملخص أعداد الدَست: العدد الفعلي للموديل مقابل المنفذ والعجز التلقائي */}
      <div className="grid grid-cols-3 gap-1.5 text-center">
        <div className="p-2 rounded-xl bg-indigo-50/70 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800/60">
          <span className="block text-[9px] font-bold text-indigo-600 dark:text-indigo-400">العدد الفعلي (المتوقع)</span>
          <strong className="text-xs font-black text-indigo-900 dark:text-indigo-200 font-mono">{expectedCount}</strong>
        </div>
        <div className="p-2 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60">
          <span className="block text-[9px] font-bold text-emerald-700 dark:text-emerald-400">العدد المنفذ فعلياً</span>
          <strong className="text-xs font-black text-emerald-900 dark:text-emerald-200 font-mono">
            {displayCompleted !== null ? displayCompleted : '—'}
          </strong>
        </div>
        <div
          className={`p-2 rounded-xl border ${
            liveShortage > 0
              ? 'bg-rose-50 dark:bg-rose-950/40 border-rose-300 dark:border-rose-800/60 text-rose-800 dark:text-rose-300'
              : 'bg-slate-50 dark:bg-[#28292c] border-slate-200 dark:border-[#3c4043] text-slate-700 dark:text-[#c4c7c5]'
          }`}
        >
          <span className="block text-[9px] font-bold">العجز التلقائي</span>
          <strong className="text-xs font-black font-mono">
            {liveShortage > 0 ? `-${liveShortage}` : '0'}
          </strong>
        </div>
      </div>

      {record?.vendor_name ? (
        <p className="text-[10px] font-bold text-slate-600 dark:text-[#9aa0a6]">الجهة: {record.vendor_name}</p>
      ) : null}
      {record?.cost_per_piece != null && canViewAssemblyPrices() ? (
        <p className="text-[10px] font-bold text-emerald-700 dark:text-emerald-400">
          سعر الدَست: {record.cost_per_piece} ج.م
          {record.total_cost ? ` • الإجمالي: ${record.total_cost} ج.م` : ''}
        </p>
      ) : null}

      {blocked && (
        <div className="text-[10px] font-bold text-rose-800 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 rounded-xl px-2.5 py-2 leading-relaxed flex items-start gap-1.5">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <span>
            {outOfSequence ? (
              <>
                لا يمكن بدء الدَست قبل اكتمال استلام كل القطع من التعبئة والتغليف.
                {` في الانتظار: ${waitingDest.map((part) => getPartLabel(part)).join(' / ')}`}
              </>
            ) : (
              <>
                لا يمكن بدء الدَست قبل استكمال متطلبات التصوير والورق والكروت من قسم «المتطلبات الثانوية للموديلات».
                {requirement?.missing_steps?.length
                  ? ` المتبقي: ${requirement.missing_steps.join(' / ')}`
                  : ''}
              </>
            )}
          </span>
        </div>
      )}

      {canEdit && (
        <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-[#3c4043]">
          {!record || !record.is_completed ? (
            <>
              <div className="flex items-center gap-1.5">
                <label className="text-[10px] font-bold text-slate-600 dark:text-[#c4c7c5] shrink-0">
                  العدد اللي اتعمل فعلياً
                </label>
                <input
                  type="number"
                  min={0}
                  value={completedInput}
                  onChange={(event) => setCompletedInput(event.target.value)}
                  placeholder={String(expectedCount)}
                  className="flex-1 px-2 py-1 rounded-xl border border-indigo-300 dark:border-indigo-700 text-[11px] font-mono font-bold bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] text-center focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                />
                <span className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6] shrink-0">
                  من {expectedCount}
                </span>
              </div>
              {liveShortage > 0 && (
                <p className="text-[10px] font-black text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 rounded-xl px-2.5 py-1">
                  ⚠️ يوجد عجز قدره {liveShortage} قطعة (المتوقع {expectedCount} — المنفذ{' '}
                  {displayCompleted ?? 0}) وسيُحفظ تلقائياً في التقارير وأوراق الإنتاج.
                </p>
              )}
              <div className="flex items-center gap-1.5">
                <label className="text-[10px] font-bold text-slate-600 dark:text-[#c4c7c5]">الخروج المتوقع</label>
                <input
                  type="date"
                  value={expectedExit}
                  onChange={(event) => setExpectedExit(event.target.value)}
                  className="flex-1 px-2 py-1 rounded-xl border border-slate-300 dark:border-[#3c4043] text-[11px] font-mono bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                />
              </div>
              {!record && (
                <>
                  <WorkshopPicker
                    value={vendor}
                    onChange={setVendor}
                    workshopType="packaging"
                    suggestedWorkshop={defaultSewingWorkshop}
                    placeholder="الجهة / ورشة الدَست (اختياري)"
                    whatsappMessage={`طلب دَست - موديل ${model.model_code}`}
                  />
                  {canEditAssemblyPrices() && (
                    <div className="flex items-center gap-1.5">
                      <label className="text-[10px] font-bold text-slate-600 dark:text-[#c4c7c5]">سعر الدَست</label>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={cost}
                        onChange={(event) => setCost(event.target.value)}
                        placeholder="0.00"
                        className="flex-1 px-2 py-1 rounded-xl border border-slate-300 dark:border-[#3c4043] text-[11px] font-mono bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] text-center focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                      />
                    </div>
                  )}
                </>
              )}
              <input
                type="text"
                value={notes}
                onChange={(event) => setNotes(event.target.value)}
                placeholder={record ? 'ملاحظات الدَست / الاستلام (اختياري)' : 'ملاحظات الدَست (اختياري)'}
                className="w-full px-2.5 py-1.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] text-[11px] font-semibold focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
              />
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={Boolean(blocked) || destSubmitting}
                  onClick={async () => {
                    if (destSubmitting) return;
                    setDestSubmitting(true);
                    try {
                      await startAssemblyStage({
                        modelId: model.id,
                        stage: 'dest',
                        expectedExitDate: expectedExit,
                        vendorName: vendor,
                        notes,
                        costPerPiece: canEditAssemblyPrices()
                          ? Math.max(0, parseFloat(cost) || 0)
                          : undefined,
                        expectedPieces: expectedCount,
                        completedPieces: parsedCompleted ?? undefined
                      });
                      setNotes('');
                    } finally {
                      setDestSubmitting(false);
                    }
                  }}
                  className="flex-1 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-[10px] font-black transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  {destSubmitting ? 'جارٍ الحفظ...' : record ? 'تحديث بيانات الدَست' : 'بدء قسم الدَست'}
                </button>
                {record && (
                  <button
                    type="button"
                    disabled={destSubmitting}
                    onClick={() => {
                      if (destSubmitting) return;
                      setDestSubmitting(true);
                      receiveAssemblyStage(
                        record.id,
                        todayStr(),
                        notes,
                        parsedCompleted ?? undefined
                      );
                      setNotes('');
                      window.setTimeout(() => setDestSubmitting(false), 600);
                    }}
                    className="flex-1 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] font-black transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    تسجيل استلام
                  </button>
                )}
              </div>
            </>
          ) : (
            <p className="text-[10px] font-bold text-slate-600 dark:text-[#c4c7c5] bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] rounded-xl px-2.5 py-1.5 text-center">
              ✅ المرحلة مكتملة ومُستلمة. لتعديل التواريخ استخدم سجل التتبع في «حركة الموديلات».
            </p>
          )}
        </div>
      )}
    </div>
  );
};



/* ------------------------------------------------------------------ */
/* Main view                                                          */
/* ------------------------------------------------------------------ */

export interface AssemblyPackagingViewProps {
  /** عند التحديد تعرض الصفحة مرحلة واحدة مستقلة بدون أزرار تبديل داخلية */
  fixedTab?: 'finishing' | 'ironing' | 'packaging';
  initialModelId?: string;
  initialModelTrigger?: number;
  onClearInitialModel?: () => void;
}

const STAGE_PAGE_META: Record<
  'finishing' | 'ironing' | 'packaging',
  { title: string; subtitle: string; iconTone: string; icon: React.ReactNode }
> = {
  finishing: {
    title: 'قسم التشطيب',
    subtitle: 'تسجيل دخول وخروج قطع الموديلات من ورش التشطيب ومتابعة المواعيد والموديلات السابقة',
    iconTone:
      'bg-purple-50 dark:bg-purple-950/40 text-purple-600 dark:text-purple-400 border border-purple-200 dark:border-purple-800/60',
    icon: <Sparkles className="w-6 h-6" />
  },
  ironing: {
    title: 'قسم المكواة',
    subtitle: 'تسجيل دخول وخروج قطع الموديلات من المكواة بعد التشطيب ومتابعة التسليم للتعبئة والتغليف',
    iconTone:
      'bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-400 border border-rose-200 dark:border-rose-800/60',
    icon: <Flame className="w-6 h-6" />
  },
  packaging: {
    title: 'قسم التعبئة والتغليف',
    subtitle: 'إدخال الموديلات المكتملة من المكواة، خصم خامات التغليف تلقائياً، وتسليمها لقسم الدست',
    iconTone:
      'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800/60',
    icon: <Package className="w-6 h-6" />
  }
};

export const AssemblyPackagingView: React.FC<AssemblyPackagingViewProps> = ({
  fixedTab = 'finishing',
  initialModelId,
  initialModelTrigger,
  onClearInitialModel
}) => {
  if (fixedTab === 'finishing') {
    return (
      <FinishingView
        initialModelId={initialModelId}
        initialModelTrigger={initialModelTrigger}
        onClearInitialModel={onClearInitialModel}
      />
    );
  }
  if (fixedTab === 'ironing') {
    return (
      <IroningView
        initialModelId={initialModelId}
        initialModelTrigger={initialModelTrigger}
        onClearInitialModel={onClearInitialModel}
      />
    );
  }
  if (fixedTab === 'packaging') {
    return (
      <PackagingView
        initialModelId={initialModelId}
        initialModelTrigger={initialModelTrigger}
        onClearInitialModel={onClearInitialModel}
      />
    );
  }
  return (
    <AssemblyPackagingStageView
      fixedTab={fixedTab}
      initialModelId={initialModelId}
      initialModelTrigger={initialModelTrigger}
      onClearInitialModel={onClearInitialModel}
    />
  );
};

const AssemblyPackagingStageView: React.FC<AssemblyPackagingViewProps> = ({
  fixedTab = 'finishing',
  initialModelId,
  initialModelTrigger,
  onClearInitialModel
}) => {
  const {
    models,
    factories,
    workshops,
    sewingDispatches,
    packagingRequirements,
    finishingRecords,
    assemblyStageRecords,
    getPartStages,
    hasPermission,
    hasAssemblyPackagingAccess,
    canViewPreviousModels,
    exportAssemblyPackagingCsv
  } = useApp();

  const canEdit = hasAssemblyPackagingAccess(true);
  const activeTab: TabKey = fixedTab;
  const pageMeta = STAGE_PAGE_META[fixedTab];
  const [searchTerm, setSearchTerm] = useState('');
  const [sortBy, setSortBy] = useState<AssemblySortKey>('code_asc');
  const [funnelOpen, setFunnelOpen] = useState(false);
  const [funnelFilter, setFunnelFilter] = useState<AdvancedFunnelFilterState>(
    EMPTY_ADVANCED_FUNNEL_STATE
  );
  const [opsLogFilter, setOpsLogFilter] = useState<OperationsLogFilterState>(
    EMPTY_OPERATIONS_LOG_FILTER
  );
  const [showCompleted, setShowCompleted] = useState(false);
  const [deepLinkCompletedOverride, setDeepLinkCompletedOverride] = useState(false);
  const effectiveShowCompleted =
    (showCompleted && canViewPreviousModels()) || deepLinkCompletedOverride;

  const eligibleModels = useMemo(() => {
    const withRecords = new Set<string>([
      ...finishingRecords.map((record) => record.model_id),
      ...assemblyStageRecords.map((record) => record.model_id)
    ]);
    return models.filter(
      (model) =>
        !model.is_deleted && (ELIGIBLE_STATUSES.includes(model.status) || withRecords.has(model.id))
    );
  }, [models, finishingRecords, assemblyStageRecords]);

  const getModelTabFacilities = (model: DesignModel): string[] => {
    const names: string[] = [];
    if (activeTab === 'finishing') {
      finishingRecords
        .filter((r) => r.model_id === model.id)
        .forEach((r) => {
          if (r.vendor_name) names.push(r.vendor_name.trim());
        });
    } else {
      assemblyStageRecords
        .filter((r) => r.model_id === model.id && r.stage === activeTab)
        .forEach((r) => {
          if (r.vendor_name) names.push(r.vendor_name.trim());
        });
    }
    if (names.length === 0) {
      sewingDispatches
        .filter((d) => d.model_id === model.id)
        .forEach((d) => {
          if (d.workshop_name) names.push(d.workshop_name.trim());
        });
      if (model.sewing_workshop) names.push(model.sewing_workshop.trim());
    }
    return Array.from(new Set(names.filter(Boolean)));
  };

  const getModelTabStartDate = (model: DesignModel): string | null => {
    if (activeTab === 'finishing') {
      const recs = finishingRecords.filter((r) => r.model_id === model.id && r.entry_date);
      const open = recs.find((r) => !r.is_received);
      return (open || recs[0])?.entry_date || model.created_at || null;
    }
    const recs = assemblyStageRecords.filter(
      (r) => r.model_id === model.id && r.stage === activeTab && r.entry_date
    );
    const open = recs.find((r) => !r.is_completed);
    return (open || recs[0])?.entry_date || model.created_at || null;
  };

  const getModelPieceLabels = (model: DesignModel): string[] => {
    const labels: string[] = [];
    modelParts(model).forEach((p) => {
      labels.push(p, getPartLabel(p));
    });
    (model.routing_groups || []).forEach((g) => {
      if (g.name) labels.push(g.name);
    });
    (model.routing_pieces || []).forEach((p) => {
      if (p.name) labels.push(p.name);
    });
    return Array.from(new Set(labels.filter(Boolean)));
  };

  const assemblyFunnelFacilityOptions = useMemo(() => {
    const names = new Set<string>();
    eligibleModels.forEach((m) => getModelTabFacilities(m).forEach((n) => names.add(n)));
    workshops
      .filter((w) => {
        const types = Array.isArray(w.workshop_type) ? w.workshop_type : [];
        return types.length === 0 || types.includes(activeTab as WorkshopType);
      })
      .forEach((w) => {
        if (w.name) names.add(w.name.trim());
      });
    return Array.from(names).filter(Boolean).sort((a, b) => a.localeCompare(b, 'ar'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eligibleModels, finishingRecords, assemblyStageRecords, sewingDispatches, workshops, activeTab]);

  const assemblyPieceOptions = useMemo(
    () =>
      buildPieceFilterOptions(
        eligibleModels.flatMap((m) => [
          ...(m.routing_groups || []).map((g) => g.name),
          ...(m.routing_pieces || []).map((p) => p.name)
        ])
      ),
    [eligibleModels]
  );

  const assemblyModelTypes = useMemo(
    () => Array.from(new Set(eligibleModels.map((m) => m.model_type || '').filter(Boolean))),
    [eligibleModels]
  );

  const visibleModels = useMemo(() => {
    const term = toLatinDigits(searchTerm).trim().toLowerCase();
    return eligibleModels.filter((model) => {
      if (
        !matchesAdvancedFunnelFilter(funnelFilter, {
          model,
          facilityNames: getModelTabFacilities(model),
          pieceValues: getModelPieceLabels(model)
        })
      ) {
        return false;
      }
      if (!term) return true;
      return (
        model.model_code.toLowerCase().includes(term) ||
        (model.model_type || '').toLowerCase().includes(term) ||
        getModelTabFacilities(model).some((f) => f.toLowerCase().includes(term))
      );
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eligibleModels, searchTerm, funnelFilter, finishingRecords, assemblyStageRecords, sewingDispatches, activeTab]);

  /** كل القطع وصلت إلى المرحلة المطلوبة أو تجاوزتها. */
  const allPartsAtOrBeyond = (model: DesignModel, stage: PartStage) => {
    const parts = modelParts(model);
    if (!parts.length) return false;
    const stages = getPartStages(model.id);
    const threshold = PART_STAGE_ORDER.indexOf(stage);
    return parts.every(
      (part) => PART_STAGE_ORDER.indexOf(stages[part] || 'cutting') >= threshold
    );
  };

  const isDoneForTab = (model: DesignModel, tab: TabKey) => {
    if (tab === 'finishing') return allPartsAtOrBeyond(model, 'ironing');
    if (tab === 'ironing') return allPartsAtOrBeyond(model, 'packaging');
    if (tab === 'packaging') return allPartsAtOrBeyond(model, 'dest');
    return allPartsAtOrBeyond(model, 'completed');
  };

  /** هل يظهر الموديل في هذا التبويب حسب المرحلة الحالية لكل قطعة؟ */
  const modelInTab = (model: DesignModel, tab: TabKey): boolean => {
    const stages = Object.values(getPartStages(model.id)) as PartStage[];
    if (!stages.length) return false;
    const rank = (stage: PartStage) => PART_STAGE_ORDER.indexOf(stage);
    if (tab === 'finishing') {
      // تظل البطاقة ظاهرة ما دامت هناك قطعة لم تُستلم من التشطيب بعد (حتى لو تقدّمت قطعة أخرى).
      return stages.some((stage) => rank(stage) <= rank('finishing'));
    }
    if (tab === 'ironing') {
      return stages.some((stage) => stage === 'ironing');
    }
    if (tab === 'packaging') {
      // بطاقة تغليف واحدة تظهر بمجرد وصول أول قطعة، وتُقفل حتى وصول كل القطع.
      return (
        stages.some((stage) => rank(stage) >= rank('packaging')) &&
        !stages.every((stage) => rank(stage) >= rank('dest'))
      );
    }
    // الدَست: لا يظهر الموديل إلا بعد اكتمال تعبئة كل القطع (ويُخفى بعد اكتمال الدَست).
    return (
      stages.every((stage) => rank(stage) >= rank('packaging')) &&
      !stages.every((stage) => stage === 'completed')
    );
  };

  const pendingCountForTab = (tab: TabKey) =>
    visibleModels.filter((model) => modelInTab(model, tab) && !isDoneForTab(model, tab)).length;

  const completedCountForTab = (tab: TabKey) =>
    visibleModels.filter((model) => isDoneForTab(model, tab)).length;

  const lastHandledAssemblyDeepLinkRef = React.useRef<string>('');
  useEffect(() => {
    const key = String(initialModelId || '').trim();
    if (!key || !models.length) return;
    const token = `${key}#${initialModelTrigger || 0}`;
    if (lastHandledAssemblyDeepLinkRef.current === token) return;

    const matched = models.find(
      (m) =>
        !m.is_deleted &&
        (String(m.id) === key || String(m.model_code || '').trim() === key)
    );
    if (!matched) return;
    lastHandledAssemblyDeepLinkRef.current = token;

    setSearchTerm(matched.model_code);
    if (isDoneForTab(matched, activeTab)) {
      setShowCompleted(true);
      setDeepLinkCompletedOverride(true);
    } else {
      setShowCompleted(false);
      setDeepLinkCompletedOverride(false);
    }
    onClearInitialModel?.();
  }, [initialModelId, initialModelTrigger, models, activeTab, onClearInitialModel]);

  const sortedModels = useMemo(() => {
    return visibleModels
      .filter((model) =>
        effectiveShowCompleted
          ? isDoneForTab(model, activeTab)
          : modelInTab(model, activeTab) && !isDoneForTab(model, activeTab)
      )
      .sort((a, b) => {
        if (sortBy === 'code_desc') return compareNatural(b.model_code, a.model_code);
        if (sortBy === 'qty_desc') return Number(b.target_cut_quantity || 0) - Number(a.target_cut_quantity || 0);
        if (sortBy === 'qty_asc') return Number(a.target_cut_quantity || 0) - Number(b.target_cut_quantity || 0);
        if (sortBy === 'newest') return toTimestamp(b.created_at) - toTimestamp(a.created_at);
        if (sortBy === 'oldest') return toTimestamp(a.created_at) - toTimestamp(b.created_at);
        return compareNatural(a.model_code, b.model_code);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    visibleModels,
    activeTab,
    effectiveShowCompleted,
    sortBy,
    finishingRecords,
    assemblyStageRecords,
    models
  ]);

  const opsAssemblyFacilityOptions = useMemo(
    () =>
      buildFacilityOptionsWithCounts(
        sortedModels.flatMap((m) => getModelTabFacilities(m))
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sortedModels, finishingRecords, assemblyStageRecords, sewingDispatches, activeTab]
  );

  const opsFilteredModels = useMemo(
    () =>
      sortedModels.filter((model) => {
        const facs = getModelTabFacilities(model);
        const pieces = getModelPieceLabels(model);
        const matchesFacilityOrAll =
          opsLogFilter.facility === 'all' ||
          facs.some((f) => f.toLowerCase() === opsLogFilter.facility.trim().toLowerCase());
        if (!matchesFacilityOrAll) return false;
        return matchesOperationsLogFilter(
          { ...opsLogFilter, facility: 'all' },
          {
            searchTexts: [model.model_code, model.model_type, ...facs, ...pieces],
            pieceValues: pieces,
            startDate: getModelTabStartDate(model),
            factoryId: model.factory_id || model.factory || null
          }
        );
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sortedModels, opsLogFilter, finishingRecords, assemblyStageRecords, sewingDispatches, activeTab]
  );

  const tabFacilityLabel =
    activeTab === 'finishing'
      ? 'ورشة التشطيب'
      : activeTab === 'ironing'
      ? 'ورشة المكواة'
      : 'ورشة التغليف';

  return (
    <div className="max-w-7xl mx-auto space-y-5 min-w-0 overflow-x-hidden">
      {/* Header */}
      <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] p-5 sm:p-6 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3 min-w-0">
            <div className={`w-12 h-12 rounded-2xl flex items-center justify-center shrink-0 ${pageMeta.iconTone}`}>
              {pageMeta.icon}
            </div>
            <div className="min-w-0">
              <h2 className="text-xl font-black text-slate-900 dark:text-[#e3e3e3]">{pageMeta.title}</h2>
              <p className="text-[12px] text-slate-600 dark:text-[#c4c7c5] font-semibold mt-1 leading-relaxed">
                {pageMeta.subtitle}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="px-3 py-1.5 rounded-full bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60 text-[11px] font-black">
              متبقي في المرحلة: {pendingCountForTab(activeTab)}
            </div>
            <div className="px-3 py-1.5 rounded-full bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60 text-[11px] font-black">
              منتهي منها: {completedCountForTab(activeTab)}
            </div>
            <button
              type="button"
              onClick={exportAssemblyPackagingCsv}
              className="flex items-center gap-1.5 px-4 py-1.5 rounded-xl bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-800 dark:text-[#e3e3e3] hover:bg-slate-50 dark:hover:bg-[#323438] text-[11px] font-black transition cursor-pointer"
            >
              <span>📊 تصدير Excel</span>
            </button>
          </div>
        </div>
      </div>

      {/* Search + Sort + Funnel + Previous Models (No internal stage-switching tabs) */}
      <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] p-4 shadow-sm space-y-3 min-w-0 overflow-hidden">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <div className="relative flex-1 min-w-0 sm:min-w-[180px]">
            <Search className="w-4 h-4 text-slate-400 absolute top-1/2 -translate-y-1/2 start-3" />
            <input
              type="text"
              value={searchTerm}
              onChange={(event) => setSearchTerm(event.target.value)}
              placeholder="بحث بكود الموديل أو النوع أو الورشة..."
              className="w-full ps-9 pe-3 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
            />
          </div>
          <SortBySelect
            value={sortBy}
            onChange={(v) => setSortBy(v as AssemblySortKey)}
            options={ASSEMBLY_SORT_OPTIONS}
          />
          <AdvancedFilterFunnelButton
            open={funnelOpen}
            onToggle={() => setFunnelOpen((v) => !v)}
            activeCount={countActiveAdvancedFilters(funnelFilter)}
          />
          <CompletedModelsToggle
            enabled={effectiveShowCompleted}
            count={completedCountForTab(activeTab)}
            onChange={setShowCompleted}
            tone="orange"
          />
        </div>
        <AdvancedFilterFunnelPanel
          open={funnelOpen}
          value={funnelFilter}
          onChange={setFunnelFilter}
          facilityLabel={tabFacilityLabel}
          facilityOptions={assemblyFunnelFacilityOptions}
          pieceOptions={assemblyPieceOptions}
          factories={factories}
          modelTypes={assemblyModelTypes}
        />
      </div>

      {/* Active Operations Log Instant Filter Bar */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 px-1">
          <h3 className="text-sm font-black text-slate-800 dark:text-[#e3e3e3]">
            {effectiveShowCompleted
              ? `سجل التشغيلات المنتهية — ${pageMeta.title}`
              : `سجل التشغيلات والموديلات النشطة — ${pageMeta.title}`}
          </h3>
          <span className="text-xs font-bold text-slate-500 dark:text-[#9aa0a6]">
            المعروض: {toLatinDigits(opsFilteredModels.length)} من {toLatinDigits(sortedModels.length)}
          </span>
        </div>
        <OperationsLogFilterBar
          value={opsLogFilter}
          onChange={setOpsLogFilter}
          totalCount={sortedModels.length}
          filteredCount={opsFilteredModels.length}
          facilityMode="workshop"
          facilityOptions={opsAssemblyFacilityOptions}
          pieceOptions={assemblyPieceOptions}
          factories={factories}
          placeholder="تصفية سريعة بكود الموديل أو الورشة أو القطعة..."
        />
      </div>

      {/* Cards grid */}
      {opsFilteredModels.length === 0 ? (
        <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-dashed border-slate-300 dark:border-[#3c4043] p-10 text-center shadow-sm">
          <Package className="w-10 h-10 text-slate-300 dark:text-[#8e918f] mx-auto mb-3" />
          <p className="text-sm font-black text-slate-700 dark:text-[#e3e3e3]">
            لا توجد موديلات مطابقة في {pageMeta.title}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-[#9aa0a6] font-semibold mt-1">
            تظهر الموديلات هنا بعد اكتمال العد والفرز بعد المكن أو عدّل خيارات التصفية.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {opsFilteredModels.map((model) => {
            const ended = isDoneForTab(model, activeTab);
            // منع أي إجراء تحويل مسبق على موديل منتهٍ من هذا التبويب.
            const effectiveCanEdit = canEdit && !ended;
            const card =
              activeTab === 'finishing' ? (
                <FinishingCard model={model} canEdit={effectiveCanEdit} />
              ) : activeTab === 'ironing' ? (
                <IroningCard model={model} canEdit={effectiveCanEdit} />
              ) : activeTab === 'packaging' ? (
                <PackagingCard model={model} canEdit={effectiveCanEdit} />
              ) : (
                <DestCard model={model} canEdit={effectiveCanEdit} />
              );

            return (
              <div
                key={model.id}
                className={
                  ended
                    ? 'rounded-2xl border-2 border-dashed border-slate-300 dark:border-[#3c4043] bg-slate-50/70 dark:bg-[#1e1f20]/50 p-1.5'
                    : ''
                }
              >
                {ended && (
                  <div className="px-1 pb-1.5 space-y-1.5">
                    <EndedModelBadge currentStage={currentStageLabel(model)} />
                    <div className="w-full py-2 rounded-xl bg-slate-100 dark:bg-[#28292c] text-slate-600 dark:text-[#9aa0a6] border border-slate-200 dark:border-[#3c4043] font-bold text-[11px] text-center cursor-not-allowed">
                      <span>🔒 تم الانتهاء وخرج بالفعل من هذه المرحلة</span>
                      <Lock className="w-3.5 h-3.5 inline ms-1" />
                    </div>
                  </div>
                )}
                {card}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default AssemblyPackagingView;

