import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Barcode,
  Bell,
  BellOff,
  Building2,
  Calendar,
  Camera,
  Check,
  CheckCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardList,
  Clock,
  FileSpreadsheet,
  Flame,
  Hourglass,
  Layers,
  Loader2,
  Lock,
  Package,
  PenLine,
  Printer,
  Scale,
  Search,
  Send,
  Tag,
  Truck,
  X
} from 'lucide-react';
import { api } from '../api/client';
import { useApp } from '../context/AppContext';
import {
  AssemblyStageRecord,
  GarmentPart,
  Model,
  PART_STAGE_LABELS,
  PART_STAGE_ORDER,
  PackagingMaterialShortageItem,
  PackagingExpectedBreakdown,
  PackagingVarianceMatrix,
  PartStage,
  SECONDARY_REQ_STATUS_LABELS,
  SecondaryReqStatus,
  getPartLabel
} from '../types';
import { stageBeyond } from '../utils/completedModels';
import { CsvValue, datedFileName, exportCsv } from '../utils/exportExcel';
import { toLatinDigits } from '../utils/latinDigits';
import { useModalBackHandler } from '../utils/mobileBackNav';
import { modelPackagingPieces } from '../utils/packagingMaterials';
import { resolveSewingWorkshopsForPrint } from '../utils/printFacilityResolver';
import { printFinishingProductionLogSheet } from '../utils/printFinishingProductionLogSheet';
import {
  AdvancedFilterFunnelButton,
  AdvancedFilterFunnelPanel,
  AdvancedFunnelFilterState,
  EMPTY_ADVANCED_FUNNEL_STATE,
  countActiveAdvancedFilters,
  matchesAdvancedFunnelFilter
} from './AdvancedFilterFunnel';
import { CompletedModelsToggle, EndedModelBadge } from './CompletedModelsToggle';
import { FinishingDailyProductionModal } from './FinishingDailyProductionModal';
import { FinishingPrintModal } from './FinishingPrintModal';
import { PackagingVarianceMatrixTable } from './PackagingVarianceMatrixTable';
import {
  EMPTY_OPERATIONS_LOG_FILTER,
  OperationsLogFilterBar,
  OperationsLogFilterState,
  buildFacilityOptionsWithCounts,
  matchesOperationsLogFilter
} from './OperationsLogFilterBar';
import { SortBySelect, compareNatural, toTimestamp } from './SortBySelect';
import { WorkshopEvaluationModal, WorkshopEvaluationTarget } from './WorkshopEvaluationModal';
import { ZoomableImage } from './ZoomableImage';

type PackagingSortKey = 'newest' | 'oldest' | 'code_asc' | 'code_desc' | 'qty_desc' | 'qty_asc';

const PACKAGING_SORT_OPTIONS: { value: PackagingSortKey; label: string }[] = [
  { value: 'newest', label: 'الأحدث أولاً' },
  { value: 'oldest', label: 'الأقدم أولاً' },
  { value: 'code_asc', label: 'الكود (تصاعدي)' },
  { value: 'code_desc', label: 'الكود (تنازلي)' },
  { value: 'qty_desc', label: 'العدد (الأكثر أولاً)' },
  { value: 'qty_asc', label: 'العدد (الأقل أولاً)' }
];

const INTERNAL_PACKAGING_LABEL = 'تعبئة وتغليف داخلي بالمصنع';

const getTodayIso = (): string => {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};

const getOffsetDateIso = (daysAhead: number): string => {
  const dt = new Date();
  dt.setDate(dt.getDate() + daysAhead);
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};

const safePosInt = (val: unknown): number => {
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
};

interface ReadyPackagingCard {
  id: string;
  model: Model;
  partsSummary: string;
  isMultiPart: boolean;
  readyQuantity: number;
  previousWorkshopName: string;
  photoStatus: SecondaryReqStatus;
  barcodeStatus: SecondaryReqStatus;
  cardsStatus: SecondaryReqStatus;
  packagingReqComplete: boolean;
  applicableRulesCount: number;
}

interface WaitingSiblingModel {
  model: Model;
  arrivedItems: Array<{ label: string; stageLabel: string }>;
  waitingItems: Array<{ label: string; stageLabel: string }>;
}

interface EndedPackagingCard {
  id: string;
  model: Model;
  partsSummary: string;
  stageLabel: string;
}

/* -------------------------------------------------------------------------- */
/* Custom Searchable Packaging Entity Picker (ZERO native <select>)           */
/* -------------------------------------------------------------------------- */

interface EntityOption {
  id: string;
  name: string;
  badge?: string;
  subtitle?: string;
  isPreviousDefault?: boolean;
  isInternal?: boolean;
  phone?: string;
  whatsappGroupLink?: string;
}

const PackagingEntityPicker: React.FC<{
  value: string;
  onChange: (name: string) => void;
  options: EntityOption[];
  placeholder?: string;
}> = ({ value, onChange, options, placeholder = 'ابحث أو اكتب اسم جهة / ورشة التعبئة والتغليف...' }) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState(value);
  const [highlightIndex, setHighlightIndex] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setQuery(value);
  }, [value]);

  useEffect(() => {
    if (!open) return;
    const onOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onOutside);
    return () => document.removeEventListener('mousedown', onOutside);
  }, [open]);

  const normQuery = toLatinDigits(query || '').trim().toLowerCase();

  const filtered = useMemo(() => {
    if (!normQuery) return options;
    return options.filter((opt) => {
      const hay = toLatinDigits(`${opt.name} ${opt.badge || ''} ${opt.subtitle || ''}`).toLowerCase();
      return hay.includes(normQuery);
    });
  }, [options, normQuery]);

  const hasExactMatch = useMemo(() => {
    if (!normQuery) return true;
    return options.some((o) => toLatinDigits(o.name).trim().toLowerCase() === normQuery);
  }, [options, normQuery]);

  const showCustomRow = Boolean(query.trim()) && !hasExactMatch;
  const totalCount = filtered.length + (showCustomRow ? 1 : 0);

  useEffect(() => {
    setHighlightIndex(0);
  }, [normQuery, open]);

  const pick = (name: string) => {
    setQuery(name);
    onChange(name);
    setOpen(false);
  };

  return (
    <div ref={containerRef} className="relative">
      <div className="relative flex items-center">
        <Search className="w-4 h-4 text-slate-400 dark:text-[#9aa0a6] absolute start-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="text"
          value={query}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            setQuery(e.target.value);
            onChange(e.target.value);
            if (!open) setOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              if (!open) {
                setOpen(true);
                return;
              }
              if (totalCount > 0) setHighlightIndex((p) => (p + 1) % totalCount);
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              if (open && totalCount > 0) setHighlightIndex((p) => (p - 1 + totalCount) % totalCount);
            } else if (e.key === 'Enter' && open) {
              e.preventDefault();
              if (highlightIndex < filtered.length) {
                pick(filtered[highlightIndex].name);
              } else if (showCustomRow) {
                pick(query.trim());
              } else {
                setOpen(false);
              }
            } else if (e.key === 'Escape') {
              setOpen(false);
            }
          }}
          placeholder={placeholder}
          className="w-full ps-9 pe-9 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#9aa0a6] text-xs font-bold outline-none focus:border-indigo-500 dark:focus:border-[#8ab4f8] focus:ring-2 focus:ring-indigo-500/20 dark:focus:ring-[#8ab4f8]/20 transition"
        />
        <button
          type="button"
          tabIndex={-1}
          onClick={() => setOpen((v) => !v)}
          className="absolute end-2 top-1/2 -translate-y-1/2 p-1 rounded-lg text-slate-400 dark:text-[#9aa0a6] hover:text-slate-700 dark:hover:text-[#e3e3e3] cursor-pointer"
          aria-label="عرض قائمة جهات التعبئة والتغليف"
        >
          <ChevronDown className={`w-4 h-4 transition-transform ${open ? 'rotate-180' : ''}`} />
        </button>
      </div>

      {open && (
        <div className="absolute z-40 mt-1.5 w-full max-h-60 overflow-y-auto rounded-xl bg-white dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] shadow-xl py-1">
          {filtered.map((opt, idx) => {
            const isSelected =
              toLatinDigits(opt.name).trim().toLowerCase() === toLatinDigits(value).trim().toLowerCase();
            const isHighlighted = idx === highlightIndex;
            return (
              <button
                key={opt.id}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  pick(opt.name);
                }}
                onMouseEnter={() => setHighlightIndex(idx)}
                className={`w-full text-start px-3 py-2 text-xs flex items-center justify-between gap-2 transition cursor-pointer ${
                  isHighlighted
                    ? 'bg-indigo-50 dark:bg-[#323438] text-indigo-800 dark:text-[#8ab4f8]'
                    : 'text-slate-800 dark:text-[#e3e3e3] hover:bg-slate-50 dark:hover:bg-[#323438]'
                }`}
              >
                <div className="min-w-0 flex-1">
                  <div className="font-extrabold flex items-center gap-1.5 truncate">
                    <span>{toLatinDigits(opt.name)}</span>
                    {isSelected && (
                      <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    )}
                  </div>
                  {opt.subtitle && (
                    <div className="text-[10px] font-semibold text-slate-500 dark:text-[#9aa0a6] truncate">
                      {opt.subtitle}
                    </div>
                  )}
                </div>
                {opt.badge && (
                  <span
                    className={`shrink-0 px-2 py-0.5 rounded-full text-[10px] font-black border ${
                      opt.isInternal
                        ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                        : opt.isPreviousDefault
                          ? 'bg-indigo-50 dark:bg-[#1e1f20] text-indigo-700 dark:text-[#8ab4f8] border-indigo-200 dark:border-[#8ab4f8]/50'
                          : 'bg-slate-100 dark:bg-[#1e1f20] text-slate-600 dark:text-[#c4c7c5] border-slate-200 dark:border-[#3c4043]'
                    }`}
                  >
                    {opt.badge}
                  </span>
                )}
              </button>
            );
          })}

          {showCustomRow && (
            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                pick(query.trim());
              }}
              onMouseEnter={() => setHighlightIndex(filtered.length)}
              className={`w-full text-start px-3 py-2 text-xs font-extrabold flex items-center gap-2 border-t border-slate-100 dark:border-[#3c4043] transition cursor-pointer ${
                highlightIndex === filtered.length
                  ? 'bg-indigo-50 dark:bg-[#323438] text-indigo-700 dark:text-[#8ab4f8]'
                  : 'text-indigo-700 dark:text-[#8ab4f8] hover:bg-slate-50 dark:hover:bg-[#323438]'
              }`}
            >
              <PenLine className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">✍️ اعتماد الجهة يدوياً: {toLatinDigits(query.trim())}</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* Secondary Requirements Status Badge Helper                                 */
/* -------------------------------------------------------------------------- */

