import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  BellOff,
  Building2,
  Calendar,
  Check,
  CheckCircle,
  ChevronDown,
  ClipboardList,
  Clock,
  FileSpreadsheet,
  Flame,
  Layers,
  Loader2,
  Lock,
  PenLine,
  Printer,
  Search,
  Send,
  Shirt,
  SkipForward,
  Sparkles,
  Truck,
  X
} from 'lucide-react';
import { api } from '../api/client';
import { useApp } from '../context/AppContext';
import {
  AssemblyStageRecord,
  GarmentPart,
  Model,
  PART_EMOJI,
  PART_STAGE_LABELS,
  PartStage,
  getPartLabel
} from '../types';
import { stageBeyond } from '../utils/completedModels';
import { CsvValue, datedFileName, exportCsv } from '../utils/exportExcel';
import { toLatinDigits } from '../utils/latinDigits';
import { useModalBackHandler } from '../utils/mobileBackNav';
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
import {
  EMPTY_OPERATIONS_LOG_FILTER,
  OperationsLogFilterBar,
  OperationsLogFilterState,
  buildFacilityOptionsWithCounts,
  buildPieceFilterOptions,
  matchesOperationsLogFilter
} from './OperationsLogFilterBar';
import { normalizeArabicSearch } from './PermissionsMatrixEditor';
import { SortBySelect, compareNatural, toTimestamp } from './SortBySelect';
import { WorkshopEvaluationModal, WorkshopEvaluationTarget } from './WorkshopEvaluationModal';
import { ZoomableImage } from './ZoomableImage';

type IroningSortKey = 'newest' | 'oldest' | 'code_asc' | 'code_desc' | 'qty_desc' | 'qty_asc';

const IRONING_SORT_OPTIONS: { value: IroningSortKey; label: string }[] = [
  { value: 'newest', label: 'الأحدث أولاً' },
  { value: 'oldest', label: 'الأقدم أولاً' },
  { value: 'code_asc', label: 'الكود (تصاعدي)' },
  { value: 'code_desc', label: 'الكود (تنازلي)' },
  { value: 'qty_desc', label: 'العدد (الأكثر أولاً)' },
  { value: 'qty_asc', label: 'العدد (الأقل أولاً)' }
];

const PART_BADGE_COLORS: Record<string, string> = {
  shirt: 'bg-blue-600 text-white',
  pants: 'bg-emerald-600 text-white',
  jacket: 'bg-amber-500 text-white',
  single: 'bg-fuchsia-600 text-white',
  group: 'bg-indigo-600 text-white'
};

const INTERNAL_IRONING_LABEL = 'مكواة داخلية بالمصنع';

const normalizeGarmentPart = (raw?: string | null): GarmentPart => {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'pants' || s.includes('بنطلون') || s.includes('بنطال') || s.includes('شورت') || s.includes('برمودا')) {
    return 'pants';
  }
  if (s === 'jacket' || s.includes('جاكيت') || s.includes('سويت') || s.includes('معطف')) {
    return 'jacket';
  }
  if (s === 'single' || s.includes('قطعة واحدة') || s.includes('كامل')) {
    return 'single';
  }
  return 'shirt';
};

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

interface ReadyIroningCard {
  id: string;
  model: Model;
  part: GarmentPart;
  pieceLabel: string;
  unitType: 'legacy' | 'group' | 'piece';
  routingGroupId: number | null;
  routingPieceId: number | null;
  subPieceNames: string[];
  readyQuantity: number;
  previousWorkshopName: string;
}

interface EndedIroningCard {
  id: string;
  model: Model;
  part: GarmentPart;
  pieceLabel: string;
  stageLabel: string;
  isGroup: boolean;
}

/* -------------------------------------------------------------------------- */
/* Custom Searchable Ironing Entity Picker (ZERO native <select>)             */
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