const renderSecReqBadge = (
  label: string,
  status: SecondaryReqStatus,
  icon: React.ReactNode
) => {
  const tone =
    status === 'received'
      ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
      : status === 'in_progress'
        ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800/60'
        : 'bg-slate-100 dark:bg-[#28292c] text-slate-500 dark:text-[#9aa0a6] border-slate-200 dark:border-[#3c4043]';
  return (
    <span
      title={`${label}: ${SECONDARY_REQ_STATUS_LABELS[status]}`}
      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[10px] font-bold border ${tone}`}
    >
      {icon}
      <span>{label}:</span>
      <span>{status === 'received' ? '✓' : status === 'in_progress' ? '⏳' : '—'}</span>
    </span>
  );
};

/* -------------------------------------------------------------------------- */
/* Main PackagingView Component                                               */
/* -------------------------------------------------------------------------- */

export interface PackagingViewProps {
  initialModelId?: string;
  initialModelTrigger?: number;
  onClearInitialModel?: () => void;
}

export const PackagingView: React.FC<PackagingViewProps> = ({
  initialModelId,
  initialModelTrigger,
  onClearInitialModel
}) => {
  const {
    models,
    factories,
    workshops,
    finishingRecords,
    assemblyStageRecords,
    sewingDispatches,
    packagingMaterialRules,
    workshopEvaluations,
    globalSettings,
    getModelParts,
    getPartStages,
    getModelSizeList,
    getModelColorList,
    getPackagingRequirement,
    getModelSecondaryRequirement,
    startAssemblyStage,
    receiveAssemblyStage,
    patchAssemblyStageRecordLocal,
    hasAssemblyPackagingAccess,
    canEditAssemblyPrices,
    canViewAssemblyPrices,
    canViewPreviousModels,
    openWhatsAppOrder,
    addFlashMessage
  } = useApp();

  const canEdit = hasAssemblyPackagingAccess(true);

  const [searchTerm, setSearchTerm] = useState('');
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [sortBy, setSortBy] = useState<PackagingSortKey>('newest');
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

  // Collapsible waiting-for-sibling strip
  const [waitingStripOpen, setWaitingStripOpen] = useState(true);

  // Dispatch Modal State
  const [dispatchCard, setDispatchCard] = useState<ReadyPackagingCard | null>(null);
  const [dispatchVendor, setDispatchVendor] = useState('');
  const [dispatchPieces, setDispatchPieces] = useState<number>(0);
  const [dispatchExpectedDate, setDispatchExpectedDate] = useState('');
  const [dispatchCost, setDispatchCost] = useState('');
  const [dispatchReminderEnabled, setDispatchReminderEnabled] = useState(true);
  const [dispatchNotes, setDispatchNotes] = useState('');
  const [isSubmittingDispatch, setIsSubmittingDispatch] = useState(false);
  const [shortageError, setShortageError] = useState<{
    message: string;
    shortages?: PackagingMaterialShortageItem[];
  } | null>(null);

  // Receive Confirmation Modal State
  const [receivingRecord, setReceivingRecord] = useState<AssemblyStageRecord | null>(null);
  const [receiveDate, setReceiveDate] = useState<string>(getTodayIso());
  const [receiveNotes, setReceiveNotes] = useState('');
  const [receiveExpectedBreakdown, setReceiveExpectedBreakdown] =
    useState<PackagingExpectedBreakdown | null>(null);
  const [receiveVarianceMatrix, setReceiveVarianceMatrix] = useState<PackagingVarianceMatrix>({});
  const [loadingReceiveVariance, setLoadingReceiveVariance] = useState(false);
  const [isSubmittingReceive, setIsSubmittingReceive] = useState(false);

  // Standalone Packaging Variance Modal State (before or after receipt)
  const [varianceModalRecord, setVarianceModalRecord] = useState<AssemblyStageRecord | null>(null);
  const [varianceExpectedBreakdown, setVarianceExpectedBreakdown] =
    useState<PackagingExpectedBreakdown | null>(null);
  const [varianceDraftMatrix, setVarianceDraftMatrix] = useState<PackagingVarianceMatrix>({});
  const [loadingVarianceModal, setLoadingVarianceModal] = useState(false);
  const [isSavingVariance, setIsSavingVariance] = useState(false);

  // Evaluation Modal State (auto-opened immediately after receipt)
  const [evalTarget, setEvalTarget] = useState<WorkshopEvaluationTarget | null>(null);

  // Daily Worker Production Modal State
  const [dailyProdTarget, setDailyProdTarget] = useState<{
    recordId: string;
    modelId: string;
  } | null>(null);

  // Print Work Order Modal State
  const [printTarget, setPrintTarget] = useState<{
    model: Model;
    record: AssemblyStageRecord | null;
  } | null>(null);

  // In-place reminder toggle loading map
  const [togglingReminderIds, setTogglingReminderIds] = useState<Record<string, boolean>>({});

  useModalBackHandler(Boolean(dispatchCard), () => setDispatchCard(null));
  useModalBackHandler(Boolean(receivingRecord), () => setReceivingRecord(null));
  useModalBackHandler(Boolean(varianceModalRecord), () => !isSavingVariance && setVarianceModalRecord(null));
  useModalBackHandler(Boolean(printTarget), () => setPrintTarget(null));

  const packagingRecords = useMemo(
    () => assemblyStageRecords.filter((r) => r.stage === 'packaging'),
    [assemblyStageRecords]
  );

  // Helper: Resolve previous workshop (Ironing -> Finishing -> Sewing) for a model
  const resolvePreviousWorkshop = useCallback(
    (model: Model): string => {
      const ironRec = [...assemblyStageRecords]
        .reverse()
        .find((r) => r.model_id === model.id && r.stage === 'ironing' && r.vendor_name?.trim());
      if (ironRec?.vendor_name?.trim()) return ironRec.vendor_name.trim();

      const finRec = [...finishingRecords]
        .reverse()
        .find((r) => r.model_id === model.id && r.vendor_name?.trim());
      if (finRec?.vendor_name?.trim()) return finRec.vendor_name.trim();

      return resolveSewingWorkshopsForPrint({
        model,
        sewingDispatches
      });
    },
    [assemblyStageRecords, finishingRecords, sewingDispatches]
  );

  // Count applicable active packaging material rules for a model
  const countApplicablePackagingRules = useCallback(
    (model: Model): number => {
      const catId = model.size_category_id || '';
      return packagingMaterialRules.filter((rule) => {
        if (rule.is_active === false) return false;
        const sizeRules = rule.size_rules || [];
        if (sizeRules.length === 0) return false;
        const applicableGroups = Array.isArray(rule.applicable_size_groups)
          ? rule.applicable_size_groups.filter(Boolean)
          : [];
        return sizeRules.some((sr) => {
          if (sr.size_group_id) return sr.size_group_id === catId;
          if (applicableGroups.length > 0) return applicableGroups.includes(catId);
          return true;
        });
      }).length;
    },
    [packagingMaterialRules]
  );

  // Build Ready Packaging Cards + Waiting-for-Sibling Models
  const { readyCards, waitingSiblingModels, endedCards } = useMemo(() => {
    const ready: ReadyPackagingCard[] = [];
    const waiting: WaitingSiblingModel[] = [];
    const ended: EndedPackagingCard[] = [];
    const packagingIndex = PART_STAGE_ORDER.indexOf('packaging');
    const postPackagingStages = new Set(['dozens', 'dest', 'completed']);

    const resolveSecStatuses = (m: Model) => {
      const sec = getModelSecondaryRequirement(m.id);
      const req = getPackagingRequirement(m.id);
      const photoStatus: SecondaryReqStatus =
        sec?.photo_status ||
        (req?.received_from_photo_date
          ? 'received'
          : req?.sent_to_photo_date
            ? 'in_progress'
            : 'not_started');
      const barcodeStatus: SecondaryReqStatus = sec?.barcode_status || 'not_started';
      const cardsStatus: SecondaryReqStatus =
        sec?.cards_status ||
        (req?.received_printed_cards_date
          ? 'received'
          : req?.sent_to_print_cards_date
            ? 'in_progress'
            : 'not_started');
      const packagingReqComplete = Boolean(
        sec?.is_all_complete ||
          req?.is_complete ||
          (photoStatus === 'received' && barcodeStatus === 'received' && cardsStatus === 'received')
      );
      return { photoStatus, barcodeStatus, cardsStatus, packagingReqComplete };
    };

    models.forEach((m) => {
      if (m.is_deleted) return;
      const existingPackRec = packagingRecords.find((r) => r.model_id === m.id);

      if (m.routing_mode === 'custom' && m.routing_live_tracker) {
        const tracker = m.routing_live_tracker;
        const units: Array<{ label: string; stageKey: string; stageLabel: string }> = [];
        (tracker.groups || []).forEach((grp) => {
          const keys = (grp.pieces || []).map((p) => String(p.current_stage_key));
          if (keys.length === 0) return;
          const allBeyond = keys.every((k) => postPackagingStages.has(k));
          const allAtOrBeyond = keys.every(
            (k) => k === 'packaging' || k === 'packing' || postPackagingStages.has(k)
          );
          const stageKey = allBeyond
            ? 'dozens'
            : allAtOrBeyond
              ? 'packaging'
              : grp.pieces[0]?.current_stage_key || 'cutting';
          units.push({
            label: grp.group_name,
            stageKey,
            stageLabel: grp.pieces[0]?.current_stage_label || stageKey
          });
        });
        (tracker.standalone_pieces || []).forEach((pc) => {
          units.push({
            label: pc.piece_name,
            stageKey: pc.current_stage_key,
            stageLabel: pc.current_stage_label || pc.current_stage_key
          });
        });

        if (units.length === 0) return;
        const partsSummary =
          units.length > 1
            ? `طقم كامل: ${units.map((u) => u.label).join(' + ')}`
            : units[0].label;

        const arrivedUnits = units.filter(
          (u) => u.stageKey === 'packaging' || u.stageKey === 'packing' || postPackagingStages.has(u.stageKey)
        );
        const waitingUnits = units.filter(
          (u) => u.stageKey !== 'packaging' && u.stageKey !== 'packing' && !postPackagingStages.has(u.stageKey)
        );
        const allBeyond = units.every((u) => postPackagingStages.has(u.stageKey));
        const anyAtPackaging = units.some((u) => u.stageKey === 'packaging' || u.stageKey === 'packing');

        if (allBeyond || existingPackRec?.is_completed) {
          ended.push({
            id: `${m.id}-end`,
            model: m,
            partsSummary,
            stageLabel: units[0]?.stageLabel || 'ما بعد التغليف'
          });
          return;
        }

        if (waitingUnits.length > 0 && arrivedUnits.length > 0 && !existingPackRec) {
          waiting.push({
            model: m,
            arrivedItems: arrivedUnits.map((u) => ({ label: u.label, stageLabel: u.stageLabel })),
            waitingItems: waitingUnits.map((u) => ({ label: u.label, stageLabel: u.stageLabel }))
          });
          return;
        }

        if (waitingUnits.length === 0 && anyAtPackaging && !existingPackRec) {
          const sec = resolveSecStatuses(m);
          ready.push({
            id: m.id,
            model: m,
            partsSummary,
            isMultiPart: units.length > 1,
            readyQuantity: modelPackagingPieces(m),
            previousWorkshopName: resolvePreviousWorkshop(m),
            applicableRulesCount: countApplicablePackagingRules(m),
            ...sec
          });
        }
        return;
      }

      // Legacy models (converged across all garment parts)
      const parts: GarmentPart[] = getModelParts(m.id);
      const stages = getPartStages(m.id);
      const partsSummary =
        parts.length > 1
          ? `طقم كامل: ${parts.map((p) => getPartLabel(p)).join(' + ')}`
          : getPartLabel(parts[0] || 'single');

      const arrivedParts = parts.filter(
        (p) => PART_STAGE_ORDER.indexOf(stages[p] || 'cutting') >= packagingIndex
      );
      const waitingParts = parts.filter(
        (p) => PART_STAGE_ORDER.indexOf(stages[p] || 'cutting') < packagingIndex
      );
      const allBeyond = parts.every((p) => stageBeyond(stages[p], 'packaging'));
      const anyAtPackaging = parts.some((p) => stages[p] === 'packaging');

      if (allBeyond || existingPackRec?.is_completed) {
        const currentStage = stages[parts[0]] || 'dest';
        ended.push({
          id: `${m.id}-end`,
          model: m,
          partsSummary,
          stageLabel: PART_STAGE_LABELS[currentStage as PartStage] || 'ما بعد التغليف'
        });
        return;
      }

      if (waitingParts.length > 0 && arrivedParts.length > 0 && !existingPackRec) {
        waiting.push({
          model: m,
          arrivedItems: arrivedParts.map((p) => ({
            label: getPartLabel(p),
            stageLabel: PART_STAGE_LABELS[(stages[p] || 'packaging') as PartStage] || 'في التعبئة والتغليف'
          })),
          waitingItems: waitingParts.map((p) => ({
            label: getPartLabel(p),
            stageLabel: PART_STAGE_LABELS[(stages[p] || 'cutting') as PartStage] || 'قيد التنفيذ'
          }))
        });
        return;
      }

      if (waitingParts.length === 0 && anyAtPackaging && !existingPackRec) {
        const sec = resolveSecStatuses(m);
        ready.push({
          id: m.id,
          model: m,
          partsSummary,
          isMultiPart: parts.length > 1,
          readyQuantity: modelPackagingPieces(m),
          previousWorkshopName: resolvePreviousWorkshop(m),
          applicableRulesCount: countApplicablePackagingRules(m),
          ...sec
        });
      }
    });

    return { readyCards: ready, waitingSiblingModels: waiting, endedCards: ended };
  }, [
    models,
    packagingRecords,
    getModelParts,
    getPartStages,
    getModelSecondaryRequirement,
    getPackagingRequirement,
    resolvePreviousWorkshop,
    countApplicablePackagingRules
  ]);

  // Deep-link support via initialModelId
  const lastHandledDeepLinkRef = useRef<string>('');
  useEffect(() => {
    const key = String(initialModelId || '').trim();
    if (!key || !models.length) return;
    const token = `${key}#${initialModelTrigger || 0}`;
    if (lastHandledDeepLinkRef.current === token) return;

    const matched = models.find(
      (m) =>
        !m.is_deleted &&
        (String(m.id) === key || String(m.model_code || '').trim() === key)
    );
    if (!matched) return;
    lastHandledDeepLinkRef.current = token;

    const hasActiveRec = packagingRecords.some(
      (r) => r.model_id === matched.id && !r.is_completed
    );
    const hasReady = readyCards.some((c) => c.model.id === matched.id);
    const hasWaiting = waitingSiblingModels.some((w) => w.model.id === matched.id);

    setTypeFilter('all');
    setSearchTerm(matched.model_code);
    if (!hasActiveRec && !hasReady && !hasWaiting) {
      setShowCompleted(true);
      setDeepLinkCompletedOverride(true);
    } else {
      setShowCompleted(false);
      setDeepLinkCompletedOverride(false);
    }
    onClearInitialModel?.();
  }, [
    initialModelId,
    initialModelTrigger,
    models,
    packagingRecords,
    readyCards,
    waitingSiblingModels,
    onClearInitialModel
  ]);

  // Resolve record pieces/sets count
  const resolveRecordPieces = useCallback((rec: AssemblyStageRecord, m?: Model): number => {
    if (safePosInt(rec.pieces_count) > 0) return safePosInt(rec.pieces_count);
    if (safePosInt(rec.expected_pieces) > 0) return safePosInt(rec.expected_pieces);
    if (m) return modelPackagingPieces(m);
    return 0;
  }, []);

  const resolveRecordPrevWorkshop = useCallback(
    (rec: AssemblyStageRecord, m?: Model): string => {
      if (rec.previous_workshop_name && rec.previous_workshop_name.trim()) {
        return rec.previous_workshop_name.trim();
      }
      if (!m) return '';
      return resolvePreviousWorkshop(m);
    },
    [resolvePreviousWorkshop]
  );

  // Active packaging records (for KPIs)
  const allActivePackagingRecords = useMemo(
    () =>
      packagingRecords.filter((rec) => {
        if (rec.is_completed) return false;
        const m = models.find((mod) => mod.id === rec.model_id);
        return !m || !m.is_deleted;
      }),
    [packagingRecords, models]
  );

  // 4 KPI Metrics
  const kpiReadyModelsCount = readyCards.length;
  const kpiActiveModelsCount = allActivePackagingRecords.length;
  const kpiActiveTotalSets = useMemo(
    () =>
      allActivePackagingRecords.reduce((sum, rec) => {
        const m = models.find((mod) => mod.id === rec.model_id);
        return sum + resolveRecordPieces(rec, m);
      }, 0),
    [allActivePackagingRecords, models, resolveRecordPieces]
  );
  const kpiReadyTotalSets = useMemo(
    () => readyCards.reduce((sum, c) => sum + c.readyQuantity, 0),
    [readyCards]
  );

  // Distinct model types for quick filter pills
  const quickModelTypes = useMemo(() => {
    const set = new Set<string>();
    readyCards.forEach((c) => {
      if (c.model.model_type) set.add(c.model.model_type.trim());
    });
    packagingRecords.forEach((r) => {
      const m = models.find((mod) => mod.id === r.model_id);
      if (m?.model_type) set.add(m.model_type.trim());
    });
    return Array.from(set).filter(Boolean).slice(0, 5);
  }, [readyCards, packagingRecords, models]);

  // Funnel options
  const funnelFacilityOptions = useMemo(() => {
    const names = new Set<string>();
    packagingRecords.forEach((r) => {
      if (r.vendor_name) names.add(r.vendor_name.trim());
    });
    workshops
      .filter((w) => {
        const types = Array.isArray(w.workshop_type) ? w.workshop_type : [];
        return types.length === 0 || types.includes('packaging') || types.includes('ironing');
      })
      .forEach((w) => {
        if (w.name) names.add(w.name.trim());
      });
    return Array.from(names).filter(Boolean).sort((a, b) => a.localeCompare(b, 'ar'));
  }, [packagingRecords, workshops]);

  const funnelModelTypes = useMemo(
    () =>
      Array.from(
        new Set(models.filter((m) => !m.is_deleted).map((m) => m.model_type || '').filter(Boolean))
      ),
    [models]
  );

  // Filtered & Sorted Ready Cards
  const filteredReadyCards = useMemo(() => {
    const q = toLatinDigits(searchTerm).trim().toLowerCase();
    const list = readyCards.filter((card) => {
      if (typeFilter !== 'all' && (card.model.model_type || '').trim() !== typeFilter) {
        return false;
      }
      if (
        !matchesAdvancedFunnelFilter(funnelFilter, {
          model: card.model,
          facilityNames: [card.previousWorkshopName],
          pieceValues: [card.partsSummary]
        })
      ) {
        return false;
      }
      if (!q) return true;
      return (
        toLatinDigits(card.model.model_code || '').toLowerCase().includes(q) ||
        (card.model.model_type || '').toLowerCase().includes(q) ||
        (card.model.factory_name || '').toLowerCase().includes(q) ||
        card.partsSummary.toLowerCase().includes(q) ||
        card.previousWorkshopName.toLowerCase().includes(q)
      );
    });

    return [...list].sort((a, b) => {
      if (sortBy === 'code_asc') return compareNatural(a.model.model_code, b.model.model_code);
      if (sortBy === 'code_desc') return compareNatural(b.model.model_code, a.model.model_code);
      if (sortBy === 'qty_desc') return b.readyQuantity - a.readyQuantity;
      if (sortBy === 'qty_asc') return a.readyQuantity - b.readyQuantity;
      if (sortBy === 'oldest') return toTimestamp(a.model.created_at) - toTimestamp(b.model.created_at);
      return toTimestamp(b.model.created_at) - toTimestamp(a.model.created_at);
    });
  }, [readyCards, searchTerm, typeFilter, sortBy, funnelFilter]);

  // Filtered Waiting-for-Sibling Models
  const filteredWaitingSiblings = useMemo(() => {
    const q = toLatinDigits(searchTerm).trim().toLowerCase();
    return waitingSiblingModels.filter((item) => {
      if (typeFilter !== 'all' && (item.model.model_type || '').trim() !== typeFilter) {
        return false;
      }
      if (!q) return true;
      return (
        toLatinDigits(item.model.model_code || '').toLowerCase().includes(q) ||
        (item.model.model_type || '').toLowerCase().includes(q) ||
        (item.model.factory_name || '').toLowerCase().includes(q)
      );
    });
  }, [waitingSiblingModels, searchTerm, typeFilter]);

  // Filtered Ended Cards
  const filteredEndedCards = useMemo(() => {
    const q = toLatinDigits(searchTerm).trim().toLowerCase();
    const list = endedCards.filter((card) => {
      if (typeFilter !== 'all' && (card.model.model_type || '').trim() !== typeFilter) {
        return false;
      }
      const modelVendors = packagingRecords
        .filter((r) => r.model_id === card.model.id)
        .map((r) => r.vendor_name || '');
      if (
        !matchesAdvancedFunnelFilter(funnelFilter, {
          model: card.model,
          facilityNames: modelVendors,
          pieceValues: [card.partsSummary]
        })
      ) {
        return false;
      }
      if (!q) return true;
      return (
        toLatinDigits(card.model.model_code || '').toLowerCase().includes(q) ||
        (card.model.model_type || '').toLowerCase().includes(q) ||
        card.partsSummary.toLowerCase().includes(q) ||
        modelVendors.some((v) => v.toLowerCase().includes(q))
      );
    });

    return [...list].sort((a, b) => {
      if (sortBy === 'code_asc') return compareNatural(a.model.model_code, b.model.model_code);
      if (sortBy === 'code_desc') return compareNatural(b.model.model_code, a.model.model_code);
      if (sortBy === 'qty_desc')
        return modelPackagingPieces(b.model) - modelPackagingPieces(a.model);
      if (sortBy === 'qty_asc')
        return modelPackagingPieces(a.model) - modelPackagingPieces(b.model);
      if (sortBy === 'oldest') return toTimestamp(a.model.created_at) - toTimestamp(b.model.created_at);
      return toTimestamp(b.model.created_at) - toTimestamp(a.model.created_at);
    });
  }, [endedCards, searchTerm, typeFilter, sortBy, funnelFilter, packagingRecords]);

  // Filtered Packaging Records for Operations Log Table
  const filteredPackagingRecords = useMemo(() => {
    const q = toLatinDigits(searchTerm).trim().toLowerCase();
    const list = packagingRecords.filter((rec) => {
      const m = models.find((mod) => mod.id === rec.model_id);
      if (m?.is_deleted) return false;
      if (typeFilter !== 'all' && (m?.model_type || '').trim() !== typeFilter) {
        return false;
      }
      const prevWs = resolveRecordPrevWorkshop(rec, m);
      if (
        !matchesAdvancedFunnelFilter(funnelFilter, {
          model: m,
          facilityNames: [rec.vendor_name || '', prevWs],
          pieceValues: [rec.piece_label || '']
        })
      ) {
        return false;
      }
      if (!q) return true;
      return (
        toLatinDigits(m?.model_code || rec.model_code || '').toLowerCase().includes(q) ||
        (m?.model_type || '').toLowerCase().includes(q) ||
        (rec.vendor_name || '').toLowerCase().includes(q) ||
        prevWs.toLowerCase().includes(q)
      );
    });

    return [...list].sort((a, b) => {
      const ma = models.find((mm) => mm.id === a.model_id);
      const mb = models.find((mm) => mm.id === b.model_id);
      if (sortBy === 'code_asc') return compareNatural(ma?.model_code, mb?.model_code);
      if (sortBy === 'code_desc') return compareNatural(mb?.model_code, ma?.model_code);
      if (sortBy === 'qty_desc') return resolveRecordPieces(b, mb) - resolveRecordPieces(a, ma);
      if (sortBy === 'qty_asc') return resolveRecordPieces(a, ma) - resolveRecordPieces(b, mb);
      if (sortBy === 'oldest') return toTimestamp(a.entry_date) - toTimestamp(b.entry_date);
      return toTimestamp(b.entry_date || b.updated_at) - toTimestamp(a.entry_date || a.updated_at);
    });
  }, [
    packagingRecords,
    models,
    searchTerm,
    typeFilter,
    sortBy,
    funnelFilter,
    resolveRecordPieces,
    resolveRecordPrevWorkshop
  ]);

  const visibleRecords = useMemo(
    () =>
      effectiveShowCompleted
        ? filteredPackagingRecords.filter((r) => r.is_completed)
        : filteredPackagingRecords.filter((r) => !r.is_completed),
    [filteredPackagingRecords, effectiveShowCompleted]
  );

  const opsFacilityOptions = useMemo(
    () => buildFacilityOptionsWithCounts(visibleRecords.map((r) => r.vendor_name || '')),
    [visibleRecords]
  );

  const opsFilteredRecords = useMemo(
    () =>
      visibleRecords.filter((rec) => {
        const m = models.find((mod) => mod.id === rec.model_id);
        const prevWs = resolveRecordPrevWorkshop(rec, m);
        return matchesOperationsLogFilter(opsLogFilter, {
          searchTexts: [
            m?.model_code || rec.model_code,
            m?.model_type,
            rec.vendor_name,
            prevWs,
            rec.notes
          ],
          facilityName: rec.vendor_name || '',
          pieceValues: [],
          startDate: rec.entry_date,
          factoryId: m?.factory_id || m?.factory || null
        });
      }),
    [visibleRecords, models, opsLogFilter, resolveRecordPrevWorkshop]
  );

  // Build entity picker options for the open Dispatch Modal
  const dispatchEntityOptions: EntityOption[] = useMemo(() => {
    const opts: EntityOption[] = [];
    const seen = new Set<string>();
    const addUnique = (opt: EntityOption) => {
      const k = toLatinDigits(opt.name).trim().toLowerCase();
      if (!k || seen.has(k)) return;
      seen.add(k);
      opts.push(opt);
    };

    addUnique({
      id: 'internal-packaging',
      name: INTERNAL_PACKAGING_LABEL,
      badge: 'داخلي',
      subtitle: 'خط التعبئة والتغليف الداخلي بالمصنع',
      isInternal: true
    });

    const prevWs = dispatchCard?.previousWorkshopName?.trim() || '';
    if (prevWs) {
      const matchedWs = workshops.find(
        (w) => w.name.trim().toLowerCase() === prevWs.toLowerCase()
      );
      addUnique({
        id: 'prev-default',
        name: prevWs,
        badge: 'الجهة السابقة لهذا الموديل',
        subtitle: 'نفس جهة المكواة / التشطيب لهذا الموديل',
        isPreviousDefault: true,
        phone: matchedWs?.phone,
        whatsappGroupLink: matchedWs?.whatsapp_group_link
      });
    }

    const packWs = workshops.filter((w) => (w.workshop_type || []).includes('packaging'));
    const otherWs = workshops.filter((w) => !(w.workshop_type || []).includes('packaging'));

    packWs.forEach((w) =>
      addUnique({
        id: `ws-pck-${w.id}`,
        name: w.name,
        badge: 'ورشة تغليف',
        phone: w.phone,
        whatsappGroupLink: w.whatsapp_group_link
      })
    );
    otherWs.forEach((w) =>
      addUnique({
        id: `ws-oth-${w.id}`,
        name: w.name,
        badge: 'ورشة مسجلة',
        phone: w.phone,
        whatsappGroupLink: w.whatsapp_group_link
      })
    );

    return opts;
  }, [dispatchCard, workshops]);

  const matchedDispatchWorkshop = useMemo(
    () =>
      workshops.find(
        (w) => w.name.trim().toLowerCase() === dispatchVendor.trim().toLowerCase()
      ) || null,
    [workshops, dispatchVendor]
  );

  // Open Dispatch Modal
  const openDispatchModal = (card: ReadyPackagingCard) => {
    if (!canEdit) return;
    setDispatchCard(card);
    setDispatchVendor(INTERNAL_PACKAGING_LABEL);
    setDispatchPieces(Math.max(1, card.readyQuantity || 0));
    setDispatchExpectedDate(getOffsetDateIso(2));
    setDispatchCost('');
    setDispatchReminderEnabled(true);
    setDispatchNotes('');
    setShortageError(null);
  };

  // Submit Dispatch to Packaging (preserving full PackagingRequirement / stock deduction & shortage reporting!)
  const handleSubmitDispatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dispatchCard || !canEdit || isSubmittingDispatch) return;
    const cleanVendor = dispatchVendor.trim();
    const qty = Math.max(0, Math.round(Number(dispatchPieces) || 0));
    if (!cleanVendor) {
      addFlashMessage('يرجى تحديد اسم جهة أو ورشة التعبئة والتغليف', 'warning');
      return;
    }
    if (qty <= 0) {
      addFlashMessage('يرجى إدخال عدد أطقم/قطع صحيح أكبر من صفر', 'warning');
      return;
    }
    setShortageError(null);
    setIsSubmittingDispatch(true);
    try {
      const res = await startAssemblyStage({
        modelId: dispatchCard.model.id,
        stage: 'packaging',
        entryDate: getTodayIso(),
        expectedExitDate: dispatchExpectedDate || undefined,
        vendorName: cleanVendor,
        notes: dispatchNotes.trim(),
        costPerPiece:
          canEditAssemblyPrices() && dispatchCost.trim() !== ''
            ? Math.max(0, parseFloat(toLatinDigits(dispatchCost)) || 0)
            : undefined,
        piecesCount: qty,
        pieceLabel: dispatchCard.partsSummary,
        dailyLogReminderEnabled: dispatchReminderEnabled
      });
      if (!res.success) {
        setShortageError({
          message:
            res.message || 'لا يمكن بدء التعبئة والتغليف لعدم كفاية رصيد خامات التغليف.',
          shortages: res.shortages
        });
        return;
      }
      setDispatchCard(null);
    } finally {
      setIsSubmittingDispatch(false);
    }
  };

  // Open Receive Modal (loads expected breakdown & saved variance from backend)
  const openReceiveModal = (rec: AssemblyStageRecord) => {
    if (!canEdit || rec.is_completed) return;
    setReceivingRecord(rec);
    setReceiveDate(getTodayIso());
    setReceiveNotes('');
    setReceiveExpectedBreakdown(null);
    setReceiveVarianceMatrix(rec.packaging_variance_matrix || {});
    setLoadingReceiveVariance(true);
    api
      .getPackagingVariance(rec.id)
      .then((res) => {
        setReceiveExpectedBreakdown(res?.expected_breakdown || null);
        if (res?.packaging_variance_matrix) {
          setReceiveVarianceMatrix(res.packaging_variance_matrix);
        }
      })
      .catch(() => {
        // Fallback smoothly to local model colors & sizes
      })
      .finally(() => {
        setLoadingReceiveVariance(false);
      });
  };

  // Open Standalone Packaging Variance Modal (available before or after receipt)
  const openVarianceModal = (rec: AssemblyStageRecord) => {
    setVarianceModalRecord(rec);
    setVarianceExpectedBreakdown(null);
    setVarianceDraftMatrix(rec.packaging_variance_matrix || {});
    setLoadingVarianceModal(true);
    api
      .getPackagingVariance(rec.id)
      .then((res) => {
        setVarianceExpectedBreakdown(res?.expected_breakdown || null);
        if (res?.packaging_variance_matrix) {
          setVarianceDraftMatrix(res.packaging_variance_matrix);
        }
      })
      .catch((err: any) => {
        addFlashMessage(err?.message || 'تعذر جلب حسابات المتوقع من الخادم', 'warning');
      })
      .finally(() => {
        setLoadingVarianceModal(false);
      });
  };

  const handleSaveStandaloneVariance = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!varianceModalRecord || !canEdit || isSavingVariance) return;
    setIsSavingVariance(true);
    try {
      const res = await api.updatePackagingVariance(varianceModalRecord.id, varianceDraftMatrix);
      patchAssemblyStageRecordLocal(varianceModalRecord.id, {
        packaging_variance_matrix: res.packaging_variance_matrix,
        total_packed_sets: res.total_packed_sets,
        total_actual_leftover: res.total_actual_leftover,
        total_variance_diff: res.total_variance_diff
      });
      addFlashMessage('تم حفظ جدول فروق وبواقي التعبئة والتغليف بنجاح ✅');
      setVarianceModalRecord(null);
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر حفظ فروق وبواقي التعبئة والتغليف', 'danger');
    } finally {
      setIsSavingVariance(false);
    }
  };

  // Confirm Receive -> Auto-open WorkshopEvaluationModal(stage="packing")
  const handleConfirmReceive = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!receivingRecord || !canEdit || isSubmittingReceive) return;
    setIsSubmittingReceive(true);
    const rec = receivingRecord;
    const targetModel = models.find((m) => m.id === rec.model_id);
    const resolvedActualDate = receiveDate || getTodayIso();
    try {
      const ok = await receiveAssemblyStage(
        rec.id,
        resolvedActualDate,
        receiveNotes.trim(),
        undefined,
        receiveVarianceMatrix
      );
      if (ok) {
        setReceivingRecord(null);
        setReceiveNotes('');
        setReceiveVarianceMatrix({});
        setReceiveExpectedBreakdown(null);

        const workshopName = (rec.vendor_name || '').trim() || INTERNAL_PACKAGING_LABEL;
        const matchedWorkshop = workshops.find(
          (w) => w.name.trim().toLowerCase() === workshopName.toLowerCase()
        );
        const existingEval =
          workshopEvaluations.find(
            (ev) => ev.assembly_stage_record_id === rec.id && ev.stage === 'packing'
          ) || null;

        setEvalTarget({
          workshopId: matchedWorkshop?.id,
          workshopName,
          stage: 'packing',
          modelId: rec.model_id,
          modelCode: targetModel?.model_code || rec.model_code || '—',
          assemblyStageRecordId: rec.id,
          expectedDate: rec.expected_exit_date,
          actualDate: resolvedActualDate,
          existing: existingEval
        });
      }
    } finally {
      setIsSubmittingReceive(false);
    }
  };

  // 1-Click In-Place Reminder Toggle (ZERO full-page refresh!)
  const handleToggleRowReminder = async (rec: AssemblyStageRecord) => {
    if (!canEdit || togglingReminderIds[rec.id]) return;
    const prevVal = rec.daily_log_reminder_enabled !== false;
    const nextVal = !prevVal;
    setTogglingReminderIds((prev) => ({ ...prev, [rec.id]: true }));
    patchAssemblyStageRecordLocal(rec.id, { daily_log_reminder_enabled: nextVal });
    try {
      const res = await api.toggleAssemblyDailyReminder(rec.id, nextVal);
      patchAssemblyStageRecordLocal(rec.id, {
        daily_log_reminder_enabled: Boolean(res.daily_log_reminder_enabled)
      });
    } catch (err: any) {
      patchAssemblyStageRecordLocal(rec.id, { daily_log_reminder_enabled: prevVal });
      addFlashMessage(err?.message || 'تعذر تحديث تذكير الإنتاج اليومي', 'danger');
    } finally {
      setTogglingReminderIds((prev) => {
        const next = { ...prev };
        delete next[rec.id];
        return next;
      });
    }
  };

  // Direct Print Blank Supervisor Production Log Sheet
  const handleDirectPrintProductionLog = (rec: AssemblyStageRecord, m: Model) => {
    const parts = getModelParts(m.id);
    const pieceLabel =
      rec.piece_label ||
      (parts.length > 1
        ? `طقم كامل (${parts.map((p) => getPartLabel(p)).join(' + ')})`
        : getPartLabel(parts[0] || 'single'));
    const subBrand =
      m.factory_name || m.factory_logo_url
        ? {
            name: m.factory_name,
            logoUrl: m.factory_logo_url,
            subtitle: m.factory_subtitle,
            phone: m.factory_phone,
            address: m.factory_address
          }
        : null;
    printFinishingProductionLogSheet({
      stageKind: 'packing',
      siteName:
        m.factory_name ||
        globalSettings.company_name ||
        globalSettings.site_name ||
        'Joneer',
      logo:
        m.factory_logo_url ||
        globalSettings.company_logo_light_url ||
        globalSettings.company_logo_url ||
        globalSettings.logo ||
        '',
      subBrand,
      modelId: m.id,
      modelCode: m.model_code,
      pieceLabel,
      modelType: m.model_type || '—',
      sizes: getModelSizeList(m.id),
      piecesCount: resolveRecordPieces(rec, m),
      finishingWorkshopName: rec.vendor_name || '',
      imageUrl: m.image || ''
    });
  };

  // Export CSV (Excel)
  const handleExportExcel = () => {
    const rows: CsvValue[][] = opsFilteredRecords.map((rec) => {
      const m = models.find((mod) => mod.id === rec.model_id);
      const prevWs = resolveRecordPrevWorkshop(rec, m);
      return [
        toLatinDigits(m?.model_code || rec.model_code || ''),
        m?.model_type || '',
        m?.factory_name || '',
        rec.vendor_name || INTERNAL_PACKAGING_LABEL,
        prevWs,
        resolveRecordPieces(rec, m),
        rec.materials_deducted ? 'نعم' : 'لا',
        toLatinDigits(rec.entry_date || ''),
        toLatinDigits(rec.expected_exit_date || ''),
        toLatinDigits(rec.actual_exit_date || ''),
        rec.is_completed ? 'تم الاستلام' : 'في التعبئة والتغليف',
        Number(rec.logged_days_count || 0),
        rec.daily_log_reminder_enabled !== false ? 'مفعّل' : 'متوقف',
        rec.notes || ''
      ];
    });
    exportCsv(
      datedFileName('packaging_operations'),
      [
        'كود الموديل',
        'نوع الموديل',
        'المصنع',
        'جهة التعبئة والتغليف',
        'الجهة السابقة',
        'عدد الأطقم / القطع',
        'خصم خامات التغليف',
        'تاريخ الدخول',
        'الاستلام المتوقع',
        'الاستلام الفعلي',
        'الحالة',
        'أيام تسجيل الإنتاج',
        'التذكير اليومي',
        'ملاحظات'
      ],
      rows
    );
  };

  // Due / Overdue status badge helper
  const renderDueBadge = (rec: AssemblyStageRecord) => {
    if (rec.is_completed) {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60">
          <CheckCircle className="w-3 h-3" />
          <span>تم الاستلام</span>
        </span>
      );
    }
    if (!rec.expected_exit_date) {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5]">
          <Clock className="w-3 h-3" />
          <span>غير محدد</span>
        </span>
      );
    }
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const target = new Date(String(rec.expected_exit_date).slice(0, 10));
    target.setHours(0, 0, 0, 0);
    const diffDays = Math.round((target.getTime() - today.getTime()) / 86_400_000);

    if (diffDays < 0) {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-extrabold bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60 tabular-nums">
          <AlertTriangle className="w-3 h-3 shrink-0" />
          <span>متأخر {toLatinDigits(Math.abs(diffDays))} يوم</span>
        </span>
      );
    }
    if (diffDays === 0) {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-extrabold bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60">
          <Clock className="w-3 h-3 shrink-0" />
          <span>موعد الاستلام اليوم</span>
        </span>
      );
    }
    if (diffDays === 1) {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-blue-50 dark:bg-[#28292c] text-blue-700 dark:text-[#8ab4f8] border border-blue-200 dark:border-[#3c4043]">
          <Calendar className="w-3 h-3 shrink-0" />
          <span>موعد الاستلام غداً</span>
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#c4c7c5] tabular-nums">
        <Calendar className="w-3 h-3 shrink-0 text-slate-400 dark:text-[#9aa0a6]" />
        <span>متبقي {toLatinDigits(diffDays)} أيام</span>
      </span>
    );
  };

  // Resolve live record + model for Daily Production Modal
  const activeDailyProdRecord = dailyProdTarget
    ? packagingRecords.find((r) => r.id === dailyProdTarget.recordId) || null
    : null;
  const activeDailyProdModel = dailyProdTarget
    ? models.find((m) => m.id === dailyProdTarget.modelId) || null
    : null;

  return (
    <div className="space-y-6 min-w-0 overflow-x-hidden animate-in fade-in duration-200">
      {/* ROW 1 — Section Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0">
          <h2 className="text-2xl font-black text-slate-900 dark:text-[#e3e3e3] tracking-tight flex items-center gap-2.5">
            <span className="w-10 h-10 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800/60 flex items-center justify-center shrink-0">
              <Package className="w-5 h-5" />
            </span>
            <span>قسم التعبئة والتغليف</span>
          </h2>
          <p className="text-slate-600 dark:text-[#9aa0a6] text-sm mt-1">
            إدخال الموديلات المكتملة من المكواة، خصم خامات التغليف تلقائياً، متابعة المتطلبات الثانوية، وتسجيل إنتاج العمال اليومي.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0 max-w-full">
          <button
            type="button"
            onClick={handleExportExcel}
            className="flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shadow-sm transition cursor-pointer shrink-0"
          >
            <span>📊 تصدير Excel</span>
          </button>
        </div>
      </div>

      {/* ROW 2 — 4 KPI Summary Cards (ABOVE Search & Filter Bar!) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white dark:bg-[#1e1f20] p-5 rounded-2xl border border-slate-200 dark:border-[#3c4043] shadow-sm flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-bold text-slate-500 dark:text-[#9aa0a6] mb-1">
              موديلات جاهزة للتغليف
            </p>
            <h3 className="text-2xl font-black text-slate-900 dark:text-[#e3e3e3] tabular-nums">
              {toLatinDigits(kpiReadyModelsCount)}
            </h3>
            <span className="text-[11px] text-emerald-600 dark:text-emerald-400 font-semibold mt-1 inline-block tabular-nums">
              {waitingSiblingModels.length > 0
                ? `+ ${toLatinDigits(waitingSiblingModels.length)} بانتظار باقي الطقم`
                : 'مكتملة وجاهزة للتغليف'}
            </span>
          </div>
          <div className="w-12 h-12 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
            <Layers className="w-6 h-6" />
          </div>
        </div>

        <div className="bg-white dark:bg-[#1e1f20] p-5 rounded-2xl border border-slate-200 dark:border-[#3c4043] shadow-sm flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-bold text-slate-500 dark:text-[#9aa0a6] mb-1">
              موديلات بالتغليف حالياً
            </p>
            <h3 className="text-2xl font-black text-slate-900 dark:text-[#e3e3e3] tabular-nums">
              {toLatinDigits(kpiActiveModelsCount)}
            </h3>
            <span className="text-[11px] text-indigo-600 dark:text-[#8ab4f8] font-semibold mt-1 inline-block">
              تشغيلة نشطة بالتعبئة والتغليف
            </span>
          </div>
          <div className="w-12 h-12 rounded-2xl bg-indigo-50 dark:bg-[#28292c] text-indigo-600 dark:text-[#8ab4f8] flex items-center justify-center shrink-0">
            <Truck className="w-6 h-6" />
          </div>
        </div>

        <div className="bg-white dark:bg-[#1e1f20] p-5 rounded-2xl border border-slate-200 dark:border-[#3c4043] shadow-sm flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-bold text-slate-500 dark:text-[#9aa0a6] mb-1">
              إجمالي الأطقم/القطع بالتغليف
            </p>
            <h3 className="text-2xl font-black text-slate-900 dark:text-[#e3e3e3] tabular-nums">
              {toLatinDigits(kpiActiveTotalSets.toLocaleString('en-US'))}
            </h3>
            <span className="text-[11px] text-slate-500 dark:text-[#9aa0a6] font-semibold mt-1 inline-block">
              طقم / قطعة قيد التغليف حالياً
            </span>
          </div>
          <div className="w-12 h-12 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
            <Package className="w-6 h-6" />
          </div>
        </div>

        <div className="bg-white dark:bg-[#1e1f20] p-5 rounded-2xl border border-slate-200 dark:border-[#3c4043] shadow-sm flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-bold text-slate-500 dark:text-[#9aa0a6] mb-1">
              إجمالي الأطقم/القطع الجاهزة للدخول
            </p>
            <h3 className="text-2xl font-black text-slate-900 dark:text-[#e3e3e3] tabular-nums">
              {toLatinDigits(kpiReadyTotalSets.toLocaleString('en-US'))}
            </h3>
            <span className="text-[11px] text-blue-600 dark:text-[#8ab4f8] font-semibold mt-1 inline-block">
              طقم / قطعة جاهزة للتعبئة
            </span>
          </div>
          <div className="w-12 h-12 rounded-2xl bg-blue-50 dark:bg-[#28292c] text-blue-600 dark:text-[#8ab4f8] flex items-center justify-center shrink-0">
            <CheckCircle2 className="w-6 h-6" />
          </div>
        </div>
      </div>

      {/* ROW 3 — Unified Search & Filters Bar */}
      <div className="space-y-3">
        <div className="bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] rounded-2xl p-3 shadow-sm flex flex-wrap items-center gap-3 min-w-0 overflow-hidden">
          <div className="relative flex-1 min-w-0 sm:min-w-[180px]">
            <Search className="w-4 h-4 text-slate-400 dark:text-[#9aa0a6] absolute start-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              placeholder="بحث برقم الموديل أو نوعه أو جهة التعبئة والتغليف..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full ps-9 pe-8 py-2 bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] rounded-xl text-xs font-semibold text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#9aa0a6] focus:outline-hidden focus:ring-2 focus:ring-indigo-500/20 dark:focus:ring-[#8ab4f8]/25 focus:border-indigo-500 dark:focus:border-[#8ab4f8] transition shadow-xs"
            />
            {searchTerm && (
              <button
                type="button"
                onClick={() => setSearchTerm('')}
                className="absolute end-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-[#e3e3e3] cursor-pointer"
                title="مسح البحث"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Model Type Filter Pills */}
          {quickModelTypes.length > 0 && (
            <div className="flex flex-wrap items-center bg-slate-100 dark:bg-[#28292c] p-1 rounded-xl border border-slate-200 dark:border-[#3c4043] shrink-0 gap-0.5">
              <button
                type="button"
                onClick={() => setTypeFilter('all')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                  typeFilter === 'all'
                    ? 'bg-white dark:bg-[#1e1f20] text-indigo-700 dark:text-[#8ab4f8] shadow-xs'
                    : 'text-slate-600 dark:text-[#9aa0a6] hover:text-slate-900 dark:hover:text-[#e3e3e3]'
                }`}
              >
                الكل
              </button>
              {quickModelTypes.map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setTypeFilter(t)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                    typeFilter === t
                      ? 'bg-emerald-600 text-white shadow-xs'
                      : 'text-slate-600 dark:text-[#9aa0a6] hover:text-slate-900 dark:hover:text-[#e3e3e3]'
                  }`}
                >
                  {t}
                </button>
              ))}
            </div>
          )}

          <SortBySelect
            value={sortBy}
            onChange={(v) => setSortBy(v as PackagingSortKey)}
            options={PACKAGING_SORT_OPTIONS}
          />

          <AdvancedFilterFunnelButton
            open={funnelOpen}
            onToggle={() => setFunnelOpen((v) => !v)}
            activeCount={countActiveAdvancedFilters(funnelFilter)}
          />

          <CompletedModelsToggle
            enabled={effectiveShowCompleted}
            count={endedCards.length}
            onChange={setShowCompleted}
            tone="emerald"
          />
        </div>

        <AdvancedFilterFunnelPanel
          open={funnelOpen}
          value={funnelFilter}
          onChange={setFunnelFilter}
          facilityLabel="جهة التغليف"
          facilityOptions={funnelFacilityOptions}
          pieceOptions={[]}
          factories={factories}
          modelTypes={funnelModelTypes}
        />
      </div>

      {/* ROW 4 — Ready for Packaging Cards Grid */}
      {!effectiveShowCompleted && (
        <div className="space-y-4">
          <div className="bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] rounded-2xl p-5 sm:p-6 shadow-sm space-y-4">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-3 border-b border-slate-100 dark:border-[#3c4043]">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="px-3 py-1 rounded-full text-xs font-black bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60 tabular-nums">
                    الموديلات الجاهزة للتعبئة والتغليف ({toLatinDigits(filteredReadyCards.length)})
                  </span>
                  <span className="text-slate-500 dark:text-[#9aa0a6] text-xs">
                    (الموديلات التي اكتملت جميع قطعها من المكواة وجاهزة لخصم خامات التغليف)
                  </span>
                </div>
                <h3 className="text-base font-black text-slate-900 dark:text-[#e3e3e3] mt-1.5">
                  اختر الموديل لتسجيل دخوله إلى قسم التعبئة والتغليف
                </h3>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
              {filteredReadyCards.length > 0 ? (
                filteredReadyCards.map((card) => (
                  <div
                    key={card.id}
                    className="bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] hover:border-indigo-300 dark:hover:border-[#8ab4f8]/60 rounded-2xl p-4 flex flex-col justify-between transition shadow-sm"
                  >
                    <div>
                      {/* Top Badge Row */}
                      <div className="flex items-center justify-between gap-2 mb-3">
                        <span
                          className={`px-2.5 py-0.5 rounded-full text-[11px] font-black truncate max-w-[180px] ${
                            card.isMultiPart
                              ? 'bg-emerald-600 text-white'
                              : 'bg-indigo-600 text-white'
                          }`}
                          title={card.partsSummary}
                        >
                          📦 {card.partsSummary}
                        </span>
                        {card.model.factory_name && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[10px] font-bold bg-slate-100 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] border border-slate-200 dark:border-[#3c4043] truncate max-w-[110px]">
                            <Building2 className="w-3 h-3 shrink-0" />
                            <span className="truncate">{card.model.factory_name}</span>
                          </span>
                        )}
                      </div>

                      {/* Thumbnail & Model Info */}
                      <div className="flex items-center gap-3 mb-3">
                        <div className="w-14 h-14 rounded-xl border border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] p-1 shrink-0 overflow-hidden flex items-center justify-center">
                          <ZoomableImage
                            src={card.model.image}
                            alt={card.model.model_code}
                            downloadName={`${card.model.model_code}.jpg`}
                            className="w-full h-full object-contain"
                          />
                        </div>
                        <div className="min-w-0 flex-grow">
                          <h4 className="font-black text-sm text-slate-900 dark:text-[#e3e3e3] truncate tabular-nums">
                            موديل: {toLatinDigits(card.model.model_code)}
                          </h4>
                          {card.model.model_type && (
                            <span className="inline-block mt-0.5 px-2 py-0.5 rounded-md text-[10px] font-bold bg-slate-100 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] border border-slate-200 dark:border-[#3c4043] truncate max-w-full">
                              {card.model.model_type}
                            </span>
                          )}
                          <p className="text-xs text-slate-600 dark:text-[#9aa0a6] mt-1">
                            الكمية الجاهزة:{' '}
                            <strong className="text-indigo-700 dark:text-[#8ab4f8] font-black tabular-nums">
                              {toLatinDigits(card.readyQuantity.toLocaleString('en-US'))}{' '}
                              {card.isMultiPart ? 'طقم' : 'قطعة'}
                            </strong>
                          </p>
                        </div>
                      </div>

                      {/* Secondary Requirements Readiness Badges (التصوير / الباركود / الكروت) */}
                      <div className="flex flex-wrap gap-1.5 mb-2.5">
                        {renderSecReqBadge('التصوير', card.photoStatus, <Camera className="w-3 h-3" />)}
                        {renderSecReqBadge('الباركود', card.barcodeStatus, <Barcode className="w-3 h-3" />)}
                        {renderSecReqBadge('الكروت', card.cardsStatus, <Tag className="w-3 h-3" />)}
                      </div>

                      {/* Packaging Supplies + Previous Stage Info */}
                      <div className="bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] rounded-xl p-2.5 mb-3 text-[11px] space-y-1">
                        <div className="flex items-center gap-1.5 font-bold text-slate-700 dark:text-[#c4c7c5]">
                          <Flame className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400 shrink-0" />
                          <span className="truncate">
                            السابق: {card.previousWorkshopName || 'غير محددة'}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2 text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                          <span>خامات التغليف المرتبطة:</span>
                          <span className="tabular-nums text-emerald-700 dark:text-emerald-400">
                            {card.applicableRulesCount > 0
                              ? `${toLatinDigits(card.applicableRulesCount)} قاعدة خصم تلقائي`
                              : 'بدون قواعد خصم'}
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Action Button */}
                    <div className="pt-3 border-t border-slate-100 dark:border-[#3c4043]">
                      <button
                        type="button"
                        disabled={!canEdit}
                        onClick={() => openDispatchModal(card)}
                        className="w-full py-2 px-3 rounded-xl font-black text-xs transition flex items-center justify-center gap-1.5 shadow-xs bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-200 dark:disabled:bg-[#28292c] disabled:text-slate-400 dark:disabled:text-[#9aa0a6] text-white cursor-pointer disabled:cursor-not-allowed"
                      >
                        <Send className="w-3.5 h-3.5" />
                        <span>إرسال للتعبئة والتغليف</span>
                      </button>
                    </div>
                  </div>
                ))
              ) : (
                <div className="col-span-full rounded-2xl border border-dashed border-slate-300 dark:border-[#3c4043] bg-slate-50/50 dark:bg-[#28292c]/40 p-8 text-center">
                  <p className="text-slate-500 dark:text-[#9aa0a6] text-xs font-semibold">
                    لا توجد موديلات مكتملة بانتظار الدخول إلى قسم التعبئة والتغليف حالياً.
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* Collapsible Waiting-for-Sibling Strip */}
          {filteredWaitingSiblings.length > 0 && (
            <div className="bg-amber-50/60 dark:bg-[#1e1f20] border border-amber-300 dark:border-amber-800/60 rounded-2xl overflow-hidden shadow-xs">
              <button
                type="button"
                onClick={() => setWaitingStripOpen((v) => !v)}
                className="w-full px-5 py-3.5 flex items-center justify-between gap-3 text-start hover:bg-amber-50 dark:hover:bg-[#28292c] transition cursor-pointer"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <Hourglass className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                  <span className="font-black text-xs sm:text-sm text-amber-900 dark:text-amber-300">
                    بانتظار استكمال باقي قطع الطقم قبل التغليف ({toLatinDigits(filteredWaitingSiblings.length)})
                  </span>
                </div>
                {waitingStripOpen ? (
                  <ChevronUp className="w-4 h-4 text-amber-700 dark:text-amber-300 shrink-0" />
                ) : (
                  <ChevronDown className="w-4 h-4 text-amber-700 dark:text-amber-300 shrink-0" />
                )}
              </button>

              {waitingStripOpen && (
                <div className="px-5 pb-4 pt-1 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 border-t border-amber-200/80 dark:border-[#3c4043]">
                  {filteredWaitingSiblings.map((item) => (
                    <div
                      key={item.model.id}
                      className="rounded-xl bg-white dark:bg-[#28292c] border border-amber-200 dark:border-[#3c4043] p-3 flex items-start gap-3"
                    >
                      <div className="w-11 h-11 rounded-lg border border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#1e1f20] p-1 shrink-0 flex items-center justify-center overflow-hidden">
                        <ZoomableImage
                          src={item.model.image}
                          alt={item.model.model_code}
                          downloadName={`${item.model.model_code}.jpg`}
                          className="w-full h-full object-contain"
                        />
                      </div>
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="font-black text-xs text-slate-900 dark:text-[#e3e3e3] truncate tabular-nums">
                          موديل: {toLatinDigits(item.model.model_code)}
                        </div>
                        <div className="flex flex-wrap gap-1">
                          {item.arrivedItems.map((a, idx) => (
                            <span
                              key={`arr-${idx}`}
                              className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60"
                            >
                              ✓ {a.label} (جاهز للتغليف)
                            </span>
                          ))}
                          {item.waitingItems.map((w, idx) => (
                            <span
                              key={`wait-${idx}`}
                              className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60"
                            >
                              ⏳ {w.label} — {w.stageLabel}
                            </span>
                          ))}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ROW 4.b — Ended / Previous Cards */}
      {effectiveShowCompleted && (
        <div className="bg-slate-50/70 dark:bg-[#1e1f20]/60 rounded-2xl p-5 sm:p-6 border-2 border-dashed border-slate-300 dark:border-[#3c4043] shadow-xs space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="font-extrabold text-slate-800 dark:text-[#e3e3e3] text-sm flex items-center gap-2">
              <Layers className="w-4 h-4 text-slate-500 dark:text-[#9aa0a6]" />
              <span>
                الموديلات السابقة / المنتهية من التعبئة والتغليف ({toLatinDigits(filteredEndedCards.length)}):
              </span>
            </h3>
            <span className="text-[11px] text-slate-500 dark:text-[#9aa0a6]">
              (تم استلامها وتحويلها لقسم الدَست)
            </span>
          </div>

          {filteredEndedCards.length > 0 ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
              {filteredEndedCards.map((card) => {
                const endedRec = packagingRecords.find((r) => r.model_id === card.model.id) || null;
                const hasVarData =
                  Boolean(endedRec) &&
                  ((endedRec?.total_packed_sets || 0) > 0 ||
                    (endedRec?.total_actual_leftover || 0) > 0 ||
                    (endedRec?.total_variance_diff || 0) !== 0);
                return (
                <div
                  key={card.id}
                  className="bg-white dark:bg-[#1e1f20] rounded-2xl border-2 border-dashed border-slate-300 dark:border-[#3c4043] p-4 flex flex-col gap-3 shadow-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-slate-600 dark:bg-[#323438] text-white truncate max-w-[180px]">
                      📦 {card.partsSummary}
                    </span>
                    <div className="flex items-center gap-1">
                      {endedRec && (
                        <button
                          type="button"
                          onClick={() => openVarianceModal(endedRec)}
                          className="p-1.5 rounded-lg bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-700 dark:text-[#e3e3e3] hover:bg-slate-50 dark:hover:bg-[#323438] transition cursor-pointer"
                          title="تسجيل / تعديل فروق وبواقي التعبئة"
                        >
                          <Scale className="w-3.5 h-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setPrintTarget({ model: card.model, record: endedRec })}
                        className="p-1.5 rounded-lg bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-700 dark:text-[#e3e3e3] hover:bg-slate-50 dark:hover:bg-[#323438] transition cursor-pointer"
                        title="طباعة أمر تشغيل التعبئة والتغليف"
                      >
                        <Printer className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="flex items-center gap-3">
                    <div className="w-12 h-12 rounded-xl border border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] p-1 shrink-0 overflow-hidden flex items-center justify-center">
                      <ZoomableImage
                        src={card.model.image}
                        alt={card.model.model_code}
                        downloadName={`${card.model.model_code}.jpg`}
                        className="w-full h-full object-contain grayscale-[55%] opacity-90"
                      />
                    </div>
                    <div className="min-w-0 flex-grow">
                      <h4 className="font-black text-sm text-slate-800 dark:text-[#e3e3e3] truncate">
                        موديل: {toLatinDigits(card.model.model_code)}
                      </h4>
                      <p className="text-[11px] text-slate-500 dark:text-[#9aa0a6]">
                        المرحلة الحالية:{' '}
                        <strong className="text-slate-700 dark:text-[#e3e3e3]">{card.stageLabel}</strong>
                      </p>
                      {hasVarData && endedRec && (
                        <div className="mt-1 flex flex-wrap gap-1">
                          <span className="px-1.5 py-0.5 rounded-full text-[9.5px] font-black tabular-nums bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60">
                            معبأ {toLatinDigits(endedRec.total_packed_sets || 0)}
                          </span>
                          {(endedRec.total_variance_diff || 0) !== 0 && (
                            <span
                              dir="ltr"
                              className={`px-1.5 py-0.5 rounded-full text-[9.5px] font-black tabular-nums border ${
                                (endedRec.total_variance_diff || 0) < 0
                                  ? 'bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800/60'
                                  : 'bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800/60'
                              }`}
                            >
                              {(endedRec.total_variance_diff || 0) > 0
                                ? `+${toLatinDigits(endedRec.total_variance_diff || 0)}`
                                : `-${toLatinDigits(Math.abs(endedRec.total_variance_diff || 0))}`}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  <EndedModelBadge currentStage={card.stageLabel} />

                  <div className="w-full py-2 rounded-xl bg-slate-100 dark:bg-[#28292c] text-slate-600 dark:text-[#9aa0a6] border border-slate-200 dark:border-[#3c4043] font-bold text-[11px] text-center cursor-not-allowed">
                    <span>🔒 تم الانتهاء وتحويل الموديل لقسم الدَست</span>
                    <Lock className="w-3.5 h-3.5 inline ms-1" />
                  </div>
                </div>
                );
              })}
            </div>
          ) : (
            <p className="text-center text-slate-500 dark:text-[#9aa0a6] text-xs py-4">
              لا توجد موديلات منتهية من التعبئة والتغليف حالياً.
            </p>
          )}
        </div>
      )}

      {/* ROW 5 — Active Packaging Operations Log Table */}
      <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] shadow-sm overflow-hidden">
        <div className="p-5 sm:p-6 border-b border-slate-200 dark:border-[#3c4043] space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Truck className="w-5 h-5 text-indigo-600 dark:text-[#8ab4f8]" />
              <h3 className="font-extrabold text-base text-slate-900 dark:text-[#e3e3e3]">
                {effectiveShowCompleted
                  ? 'سجل تشغيلات التعبئة والتغليف السابقة (المستلمة)'
                  : 'سجل تشغيلات التعبئة والتغليف النشطة'}
              </h3>
            </div>
            <span className="text-xs text-slate-500 dark:text-[#9aa0a6] font-semibold tabular-nums">
              المعروض: {toLatinDigits(opsFilteredRecords.length)} من{' '}
              {toLatinDigits(visibleRecords.length)}
            </span>
          </div>

          <OperationsLogFilterBar
            value={opsLogFilter}
            onChange={setOpsLogFilter}
            totalCount={visibleRecords.length}
            filteredCount={opsFilteredRecords.length}
            facilityMode="workshop"
            facilityOptions={opsFacilityOptions}
            pieceOptions={[]}
            factories={factories}
            placeholder="بحث بكود الموديل أو جهة التعبئة والتغليف أو الملاحظات..."
          />
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs text-start">
            <thead className="bg-slate-50 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] font-bold border-b border-slate-200 dark:border-[#3c4043]">
              <tr>
                <th className="px-4 py-3.5">الموديل والتكوين</th>
                <th className="px-4 py-3.5">جهة التغليف والخامات</th>
                <th className="px-4 py-3.5 text-center">العدد المسلم</th>
                <th className="px-4 py-3.5 text-center">تاريخ الدخول / الاستلام المتوقع</th>
                <th className="px-4 py-3.5 text-center">الإنتاج اليومي والتذكير</th>
                <th className="px-4 py-3.5 text-center">الإجراءات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-[#3c4043]/70">
              {opsFilteredRecords.length > 0 ? (
                opsFilteredRecords.map((rec) => {
                  const m = models.find((mod) => mod.id === rec.model_id);
                  const piecesCount = resolveRecordPieces(rec, m);
                  const prevWs = resolveRecordPrevWorkshop(rec, m);
                  const loggedDays = Number(rec.logged_days_count || 0);
                  const loggedEntries = Number(rec.total_logged_entries || 0);
                  const reminderOn = rec.daily_log_reminder_enabled !== false;
                  const isToggling = Boolean(togglingReminderIds[rec.id]);
                  const parts = m ? getModelParts(m.id) : [];
                  const partsLabel =
                    rec.piece_label ||
                    (parts.length > 1
                      ? `طقم: ${parts.map((p) => getPartLabel(p)).join(' + ')}`
                      : parts[0]
                        ? getPartLabel(parts[0])
                        : 'طقم كامل');

                  return (
                    <tr
                      key={rec.id}
                      className="hover:bg-slate-50/80 dark:hover:bg-[#28292c]/70 transition"
                    >
                      {/* Model thumbnail + model_code + parts summary */}
                      <td className="px-4 py-3.5">
                        <div className="flex items-center gap-3">
                          {m && (
                            <div className="w-12 h-12 rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] p-1 shrink-0 flex items-center justify-center overflow-hidden">
                              <ZoomableImage
                                src={m.image}
                                alt={m.model_code}
                                downloadName={`${m.model_code}.jpg`}
                                className="w-full h-full object-contain"
                              />
                            </div>
                          )}
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-black text-sm text-slate-900 dark:text-[#e3e3e3] tabular-nums">
                                {toLatinDigits(m?.model_code || rec.model_code || '—')}
                              </span>
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black border bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60">
                                {partsLabel}
                              </span>
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-semibold text-slate-500 dark:text-[#9aa0a6]">
                              {m?.model_type && <span>{m.model_type}</span>}
                              {m?.factory_name && (
                                <>
                                  {m?.model_type && <span>•</span>}
                                  <span>{m.factory_name}</span>
                                </>
                              )}
                            </div>
                          </div>
                        </div>
                      </td>

                      {/* جهة التغليف + خصم الخامات */}
                      <td className="px-4 py-3.5 space-y-1">
                        <div className="font-extrabold text-slate-800 dark:text-[#e3e3e3] flex items-center gap-1.5">
                          <Package className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                          <span>{rec.vendor_name || INTERNAL_PACKAGING_LABEL}</span>
                        </div>
                        {prevWs && (
                          <div className="text-[11px] font-semibold text-slate-500 dark:text-[#9aa0a6]">
                            السابق: {prevWs}
                          </div>
                        )}
                        {rec.materials_deducted && (
                          <div className="flex flex-wrap items-center gap-1 pt-0.5">
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60 text-[10px] font-bold">
                              <CheckCircle2 className="w-3 h-3 shrink-0" />
                              <span>تم خصم الخامات</span>
                            </span>
                            {Array.isArray(rec.materials_deducted_details) &&
                              rec.materials_deducted_details.slice(0, 2).map((d, idx) => (
                                <span
                                  key={`${d.size_rule_id}-${idx}`}
                                  className="inline-block px-1.5 py-0.5 rounded bg-slate-100 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] text-[9px] font-bold text-slate-600 dark:text-[#c4c7c5] tabular-nums"
                                >
                                  {d.material_name}: {toLatinDigits(d.amount)} {d.unit}
                                </span>
                              ))}
                          </div>
                        )}
                        {rec.cost_per_piece != null && canViewAssemblyPrices() && (
                          <div className="text-[10px] font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
                            السعر: {toLatinDigits(rec.cost_per_piece)} ج.م
                            {rec.total_cost ? ` • الإجمالي: ${toLatinDigits(rec.total_cost)} ج.م` : ''}
                          </div>
                        )}
                        {rec.notes && (
                          <p className="text-[10px] text-slate-400 dark:text-[#9aa0a6] max-w-[220px] truncate">
                            {rec.notes}
                          </p>
                        )}
                      </td>

                      {/* العدد المسلم + شارة ملخص فروق وبواقي التعبئة */}
                      <td className="px-4 py-3.5 text-center">
                        <span className="font-black text-sm text-slate-900 dark:text-[#e3e3e3] tabular-nums">
                          {toLatinDigits(piecesCount.toLocaleString('en-US'))}
                        </span>
                        <span className="block text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                          {parts.length > 1 ? 'طقم' : 'قطعة'}
                        </span>
                        {((rec.total_packed_sets || 0) > 0 ||
                          (rec.total_actual_leftover || 0) > 0 ||
                          (rec.total_variance_diff || 0) !== 0) && (
                          <div className="mt-1.5 flex flex-wrap items-center justify-center gap-1">
                            {(rec.total_packed_sets || 0) > 0 && (
                              <span className="px-1.5 py-0.5 rounded-full text-[9.5px] font-black tabular-nums bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60">
                                معبأ {toLatinDigits(rec.total_packed_sets || 0)}
                              </span>
                            )}
                            {(rec.total_actual_leftover || 0) > 0 && (
                              <span className="px-1.5 py-0.5 rounded-full text-[9.5px] font-black tabular-nums bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60">
                                بواقي {toLatinDigits(rec.total_actual_leftover || 0)}
                              </span>
                            )}
                            {(rec.total_variance_diff || 0) !== 0 ? (
                              <span
                                dir="ltr"
                                className={`px-1.5 py-0.5 rounded-full text-[9.5px] font-black tabular-nums border ${
                                  (rec.total_variance_diff || 0) < 0
                                    ? 'bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800/60'
                                    : 'bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800/60'
                                }`}
                              >
                                فرق{' '}
                                {(rec.total_variance_diff || 0) > 0
                                  ? `+${toLatinDigits(rec.total_variance_diff || 0)}`
                                  : `-${toLatinDigits(Math.abs(rec.total_variance_diff || 0))}`}
                              </span>
                            ) : (rec.total_packed_sets || 0) > 0 ? (
                              <span className="px-1.5 py-0.5 rounded-full text-[9.5px] font-black bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60">
                                مطابق ✓
                              </span>
                            ) : null}
                          </div>
                        )}
                      </td>

                      {/* تاريخ الدخول & الاستلام المتوقع */}
                      <td className="px-4 py-3.5 text-center space-y-1">
                        <div className="text-[11px] font-mono font-bold text-slate-600 dark:text-[#c4c7c5] tabular-nums">
                          دخول: {toLatinDigits(rec.entry_date || '—')}
                        </div>
                        <div className="text-[11px] font-mono font-bold text-slate-800 dark:text-[#e3e3e3] tabular-nums">
                          متوقع: {toLatinDigits(rec.expected_exit_date || '—')}
                        </div>
                        {rec.actual_exit_date && (
                          <div className="text-[10px] font-mono font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
                            استلام: {toLatinDigits(rec.actual_exit_date)}
                          </div>
                        )}
                        <div>{renderDueBadge(rec)}</div>
                      </td>

                      {/* الإنتاج اليومي والتذكير */}
                      <td className="px-4 py-3.5 text-center">
                        <div className="inline-flex items-center justify-center gap-1.5">
                          <span
                            title={
                              loggedEntries > 0
                                ? `إجمالي ${toLatinDigits(loggedEntries)} صف عامل مسجل`
                                : 'لم يتم تسجيل إنتاج عمال بعد'
                            }
                            className={`px-2.5 py-1 rounded-full text-[11px] font-extrabold border tabular-nums ${
                              loggedDays > 0
                                ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                                : 'bg-slate-100 dark:bg-[#28292c] text-slate-500 dark:text-[#9aa0a6] border-slate-200 dark:border-[#3c4043]'
                            }`}
                          >
                            {loggedDays > 0
                              ? `سُجّل ${toLatinDigits(loggedDays)} يوم`
                              : 'لم يُسجّل بعد'}
                          </span>

                          <button
                            type="button"
                            disabled={!canEdit || isToggling}
                            onClick={() => handleToggleRowReminder(rec)}
                            title="تفعيل/إيقاف إشعارات تذكير الإنتاج اليومي لهذا الموديل"
                            className={`p-1.5 rounded-xl border transition ${
                              canEdit ? 'cursor-pointer' : 'opacity-50 cursor-not-allowed'
                            } ${
                              reminderOn
                                ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-600 dark:text-amber-300 border-amber-200 dark:border-amber-800/60 hover:bg-amber-100 dark:hover:bg-amber-900/50'
                                : 'bg-slate-100 dark:bg-[#28292c] text-slate-400 dark:text-[#9aa0a6] border-slate-200 dark:border-[#3c4043] hover:bg-slate-200 dark:hover:bg-[#323438]'
                            }`}
                          >
                            {isToggling ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : reminderOn ? (
                              <Bell className="w-3.5 h-3.5" />
                            ) : (
                              <BellOff className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </div>
                      </td>

                      {/* الإجراءات (Exact 4 Actions) */}
                      <td className="px-4 py-3.5 text-center">
                        <div className="flex flex-wrap items-center justify-center gap-1.5">
                          {/* 1. استلام */}
                          {!rec.is_completed ? (
                            <button
                              type="button"
                              disabled={!canEdit}
                              onClick={() => openReceiveModal(rec)}
                              className="px-3 py-1.5 rounded-xl font-bold text-xs shadow-xs transition inline-flex items-center gap-1 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white cursor-pointer disabled:cursor-not-allowed"
                              title="استلام الموديل من التعبئة والتغليف وتقييم الورشة"
                            >
                              <CheckCircle className="w-3.5 h-3.5" />
                              <span>استلام</span>
                            </button>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl text-[11px] font-bold bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60">
                              <CheckCircle className="w-3.5 h-3.5" />
                              <span>تم</span>
                            </span>
                          )}

                          {/* 2. تسجيل الإنتاج */}
                          {m && (
                            <button
                              type="button"
                              onClick={() =>
                                setDailyProdTarget({ recordId: rec.id, modelId: m.id })
                              }
                              className="px-3 py-1.5 rounded-xl font-bold text-xs shadow-xs transition inline-flex items-center gap-1 bg-indigo-600 hover:bg-indigo-700 text-white cursor-pointer"
                              title="فتح نافذة تسجيل إنتاج عمال التعبئة والتغليف اليومي"
                            >
                              <FileSpreadsheet className="w-3.5 h-3.5" />
                              <span>تسجيل الإنتاج</span>
                            </button>
                          )}

                          {/* 2b. تسجيل / تعديل فروق وبواقي التعبئة */}
                          <button
                            type="button"
                            onClick={() => openVarianceModal(rec)}
                            className={`px-2.5 py-1.5 rounded-xl font-bold text-xs transition inline-flex items-center gap-1 cursor-pointer border ${
                              (rec.total_packed_sets || 0) > 0 ||
                              (rec.total_actual_leftover || 0) > 0 ||
                              (rec.total_variance_diff || 0) !== 0
                                ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-300 dark:border-amber-800/60 text-amber-800 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-900/50'
                                : 'bg-white dark:bg-[#28292c] border-slate-300 dark:border-[#3c4043] text-slate-800 dark:text-[#e3e3e3] hover:bg-slate-50 dark:hover:bg-[#323438]'
                            }`}
                            title="إدخال أو تعديل مصفوفة فروق وبواقي التعبئة والتغليف (المتوقع مقابل الفعلي)"
                          >
                            <Scale className="w-3.5 h-3.5" />
                            <span>تسجيل / تعديل فروق التعبئة</span>
                          </button>

                          {/* 3. أمر التشغيل */}
                          {m && (
                            <button
                              type="button"
                              onClick={() => setPrintTarget({ model: m, record: rec })}
                              className="px-2.5 py-1.5 rounded-xl bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-800 dark:text-[#e3e3e3] hover:bg-slate-50 dark:hover:bg-[#323438] font-bold text-xs transition inline-flex items-center gap-1 cursor-pointer"
                              title="معاينة وطباعة أمر تشغيل التعبئة والتغليف"
                            >
                              <Printer className="w-3.5 h-3.5" />
                              <span>أمر التشغيل</span>
                            </button>
                          )}

                          {/* 4. طباعة تسجيل الإنتاج */}
                          {m && (
                            <button
                              type="button"
                              onClick={() => handleDirectPrintProductionLog(rec, m)}
                              className="px-2.5 py-1.5 rounded-xl bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-800 dark:text-[#e3e3e3] hover:bg-slate-50 dark:hover:bg-[#323438] font-bold text-xs transition inline-flex items-center gap-1 cursor-pointer"
                              title="طباعة استمارة تسجيل إنتاج عمال التعبئة والتغليف (فارغة للمشرف)"
                            >
                              <ClipboardList className="w-3.5 h-3.5" />
                              <span>طباعة تسجيل الإنتاج</span>
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <td
                    colSpan={6}
                    className="px-6 py-10 text-center text-slate-400 dark:text-[#9aa0a6] text-xs font-semibold"
                  >
                    لا توجد تشغيلات تعبئة وتغليف مطابقة لمعايير البحث والتصفية الحالية.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* DISPATCH TO PACKAGING MODAL (With full Packaging Supplies shortage handling!) */}
      {dispatchCard && (
        <div
          className="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4"
          onClick={() => setDispatchCard(null)}
        >
          <div
            className="bg-white dark:bg-[#1e1f20] rounded-2xl w-[95vw] sm:w-full max-w-lg max-h-[90vh] overflow-y-auto p-4 sm:p-6 shadow-2xl border border-slate-200 dark:border-[#3c4043] animate-in fade-in zoom-in-95"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="flex items-center justify-between pb-4 border-b border-slate-200 dark:border-[#3c4043]">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-12 h-12 rounded-xl border border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] p-1 shrink-0 flex items-center justify-center overflow-hidden">
                  <ZoomableImage
                    src={dispatchCard.model.image}
                    alt={dispatchCard.model.model_code}
                    downloadName={`${dispatchCard.model.model_code}.jpg`}
                    className="w-full h-full object-contain"
                  />
                </div>
                <div className="min-w-0">
                  <h3 className="font-black text-slate-900 dark:text-[#e3e3e3] text-base truncate">
                    إرسال للتعبئة والتغليف — موديل {toLatinDigits(dispatchCard.model.model_code)}
                  </h3>
                  <div className="flex flex-wrap items-center gap-1.5 mt-0.5">
                    <span className="px-2 py-0.5 rounded-full text-[11px] font-black bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60">
                      {dispatchCard.partsSummary}
                    </span>
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setDispatchCard(null)}
                className="w-8 h-8 rounded-full bg-slate-100 dark:bg-[#28292c] text-slate-500 dark:text-[#9aa0a6] hover:bg-slate-200 dark:hover:bg-[#323438] hover:text-slate-700 dark:hover:text-[#e3e3e3] flex items-center justify-center cursor-pointer transition shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSubmitDispatch} className="space-y-4 mt-4">
              {/* Secondary Requirements Quick Status */}
              <div className="rounded-xl border border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] p-3 space-y-1.5">
                <div className="text-[11px] font-extrabold text-slate-700 dark:text-[#c4c7c5]">
                  حالة المتطلبات الثانوية للموديل:
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {renderSecReqBadge('التصوير', dispatchCard.photoStatus, <Camera className="w-3 h-3" />)}
                  {renderSecReqBadge('الباركود', dispatchCard.barcodeStatus, <Barcode className="w-3 h-3" />)}
                  {renderSecReqBadge('الكروت', dispatchCard.cardsStatus, <Tag className="w-3 h-3" />)}
                </div>
              </div>

              {/* Packaging Material Stock Shortage Alert */}
              {shortageError && (
                <div className="rounded-xl border-2 border-rose-300 dark:border-rose-800/70 bg-rose-50 dark:bg-rose-950/40 p-3 space-y-2">
                  <div className="flex items-start gap-2 text-xs font-black text-rose-800 dark:text-rose-300">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600 dark:text-rose-400" />
                    <span className="leading-relaxed whitespace-pre-line">{shortageError.message}</span>
                  </div>
                  {shortageError.shortages && shortageError.shortages.length > 0 && (
                    <div className="space-y-1.5 pt-2 border-t border-rose-200 dark:border-rose-800/60">
                      {shortageError.shortages.map((item, idx) => (
                        <div
                          key={`${item.size_rule_id}-${idx}`}
                          className="flex flex-wrap items-center justify-between gap-1 bg-white dark:bg-[#1e1f20] rounded-lg px-2.5 py-1.5 border border-rose-200 dark:border-rose-800/60 text-[11px] font-bold"
                        >
                          <span className="text-slate-800 dark:text-[#e3e3e3]">
                            {item.material_name}
                            {item.size_group_name ? ` (${item.size_group_name})` : ''}
                          </span>
                          <span className="text-rose-700 dark:text-rose-300 font-mono tabular-nums">
                            مطلوب {toLatinDigits(item.required)} • متاح {toLatinDigits(item.available)} • عجز{' '}
                            {toLatinDigits(item.shortage)} {item.unit}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Custom Searchable Packaging Entity Picker */}
              <div>
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5]">
                    اسم الجهة / ورشة التعبئة والتغليف *
                  </label>
                  {matchedDispatchWorkshop &&
                    (matchedDispatchWorkshop.phone || matchedDispatchWorkshop.whatsapp_group_link) && (
                      <button
                        type="button"
                        onClick={() =>
                          openWhatsAppOrder(
                            matchedDispatchWorkshop.phone,
                            matchedDispatchWorkshop.whatsapp_group_link,
                            [
                              `طلب تعبئة وتغليف - ${matchedDispatchWorkshop.name}`,
                              `الموديل: ${toLatinDigits(dispatchCard.model.model_code)}`,
                              `الكمية: ${toLatinDigits(dispatchPieces)}`,
                              `تاريخ الاستلام المتوقع: ${toLatinDigits(dispatchExpectedDate || '-')}`,
                              dispatchNotes.trim() ? `ملاحظات: ${dispatchNotes.trim()}` : ''
                            ]
                              .filter(Boolean)
                              .join('\n')
                          )
                        }
                        className="px-2.5 py-1 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold transition cursor-pointer"
                      >
                        💬 واتساب
                      </button>
                    )}
                </div>

                <PackagingEntityPicker
                  value={dispatchVendor}
                  onChange={setDispatchVendor}
                  options={dispatchEntityOptions}
                />
              </div>

              {/* Sets/Pieces Count & Expected Delivery Date */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">
                    عدد {dispatchCard.isMultiPart ? 'الأطقم' : 'القطع'} المسلمة *
                  </label>
                  <input
                    type="number"
                    required
                    min={1}
                    value={dispatchPieces || ''}
                    onChange={(e) =>
                      setDispatchPieces(Math.max(0, parseInt(toLatinDigits(e.target.value), 10) || 0))
                    }
                    className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] text-xs text-center font-black tabular-nums outline-none focus:border-indigo-500 dark:focus:border-[#8ab4f8] focus:ring-2 focus:ring-indigo-500/20 dark:focus:ring-[#8ab4f8]/20"
                  />
                  <p className="mt-1 text-[10px] font-semibold text-slate-500 dark:text-[#9aa0a6] tabular-nums">
                    الكمية المحسوبة للتغليف: {toLatinDigits(dispatchCard.readyQuantity.toLocaleString('en-US'))}{' '}
                    {dispatchCard.isMultiPart ? 'طقم' : 'قطعة'}
                  </p>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">
                    تاريخ الاستلام المتوقع *
                  </label>
                  <input
                    type="date"
                    required
                    value={dispatchExpectedDate}
                    onChange={(e) => setDispatchExpectedDate(e.target.value)}
                    className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] text-xs font-mono font-bold outline-none focus:border-indigo-500 dark:focus:border-[#8ab4f8] focus:ring-2 focus:ring-indigo-500/20 dark:focus:ring-[#8ab4f8]/20"
                  />
                </div>
              </div>

              {/* Optional Price Per Piece (Only if user has edit assembly prices permission) */}
              {canEditAssemblyPrices() && (
                <div>
                  <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">
                    تكلفة التعبئة للقطعة / الطقم (اختياري)
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={dispatchCost}
                    onChange={(e) => setDispatchCost(e.target.value)}
                    placeholder="0.00"
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#9aa0a6] text-xs font-mono font-bold outline-none focus:border-indigo-500 dark:focus:border-[#8ab4f8]"
                  />
                </div>
              )}

              {/* Daily Production Reminder Toggle */}
              <div className="rounded-xl border border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] px-3.5 py-2.5 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2 min-w-0">
                  {dispatchReminderEnabled ? (
                    <Bell className="w-4 h-4 text-amber-500 shrink-0" />
                  ) : (
                    <BellOff className="w-4 h-4 text-slate-400 dark:text-[#9aa0a6] shrink-0" />
                  )}
                  <span className="text-xs font-extrabold text-slate-800 dark:text-[#e3e3e3]">
                    🔔 تفعيل تذكير تسجيل الإنتاج اليومي لهذا الموديل
                  </span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={dispatchReminderEnabled}
                  onClick={() => setDispatchReminderEnabled((v) => !v)}
                  className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition cursor-pointer ${
                    dispatchReminderEnabled
                      ? 'bg-indigo-600'
                      : 'bg-slate-300 dark:bg-[#3c4043]'
                  }`}
                >
                  <span
                    className={`inline-block h-4 w-4 transform rounded-full bg-white transition ${
                      dispatchReminderEnabled ? '-translate-x-6' : '-translate-x-1'
                    }`}
                  />
                </button>
              </div>

              {/* Optional Operating Notes */}
              <div>
                <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">
                  ملاحظات التشغيل (اختياري)
                </label>
                <textarea
                  rows={2}
                  value={dispatchNotes}
                  onChange={(e) => setDispatchNotes(e.target.value)}
                  placeholder="أي تعليمات خاصة بالأكياس، الكروت، الباركود، أو الترتيب..."
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#9aa0a6] text-xs font-semibold outline-none focus:border-indigo-500 dark:focus:border-[#8ab4f8] focus:ring-2 focus:ring-indigo-500/20 dark:focus:ring-[#8ab4f8]/20"
                />
              </div>

              <div className="pt-3 border-t border-slate-200 dark:border-[#3c4043] flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setDispatchCard(null)}
                  className="px-4 py-2 rounded-xl text-xs font-bold bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] transition cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingDispatch}
                  className="px-6 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white font-black text-xs shadow-sm transition cursor-pointer inline-flex items-center gap-1.5"
                >
                  {isSubmittingDispatch && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>
                    {isSubmittingDispatch ? 'جارٍ فحص المخزون والإرسال...' : 'تأكيد الإرسال وخصم الخامات'}
                  </span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* RECEIVE CONFIRMATION MODAL (max-w-4xl with PackagingVarianceMatrixTable) */}
      {receivingRecord && (() => {
        const recModel = models.find((m) => m.id === receivingRecord.model_id);
        const recPieces = resolveRecordPieces(receivingRecord, recModel);
        const fallbackColors = recModel ? getModelColorList(recModel.id) : [];
        const fallbackSizes = recModel ? getModelSizeList(recModel.id) : [];
        return (
          <div
            className="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4"
            onClick={() => setReceivingRecord(null)}
          >
            <div
              className="bg-white dark:bg-[#1e1f20] rounded-2xl w-[95vw] sm:w-full max-w-4xl max-h-[92vh] overflow-y-auto p-4 sm:p-6 shadow-2xl border border-slate-200 dark:border-[#3c4043] animate-in fade-in zoom-in-95"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between pb-3 border-b border-slate-200 dark:border-[#3c4043]">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-2xl bg-emerald-600 text-white flex items-center justify-center shrink-0">
                    <CheckCircle className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="font-black text-slate-900 dark:text-[#e3e3e3] text-base">
                      تأكيد استلام من التعبئة والتغليف
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-[#9aa0a6]">
                      موديل {toLatinDigits(recModel?.model_code || receivingRecord.model_code || '—')}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setReceivingRecord(null)}
                  className="w-8 h-8 rounded-full bg-slate-100 dark:bg-[#28292c] text-slate-500 dark:text-[#9aa0a6] hover:bg-slate-200 dark:hover:bg-[#323438] flex items-center justify-center cursor-pointer transition"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <form onSubmit={handleConfirmReceive} className="space-y-4 mt-4">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <div className="rounded-xl border border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] p-3">
                    <div className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                      جهة التغليف
                    </div>
                    <div className="text-xs font-black text-slate-900 dark:text-[#e3e3e3] truncate mt-0.5">
                      {receivingRecord.vendor_name || INTERNAL_PACKAGING_LABEL}
                    </div>
                  </div>
                  <div className="rounded-xl border border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] p-3">
                    <div className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                      العدد المسلم
                    </div>
                    <div className="text-xs font-black text-slate-900 dark:text-[#e3e3e3] tabular-nums mt-0.5">
                      {toLatinDigits(recPieces.toLocaleString('en-US'))} قطعة / طقم
                    </div>
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">
                      تاريخ الاستلام الفعلي
                    </label>
                    <input
                      type="date"
                      required
                      value={receiveDate}
                      onChange={(e) => setReceiveDate(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] text-xs font-mono font-bold outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20"
                    />
                  </div>
                </div>

                {/* مصفوفة فروق وبواقي التعبئة والتغليف (المتوقع مقابل الفعلي) */}
                {loadingReceiveVariance ? (
                  <div className="rounded-xl border border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] py-8 flex items-center justify-center gap-2 text-xs font-bold text-slate-600 dark:text-[#9aa0a6]">
                    <Loader2 className="w-4 h-4 animate-spin text-indigo-600 dark:text-[#8ab4f8]" />
                    <span>جارٍ حساب الأطقم والبواقي المتوقعة للموديل...</span>
                  </div>
                ) : (
                  <PackagingVarianceMatrixTable
                    expected={receiveExpectedBreakdown}
                    fallbackColors={fallbackColors}
                    fallbackSizes={fallbackSizes}
                    value={receiveVarianceMatrix}
                    onChange={setReceiveVarianceMatrix}
                  />
                )}

                <div>
                  <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">
                    ملاحظات الاستلام (اختياري)
                  </label>
                  <textarea
                    rows={2}
                    value={receiveNotes}
                    onChange={(e) => setReceiveNotes(e.target.value)}
                    placeholder="أي ملاحظات سريعة عند الاستلام من التعبئة والتغليف..."
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#9aa0a6] text-xs font-semibold outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20"
                  />
                </div>

                <div className="rounded-xl bg-indigo-50/70 dark:bg-[#28292c] border border-indigo-200 dark:border-[#3c4043] px-3 py-2 text-[11px] font-semibold text-indigo-900 dark:text-[#c4c7c5]">
                  سيتم حفظ فروق وبواقي التعبئة وتحويل الموديل مباشرة إلى <strong>قسم الدَست</strong> وفتح نافذة تقييم جهة التعبئة والتغليف تلقائياً.
                </div>

                <div className="pt-3 border-t border-slate-200 dark:border-[#3c4043] flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setReceivingRecord(null)}
                    className="px-4 py-2 rounded-xl text-xs font-bold bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] transition cursor-pointer"
                  >
                    إلغاء
                  </button>
                  <button
                    type="submit"
                    disabled={isSubmittingReceive || loadingReceiveVariance}
                    className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white font-black text-xs shadow-sm transition cursor-pointer inline-flex items-center gap-1.5"
                  >
                    {isSubmittingReceive && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    <span>{isSubmittingReceive ? 'جارٍ الاستلام...' : 'تأكيد الاستلام'}</span>
                  </button>
                </div>
              </form>
            </div>
          </div>
        );
      })()}

      {/* STANDALONE PACKAGING VARIANCE MATRIX MODAL (before or after receipt) */}
      {varianceModalRecord && (() => {
        const varModel = models.find((m) => m.id === varianceModalRecord.model_id);
        const varPieces = resolveRecordPieces(varianceModalRecord, varModel);
        const fallbackColors = varModel ? getModelColorList(varModel.id) : [];
        const fallbackSizes = varModel ? getModelSizeList(varModel.id) : [];
        return (
          <div
            className="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4"
            onClick={() => !isSavingVariance && setVarianceModalRecord(null)}
          >
            <div
              className="bg-white dark:bg-[#1e1f20] rounded-2xl w-[95vw] sm:w-full max-w-4xl max-h-[92vh] overflow-y-auto p-4 sm:p-6 shadow-2xl border border-slate-200 dark:border-[#3c4043] animate-in fade-in zoom-in-95"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between pb-3 border-b border-slate-200 dark:border-[#3c4043]">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-2xl bg-amber-500 text-white flex items-center justify-center shrink-0">
                    <Scale className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="font-black text-slate-900 dark:text-[#e3e3e3] text-base">
                      تسجيل / تعديل فروق وبواقي التعبئة والتغليف
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-[#9aa0a6]">
                      موديل {toLatinDigits(varModel?.model_code || varianceModalRecord.model_code || '—')} •{' '}
                      {varianceModalRecord.vendor_name || INTERNAL_PACKAGING_LABEL} • المسلم:{' '}
                      {toLatinDigits(varPieces.toLocaleString('en-US'))}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={isSavingVariance}
                  onClick={() => setVarianceModalRecord(null)}
                  className="w-8 h-8 rounded-full bg-slate-100 dark:bg-[#28292c] text-slate-500 dark:text-[#9aa0a6] hover:bg-slate-200 dark:hover:bg-[#323438] flex items-center justify-center cursor-pointer transition"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <form onSubmit={handleSaveStandaloneVariance} className="space-y-4 mt-4">
                {loadingVarianceModal ? (
                  <div className="rounded-xl border border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] py-10 flex items-center justify-center gap-2 text-xs font-bold text-slate-600 dark:text-[#9aa0a6]">
                    <Loader2 className="w-4 h-4 animate-spin text-indigo-600 dark:text-[#8ab4f8]" />
                    <span>جارٍ تحميل مصفوفة المتوقع والفعلي...</span>
                  </div>
                ) : (
                  <PackagingVarianceMatrixTable
                    expected={varianceExpectedBreakdown}
                    fallbackColors={fallbackColors}
                    fallbackSizes={fallbackSizes}
                    value={varianceDraftMatrix}
                    onChange={setVarianceDraftMatrix}
                    readOnly={!canEdit}
                  />
                )}

                <div className="pt-3 border-t border-slate-200 dark:border-[#3c4043] flex justify-end gap-2">
                  <button
                    type="button"
                    disabled={isSavingVariance}
                    onClick={() => setVarianceModalRecord(null)}
                    className="px-4 py-2 rounded-xl text-xs font-bold bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] transition cursor-pointer"
                  >
                    إغلاق
                  </button>
                  {canEdit && (
                    <button
                      type="submit"
                      disabled={isSavingVariance || loadingVarianceModal}
                      className="px-5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white font-black text-xs shadow-sm transition cursor-pointer inline-flex items-center gap-1.5"
                    >
                      {isSavingVariance && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      <span>{isSavingVariance ? 'جارٍ الحفظ...' : 'حفظ فروق وبواقي التعبئة'}</span>
                    </button>
                  )}
                </div>
              </form>
            </div>
          </div>
        );
      })()}

      {/* DAILY WORKER PRODUCTION MODAL */}
      {activeDailyProdRecord && activeDailyProdModel && (
        <FinishingDailyProductionModal
          stageKind="packing"
          record={activeDailyProdRecord}
          model={activeDailyProdModel}
          canEdit={canEdit}
          onClose={() => setDailyProdTarget(null)}
          onRecordPatched={patchAssemblyStageRecordLocal}
        />
      )}

      {/* PRINT PACKAGING WORK ORDER MODAL */}
      {printTarget && (
        <FinishingPrintModal
          stageKind="packing"
          model={printTarget.model}
          initialAssemblyRecord={printTarget.record}
          onClose={() => setPrintTarget(null)}
        />
      )}

      {/* WORKSHOP EVALUATION MODAL (Auto-opened upon receipt) */}
      <WorkshopEvaluationModal
        target={evalTarget}
        onClose={() => setEvalTarget(null)}
      />
    </div>
  );
};

export default PackagingView;