const IroningEntityPicker: React.FC<{
  value: string;
  onChange: (name: string) => void;
  options: EntityOption[];
  placeholder?: string;
}> = ({ value, onChange, options, placeholder = 'ابحث أو اكتب اسم جهة / ورشة المكواة...' }) => {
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
          aria-label="عرض قائمة جهات المكواة"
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
/* Main IroningView Component                                                 */
/* -------------------------------------------------------------------------- */

export interface IroningViewProps {
  initialModelId?: string;
  initialModelTrigger?: number;
  onClearInitialModel?: () => void;
}

export const IroningView: React.FC<IroningViewProps> = ({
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
    qcRecords,
    workshopEvaluations,
    globalSettings,
    getModelParts,
    getPartStages,
    getModelSizeList,
    startIroning,
    receiveIroning,
    skipIroning,
    patchAssemblyStageRecordLocal,
    hasAssemblyPackagingAccess,
    canViewPreviousModels,
    openWhatsAppOrder,
    addFlashMessage
  } = useApp();

  const canEdit = hasAssemblyPackagingAccess(true);

  const [searchTerm, setSearchTerm] = useState('');
  const [pieceFilter, setPieceFilter] = useState<string>('all');
  const [sortBy, setSortBy] = useState<IroningSortKey>('newest');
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

  // Dispatch Modal State
  const [dispatchCard, setDispatchCard] = useState<ReadyIroningCard | null>(null);
  const [dispatchVendor, setDispatchVendor] = useState('');
  const [dispatchPieces, setDispatchPieces] = useState<number>(0);
  const [dispatchExpectedDate, setDispatchExpectedDate] = useState('');
  const [dispatchReminderEnabled, setDispatchReminderEnabled] = useState(true);
  const [dispatchNotes, setDispatchNotes] = useState('');
  const [isSubmittingDispatch, setIsSubmittingDispatch] = useState(false);

  // Receive Confirmation Modal State
  const [receivingRecord, setReceivingRecord] = useState<AssemblyStageRecord | null>(null);
  const [receiveDate, setReceiveDate] = useState<string>(getTodayIso());
  const [receiveNotes, setReceiveNotes] = useState('');
  const [isSubmittingReceive, setIsSubmittingReceive] = useState(false);

  // Skip Ironing -> Packaging Confirmation Modal State
  const [skipTargetCard, setSkipTargetCard] = useState<ReadyIroningCard | null>(null);
  const [skipReason, setSkipReason] = useState('');
  const [isSubmittingSkip, setIsSubmittingSkip] = useState(false);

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
    part?: string | null;
  } | null>(null);

  // In-place reminder toggle loading map
  const [togglingReminderIds, setTogglingReminderIds] = useState<Record<string, boolean>>({});

  useModalBackHandler(Boolean(dispatchCard), () => setDispatchCard(null));
  useModalBackHandler(Boolean(receivingRecord), () => setReceivingRecord(null));
  useModalBackHandler(Boolean(skipTargetCard), () => setSkipTargetCard(null));
  useModalBackHandler(Boolean(printTarget), () => setPrintTarget(null));

  const ironingRecords = useMemo(
    () => assemblyStageRecords.filter((r) => r.stage === 'ironing'),
    [assemblyStageRecords]
  );

  // Helper: Resolve previous finishing/sewing workshop for a piece
  const resolvePreviousWorkshop = useCallback(
    (
      model: Model,
      opts: {
        part: GarmentPart;
        routingGroupId?: number | null;
        routingPieceId?: number | null;
        pieceLabel?: string;
      }
    ): string => {
      const { part, routingGroupId, routingPieceId, pieceLabel } = opts;
      const modelFin = finishingRecords.filter((r) => r.model_id === model.id);
      const matchedFin = modelFin.find((r) => {
        if (routingGroupId != null && Number(r.routing_group_id) === Number(routingGroupId)) {
          return true;
        }
        if (routingPieceId != null && Number(r.routing_piece_id) === Number(routingPieceId)) {
          return true;
        }
        if (routingGroupId == null && routingPieceId == null) {
          return normalizeGarmentPart(r.part_type || r.piece_label) === part;
        }
        return false;
      });
      if (matchedFin?.vendor_name?.trim()) {
        return matchedFin.vendor_name.trim();
      }
      return resolveSewingWorkshopsForPrint({
        model,
        sewingDispatches,
        part,
        routingGroupId: routingGroupId ?? null,
        routingPieceId: routingPieceId ?? null,
        pieceLabel
      });
    },
    [finishingRecords, sewingDispatches]
  );

  // Helper: Resolve ready quantity for a Legacy part (Finishing -> Post-Sewing QC -> Sewing -> Fallback)
  const resolveLegacyReadyQuantity = useCallback(
    (model: Model, part: GarmentPart): number => {
      const finRec = finishingRecords.find(
        (r) =>
          r.model_id === model.id &&
          !r.routing_group_id &&
          !r.routing_piece_id &&
          normalizeGarmentPart(r.part_type || r.piece_label) === part &&
          safePosInt(r.pieces_count) > 0
      );
      if (finRec) return safePosInt(finRec.pieces_count);

      const afterSewingQc = qcRecords.reduce((sum, rec) => {
        if (rec.model_id !== model.id || rec.stage !== 'after_sewing') return sum;
        const recPart = normalizeGarmentPart(rec.part_type || rec.partType || 'shirt');
        if (recPart !== part) return sum;
        return sum + safePosInt(rec.good_qty ?? rec.counted_pieces);
      }, 0);
      if (afterSewingQc > 0) return afterSewingQc;

      const summaryCount = safePosInt(model.qc_summary?.[part]);
      if (summaryCount > 0) return summaryCount;

      const partDispatches = sewingDispatches.filter(
        (d) =>
          d.model_id === model.id &&
          normalizeGarmentPart(d.piece_type || d.piece_label) === part
      );
      const sewingReceived = partDispatches.reduce(
        (sum, d) => sum + safePosInt(d.received_pieces),
        0
      );
      if (sewingReceived > 0) return sewingReceived;

      const sewingSent = partDispatches.reduce((sum, d) => sum + safePosInt(d.pieces_count), 0);
      if (sewingSent > 0) return sewingSent;

      return (
        safePosInt(model.count_after_sewing) ||
        safePosInt(model.cut_summary?.[part]) ||
        safePosInt(model.total_cut_pieces) ||
        safePosInt(model.target_cut_quantity)
      );
    },
    [finishingRecords, qcRecords, sewingDispatches]
  );

  // Helper: Resolve ready quantity for a Custom Routing group or standalone piece
  const resolveRoutingReadyQuantity = useCallback(
    (
      model: Model,
      opts: {
        routingGroupId: number | null;
        routingPieceId: number | null;
        pieceLabel: string;
        fallbackExpected?: number;
        part: GarmentPart;
      }
    ): number => {
      const { routingGroupId, routingPieceId, pieceLabel, fallbackExpected, part } = opts;

      const finRec = finishingRecords.find((r) => {
        if (r.model_id !== model.id || safePosInt(r.pieces_count) <= 0) return false;
        if (routingGroupId != null && Number(r.routing_group_id) === Number(routingGroupId)) {
          return true;
        }
        if (routingPieceId != null && Number(r.routing_piece_id) === Number(routingPieceId)) {
          return true;
        }
        return false;
      });
      if (finRec) return safePosInt(finRec.pieces_count);

      const qcSum = qcRecords.reduce((sum, rec) => {
        if (rec.model_id !== model.id || rec.stage !== 'after_sewing') return sum;
        if (
          routingGroupId != null &&
          Number(rec.routing_group_id ?? rec.routingGroupId) === Number(routingGroupId)
        ) {
          return sum + safePosInt(rec.good_qty ?? rec.counted_pieces);
        }
        if (
          routingPieceId != null &&
          Number(rec.routing_piece_id ?? rec.routingPieceId) === Number(routingPieceId)
        ) {
          return sum + safePosInt(rec.good_qty ?? rec.counted_pieces);
        }
        const normLabel = pieceLabel.trim().toLowerCase();
        if (
          normLabel &&
          (String(rec.routing_group_name || '').trim().toLowerCase() === normLabel ||
            String(rec.routing_piece_name || '').trim().toLowerCase() === normLabel)
        ) {
          return sum + safePosInt(rec.good_qty ?? rec.counted_pieces);
        }
        return sum;
      }, 0);
      if (qcSum > 0) return qcSum;

      if (safePosInt(fallbackExpected) > 0) return safePosInt(fallbackExpected);

      const matchedDisps = sewingDispatches.filter((d) => {
        if (d.model_id !== model.id) return false;
        if (routingGroupId != null && Number(d.routing_group_id ?? d.routingGroupId) === Number(routingGroupId)) {
          return true;
        }
        if (routingPieceId != null && Number(d.routing_piece_id ?? d.routingPieceId) === Number(routingPieceId)) {
          return true;
        }
        return false;
      });
      const sewReceived = matchedDisps.reduce((sum, d) => sum + safePosInt(d.received_pieces), 0);
      if (sewReceived > 0) return sewReceived;
      const sewSent = matchedDisps.reduce((sum, d) => sum + safePosInt(d.pieces_count), 0);
      if (sewSent > 0) return sewSent;

      return resolveLegacyReadyQuantity(model, part);
    },
    [finishingRecords, qcRecords, sewingDispatches, resolveLegacyReadyQuantity]
  );

  // Build Ready Ironing Cards (BOTH Legacy & Dynamic Visual Routing)
  const readyCards: ReadyIroningCard[] = useMemo(() => {
    const out: ReadyIroningCard[] = [];
    const postIroningStages = new Set(['packaging', 'packing', 'dozens', 'dest', 'completed']);

    models.forEach((m) => {
      if (m.is_deleted) return;
      const modelIronRecs = ironingRecords.filter((r) => r.model_id === m.id);

      if (m.routing_mode === 'custom') {
        const tracker = m.routing_live_tracker;
        if (tracker) {
          (tracker.groups || []).forEach((grp) => {
            if (!grp.pieces || grp.pieces.length === 0) return;
            const anyAtIroning = grp.pieces.some((p) => p.current_stage_key === 'ironing');
            const allAtOrBeyondIroning = grp.pieces.every(
              (p) => p.current_stage_key === 'ironing' || postIroningStages.has(p.current_stage_key)
            );
            if (!anyAtIroning || !allAtOrBeyondIroning) return;

            const hasExistingRec = modelIronRecs.some(
              (r) =>
                Number(r.routing_group_id) === Number(grp.group_id) ||
                String(r.part_type) === `grp-${grp.group_id}`
            );
            if (hasExistingRec) return;

            const part = normalizeGarmentPart(grp.garment_type || grp.group_name);
            const expectedFromPieces = grp.pieces
              .map((p) => safePosInt(p.expected_quantity))
              .filter((n) => n > 0);
            const fallbackExpected =
              expectedFromPieces.length > 0 ? Math.min(...expectedFromPieces) : 0;

            const previousWorkshopName = resolvePreviousWorkshop(m, {
              part,
              routingGroupId: grp.group_id,
              pieceLabel: grp.group_name
            });

            out.push({
              id: `${m.id}-grp-${grp.group_id}`,
              model: m,
              part,
              pieceLabel: grp.group_name,
              unitType: 'group',
              routingGroupId: grp.group_id,
              routingPieceId: null,
              subPieceNames: grp.pieces.map((p) => p.piece_name),
              readyQuantity: resolveRoutingReadyQuantity(m, {
                routingGroupId: grp.group_id,
                routingPieceId: null,
                pieceLabel: grp.group_name,
                fallbackExpected,
                part
              }),
              previousWorkshopName
            });
          });

          (tracker.standalone_pieces || []).forEach((pc) => {
            if (pc.current_stage_key !== 'ironing') return;
            const hasExistingRec = modelIronRecs.some(
              (r) =>
                Number(r.routing_piece_id) === Number(pc.piece_id) ||
                String(r.part_type) === `pc-${pc.piece_id}`
            );
            if (hasExistingRec) return;

            const part = normalizeGarmentPart(pc.piece_name);
            const previousWorkshopName = resolvePreviousWorkshop(m, {
              part,
              routingPieceId: pc.piece_id,
              pieceLabel: pc.piece_name
            });

            out.push({
              id: `${m.id}-pc-${pc.piece_id}`,
              model: m,
              part,
              pieceLabel: pc.piece_name,
              unitType: 'piece',
              routingGroupId: null,
              routingPieceId: pc.piece_id,
              subPieceNames: [],
              readyQuantity: resolveRoutingReadyQuantity(m, {
                routingGroupId: null,
                routingPieceId: pc.piece_id,
                pieceLabel: pc.piece_name,
                fallbackExpected: pc.expected_quantity,
                part
              }),
              previousWorkshopName
            });
          });
          return;
        }
      }

      // Legacy models (per garment part)
      const stages = getPartStages(m.id);
      const parts = getModelParts(m.id);
      parts.forEach((part) => {
        const partStage = stages[part] || 'cutting';
        if (partStage !== 'ironing') return;
        const hasRecord = modelIronRecs.some((r) => {
          if (r.routing_group_id || r.routing_piece_id) return false;
          const pt = String(r.part_type || '').trim();
          return pt === part || pt === '';
        });
        if (hasRecord) return;

        const previousWorkshopName = resolvePreviousWorkshop(m, {
          part,
          pieceLabel: getPartLabel(part)
        });

        out.push({
          id: `${m.id}-${part}`,
          model: m,
          part,
          pieceLabel: getPartLabel(part),
          unitType: 'legacy',
          routingGroupId: null,
          routingPieceId: null,
          subPieceNames: [],
          readyQuantity: resolveLegacyReadyQuantity(m, part),
          previousWorkshopName
        });
      });
    });

    return out;
  }, [
    models,
    ironingRecords,
    getModelParts,
    getPartStages,
    resolvePreviousWorkshop,
    resolveLegacyReadyQuantity,
    resolveRoutingReadyQuantity
  ]);

  // Ended / Previous cards (when "الموديلات السابقة" is toggled ON)
  const endedCards: EndedIroningCard[] = useMemo(() => {
    const out: EndedIroningCard[] = [];
    const postIroningStages = new Set(['packaging', 'packing', 'dozens', 'dest', 'completed']);

    models.forEach((m) => {
      if (m.is_deleted) return;
      if (m.routing_mode === 'custom' && m.routing_live_tracker) {
        const tracker = m.routing_live_tracker;
        (tracker.groups || []).forEach((grp) => {
          if (
            grp.pieces.length > 0 &&
            grp.pieces.every((p) => postIroningStages.has(p.current_stage_key))
          ) {
            out.push({
              id: `${m.id}-end-grp-${grp.group_id}`,
              model: m,
              part: normalizeGarmentPart(grp.garment_type || grp.group_name),
              pieceLabel: grp.group_name,
              stageLabel: grp.pieces[0]?.current_stage_label || 'ما بعد المكواة',
              isGroup: true
            });
          }
        });
        (tracker.standalone_pieces || []).forEach((pc) => {
          if (postIroningStages.has(pc.current_stage_key)) {
            out.push({
              id: `${m.id}-end-pc-${pc.piece_id}`,
              model: m,
              part: normalizeGarmentPart(pc.piece_name),
              pieceLabel: pc.piece_name,
              stageLabel: pc.current_stage_label || 'ما بعد المكواة',
              isGroup: false
            });
          }
        });
        return;
      }

      const stages = getPartStages(m.id);
      getModelParts(m.id).forEach((part) => {
        if (stageBeyond(stages[part], 'ironing')) {
          out.push({
            id: `${m.id}-end-${part}`,
            model: m,
            part,
            pieceLabel: getPartLabel(part),
            stageLabel: PART_STAGE_LABELS[(stages[part] || 'packaging') as PartStage] || 'ما بعد المكواة',
            isGroup: false
          });
        }
      });
    });

    return out;
  }, [models, getModelParts, getPartStages]);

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

    const hasActiveRec = ironingRecords.some(
      (r) => r.model_id === matched.id && !r.is_completed
    );
    const hasReady = readyCards.some((c) => c.model.id === matched.id);

    setPieceFilter('all');
    setSearchTerm(matched.model_code);
    if (!hasActiveRec && !hasReady) {
      setShowCompleted(true);
      setDeepLinkCompletedOverride(true);
    } else {
      setShowCompleted(false);
      setDeepLinkCompletedOverride(false);
    }
    onClearInitialModel?.();
  }, [initialModelId, initialModelTrigger, models, ironingRecords, readyCards, onClearInitialModel]);

  // Resolve ironing record display pieces count
  const resolveRecordPieces = useCallback(
    (rec: AssemblyStageRecord, m?: Model): number => {
      if (safePosInt(rec.pieces_count) > 0) return safePosInt(rec.pieces_count);
      if (safePosInt(rec.expected_pieces) > 0) return safePosInt(rec.expected_pieces);
      if (!m) return 0;
      const part = normalizeGarmentPart(rec.part_type || rec.piece_label);
      if (rec.routing_group_id || rec.routing_piece_id) {
        return resolveRoutingReadyQuantity(m, {
          routingGroupId: rec.routing_group_id ?? null,
          routingPieceId: rec.routing_piece_id ?? null,
          pieceLabel: rec.piece_label || '',
          part
        });
      }
      return resolveLegacyReadyQuantity(m, part);
    },
    [resolveLegacyReadyQuantity, resolveRoutingReadyQuantity]
  );

  // Resolve previous workshop subtitle for an Ironing record
  const resolveRecordPrevWorkshop = useCallback(
    (rec: AssemblyStageRecord, m?: Model): string => {
      if (rec.previous_workshop_name && rec.previous_workshop_name.trim()) {
        return rec.previous_workshop_name.trim();
      }
      if (!m) return '';
      return resolvePreviousWorkshop(m, {
        part: normalizeGarmentPart(rec.part_type || rec.piece_label),
        routingGroupId: rec.routing_group_id ?? null,
        routingPieceId: rec.routing_piece_id ?? null,
        pieceLabel: rec.piece_label
      });
    },
    [resolvePreviousWorkshop]
  );

  // Active ironing records (for KPIs)
  const allActiveIroningRecords = useMemo(
    () =>
      ironingRecords.filter((rec) => {
        if (rec.is_completed) return false;
        const m = models.find((mod) => mod.id === rec.model_id);
        return !m || !m.is_deleted;
      }),
    [ironingRecords, models]
  );

  // KPI Metrics (4 cards)
  const kpiReadyCardsCount = readyCards.length;
  const kpiReadyModelsCount = useMemo(
    () => new Set(readyCards.map((c) => c.model.id)).size,
    [readyCards]
  );
  const kpiActiveCardsCount = allActiveIroningRecords.length;
  const kpiActiveTotalPieces = useMemo(
    () =>
      allActiveIroningRecords.reduce((sum, rec) => {
        const m = models.find((mod) => mod.id === rec.model_id);
        return sum + resolveRecordPieces(rec, m);
      }, 0),
    [allActiveIroningRecords, models, resolveRecordPieces]
  );
  const kpiReadyTotalPieces = useMemo(
    () => readyCards.reduce((sum, c) => sum + c.readyQuantity, 0),
    [readyCards]
  );

  // Dynamic Piece Filter Pills
  const dynamicCustomPieceLabels = useMemo(() => {
    const standardNorms = new Set([
      'shirt',
      'pants',
      'jacket',
      'single',
      'تيشرت',
      'تيشيرت',
      'بنطلون',
      'بنطال',
      'جاكيت',
      'قطعة واحدة'
    ]);
    const seen = new Set<string>();
    const labels: string[] = [];
    const pushLabel = (raw?: string | null) => {
      const clean = String(raw || '').trim();
      if (!clean) return;
      const norm = normalizeArabicSearch(clean);
      if (!norm || standardNorms.has(norm) || seen.has(norm)) return;
      seen.add(norm);
      labels.push(clean);
    };
    readyCards.forEach((c) => {
      if (c.unitType !== 'legacy') pushLabel(c.pieceLabel);
    });
    ironingRecords.forEach((r) => {
      if (r.routing_group_id || r.routing_piece_id) pushLabel(r.piece_label);
    });
    return labels;
  }, [readyCards, ironingRecords]);

  const matchesPieceFilterPill = useCallback(
    (part: GarmentPart, label: string): boolean => {
      if (pieceFilter === 'all') return true;
      if (pieceFilter === 'shirt' || pieceFilter === 'pants' || pieceFilter === 'jacket') {
        return part === pieceFilter;
      }
      return normalizeArabicSearch(label) === normalizeArabicSearch(pieceFilter);
    },
    [pieceFilter]
  );

  // Funnel options
  const funnelFacilityOptions = useMemo(() => {
    const names = new Set<string>();
    ironingRecords.forEach((r) => {
      if (r.vendor_name) names.add(r.vendor_name.trim());
    });
    workshops
      .filter((w) => {
        const types = Array.isArray(w.workshop_type) ? w.workshop_type : [];
        return (
          types.length === 0 ||
          types.includes('ironing') ||
          types.includes('finishing') ||
          types.includes('sewing')
        );
      })
      .forEach((w) => {
        if (w.name) names.add(w.name.trim());
      });
    return Array.from(names).filter(Boolean).sort((a, b) => a.localeCompare(b, 'ar'));
  }, [ironingRecords, workshops]);

  const funnelPieceOptions = useMemo(
    () =>
      buildPieceFilterOptions([
        ...readyCards.map((c) => c.pieceLabel),
        ...ironingRecords.map(
          (r) => r.piece_label || r.part_label || getPartLabel(normalizeGarmentPart(r.part_type))
        )
      ]),
    [readyCards, ironingRecords]
  );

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
      if (!matchesPieceFilterPill(card.part, card.pieceLabel)) return false;
      if (
        !matchesAdvancedFunnelFilter(funnelFilter, {
          model: card.model,
          facilityNames: [card.previousWorkshopName],
          pieceValues: [card.part, getPartLabel(card.part), card.pieceLabel, ...card.subPieceNames]
        })
      ) {
        return false;
      }
      if (!q) return true;
      return (
        toLatinDigits(card.model.model_code || '').toLowerCase().includes(q) ||
        (card.model.model_type || '').toLowerCase().includes(q) ||
        (card.model.factory_name || '').toLowerCase().includes(q) ||
        card.pieceLabel.toLowerCase().includes(q) ||
        card.previousWorkshopName.toLowerCase().includes(q) ||
        card.subPieceNames.some((n) => n.toLowerCase().includes(q))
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
  }, [readyCards, searchTerm, sortBy, funnelFilter, matchesPieceFilterPill]);

  // Filtered & Sorted Ended Cards
  const filteredEndedCards = useMemo(() => {
    const q = toLatinDigits(searchTerm).trim().toLowerCase();
    const list = endedCards.filter((card) => {
      if (!matchesPieceFilterPill(card.part, card.pieceLabel)) return false;
      const modelVendors = ironingRecords
        .filter((r) => r.model_id === card.model.id)
        .map((r) => r.vendor_name || '');
      if (
        !matchesAdvancedFunnelFilter(funnelFilter, {
          model: card.model,
          facilityNames: modelVendors,
          pieceValues: [card.part, getPartLabel(card.part), card.pieceLabel]
        })
      ) {
        return false;
      }
      if (!q) return true;
      return (
        toLatinDigits(card.model.model_code || '').toLowerCase().includes(q) ||
        (card.model.model_type || '').toLowerCase().includes(q) ||
        card.pieceLabel.toLowerCase().includes(q) ||
        modelVendors.some((v) => v.toLowerCase().includes(q))
      );
    });

    return [...list].sort((a, b) => {
      if (sortBy === 'code_asc') return compareNatural(a.model.model_code, b.model.model_code);
      if (sortBy === 'code_desc') return compareNatural(b.model.model_code, a.model.model_code);
      if (sortBy === 'qty_desc')
        return safePosInt(b.model.target_cut_quantity) - safePosInt(a.model.target_cut_quantity);
      if (sortBy === 'qty_asc')
        return safePosInt(a.model.target_cut_quantity) - safePosInt(b.model.target_cut_quantity);
      if (sortBy === 'oldest') return toTimestamp(a.model.created_at) - toTimestamp(b.model.created_at);
      return toTimestamp(b.model.created_at) - toTimestamp(a.model.created_at);
    });
  }, [endedCards, searchTerm, sortBy, funnelFilter, ironingRecords, matchesPieceFilterPill]);

  // Filtered Ironing Records for Operations Log Table
  const filteredIroningRecords = useMemo(() => {
    const q = toLatinDigits(searchTerm).trim().toLowerCase();
    const list = ironingRecords.filter((rec) => {
      const m = models.find((mod) => mod.id === rec.model_id);
      if (m?.is_deleted) return false;
      const resolvedPart = normalizeGarmentPart(rec.part_type || rec.piece_label);
      const label = rec.piece_label || rec.part_label || getPartLabel(resolvedPart);
      if (!matchesPieceFilterPill(resolvedPart, label)) return false;

      const prevWs = resolveRecordPrevWorkshop(rec, m);
      if (
        !matchesAdvancedFunnelFilter(funnelFilter, {
          model: m,
          facilityNames: [rec.vendor_name || '', prevWs],
          pieceValues: [resolvedPart, getPartLabel(resolvedPart), label, rec.part_type || '']
        })
      ) {
        return false;
      }

      if (!q) return true;
      return (
        toLatinDigits(m?.model_code || rec.model_code || '').toLowerCase().includes(q) ||
        (m?.model_type || '').toLowerCase().includes(q) ||
        (rec.vendor_name || '').toLowerCase().includes(q) ||
        prevWs.toLowerCase().includes(q) ||
        label.toLowerCase().includes(q)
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
    ironingRecords,
    models,
    searchTerm,
    sortBy,
    funnelFilter,
    matchesPieceFilterPill,
    resolveRecordPieces,
    resolveRecordPrevWorkshop
  ]);

  const visibleRecords = useMemo(
    () =>
      effectiveShowCompleted
        ? filteredIroningRecords.filter((r) => r.is_completed)
        : filteredIroningRecords.filter((r) => !r.is_completed),
    [filteredIroningRecords, effectiveShowCompleted]
  );

  const opsFacilityOptions = useMemo(
    () => buildFacilityOptionsWithCounts(visibleRecords.map((r) => r.vendor_name || '')),
    [visibleRecords]
  );

  const opsPieceOptions = useMemo(
    () =>
      buildPieceFilterOptions(
        visibleRecords.map(
          (r) => r.piece_label || r.part_label || getPartLabel(normalizeGarmentPart(r.part_type))
        )
      ),
    [visibleRecords]
  );

  const opsFilteredRecords = useMemo(
    () =>
      visibleRecords.filter((rec) => {
        const m = models.find((mod) => mod.id === rec.model_id);
        const resolvedPart = normalizeGarmentPart(rec.part_type || rec.piece_label);
        const label = rec.piece_label || rec.part_label || getPartLabel(resolvedPart);
        const prevWs = resolveRecordPrevWorkshop(rec, m);
        return matchesOperationsLogFilter(opsLogFilter, {
          searchTexts: [
            m?.model_code || rec.model_code,
            m?.model_type,
            rec.vendor_name,
            prevWs,
            label,
            rec.notes
          ],
          facilityName: rec.vendor_name || '',
          pieceValues: [resolvedPart, label, rec.part_type || '', rec.piece_label || ''],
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
      id: 'internal-ironing',
      name: INTERNAL_IRONING_LABEL,
      badge: 'داخلي',
      subtitle: 'خط المكواة الداخلي داخل المصنع',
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
        badge: 'الجهة السابقة لهذه القطعة',
        subtitle: 'نفس ورشة التشطيب / الخياطة لهذه القطعة',
        isPreviousDefault: true,
        phone: matchedWs?.phone,
        whatsappGroupLink: matchedWs?.whatsapp_group_link
      });
    }

    const ironingWs = workshops.filter((w) => (w.workshop_type || []).includes('ironing'));
    const finishingWs = workshops.filter(
      (w) => (w.workshop_type || []).includes('finishing') && !(w.workshop_type || []).includes('ironing')
    );
    const otherWs = workshops.filter(
      (w) =>
        !(w.workshop_type || []).includes('ironing') &&
        !(w.workshop_type || []).includes('finishing')
    );

    ironingWs.forEach((w) =>
      addUnique({
        id: `ws-irn-${w.id}`,
        name: w.name,
        badge: 'ورشة مكواة',
        phone: w.phone,
        whatsappGroupLink: w.whatsapp_group_link
      })
    );
    finishingWs.forEach((w) =>
      addUnique({
        id: `ws-fin-${w.id}`,
        name: w.name,
        badge: 'ورشة تشطيب',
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
  const openDispatchModal = (card: ReadyIroningCard) => {
    if (!canEdit) return;
    setDispatchCard(card);
    setDispatchVendor(INTERNAL_IRONING_LABEL);
    setDispatchPieces(Math.max(1, card.readyQuantity || 0));
    setDispatchExpectedDate(getOffsetDateIso(2));
    setDispatchReminderEnabled(true);
    setDispatchNotes('');
  };

  // Submit Dispatch to Ironing
  const handleSubmitDispatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dispatchCard || !canEdit || isSubmittingDispatch) return;
    const cleanVendor = dispatchVendor.trim();
    const qty = Math.max(0, Math.round(Number(dispatchPieces) || 0));
    if (!cleanVendor) {
      addFlashMessage('يرجى تحديد اسم جهة أو ورشة المكواة', 'warning');
      return;
    }
    if (qty <= 0) {
      addFlashMessage('يرجى إدخال عدد قطع صحيح أكبر من صفر', 'warning');
      return;
    }
    setIsSubmittingDispatch(true);
    try {
      const partType =
        dispatchCard.unitType === 'group' && dispatchCard.routingGroupId != null
          ? `grp-${dispatchCard.routingGroupId}`
          : dispatchCard.unitType === 'piece' && dispatchCard.routingPieceId != null
            ? `pc-${dispatchCard.routingPieceId}`
            : dispatchCard.part;
      const ok = await startIroning({
        modelId: dispatchCard.model.id,
        parts: [dispatchCard.part],
        partType,
        pieceLabel: dispatchCard.pieceLabel,
        routingGroupId: dispatchCard.routingGroupId,
        routingPieceId: dispatchCard.routingPieceId,
        entryDate: getTodayIso(),
        expectedExitDate: dispatchExpectedDate || undefined,
        vendorName: cleanVendor,
        piecesCount: qty,
        dailyLogReminderEnabled: dispatchReminderEnabled,
        notes: dispatchNotes.trim()
      });
      if (ok) {
        setDispatchCard(null);
      }
    } finally {
      setIsSubmittingDispatch(false);
    }
  };

  // Confirm Skip Ironing -> Packaging
  const handleConfirmSkipIroning = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!skipTargetCard || !canEdit || isSubmittingSkip) return;
    setIsSubmittingSkip(true);
    try {
      const ok = await skipIroning({
        modelId: skipTargetCard.model.id,
        partType:
          skipTargetCard.unitType === 'group' && skipTargetCard.routingGroupId != null
            ? `grp-${skipTargetCard.routingGroupId}`
            : skipTargetCard.unitType === 'piece' && skipTargetCard.routingPieceId != null
              ? `pc-${skipTargetCard.routingPieceId}`
              : skipTargetCard.part,
        pieceLabel: skipTargetCard.pieceLabel,
        routingGroupId: skipTargetCard.routingGroupId,
        routingPieceId: skipTargetCard.routingPieceId,
        reason: skipReason.trim()
      });
      if (ok) {
        setSkipTargetCard(null);
        setSkipReason('');
      }
    } finally {
      setIsSubmittingSkip(false);
    }
  };

  // Open Receive Modal
  const openReceiveModal = (rec: AssemblyStageRecord) => {
    if (!canEdit || rec.is_completed) return;
    setReceivingRecord(rec);
    setReceiveDate(getTodayIso());
    setReceiveNotes('');
  };

  // Confirm Receive -> Auto-open WorkshopEvaluationModal(stage="ironing")
  const handleConfirmReceive = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!receivingRecord || !canEdit || isSubmittingReceive) return;
    setIsSubmittingReceive(true);
    const rec = receivingRecord;
    const targetModel = models.find((m) => m.id === rec.model_id);
    const resolvedActualDate = receiveDate || getTodayIso();
    try {
      const ok = await receiveIroning(rec.id, resolvedActualDate, receiveNotes.trim());
      if (ok) {
        setReceivingRecord(null);
        setReceiveNotes('');

        const workshopName = (rec.vendor_name || '').trim() || INTERNAL_IRONING_LABEL;
        const matchedWorkshop = workshops.find(
          (w) => w.name.trim().toLowerCase() === workshopName.toLowerCase()
        );
        const existingEval =
          workshopEvaluations.find(
            (ev) => ev.assembly_stage_record_id === rec.id && ev.stage === 'ironing'
          ) || null;

        setEvalTarget({
          workshopId: matchedWorkshop?.id,
          workshopName,
          stage: 'ironing',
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
    const pieceLabel =
      rec.piece_label || rec.part_label || getPartLabel(normalizeGarmentPart(rec.part_type));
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
      stageKind: 'ironing',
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
      const pieceLabel =
        rec.piece_label || rec.part_label || getPartLabel(normalizeGarmentPart(rec.part_type));
      const prevWs = resolveRecordPrevWorkshop(rec, m);
      return [
        toLatinDigits(m?.model_code || rec.model_code || ''),
        m?.model_type || '',
        m?.factory_name || '',
        pieceLabel,
        rec.vendor_name || '',
        prevWs,
        resolveRecordPieces(rec, m),
        toLatinDigits(rec.entry_date || ''),
        toLatinDigits(rec.expected_exit_date || ''),
        toLatinDigits(rec.actual_exit_date || ''),
        rec.is_completed ? 'تم الاستلام' : 'في المكواة',
        Number(rec.logged_days_count || 0),
        rec.daily_log_reminder_enabled !== false ? 'مفعّل' : 'متوقف',
        rec.notes || ''
      ];
    });
    exportCsv(
      datedFileName('ironing_operations'),
      [
        'كود الموديل',
        'نوع الموديل',
        'المصنع',
        'القطعة',
        'جهة المكواة',
        'جهة التشطيب / المكن السابقة',
        'العدد المسلم',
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
    ? ironingRecords.find((r) => r.id === dailyProdTarget.recordId) || null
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
            <span className="w-10 h-10 rounded-2xl bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-400 border border-rose-200 dark:border-rose-800/60 flex items-center justify-center shrink-0">
              <Flame className="w-5 h-5" />
            </span>
            <span>قسم المكواة</span>
          </h2>
          <p className="text-slate-600 dark:text-[#9aa0a6] text-sm mt-1">
            إرسال واستلام القطع الجاهزة بعد التشطيب، متابعة جهات المكواة، وتسجيل إنتاج العمال اليومي.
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
              قطع جاهزة للمكواة
            </p>
            <h3 className="text-2xl font-black text-slate-900 dark:text-[#e3e3e3] tabular-nums">
              {toLatinDigits(kpiReadyCardsCount)}
            </h3>
            <span className="text-[11px] text-emerald-600 dark:text-emerald-400 font-semibold mt-1 inline-block tabular-nums">
              {toLatinDigits(kpiReadyModelsCount)} موديل بانتظار الإرسال
            </span>
          </div>
          <div className="w-12 h-12 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
            <Layers className="w-6 h-6" />
          </div>
        </div>

        <div className="bg-white dark:bg-[#1e1f20] p-5 rounded-2xl border border-slate-200 dark:border-[#3c4043] shadow-sm flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-bold text-slate-500 dark:text-[#9aa0a6] mb-1">
              قطع بالمكواة حالياً
            </p>
            <h3 className="text-2xl font-black text-slate-900 dark:text-[#e3e3e3] tabular-nums">
              {toLatinDigits(kpiActiveCardsCount)}
            </h3>
            <span className="text-[11px] text-indigo-600 dark:text-[#8ab4f8] font-semibold mt-1 inline-block">
              تشغيلة نشطة بقسم المكواة
            </span>
          </div>
          <div className="w-12 h-12 rounded-2xl bg-indigo-50 dark:bg-[#28292c] text-indigo-600 dark:text-[#8ab4f8] flex items-center justify-center shrink-0">
            <Truck className="w-6 h-6" />
          </div>
        </div>

        <div className="bg-white dark:bg-[#1e1f20] p-5 rounded-2xl border border-slate-200 dark:border-[#3c4043] shadow-sm flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-bold text-slate-500 dark:text-[#9aa0a6] mb-1">
              إجمالي القطع بالمكواة
            </p>
            <h3 className="text-2xl font-black text-slate-900 dark:text-[#e3e3e3] tabular-nums">
              {toLatinDigits(kpiActiveTotalPieces.toLocaleString('en-US'))}
            </h3>
            <span className="text-[11px] text-slate-500 dark:text-[#9aa0a6] font-semibold mt-1 inline-block">
              قطعة قيد المكواة حالياً
            </span>
          </div>
          <div className="w-12 h-12 rounded-2xl bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
            <Flame className="w-6 h-6" />
          </div>
        </div>

        <div className="bg-white dark:bg-[#1e1f20] p-5 rounded-2xl border border-slate-200 dark:border-[#3c4043] shadow-sm flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-bold text-slate-500 dark:text-[#9aa0a6] mb-1">
              إجمالي القطع الجاهزة للدخول
            </p>
            <h3 className="text-2xl font-black text-slate-900 dark:text-[#e3e3e3] tabular-nums">
              {toLatinDigits(kpiReadyTotalPieces.toLocaleString('en-US'))}
            </h3>
            <span className="text-[11px] text-blue-600 dark:text-[#8ab4f8] font-semibold mt-1 inline-block">
              قطعة جاهزة بعد التشطيب
            </span>
          </div>
          <div className="w-12 h-12 rounded-2xl bg-blue-50 dark:bg-[#28292c] text-blue-600 dark:text-[#8ab4f8] flex items-center justify-center shrink-0">
            <Shirt className="w-6 h-6" />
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
              placeholder="بحث برقم الموديل أو اسم جهة المكواة..."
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

          {/* Piece Filter Pills */}
          <div className="flex flex-wrap items-center bg-slate-100 dark:bg-[#28292c] p-1 rounded-xl border border-slate-200 dark:border-[#3c4043] shrink-0 gap-0.5">
            {[
              { value: 'all', label: 'الكل', activeClass: 'bg-white dark:bg-[#1e1f20] text-indigo-700 dark:text-[#8ab4f8] shadow-xs' },
              { value: 'shirt', label: 'تيشرت', activeClass: 'bg-indigo-600 text-white shadow-xs' },
              { value: 'pants', label: 'بنطلون', activeClass: 'bg-emerald-600 text-white shadow-xs' },
              { value: 'jacket', label: 'جاكيت', activeClass: 'bg-amber-500 text-white shadow-xs' }
            ].map((pill) => (
              <button
                key={pill.value}
                type="button"
                onClick={() => setPieceFilter(pill.value)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                  pieceFilter === pill.value
                    ? pill.activeClass
                    : 'text-slate-600 dark:text-[#9aa0a6] hover:text-slate-900 dark:hover:text-[#e3e3e3]'
                }`}
              >
                {pill.label}
              </button>
            ))}
            {dynamicCustomPieceLabels.map((customLabel) => (
              <button
                key={customLabel}
                type="button"
                onClick={() => setPieceFilter(customLabel)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                  pieceFilter === customLabel
                    ? 'bg-rose-600 text-white shadow-xs'
                    : 'text-slate-600 dark:text-[#9aa0a6] hover:text-slate-900 dark:hover:text-[#e3e3e3]'
                }`}
              >
                {customLabel}
              </button>
            ))}
          </div>

          <SortBySelect
            value={sortBy}
            onChange={(v) => setSortBy(v as IroningSortKey)}
            options={IRONING_SORT_OPTIONS}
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
          facilityLabel="جهة المكواة"
          facilityOptions={funnelFacilityOptions}
          pieceOptions={funnelPieceOptions}
          factories={factories}
          modelTypes={funnelModelTypes}
        />
      </div>

      {/* ROW 4 — Ready Pieces Cards Grid */}
      {!effectiveShowCompleted && (
        <div className="bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] rounded-2xl p-5 sm:p-6 shadow-sm space-y-4">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-3 border-b border-slate-100 dark:border-[#3c4043]">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="px-3 py-1 rounded-full text-xs font-black bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60 tabular-nums">
                  القطع الجاهزة للمكواة ({toLatinDigits(filteredReadyCards.length)})
                </span>
                <span className="text-slate-500 dark:text-[#9aa0a6] text-xs">
                  (بطاقة مستقلة لكل قطعة أو مجموعة جاهزة لدخول المكواة)
                </span>
              </div>
              <h3 className="text-base font-black text-slate-900 dark:text-[#e3e3e3] mt-1.5">
                اختر القطعة لتسجيل إرسالها إلى قسم المكواة أو تخطيها مباشرة للتعبئة والتغليف
              </h3>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
            {filteredReadyCards.length > 0 ? (
              filteredReadyCards.map((card) => {
                const badgeClass =
                  card.unitType === 'group'
                    ? PART_BADGE_COLORS.group
                    : PART_BADGE_COLORS[card.part] || PART_BADGE_COLORS.shirt;

                return (
                  <div
                    key={card.id}
                    className="bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] hover:border-indigo-300 dark:hover:border-[#8ab4f8]/60 rounded-2xl p-4 flex flex-col justify-between transition shadow-sm"
                  >
                    <div>
                      {/* Top Badge Row */}
                      <div className="flex items-center justify-between gap-2 mb-3">
                        <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-black ${badgeClass}`}>
                          {card.unitType === 'group' ? '🔗' : PART_EMOJI[card.part]} {card.pieceLabel}
                        </span>
                        {card.model.factory_name && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[10px] font-bold bg-slate-100 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] border border-slate-200 dark:border-[#3c4043] truncate max-w-[120px]">
                            <Building2 className="w-3 h-3 shrink-0" />
                            <span className="truncate">{card.model.factory_name}</span>
                          </span>
                        )}
                      </div>

                      {/* Converged group sub-pieces indicator */}
                      {card.unitType === 'group' && card.subPieceNames.length > 0 && (
                        <div className="mb-2.5">
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[10px] font-black bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60">
                            <span>✅ مجمّعة:</span>
                            <span>{card.subPieceNames.join(' + ')}</span>
                          </span>
                        </div>
                      )}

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
                            العدد الجاهز:{' '}
                            <strong className="text-indigo-700 dark:text-[#8ab4f8] font-black tabular-nums">
                              {toLatinDigits(card.readyQuantity.toLocaleString('en-US'))} قطعة
                            </strong>
                          </p>
                        </div>
                      </div>

                      {/* Previous Finishing / Sewing Entity Badge */}
                      <div className="bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] rounded-xl p-2.5 mb-3 text-[11px] space-y-1">
                        <div className="flex items-center gap-1.5 font-bold text-slate-700 dark:text-[#c4c7c5]">
                          <Sparkles className="w-3.5 h-3.5 text-purple-600 dark:text-purple-400 shrink-0" />
                          <span className="truncate">
                            تشطيب / مكن: {card.previousWorkshopName || 'غير محددة'}
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Action Buttons */}
                    <div className="pt-3 border-t border-slate-100 dark:border-[#3c4043] space-y-2">
                      <button
                        type="button"
                        disabled={!canEdit}
                        onClick={() => openDispatchModal(card)}
                        className="w-full py-2 px-3 rounded-xl font-black text-xs transition flex items-center justify-center gap-1.5 shadow-xs bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-200 dark:disabled:bg-[#28292c] disabled:text-slate-400 dark:disabled:text-[#9aa0a6] text-white cursor-pointer disabled:cursor-not-allowed"
                      >
                        <Send className="w-3.5 h-3.5" />
                        <span>إرسال للمكواة</span>
                      </button>

                      {canEdit && (
                        <button
                          type="button"
                          onClick={() => {
                            setSkipTargetCard(card);
                            setSkipReason('');
                          }}
                          className="w-full py-1.5 px-3 rounded-xl font-bold text-[11px] transition flex items-center justify-center gap-1.5 border border-amber-300 dark:border-amber-800/60 bg-amber-50/80 dark:bg-amber-950/30 hover:bg-amber-100 dark:hover:bg-amber-950/50 text-amber-800 dark:text-amber-300 cursor-pointer"
                        >
                          <SkipForward className="w-3.5 h-3.5 shrink-0" />
                          <span>تخطي إلى التعبئة والتغليف ⏭</span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })
            ) : (
              <div className="col-span-full rounded-2xl border border-dashed border-slate-300 dark:border-[#3c4043] bg-slate-50/50 dark:bg-[#28292c]/40 p-8 text-center">
                <p className="text-slate-500 dark:text-[#9aa0a6] text-xs font-semibold">
                  لا توجد قطع بانتظار الإرسال إلى قسم المكواة حالياً. كل القطع إما قيد المكواة (بالجدول أدناه) أو بمراحل أخرى.
                </p>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ROW 4.b — Ended / Previous Cards */}
      {effectiveShowCompleted && (
        <div className="bg-slate-50/70 dark:bg-[#1e1f20]/60 rounded-2xl p-5 sm:p-6 border-2 border-dashed border-slate-300 dark:border-[#3c4043] shadow-xs space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="font-extrabold text-slate-800 dark:text-[#e3e3e3] text-sm flex items-center gap-2">
              <Layers className="w-4 h-4 text-slate-500 dark:text-[#9aa0a6]" />
              <span>
                الموديلات السابقة / المنتهية من قسم المكواة ({toLatinDigits(filteredEndedCards.length)}):
              </span>
            </h3>
            <span className="text-[11px] text-slate-500 dark:text-[#9aa0a6]">
              (تم استلامها وتحويلها لقسم التعبئة والتغليف)
            </span>
          </div>

          {filteredEndedCards.length > 0 ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
              {filteredEndedCards.map((card) => (
                <div
                  key={card.id}
                  className="bg-white dark:bg-[#1e1f20] rounded-2xl border-2 border-dashed border-slate-300 dark:border-[#3c4043] p-4 flex flex-col gap-3 shadow-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-slate-600 dark:bg-[#323438] text-white">
                      {card.isGroup ? `🔗 ${card.pieceLabel}` : `${PART_EMOJI[card.part]} ${card.pieceLabel}`}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setPrintTarget({ model: card.model, record: null, part: card.part })
                      }
                      className="p-1.5 rounded-lg bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-700 dark:text-[#e3e3e3] hover:bg-slate-50 dark:hover:bg-[#323438] transition cursor-pointer"
                      title="طباعة أمر تشغيل المكواة"
                    >
                      <Printer className="w-3.5 h-3.5" />
                    </button>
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
                    </div>
                  </div>

                  <EndedModelBadge currentStage={card.stageLabel} />

                  <div className="w-full py-2 rounded-xl bg-slate-100 dark:bg-[#28292c] text-slate-600 dark:text-[#9aa0a6] border border-slate-200 dark:border-[#3c4043] font-bold text-[11px] text-center cursor-not-allowed">
                    <span>🔒 تم الانتهاء وخرج بالفعل من قسم المكواة</span>
                    <Lock className="w-3.5 h-3.5 inline ms-1" />
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-center text-slate-500 dark:text-[#9aa0a6] text-xs py-4">
              لا توجد قطع منتهية من قسم المكواة حالياً.
            </p>
          )}
        </div>
      )}

      {/* ROW 5 — Active Ironing Operations Log Table */}
      <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] shadow-sm overflow-hidden">
        <div className="p-5 sm:p-6 border-b border-slate-200 dark:border-[#3c4043] space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Truck className="w-5 h-5 text-indigo-600 dark:text-[#8ab4f8]" />
              <h3 className="font-extrabold text-base text-slate-900 dark:text-[#e3e3e3]">
                {effectiveShowCompleted
                  ? 'سجل تشغيلات المكواة السابقة (المستلمة)'
                  : 'سجل تشغيلات المكواة النشطة'}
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
            pieceOptions={opsPieceOptions}
            factories={factories}
            placeholder="بحث بكود الموديل أو جهة المكواة أو القطعة أو الملاحظات..."
          />
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs text-start">
            <thead className="bg-slate-50 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] font-bold border-b border-slate-200 dark:border-[#3c4043]">
              <tr>
                <th className="px-4 py-3.5">الموديل والقطعة</th>
                <th className="px-4 py-3.5">جهة المكواة</th>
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
                  const resolvedPart = normalizeGarmentPart(rec.part_type || rec.piece_label);
                  const pieceLabel =
                    rec.piece_label || rec.part_label || getPartLabel(resolvedPart);
                  const piecesCount = resolveRecordPieces(rec, m);
                  const prevWs = resolveRecordPrevWorkshop(rec, m);
                  const loggedDays = Number(rec.logged_days_count || 0);
                  const loggedEntries = Number(rec.total_logged_entries || 0);
                  const reminderOn = rec.daily_log_reminder_enabled !== false;
                  const isToggling = Boolean(togglingReminderIds[rec.id]);

                  const piecePillTone = rec.routing_group_id
                    ? 'bg-indigo-50 dark:bg-[#28292c] text-indigo-700 dark:text-[#8ab4f8] border-indigo-200 dark:border-[#3c4043]'
                    : resolvedPart === 'shirt'
                      ? 'bg-blue-50 dark:bg-[#28292c] text-blue-700 dark:text-[#8ab4f8] border-blue-200 dark:border-[#3c4043]'
                      : resolvedPart === 'pants'
                        ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                        : resolvedPart === 'jacket'
                          ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800/60'
                          : 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800/60';

                  return (
                    <tr
                      key={rec.id}
                      className="hover:bg-slate-50/80 dark:hover:bg-[#28292c]/70 transition"
                    >
                      {/* Model thumbnail + model_code + Piece Badge */}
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
                              <span
                                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black border ${piecePillTone}`}
                              >
                                {rec.routing_group_id ? '🔗 ' : ''}
                                {pieceLabel}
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

                      {/* جهة المكواة + التشطيب/المكن السابق */}
                      <td className="px-4 py-3.5">
                        <div className="font-extrabold text-slate-800 dark:text-[#e3e3e3] flex items-center gap-1.5">
                          <Flame className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400 shrink-0" />
                          <span>{rec.vendor_name || INTERNAL_IRONING_LABEL}</span>
                        </div>
                        {prevWs && (
                          <div className="text-[11px] font-semibold text-slate-500 dark:text-[#9aa0a6] mt-0.5">
                            السابق: {prevWs}
                          </div>
                        )}
                        {rec.notes && (
                          <p className="text-[10px] text-slate-400 dark:text-[#9aa0a6] mt-0.5 max-w-[210px] truncate">
                            {rec.notes}
                          </p>
                        )}
                      </td>

                      {/* العدد المسلم */}
                      <td className="px-4 py-3.5 text-center">
                        <span className="font-black text-sm text-slate-900 dark:text-[#e3e3e3] tabular-nums">
                          {toLatinDigits(piecesCount.toLocaleString('en-US'))}
                        </span>
                        <span className="block text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                          قطعة
                        </span>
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
                              title="استلام القطعة من المكواة وتقييم الورشة"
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
                              title="فتح نافذة تسجيل إنتاج عمال المكواة اليومي"
                            >
                              <FileSpreadsheet className="w-3.5 h-3.5" />
                              <span>تسجيل الإنتاج</span>
                            </button>
                          )}

                          {/* 3. أمر التشغيل */}
                          {m && (
                            <button
                              type="button"
                              onClick={() =>
                                setPrintTarget({ model: m, record: rec, part: rec.part_type })
                              }
                              className="px-2.5 py-1.5 rounded-xl bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-800 dark:text-[#e3e3e3] hover:bg-slate-50 dark:hover:bg-[#323438] font-bold text-xs transition inline-flex items-center gap-1 cursor-pointer"
                              title="معاينة وطباعة أمر تشغيل قسم المكواة"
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
                              title="طباعة استمارة تسجيل إنتاج عمال المكواة (فارغة للمشرف)"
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
                    لا توجد تشغيلات مكواة مطابقة لمعايير البحث والتصفية الحالية.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* DISPATCH TO IRONING MODAL */}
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
                    إرسال للمكواة — موديل {toLatinDigits(dispatchCard.model.model_code)}
                  </h3>
                  <div className="flex flex-wrap items-center gap-1.5 mt-0.5">
                    <span className="px-2 py-0.5 rounded-full text-[11px] font-black bg-indigo-50 dark:bg-[#28292c] text-indigo-700 dark:text-[#8ab4f8] border border-indigo-200 dark:border-[#3c4043]">
                      القطعة المستهدفة: {dispatchCard.pieceLabel}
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
              {/* Custom Searchable Ironing Entity Picker */}
              <div>
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5]">
                    اسم الجهة / ورشة المكواة *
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
                              `طلب تشغيلة مكواة - ${matchedDispatchWorkshop.name}`,
                              `الموديل: ${toLatinDigits(dispatchCard.model.model_code)}`,
                              `القطعة: ${dispatchCard.pieceLabel}`,
                              `عدد القطع: ${toLatinDigits(dispatchPieces)}`,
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

                <IroningEntityPicker
                  value={dispatchVendor}
                  onChange={setDispatchVendor}
                  options={dispatchEntityOptions}
                />
              </div>

              {/* Pieces Count & Expected Delivery Date */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">
                    عدد القطع المسلمة *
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
                    الكمية الجاهزة بعد التشطيب: {toLatinDigits(dispatchCard.readyQuantity.toLocaleString('en-US'))} قطعة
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
                  placeholder="أي تعليمات خاصة بالبخار، الكسرات، الياقة، أو درجة الحرارة..."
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
                  <span>{isSubmittingDispatch ? 'جاري الإرسال...' : 'تأكيد الإرسال'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* RECEIVE CONFIRMATION MODAL -> Auto-opens WorkshopEvaluationModal(stage="ironing") */}
      {receivingRecord && (
        <div
          className="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4"
          onClick={() => setReceivingRecord(null)}
        >
          <div
            className="bg-white dark:bg-[#1e1f20] rounded-2xl w-[95vw] sm:w-full max-w-md p-4 sm:p-6 shadow-2xl border border-slate-200 dark:border-[#3c4043] animate-in fade-in zoom-in-95"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-slate-200 dark:border-[#3c4043]">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-2xl bg-emerald-600 text-white flex items-center justify-center shrink-0">
                  <CheckCircle className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-black text-slate-900 dark:text-[#e3e3e3] text-base">
                    تأكيد استلام من المكواة
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-[#9aa0a6]">
                    موديل{' '}
                    {toLatinDigits(
                      models.find((m) => m.id === receivingRecord.model_id)?.model_code ||
                        receivingRecord.model_code ||
                        '—'
                    )}{' '}
                    •{' '}
                    {receivingRecord.piece_label ||
                      receivingRecord.part_label ||
                      getPartLabel(normalizeGarmentPart(receivingRecord.part_type))}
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
              <div className="grid grid-cols-2 gap-2.5">
                <div className="rounded-xl border border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] p-3">
                  <div className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                    جهة المكواة
                  </div>
                  <div className="text-xs font-black text-slate-900 dark:text-[#e3e3e3] truncate mt-0.5">
                    {receivingRecord.vendor_name || INTERNAL_IRONING_LABEL}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] p-3">
                  <div className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                    العدد المسلم
                  </div>
                  <div className="text-xs font-black text-slate-900 dark:text-[#e3e3e3] tabular-nums mt-0.5">
                    {toLatinDigits(
                      resolveRecordPieces(
                        receivingRecord,
                        models.find((m) => m.id === receivingRecord.model_id)
                      ).toLocaleString('en-US')
                    )}{' '}
                    قطعة
                  </div>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">
                  تاريخ الاستلام الفعلي
                </label>
                <input
                  type="date"
                  required
                  value={receiveDate}
                  onChange={(e) => setReceiveDate(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] text-xs font-mono font-bold outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">
                  ملاحظات الاستلام (اختياري)
                </label>
                <textarea
                  rows={2}
                  value={receiveNotes}
                  onChange={(e) => setReceiveNotes(e.target.value)}
                  placeholder="أي ملاحظات سريعة عند الاستلام من المكواة..."
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#9aa0a6] text-xs font-semibold outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20"
                />
              </div>

              <div className="rounded-xl bg-indigo-50/70 dark:bg-[#28292c] border border-indigo-200 dark:border-[#3c4043] px-3 py-2 text-[11px] font-semibold text-indigo-900 dark:text-[#c4c7c5]">
                سيتم تحويل القطعة مباشرة إلى <strong>قسم التعبئة والتغليف</strong> وفتح نافذة تقييم جهة المكواة تلقائياً.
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
                  disabled={isSubmittingReceive}
                  className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white font-black text-xs shadow-sm transition cursor-pointer inline-flex items-center gap-1.5"
                >
                  {isSubmittingReceive && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>{isSubmittingReceive ? 'جارٍ الاستلام...' : 'تأكيد الاستلام'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* SKIP IRONING TO PACKAGING CONFIRMATION MODAL */}
      {skipTargetCard && (
        <div
          className="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4"
          onClick={() => !isSubmittingSkip && setSkipTargetCard(null)}
        >
          <div
            className="bg-white dark:bg-[#1e1f20] rounded-2xl w-[95vw] sm:w-full max-w-md p-4 sm:p-6 shadow-2xl border border-slate-200 dark:border-[#3c4043] animate-in fade-in zoom-in-95"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-slate-200 dark:border-[#3c4043]">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-9 h-9 rounded-2xl bg-amber-100 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 border border-amber-300 dark:border-amber-800/60 flex items-center justify-center shrink-0">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <h3 className="font-black text-slate-900 dark:text-[#e3e3e3] text-sm sm:text-base">
                    ⚠️ تأكيد تخطي المكواة إلى التعبئة والتغليف
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-[#9aa0a6] truncate">
                    موديل {toLatinDigits(skipTargetCard.model.model_code)} • {skipTargetCard.pieceLabel}
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={isSubmittingSkip}
                onClick={() => setSkipTargetCard(null)}
                className="w-8 h-8 rounded-full bg-slate-100 dark:bg-[#28292c] text-slate-500 dark:text-[#9aa0a6] hover:bg-slate-200 dark:hover:bg-[#323438] flex items-center justify-center cursor-pointer transition shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleConfirmSkipIroning} className="space-y-4 mt-4">
              <div className="rounded-xl bg-amber-50/80 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 p-3 text-xs text-amber-900 dark:text-amber-200 leading-relaxed font-semibold">
                هل أنت متأكد من تخطي مرحلة <strong>المكواة</strong> وتحويل القطعة (
                <strong>{skipTargetCard.pieceLabel}</strong>) لموديل{' '}
                <strong className="tabular-nums">{toLatinDigits(skipTargetCard.model.model_code)}</strong> مباشرة إلى{' '}
                <strong>قسم التعبئة والتغليف</strong> دون فتح تشغيلة مكواة؟
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">
                  سبب التخطي (اختياري)
                </label>
                <input
                  type="text"
                  value={skipReason}
                  onChange={(e) => setSkipReason(e.target.value)}
                  placeholder="مثال: خامة لا تحتاج كي أو تم الكي داخل التشطيب..."
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#9aa0a6] text-xs font-semibold outline-none focus:border-amber-500 focus:ring-2 focus:ring-amber-500/20"
                />
              </div>

              <div className="pt-3 border-t border-slate-200 dark:border-[#3c4043] flex justify-end gap-2">
                <button
                  type="button"
                  disabled={isSubmittingSkip}
                  onClick={() => setSkipTargetCard(null)}
                  className="px-4 py-2 rounded-xl text-xs font-bold bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] transition cursor-pointer"
                >
                  تراجع
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingSkip}
                  className="px-5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white font-black text-xs shadow-sm transition cursor-pointer inline-flex items-center gap-1.5"
                >
                  {isSubmittingSkip && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>{isSubmittingSkip ? 'جارٍ التحويل...' : 'نعم، تخطي إلى التعبئة والتغليف'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* DAILY WORKER PRODUCTION MODAL */}
      {activeDailyProdRecord && activeDailyProdModel && (
        <FinishingDailyProductionModal
          stageKind="ironing"
          record={activeDailyProdRecord}
          model={activeDailyProdModel}
          canEdit={canEdit}
          onClose={() => setDailyProdTarget(null)}
          onRecordPatched={patchAssemblyStageRecordLocal}
        />
      )}

      {/* PRINT IRONING WORK ORDER MODAL */}
      {printTarget && (
        <FinishingPrintModal
          stageKind="ironing"
          model={printTarget.model}
          initialAssemblyRecord={printTarget.record}
          initialPart={printTarget.part}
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

export default IroningView;
