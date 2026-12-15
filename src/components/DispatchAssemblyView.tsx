import React, { useEffect, useMemo, useRef, useState } from 'react';
import { toLatinDigits } from '../utils/latinDigits';
import { useApp } from '../context/AppContext';
import { makeIdempotentRequestId } from '../context/appContextTypes';
import {
  Printer,
  Plus,
  Truck,
  CheckCircle2,
  Layers,
  X,
  Lock,
  Star,
  Search,
  Clock,
  AlertTriangle,
  Calendar
} from 'lucide-react';
import { DesignModel, DispatchStatus, GarmentPart, ModelRoutingPieceSummary, PART_EMOJI, getPartLabel, PrintDispatch, PART_STAGE_LABELS, PartStage } from '../types';
import { PrintShopOrderModal } from './PrintShopOrderModal';
import { CompletedModelsToggle, EndedModelBadge } from './CompletedModelsToggle';
import { stageBeyond } from '../utils/completedModels';
import { ZoomableImage } from './ZoomableImage';
import { SortBySelect, compareNatural, toTimestamp } from './SortBySelect';
import { useModalBackHandler } from '../utils/mobileBackNav';
import {
  WorkshopEvaluationModal,
  WorkshopEvaluationTarget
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

/** نوع تشغيل افتراضي يُرسل للباك إند بعد إخفاء حقل "نوع التشغيل" من الواجهة. */
const DEFAULT_PRINT_TYPE = 'سلك سكرين مائي';

type PrintSortKey = 'newest' | 'oldest' | 'code_asc' | 'code_desc' | 'qty_desc' | 'qty_asc';

const PRINT_SORT_OPTIONS: { value: PrintSortKey; label: string }[] = [
  { value: 'newest', label: 'الأحدث أولاً' },
  { value: 'oldest', label: 'الأقدم أولاً' },
  { value: 'code_asc', label: 'الكود (تصاعدي)' },
  { value: 'code_desc', label: 'الكود (تنازلي)' },
  { value: 'qty_desc', label: 'الكمية (الأكثر أولاً)' },
  { value: 'qty_asc', label: 'الكمية (الأقل أولاً)' }
];

interface DispatchAssemblyViewProps {
  initialModelId?: string;
  initialModelTrigger?: number;
  onClearInitialModel?: () => void;
}

export const DispatchAssemblyView: React.FC<DispatchAssemblyViewProps> = ({
  initialModelId,
  initialModelTrigger,
  onClearInitialModel
}) => {
  const {
    models,
    qcRecords,
    printDispatches,
    getModelParts,
    getPartStages,
    normalizePartKey,
    addPrintDispatch,
    updateDispatchStatus,
    skipPrintToSewing,
    workshops,
    factories,
    workshopEvaluations,
    openWhatsAppOrder,
    hasPermission,
    canViewPreviousModels,
    canViewPrintingPrices,
    canEditPrintingPrices,
    canAddPrintingNotes,
    canAddQCBeforePrintNotes,
    exportPrintDispatchesCsv
  } = useApp();

  const canEdit = hasPermission('printing', true) || hasPermission('qc', true) || hasPermission('cutting', true);
  const allowPrintNotes = canAddPrintingNotes() || canAddQCBeforePrintNotes();
  const canSeePrevious = canViewPreviousModels();

  const [searchTerm, setSearchTerm] = useState('');
  const [sortBy, setSortBy] = useState<PrintSortKey>('newest');
  const [funnelOpen, setFunnelOpen] = useState(false);
  const [funnelFilter, setFunnelFilter] = useState<AdvancedFunnelFilterState>(
    EMPTY_ADVANCED_FUNNEL_STATE
  );
  const [opsLogFilter, setOpsLogFilter] = useState<OperationsLogFilterState>(
    EMPTY_OPERATIONS_LOG_FILTER
  );
  const [showCompleted, setShowCompleted] = useState(false);
  const [deepLinkCompletedOverride, setDeepLinkCompletedOverride] = useState(false);
  const effectiveShowCompleted = (showCompleted && canSeePrevious) || deepLinkCompletedOverride;
  const lastHandledPrintDeepLinkRef = useRef<string>('');

  useEffect(() => {
    const key = String(initialModelId || '').trim();
    if (!key || !models.length) return;
    const token = `${key}#${initialModelTrigger || 0}`;
    if (lastHandledPrintDeepLinkRef.current === token) return;

    const matched = models.find(
      (m) =>
        !m.is_deleted &&
        (String(m.id) === key || String(m.model_code || '').trim() === key)
    );
    if (!matched) return;
    lastHandledPrintDeepLinkRef.current = token;

    const hasActiveDispatch = printDispatches.some(
      (d) => d.model_id === matched.id && d.status !== 'تم الاستلام بالمصنع'
    );
    const stages = getPartStages(matched.id);
    const hasReadyPart = getModelParts(matched.id).some(
      (part) => (stages[part] || 'cutting') === 'printing'
    );

    setSearchTerm(matched.model_code);
    if (!hasActiveDispatch && !hasReadyPart) {
      setShowCompleted(true);
      setDeepLinkCompletedOverride(true);
    } else {
      setShowCompleted(false);
      setDeepLinkCompletedOverride(false);
    }
    onClearInitialModel?.();
  }, [initialModelId, initialModelTrigger, models, printDispatches]);

  type ReadyPrintCard = {
    model: DesignModel;
    part: GarmentPart;
    routingPiece?: ModelRoutingPieceSummary;
    routingStepIndex?: number;
    cycleNumber?: number;
    availableQty?: number;
  };

  const resolveRoutingPiecePart = (piece: ModelRoutingPieceSummary): GarmentPart => {
    if (
      piece.group_garment_type === 'shirt' ||
      piece.group_garment_type === 'pants' ||
      piece.group_garment_type === 'jacket' ||
      piece.group_garment_type === 'single'
    ) {
      return piece.group_garment_type;
    }
    return normalizePartKey(piece.group_name || piece.name);
  };

  // Parts that already have an open print dispatch are not "ready" any more;
  // they wait in the dispatches table until received.
  const openPrintKeys = new Set(
    printDispatches
      .filter((d) => d.status !== 'تم الاستلام بالمصنع' && !(d.routing_piece_id ?? d.routingPieceId))
      .map((d) => `${d.model_id}-${d.piece_type || 'shirt'}`)
  );
  const openRoutingPrintKeys = new Set(
    printDispatches
      .filter((d) => d.status !== 'تم الاستلام بالمصنع' && Boolean(d.routing_piece_id ?? d.routingPieceId))
      .map(
        (d) =>
          `${d.model_id}-rp-${d.routing_piece_id ?? d.routingPieceId}-s${d.routing_step_index ?? d.routingStepIndex ?? 0}-c${d.cycle_number ?? d.cycleNumber ?? 1}`
      )
  );

  // Parts / Routing Pieces currently at the printing stage — every piece is its own independent card.
  const readyPartCards: ReadyPrintCard[] = models.flatMap((m) => {
    if (m.is_deleted) return [] as ReadyPrintCard[];
    if (m.routing_mode === 'custom') {
      const pieces = m.routing_pieces || m.routing_pieces_summary || [];
      return pieces
        .filter((piece) => {
          if (piece.current_stage_key !== 'printing') return false;
          const stepIdx = Number(piece.current_step_index || 1);
          const cycle = Number(piece.current_cycle_number || 1);
          return !openRoutingPrintKeys.has(`${m.id}-rp-${piece.id}-s${stepIdx}-c${cycle}`);
        })
        .map((piece) => ({
          model: m,
          part: resolveRoutingPiecePart(piece),
          routingPiece: piece,
          routingStepIndex: Number(piece.current_step_index || 1),
          cycleNumber: Number(piece.current_cycle_number || 1),
          availableQty: Number(piece.expected_quantity || 0)
        }));
    }
    const stages = getPartStages(m.id);
    return getModelParts(m.id)
      .filter(
        (part) =>
          (stages[part] || 'cutting') === 'printing' &&
          !openPrintKeys.has(`${m.id}-${part}`)
      )
      .map((part) => ({ model: m, part }));
  });
  const readyModels = models.filter(
    (m) => !m.is_deleted && readyPartCards.some((card) => card.model.id === m.id)
  );

  // الموديلات/القطع التي تجاوزت مرحلة المطابع (منتهية من هذا القسم).
  const endedPartCards: ReadyPrintCard[] = models.flatMap((m) => {
    if (m.is_deleted) return [] as ReadyPrintCard[];
    if (m.routing_mode === 'custom') {
      const pieces = m.routing_pieces || m.routing_pieces_summary || [];
      return pieces
        .filter((piece) => {
          if (piece.current_stage_key === 'printing') return false;
          return (piece.steps || []).some(
            (s) => s.stage_key === 'printing' && Number(s.step_index) < Number(piece.current_step_index || 1)
          );
        })
        .map((piece) => ({
          model: m,
          part: resolveRoutingPiecePart(piece),
          routingPiece: piece,
          routingStepIndex: Number(piece.current_step_index || 1),
          cycleNumber: Number(piece.current_cycle_number || 1),
          availableQty: Number(piece.expected_quantity || 0)
        }));
    }
    const stages = getPartStages(m.id);
    return getModelParts(m.id)
      .filter((part) => stageBeyond(stages[part], 'printing'))
      .map((part) => ({ model: m, part }));
  });

  const getPartGoodQty = (modelIdVal: string, part: GarmentPart, card?: ReadyPrintCard) => {
    if (card?.routingPiece) {
      return Number(card.availableQty ?? card.routingPiece.expected_quantity ?? 0);
    }
    const m = models.find((mm) => mm.id === modelIdVal);
    const partQcRecords = qcRecords.filter(
      (q) => q.model_id === modelIdVal && (q.part_type || 'shirt') === part
    );
    return (
      m?.qc_summary?.[part] ??
      partQcRecords.reduce((sum, q) => sum + (q.good_qty ?? q.counted_pieces ?? 0), 0)
    );
  };

  const printFunnelFacilityOptions = useMemo(() => {
    const names = new Set<string>();
    printDispatches.forEach((d) => {
      if (d.shop_name) names.add(d.shop_name.trim());
    });
    workshops
      .filter((w) => {
        const types = Array.isArray(w.workshop_type) ? w.workshop_type : [];
        return types.length === 0 || types.includes('printing') || types.includes('embroidery');
      })
      .forEach((w) => {
        if (w.name) names.add(w.name.trim());
      });
    return Array.from(names).filter(Boolean).sort((a, b) => a.localeCompare(b, 'ar'));
  }, [printDispatches, workshops]);

  const printPieceOptions = useMemo(
    () =>
      buildPieceFilterOptions([
        ...readyPartCards.map((c) => c.routingPiece?.name || getPartLabel(c.part)),
        ...printDispatches.map(
          (d) => d.routing_piece_name || d.routing_group_name || d.piece_label || ''
        )
      ]),
    [readyPartCards, printDispatches]
  );

  const printModelTypes = useMemo(
    () => Array.from(new Set(models.filter((m) => !m.is_deleted).map((m) => m.model_type || '').filter(Boolean))),
    [models]
  );

  const filteredReadyPartCards = useMemo(() => {
    const q = toLatinDigits(searchTerm).trim().toLowerCase();
    const list = readyPartCards.filter(({ model, part, routingPiece }) => {
      const modelPrintShops = [
        ...printDispatches.filter((d) => d.model_id === model.id).map((d) => d.shop_name),
        model.print_house_name,
        model.print_house
      ];
      if (
        !matchesAdvancedFunnelFilter(funnelFilter, {
          model,
          facilityNames: modelPrintShops,
          pieceValues: [part, getPartLabel(part), routingPiece?.name, routingPiece?.group_name]
        })
      ) {
        return false;
      }
      if (!q) return true;
      return (
        (model.model_code || '').toLowerCase().includes(q) ||
        (model.model_type || '').toLowerCase().includes(q) ||
        getPartLabel(part).toLowerCase().includes(q) ||
        (routingPiece?.name || '').toLowerCase().includes(q) ||
        (routingPiece?.group_name || '').toLowerCase().includes(q)
      );
    });
    return [...list].sort((a, b) => {
      if (sortBy === 'code_asc') return compareNatural(a.model.model_code, b.model.model_code);
      if (sortBy === 'code_desc') return compareNatural(b.model.model_code, a.model.model_code);
      if (sortBy === 'qty_desc') return getPartGoodQty(b.model.id, b.part, b) - getPartGoodQty(a.model.id, a.part, a);
      if (sortBy === 'qty_asc') return getPartGoodQty(a.model.id, a.part, a) - getPartGoodQty(b.model.id, b.part, b);
      if (sortBy === 'oldest') return toTimestamp(a.model.created_at) - toTimestamp(b.model.created_at);
      return toTimestamp(b.model.created_at) - toTimestamp(a.model.created_at);
    });
  }, [readyPartCards, searchTerm, sortBy, qcRecords, funnelFilter, printDispatches]);

  const filteredEndedPartCards = useMemo(() => {
    const q = toLatinDigits(searchTerm).trim().toLowerCase();
    const list = endedPartCards.filter(({ model, part, routingPiece }) => {
      const modelPrintShops = [
        ...printDispatches.filter((d) => d.model_id === model.id).map((d) => d.shop_name),
        model.print_house_name,
        model.print_house
      ];
      if (
        !matchesAdvancedFunnelFilter(funnelFilter, {
          model,
          facilityNames: modelPrintShops,
          pieceValues: [part, getPartLabel(part), routingPiece?.name, routingPiece?.group_name]
        })
      ) {
        return false;
      }
      if (!q) return true;
      return (
        (model.model_code || '').toLowerCase().includes(q) ||
        (model.model_type || '').toLowerCase().includes(q) ||
        getPartLabel(part).toLowerCase().includes(q) ||
        (routingPiece?.name || '').toLowerCase().includes(q) ||
        (routingPiece?.group_name || '').toLowerCase().includes(q)
      );
    });
    return [...list].sort((a, b) => {
      if (sortBy === 'code_asc') return compareNatural(a.model.model_code, b.model.model_code);
      if (sortBy === 'code_desc') return compareNatural(b.model.model_code, a.model.model_code);
      if (sortBy === 'qty_desc') return getPartGoodQty(b.model.id, b.part, b) - getPartGoodQty(a.model.id, a.part, a);
      if (sortBy === 'qty_asc') return getPartGoodQty(a.model.id, a.part, a) - getPartGoodQty(b.model.id, b.part, b);
      if (sortBy === 'oldest') return toTimestamp(a.model.created_at) - toTimestamp(b.model.created_at);
      return toTimestamp(b.model.created_at) - toTimestamp(a.model.created_at);
    });
  }, [endedPartCards, searchTerm, sortBy, qcRecords, funnelFilter, printDispatches]);

  const visibleDispatches = useMemo(() => {
    const q = toLatinDigits(searchTerm).trim().toLowerCase();
    const list = printDispatches.filter((disp) => {
      const isDone = disp.status === 'تم الاستلام بالمصنع';
      if (effectiveShowCompleted ? !isDone : isDone) return false;
      const m = models.find((mm) => mm.id === disp.model_id);
      if (
        !matchesAdvancedFunnelFilter(funnelFilter, {
          model: m,
          facilityNames: [disp.shop_name],
          pieceValues: [
            disp.piece_type,
            getPartLabel((disp.piece_type as GarmentPart) || 'shirt'),
            disp.piece_label,
            disp.routing_piece_name,
            disp.routing_group_name
          ]
        })
      ) {
        return false;
      }
      if (!q) return true;
      return (
        (m?.model_code || '').toLowerCase().includes(q) ||
        (disp.shop_name || '').toLowerCase().includes(q) ||
        (disp.routing_piece_name || '').toLowerCase().includes(q) ||
        (disp.routing_group_name || '').toLowerCase().includes(q) ||
        (disp.piece_label || getPartLabel(disp.piece_type || 'shirt')).toLowerCase().includes(q) ||
        (disp.print_location || '').toLowerCase().includes(q) ||
        (disp.print_details || '').toLowerCase().includes(q)
      );
    });
    return [...list].sort((a, b) => {
      const ma = models.find((mm) => mm.id === a.model_id);
      const mb = models.find((mm) => mm.id === b.model_id);
      if (sortBy === 'code_asc') return compareNatural(ma?.model_code, mb?.model_code);
      if (sortBy === 'code_desc') return compareNatural(mb?.model_code, ma?.model_code);
      if (sortBy === 'qty_desc') return Number(b.pieces_count || 0) - Number(a.pieces_count || 0);
      if (sortBy === 'qty_asc') return Number(a.pieces_count || 0) - Number(b.pieces_count || 0);
      if (sortBy === 'oldest') return toTimestamp(a.dispatched_at) - toTimestamp(b.dispatched_at);
      return toTimestamp(b.dispatched_at) - toTimestamp(a.dispatched_at);
    });
  }, [printDispatches, models, searchTerm, sortBy, effectiveShowCompleted, funnelFilter]);

  const opsPrintFacilityOptions = useMemo(
    () => buildFacilityOptionsWithCounts(visibleDispatches.map((d) => d.shop_name)),
    [visibleDispatches]
  );

  const opsPrintPieceOptions = useMemo(
    () =>
      buildPieceFilterOptions(
        visibleDispatches.map(
          (d) => d.routing_piece_name || d.routing_group_name || d.piece_label || ''
        )
      ),
    [visibleDispatches]
  );

  const opsFilteredDispatches = useMemo(
    () =>
      visibleDispatches.filter((disp) => {
        const m = models.find((mm) => mm.id === disp.model_id);
        const label =
          disp.routing_piece_name ||
          disp.routing_group_name ||
          disp.piece_label ||
          getPartLabel((disp.piece_type as GarmentPart) || 'shirt');
        return matchesOperationsLogFilter(opsLogFilter, {
          searchTexts: [
            m?.model_code,
            m?.model_type,
            disp.shop_name,
            label,
            disp.print_location,
            disp.print_details,
            disp.notes
          ],
          facilityName: disp.shop_name,
          pieceValues: [
            disp.piece_type,
            label,
            disp.piece_label,
            disp.routing_piece_name,
            disp.routing_group_name
          ],
          startDate: disp.dispatched_at,
          factoryId: m?.factory_id || m?.factory || null
        });
      }),
    [visibleDispatches, models, opsLogFilter]
  );

  const [showModal, setShowModal] = useState(false);
  const [modelId, setModelId] = useState(readyModels[0]?.id || '');
  const [shopSelection, setShopSelection] = useState('');
  const [customShopName, setCustomShopName] = useState('');
  const [piecesCount, setPiecesCount] = useState<number>(100);
  const [pieceType, setPieceType] = useState<GarmentPart>('shirt');
  const [selectedRoutingPieceId, setSelectedRoutingPieceId] = useState<number | null>(null);
  const [printLocation, setPrintLocation] = useState('صدر');
  const [printDetails, setPrintDetails] = useState('');

  // Garment parts / routing pieces of the selected model that are still awaiting printing.
  const selectedModel = readyModels.find((m) => m.id === modelId) || null;
  const selectedModelReadyCards = selectedModel
    ? readyPartCards.filter((card) => card.model.id === selectedModel.id)
    : [];
  const isSelectedModelCustom = selectedModel?.routing_mode === 'custom';
  const selectedRoutingCard = isSelectedModelCustom
    ? selectedModelReadyCards.find((c) => c.routingPiece?.id === selectedRoutingPieceId) ||
      selectedModelReadyCards[0] ||
      null
    : null;
  const selectedModelParts = selectedModelReadyCards.map((card) => card.part);
  // القطعة المختارة يجب أن تكون من قطع الموديل فعلياً، وإلا نرجع لأول قطعة متاحة
  const effectivePieceType: GarmentPart = selectedRoutingCard
    ? selectedRoutingCard.part
    : selectedModelParts.includes(pieceType)
    ? pieceType
    : selectedModelParts[0] || 'shirt';
  const [expectedDeliveryDate, setExpectedDeliveryDate] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() + 2);
    return d.toISOString().slice(0, 10);
  });
  const [notes, setNotes] = useState('');
  const [printCost, setPrintCost] = useState('');
  const [printTarget, setPrintTarget] = useState<PrintDispatch | null>(null);

  // استلام سريع من المطبعة (تسجيل وقت الاستلام فقط — والعد وتقييم الورشة يتم في "العد بعد الطباعة").
  const [receivingDispatch, setReceivingDispatch] = useState<PrintDispatch | null>(null);
  const [receiveNotes, setReceiveNotes] = useState('');
  const [evalTarget, setEvalTarget] = useState<WorkshopEvaluationTarget | null>(null);

  useModalBackHandler(showModal, () => setShowModal(false));
  useModalBackHandler(Boolean(receivingDispatch), () => setReceivingDispatch(null));
  useModalBackHandler(Boolean(printTarget), () => setPrintTarget(null));

  const openReceiveModal = (disp: PrintDispatch) => {
    setReceivingDispatch(disp);
    setReceiveNotes(disp.notes || '');
  };

  const [isReceivingSubmitting, setIsReceivingSubmitting] = useState(false);
  const [isDispatchSubmitting, setIsDispatchSubmitting] = useState(false);
  const submitLockRef = React.useRef(false);
  const pendingDispatchReqIdRef = React.useRef<string | null>(null);

  const confirmQuickReceive = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!receivingDispatch || isReceivingSubmitting) return;
    setIsReceivingSubmitting(true);
    try {
      updateDispatchStatus(
        receivingDispatch.id,
        'تم الاستلام بالمصنع',
        undefined,
        allowPrintNotes ? receiveNotes.trim() : undefined,
        true
      );
      setReceivingDispatch(null);
      setReceiveNotes('');
    } finally {
      setIsReceivingSubmitting(false);
    }
  };

  // ورش المطابع والتطريز فقط (يمكن أن تحمل الورشة أكثر من تخصص).
  const printWorkshops = workshops.filter((w) =>
    (w.workshop_type || []).some((t) => t === 'printing' || t === 'embroidery')
  );
  const selectedShopWorkshop = printWorkshops.find((w) => w.id === shopSelection) || null;
  const resolvedShopName =
    selectedShopWorkshop
      ? selectedShopWorkshop.name
      : shopSelection === '__custom__'
        ? customShopName.trim()
        : '';

  const buildShopWhatsappMessage = (): string => {
    const modelCode = selectedModel?.model_code || '';
    return [
      `طلب تشغيلة طباعة / تطريز${selectedShopWorkshop ? ` - ${selectedShopWorkshop.name}` : ''}`,
      `الموديل: ${modelCode}`,
      `نوع القطعة: ${getPartLabel(effectivePieceType)}`,
      `الكمية: ${piecesCount}`,
      `مكان الطباعة: ${printLocation || '-'}`,
      printDetails ? `تفاصيل الطباعة: ${printDetails}` : '',
      `تاريخ التسليم المتوقع: ${expectedDeliveryDate}`,
      notes ? `ملاحظات: ${notes}` : ''
    ]
      .filter(Boolean)
      .join('\n');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!modelId || !resolvedShopName || submitLockRef.current || isDispatchSubmitting) return;

    const requestedQty = Number(piecesCount) || 0;
    let allowOverLimit = false;
    if (isSelectedModelCustom && selectedRoutingCard?.routingPiece) {
      const availQty = Number(selectedRoutingCard.availableQty ?? selectedRoutingCard.routingPiece.expected_quantity ?? 0);
      if (availQty > 0 && requestedQty > availQty) {
        const confirmMsg = `⚠️ تنبيه: العدد المراد إرساله للمطبعة (${requestedQty}) أكبر من العدد المتاح للقطعة «${selectedRoutingCard.routingPiece.name}» (${availQty}). هل أنت متأكد من المتابعة؟`;
        if (!window.confirm(confirmMsg)) {
          return;
        }
        allowOverLimit = true;
      }
    } else {
      const partCut =
        Number(selectedModel?.cut_summary?.[effectivePieceType] ?? 0) ||
        Number(
          effectivePieceType === 'shirt'
            ? selectedModel?.cut_shirt_pieces
            : effectivePieceType === 'pants'
            ? selectedModel?.cut_pants_pieces
            : effectivePieceType === 'jacket'
            ? selectedModel?.cut_jacket_pieces
            : selectedModel?.total_cut_pieces
        ) ||
        Number(selectedModel?.total_cut_pieces ?? 0);
      const beforePrintGood = qcRecords
        .filter(
          (q) =>
            q.model_id === modelId &&
            q.stage === 'before_print' &&
            (q.part_type || q.partType || 'shirt') === effectivePieceType
        )
        .reduce((sum, q) => sum + Number(q.good_qty ?? q.counted_pieces ?? 0), 0);

      const exceedsCut = partCut > 0 && requestedQty > partCut;
      const exceedsBeforePrint = beforePrintGood > 0 && requestedQty > beforePrintGood;

      if (exceedsCut || exceedsBeforePrint) {
        let confirmMsg = '';
        if (exceedsCut && exceedsBeforePrint && beforePrintGood !== partCut) {
          confirmMsg = `⚠️ تنبيه: العدد المراد إرساله للمطبعة (${requestedQty}) أكبر من العدد المسجل قبل الطباعة (${beforePrintGood}) والعدد المقصوص للقطعة (${partCut}). هل أنت متأكد من المتابعة وإرسال هذه التشغيلة؟`;
        } else if (exceedsCut) {
          confirmMsg = `⚠️ تنبيه: العدد المراد إرساله للمطبعة (${requestedQty}) أكبر من العدد المقصوص للقطعة (${partCut}). هل أنت متأكد من المتابعة وإرسال هذه التشغيلة؟`;
        } else {
          confirmMsg = `⚠️ تنبيه: العدد المراد إرساله للمطبعة (${requestedQty}) أكبر من العدد المسجل في العد قبل الطباعة (${beforePrintGood}). هل أنت متأكد من المتابعة وإرسال هذه التشغيلة؟`;
        }
        if (!window.confirm(confirmMsg)) {
          return;
        }
        allowOverLimit = true;
      }
    }

    if (!pendingDispatchReqIdRef.current) {
      pendingDispatchReqIdRef.current = makeIdempotentRequestId('disp');
    }
    const reqId = pendingDispatchReqIdRef.current;
    submitLockRef.current = true;
    setIsDispatchSubmitting(true);
    let ok = false;
    try {
      ok = await addPrintDispatch({
        modelId,
        clientId: reqId,
        shopName: resolvedShopName,
        piecesCount: requestedQty,
        printType: DEFAULT_PRINT_TYPE,
        pieceType: effectivePieceType,
        pieceLabel: selectedRoutingCard?.routingPiece
          ? selectedRoutingCard.routingPiece.name
          : getPartLabel(effectivePieceType),
        ...(selectedRoutingCard?.routingPiece
          ? {
              routingPieceId: selectedRoutingCard.routingPiece.id,
              routingStepIndex: selectedRoutingCard.routingStepIndex,
              cycleNumber: selectedRoutingCard.cycleNumber || 1
            }
          : {}),
        printLocation: printLocation.trim(),
        printDetails: printDetails.trim(),
        expectedDeliveryDate,
        costPerPiece: canEditPrintingPrices() ? Math.max(0, parseFloat(printCost) || 0) : 0,
        notes: allowPrintNotes ? notes.trim() : '',
        allowOverLimit
      });
    } finally {
      submitLockRef.current = false;
      setIsDispatchSubmitting(false);
    }

    if (ok) {
      pendingDispatchReqIdRef.current = null;
      setShowModal(false);
      setShopSelection('');
      setCustomShopName('');
      setNotes('');
      setPrintCost('');
      setPrintDetails('');
    }
  };

  const getStatusBadge = (status: DispatchStatus) => {
    switch (status) {
      case 'مرسل للمطبعة':
        return 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800/60';
      case 'قيد التنفيذ':
        return 'bg-blue-50 dark:bg-blue-950/40 text-blue-800 dark:text-blue-300 border-blue-200 dark:border-blue-800/60';
      case 'استلام جزئي':
        return 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800/60';
      case 'تم الاستلام بالمصنع':
        return 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60';
      default:
        return 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700';
    }
  };

  return (
    <div className="space-y-6 min-w-0 overflow-x-hidden animate-in fade-in duration-200">
      {/* Header — Two-Row Standard Page Header */}
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0">
            <h2 className="text-2xl font-black text-slate-900 dark:text-slate-100 tracking-tight flex items-center gap-2">
              <Printer className="w-7 h-7 text-indigo-600 dark:text-indigo-400 shrink-0" />
              <span>قسم المطابع والتطريز</span>
            </h2>
            <p className="text-slate-600 dark:text-slate-400 text-sm mt-0.5">
              إرسال الموديلات المعتمدة بعد القص لمطابع السلك سكرين والديجيتال وورش التطريز، وتوجيهها آلياً للعد بعد الاستلام.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0 max-w-full">
            <button
              type="button"
              onClick={exportPrintDispatchesCsv}
              className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shadow-sm transition cursor-pointer shrink-0"
            >
              <span>📊 تصدير Excel</span>
            </button>
            {canEdit && readyModels.length > 0 && !effectiveShowCompleted && (
              <button
                onClick={() => {
                  if (readyModels.length > 0) {
                    setModelId(readyModels[0].id);
                  }
                  setShowModal(true);
                }}
                className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs shadow-sm transition shrink-0 cursor-pointer"
              >
                <Plus className="w-4 h-4 shrink-0" />
                <span>+ إرسال تشغيلة للمطبعة / التطريز</span>
              </button>
            )}
          </div>
        </div>

        {/* Search & Filters Bar */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-3 shadow-sm flex flex-wrap items-center gap-3">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="w-4 h-4 text-slate-400 dark:text-slate-500 absolute start-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="بحث بكود الموديل أو المطبعة..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full ps-9 pe-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-slate-900 dark:text-slate-100 placeholder-slate-400 dark:placeholder-slate-500 text-xs font-semibold focus:outline-hidden focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
            />
          </div>
          <SortBySelect
            value={sortBy}
            onChange={(v) => setSortBy(v as PrintSortKey)}
            options={PRINT_SORT_OPTIONS}
          />
          <AdvancedFilterFunnelButton
            open={funnelOpen}
            onToggle={() => setFunnelOpen((v) => !v)}
            activeCount={countActiveAdvancedFilters(funnelFilter)}
          />
          <CompletedModelsToggle
            enabled={effectiveShowCompleted}
            count={endedPartCards.length}
            onChange={setShowCompleted}
            tone="teal"
          />
        </div>
        <AdvancedFilterFunnelPanel
          open={funnelOpen}
          value={funnelFilter}
          onChange={setFunnelFilter}
          facilityLabel="المطبعة / ورشة التطريز"
          facilityOptions={printFunnelFacilityOptions}
          pieceOptions={printPieceOptions}
          factories={factories}
          modelTypes={printModelTypes}
        />
      </div>

      {/* Ready Models / Parts — Unified Section 3 Card Grid (hidden exclusively when viewing previous/completed models) */}
      {!effectiveShowCompleted && (
      <div className="bg-white dark:bg-slate-900 rounded-2xl p-6 border border-slate-200 dark:border-slate-800 shadow-sm">
        <h3 className="font-extrabold text-slate-900 dark:text-slate-100 text-sm mb-4 flex flex-wrap items-center justify-between gap-2">
          <span className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
            <span>القطع الجاهزة للإرسال للمطابع والتطريز ({filteredReadyPartCards.length}):</span>
          </span>
          <span className="text-[11px] text-slate-400 dark:text-slate-400 font-normal">
            (كل قطعة تُرسل وتُستلم وتُتخطى بشكل مستقل)
          </span>
        </h3>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {filteredReadyPartCards.length > 0 ? (
            filteredReadyPartCards.map((card) => {
              const { model: m, part, routingPiece, routingStepIndex, cycleNumber } = card;
              const partGoodQty = getPartGoodQty(m.id, part, card);
              const resolvedCycle = Number(cycleNumber || 1);
              const cardKey = routingPiece
                ? `${m.id}-rp-${routingPiece.id}-s${routingStepIndex || routingPiece.current_step_index}-c${resolvedCycle}`
                : `${m.id}-${part}`;

              return (
                <div
                  key={cardKey}
                  className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-slate-200 dark:border-slate-800 hover:border-indigo-300 dark:hover:border-indigo-500/50 transition flex flex-col justify-between gap-3 shadow-sm hover:shadow-md"
                >
                  <div className="space-y-3">
                    <div className="flex items-start gap-3">
                      <div className="w-16 h-16 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200/80 dark:border-slate-700 overflow-hidden shrink-0 p-1 flex items-center justify-center">
                        <ZoomableImage
                          src={m.image}
                          alt={m.model_code}
                          downloadName={`${m.model_code}.jpg`}
                          className="w-full h-full object-contain"
                        />
                      </div>
                      <div className="flex-grow min-w-0 space-y-1">
                        <h4 className="font-black text-base text-slate-900 dark:text-slate-100 truncate">
                          {m.model_code}
                        </h4>
                        <div className="flex flex-wrap items-center gap-1">
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 border border-indigo-200/70 dark:border-indigo-800/60 text-[10px] font-bold">
                            {routingPiece ? routingPiece.name : `${PART_EMOJI[part]} ${getPartLabel(part)}`}
                          </span>
                          {routingPiece?.group_name && (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 text-[10px] font-bold">
                              ضمن: {routingPiece.group_name}
                            </span>
                          )}
                          {routingPiece && resolvedCycle > 1 && (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60 text-[10px] font-black">
                              🔄 دورة {resolvedCycle}
                            </span>
                          )}
                          {(m.factory_name || m.model_type) && (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 text-[10px] font-semibold truncate max-w-[120px]">
                              {m.factory_name || m.model_type}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="bg-slate-50 dark:bg-slate-800/80 border border-slate-200/80 dark:border-slate-700 rounded-xl px-3 py-2 flex items-center justify-between">
                      <span className="text-[11px] font-bold text-slate-600 dark:text-slate-400">
                        الكمية المتاحة للتشغيل:
                      </span>
                      <strong className="text-base font-black text-indigo-700 dark:text-indigo-300">
                        {Number(partGoodQty || 0).toLocaleString('en-US')}{' '}
                        <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400">قطعة</span>
                      </strong>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 pt-1">
                    <button
                      onClick={() => {
                        setModelId(m.id);
                        setPieceType(part);
                        setSelectedRoutingPieceId(routingPiece ? routingPiece.id : null);
                        if (routingPiece) {
                          setPrintLocation(routingPiece.name);
                        }
                        if (Number(partGoodQty) > 0) setPiecesCount(Number(partGoodQty));
                        setShowModal(true);
                      }}
                      className="flex-1 inline-flex items-center justify-center gap-1.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white transition font-bold text-[11px] shadow-sm cursor-pointer"
                      title="إرسال هذه القطعة للمطبعة"
                    >
                      <Truck className="w-3.5 h-3.5" />
                      <span>إرسال للمطبعة</span>
                    </button>
                    <button
                      onClick={() => skipPrintToSewing(m.id, part, routingPiece?.id ?? null)}
                      className="inline-flex items-center justify-center gap-1 py-2 px-3 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition font-bold text-[11px] cursor-pointer"
                      title="تخطي المطابع وتحويل هذه القطعة للمرحلة التالية"
                    >
                      تخطي → المكن
                    </button>
                  </div>
                </div>
              );
            })
          ) : (
            <p className="col-span-full text-slate-400 dark:text-slate-500 text-xs py-3">
              لا توجد قطع حالياً في انتظار الإرسال للمطابع. كل القطع إما قيد التشغيل أو في مراحل لاحقة.
            </p>
          )}
        </div>
      </div>
      )}

      {/* Ended parts in this section (exclusive view when "الموديلات السابقة" is ON) */}
      {effectiveShowCompleted && (
        <div className="bg-slate-50/70 dark:bg-slate-900/60 rounded-2xl p-6 border-2 border-dashed border-slate-300 dark:border-slate-700 shadow-sm space-y-4">
          <h3 className="font-extrabold text-slate-800 dark:text-slate-200 text-sm flex flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-2">
              <Layers className="w-4 h-4 text-slate-500 dark:text-slate-400" />
              <span>الموديلات السابقة / المنتهية من المطابع والتطريز ({filteredEndedPartCards.length}):</span>
            </span>
            <span className="text-[11px] text-slate-500 dark:text-slate-400 font-normal">
              (تم تحويلها مسبقاً — إعادة الإرسال معطلة)
            </span>
          </h3>

          {filteredEndedPartCards.length > 0 ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
              {filteredEndedPartCards.map(({ model: m, part, routingPiece }) => {
                const stage = getPartStages(m.id)[part] || 'cutting';
                const stageLabel = routingPiece
                  ? routingPiece.current_step_label || m.status
                  : PART_STAGE_LABELS[stage as PartStage];
                return (
                  <div
                    key={routingPiece ? `${m.id}-ended-rp-${routingPiece.id}` : `${m.id}-${part}`}
                    className="p-4 rounded-2xl border-2 border-dashed border-slate-300 dark:border-slate-700 bg-white/80 dark:bg-slate-900 flex flex-col gap-3 shadow-sm"
                  >
                    <div className="flex items-center gap-3">
                      <ZoomableImage
                        src={m.image}
                        alt={m.model_code}
                        downloadName={`${m.model_code}.jpg`}
                        className="w-12 h-12 rounded-xl object-contain bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 shrink-0 p-0.5 grayscale-[55%] opacity-90"
                      />
                      <div className="flex-grow min-w-0">
                        <h4 className="font-black text-sm text-slate-800 dark:text-slate-200 truncate">
                          {m.model_code}
                        </h4>
                        <span className="inline-flex items-center gap-1 mt-0.5 px-2 py-0.5 rounded-md bg-slate-500 dark:bg-slate-700 text-white text-[10px] font-bold">
                          {routingPiece ? routingPiece.name : `${PART_EMOJI[part]} ${getPartLabel(part)}`}
                        </span>
                        {routingPiece?.group_name && (
                          <span className="inline-flex items-center ms-1 mt-0.5 px-2 py-0.5 rounded-md bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-[10px] font-bold">
                            ضمن: {routingPiece.group_name}
                          </span>
                        )}
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                          المرحلة الحالية:{' '}
                          <strong className="text-slate-700 dark:text-slate-200">
                            {stageLabel}
                          </strong>
                        </p>
                      </div>
                    </div>

                    <EndedModelBadge currentStage={stageLabel} />

                    <div className="w-full py-2 rounded-xl bg-slate-100 dark:bg-slate-800/80 text-slate-500 dark:text-slate-400 border border-slate-200 dark:border-slate-700 font-bold text-[11px] text-center cursor-not-allowed">
                      <span>🔒 تم الانتهاء وخرج بالفعل من هذه المرحلة</span>
                      <Lock className="w-3.5 h-3.5 inline ms-1" />
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="text-center text-slate-500 dark:text-slate-400 text-xs py-4">
              لا توجد قطع منتهية من المطابع والتطريز مطابقة للبحث حالياً.
            </p>
          )}
        </div>
      )}

      {/* Dispatches Tracking Table — unified layout matching SewingView active dispatches */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
        <div className="p-6 border-b border-slate-200 dark:border-slate-800 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Truck className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
              <h3 className="font-extrabold text-base text-slate-900 dark:text-slate-100">
                {effectiveShowCompleted
                  ? 'سجل تشغيلات المطابع والتطريز السابقة (المستلمة)'
                  : 'سجل تشغيلات المطابع والتطريز النشطة'}
              </h3>
            </div>
            <span className="text-xs text-slate-600 dark:text-slate-400 font-semibold">
              المعروض: {toLatinDigits(opsFilteredDispatches.length)} من {toLatinDigits(visibleDispatches.length)}
            </span>
          </div>
          <OperationsLogFilterBar
            value={opsLogFilter}
            onChange={setOpsLogFilter}
            totalCount={visibleDispatches.length}
            filteredCount={opsFilteredDispatches.length}
            facilityMode="printshop"
            facilityOptions={opsPrintFacilityOptions}
            pieceOptions={opsPrintPieceOptions}
            factories={factories}
            placeholder="بحث بكود الموديل أو اسم المطبعة أو التفاصيل..."
          />
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs text-start">
            <thead className="bg-slate-50 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 font-bold border-b border-slate-200 dark:border-slate-700">
              <tr>
                <th className="px-6 py-3.5">الموديل وصورته</th>
                <th className="px-6 py-3.5 text-center">القطعة المستهدفة</th>
                <th className="px-6 py-3.5">اسم المطبعة / ورشة التطريز</th>
                <th className="px-6 py-3.5 text-center">القطع المرسلة</th>
                {canViewPrintingPrices() && (
                  <>
                    <th className="px-6 py-3.5 text-center">سعر القطعة</th>
                    <th className="px-6 py-3.5 text-center">إجمالي التشغيل</th>
                  </>
                )}
                <th className="px-6 py-3.5 text-center">تاريخ الإرسال</th>
                <th className="px-6 py-3.5 text-center">تاريخ الاستلام المتوقع / الفعلي</th>
                <th className="px-6 py-3.5 text-center">الحالة والتنبيه</th>
                <th className="px-6 py-3.5 text-center">الإجراءات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/80 dark:divide-slate-800">
              {opsFilteredDispatches.length > 0 ? (
                opsFilteredDispatches.map((disp) => {
                  const m = models.find((model) => model.id === disp.model_id);
                  const isShirt = (disp.piece_type || 'shirt') === 'shirt';
                  const totalPieces = Math.max(0, Number(disp.pieces_count || 0));
                  const receivedPieces = Math.max(0, Number(disp.received_pieces || 0));
                  const remainingPieces = Math.max(0, totalPieces - receivedPieces);
                  const isReceivedStatus = disp.status === 'تم الاستلام بالمصنع';
                  const progressPct = isReceivedStatus
                    ? 100
                    : totalPieces > 0
                      ? Math.min(100, Math.round((receivedPieces / totalPieces) * 100))
                      : 0;

                  const renderDateStatusBadge = () => {
                    if (isReceivedStatus) {
                      return (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700">
                          <CheckCircle2 className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                          تم الاستلام بالفرز
                        </span>
                      );
                    }
                    if (!disp.expected_delivery_date) {
                      return (
                        <span
                          className={`inline-block px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${getStatusBadge(
                            disp.status
                          )}`}
                        >
                          {disp.status}
                        </span>
                      );
                    }
                    const today = new Date();
                    today.setHours(0, 0, 0, 0);
                    const target = new Date(disp.expected_delivery_date);
                    target.setHours(0, 0, 0, 0);
                    const diffDays = Math.round(
                      (target.getTime() - today.getTime()) / (1000 * 60 * 60 * 24)
                    );
                    if (diffDays < 0) {
                      return (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-extrabold bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border border-rose-300 dark:border-rose-800/60 animate-pulse">
                          <AlertTriangle className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400" />
                          متأخر {Math.abs(diffDays)} يوم عن الموعد!
                        </span>
                      );
                    }
                    if (diffDays === 0) {
                      return (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-extrabold bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-800/60">
                          <Clock className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                          موعد الاستلام اليوم
                        </span>
                      );
                    }
                    if (diffDays === 1) {
                      return (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-blue-50 dark:bg-blue-950/40 text-blue-800 dark:text-blue-300 border border-blue-200 dark:border-blue-800/60">
                          <Calendar className="w-3 h-3 text-blue-600 dark:text-blue-400" />
                          موعد الاستلام غداً
                        </span>
                      );
                    }
                    return (
                      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700">
                        <Calendar className="w-3 h-3 text-slate-400" />
                        متبقي {diffDays} أيام ({disp.expected_delivery_date})
                      </span>
                    );
                  };

                  return (
                    <tr key={disp.id} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/50 transition">
                      {/* 1) الموديل وصورته */}
                      <td className="px-6 py-4 font-bold text-slate-900 dark:text-slate-100">
                        <div className="flex items-center gap-3">
                          {m && (
                            <div className="w-12 h-12 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 p-1 shrink-0 flex items-center justify-center overflow-hidden">
                              <ZoomableImage
                                src={m.image}
                                alt={m.model_code}
                                downloadName={`${m.model_code}.jpg`}
                                className="w-full h-full object-contain"
                              />
                            </div>
                          )}
                          <div>
                            <span className="block text-slate-900 dark:text-slate-100 font-extrabold text-sm">
                              {m?.model_code || '—'}
                            </span>
                            <span className="text-[11px] text-slate-600 dark:text-slate-400">
                              {m?.model_type || 'ملابس جاهزة'}
                            </span>
                          </div>
                        </div>
                      </td>

                      {/* 2) القطعة المستهدفة */}
                      <td className="px-6 py-4 text-center">
                        <div className="flex flex-col items-center gap-1">
                          <span
                            className={`inline-flex items-center gap-1 px-3 py-1 rounded-full text-xs font-black ${
                              isShirt
                                ? 'bg-blue-50 dark:bg-blue-950/40 text-blue-800 dark:text-blue-300 border border-blue-200 dark:border-blue-800/60'
                                : disp.piece_type === 'jacket'
                                ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60'
                                : disp.piece_type === 'single'
                                ? 'bg-purple-50 dark:bg-purple-950/40 text-purple-800 dark:text-purple-300 border border-purple-200 dark:border-purple-800/60'
                                : 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60'
                            }`}
                          >
                            {disp.routing_piece_name || disp.piece_label || getPartLabel(disp.piece_type || 'shirt')}
                          </span>
                          {(disp.routing_group_name || Number(disp.cycle_number ?? disp.cycleNumber ?? 1) > 1) && (
                            <div className="flex flex-wrap items-center justify-center gap-1">
                              {disp.routing_group_name && (
                                <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 text-[10px] font-bold">
                                  ضمن: {disp.routing_group_name}
                                </span>
                              )}
                              {Number(disp.cycle_number ?? disp.cycleNumber ?? 1) > 1 && (
                                <span className="px-2 py-0.5 rounded-md bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60 text-[10px] font-black">
                                  🔄 دورة {Number(disp.cycle_number ?? disp.cycleNumber ?? 1)}
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      </td>

                      {/* 3) اسم المطبعة / ورشة التطريز + تفاصيل الطباعة والملاحظات */}
                      <td className="px-6 py-4 font-extrabold text-slate-900 dark:text-slate-100">
                        <div className="flex items-center gap-1.5">
                          <Printer className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                          <span>{disp.shop_name}</span>
                        </div>
                        <div className="mt-0.5 space-y-0.5 font-normal">
                          {(disp.print_type || disp.print_location) && (
                            <p className="text-[11px] text-indigo-700 dark:text-indigo-400 font-bold">
                              {disp.print_type || ''}
                              {disp.print_location ? ` • 📍 ${disp.print_location}` : ''}
                            </p>
                          )}
                          {disp.print_details && (
                            <p className="text-[11px] text-slate-600 dark:text-slate-400 max-w-xs truncate">
                              {disp.print_details}
                            </p>
                          )}
                          {disp.notes && (
                            <p className="text-[11px] text-slate-600 dark:text-slate-400 max-w-xs truncate">
                              {disp.notes}
                            </p>
                          )}
                        </div>
                      </td>

                      {/* 4) القطع المرسلة مع شريط التقدم (مستلم / متبقي) */}
                      <td className="px-6 py-4 text-center font-black text-slate-900 dark:text-slate-100 text-sm">
                        <div>{totalPieces.toLocaleString('en-US')} ق</div>
                        <div className="mt-1.5 w-28 mx-auto">
                          <div className="h-1.5 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                            <div
                              className={`h-full rounded-full ${
                                isReceivedStatus || remainingPieces === 0
                                  ? 'bg-emerald-600'
                                  : receivedPieces > 0
                                    ? 'bg-amber-500'
                                    : 'bg-slate-300 dark:bg-slate-600'
                              }`}
                              style={{ width: `${progressPct}%` }}
                            />
                          </div>
                          <div className="mt-1 flex items-center justify-between text-[10px] font-bold">
                            <span className="text-emerald-700 dark:text-emerald-400">
                              مستلم {receivedPieces.toLocaleString('en-US')}
                            </span>
                            <span
                              className={
                                !isReceivedStatus && remainingPieces > 0
                                  ? 'text-amber-700 dark:text-amber-400'
                                  : 'text-slate-400 dark:text-slate-500'
                              }
                            >
                              متبقي {(isReceivedStatus ? 0 : remainingPieces).toLocaleString('en-US')}
                            </span>
                          </div>
                        </div>
                        {disp.status === 'استلام جزئي' && (
                          <span className="mt-1 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60">
                            <Clock className="w-3 h-3" />
                            استلام جزئي
                          </span>
                        )}
                      </td>

                      {/* 5) التكلفة (محمية بالصلاحية) */}
                      {canViewPrintingPrices() && (
                        <>
                          <td className="px-6 py-4 text-center font-mono font-bold text-slate-700 dark:text-slate-300">
                            {disp.cost_per_piece ? `${disp.cost_per_piece} ج.م` : '—'}
                          </td>
                          <td className="px-6 py-4 text-center font-mono font-black text-indigo-700 dark:text-indigo-300">
                            {disp.total_cost
                              ? `${Number(disp.total_cost).toLocaleString('en-US')} ج.م`
                              : '—'}
                          </td>
                        </>
                      )}

                      {/* 6) تاريخ الإرسال */}
                      <td className="px-6 py-4 text-center text-slate-500 dark:text-slate-400 font-mono text-[11px]">
                        {disp.dispatched_at}
                      </td>

                      {/* 7) تاريخ الاستلام المتوقع / الفعلي */}
                      <td className="px-6 py-4 text-center font-mono font-bold text-slate-800 dark:text-slate-200">
                        <div>{disp.expected_delivery_date || 'غير محدد'}</div>
                        {disp.received_at && (
                          <div className="mt-1 text-[10px] font-bold text-emerald-700 dark:text-emerald-400">
                            استلم: {disp.received_at}
                          </div>
                        )}
                      </td>

                      {/* 8) الحالة والتنبيه */}
                      <td className="px-6 py-4 text-center">
                        <div className="flex flex-col items-center gap-1">
                          {renderDateStatusBadge()}
                          {!isReceivedStatus && disp.expected_delivery_date && (
                            <span
                              className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-bold border ${getStatusBadge(
                                disp.status
                              )}`}
                            >
                              {disp.status}
                            </span>
                          )}
                        </div>
                      </td>

                      {/* 9) الإجراءات */}
                      <td className="px-6 py-4 text-center">
                        <div className="flex items-center justify-center gap-2">
                          {!isReceivedStatus && canEdit ? (
                            <button
                              onClick={() => openReceiveModal(disp)}
                              className="px-3 py-1.5 rounded-xl font-bold text-xs shadow-sm transition flex items-center gap-1 cursor-pointer bg-emerald-600 hover:bg-emerald-700 text-white whitespace-nowrap"
                              title="تسجيل وقت الاستلام بالمصنع وتحويل تلقائي للعد بعد الطباعة"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              <span>استلام</span>
                            </button>
                          ) : (
                            <span className="text-emerald-700 dark:text-emerald-400 font-bold text-xs flex items-center gap-1 whitespace-nowrap">
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              <span>تم</span>
                            </span>
                          )}

                          <button
                            onClick={() => setPrintTarget(disp)}
                            className="p-1.5 rounded-xl bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-700 transition cursor-pointer"
                            title="طباعة أو حفظ أوردر المطبعة PDF"
                          >
                            <Printer className="w-4 h-4" />
                          </button>

                          {disp.shop_name && (() => {
                            const existingEv = workshopEvaluations.find(
                              (ev) => ev.print_dispatch_id === disp.id && ev.stage === 'printing'
                            ) || null;
                            const matchedW = workshops.find((w) => w.name === disp.shop_name);
                            return (
                              <button
                                type="button"
                                onClick={() =>
                                  setEvalTarget({
                                    workshopId: matchedW?.id,
                                    workshopName: disp.shop_name,
                                    stage: 'printing',
                                    modelId: disp.model_id,
                                    modelCode: m?.model_code || '—',
                                    printDispatchId: disp.id,
                                    expectedDate: disp.expected_delivery_date,
                                    actualDate: disp.received_at,
                                    existing: existingEv
                                  })
                                }
                                className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl font-bold text-xs border transition cursor-pointer whitespace-nowrap ${
                                  existingEv
                                    ? 'bg-amber-100 dark:bg-amber-950/50 text-amber-800 dark:text-amber-200 border-amber-300 dark:border-amber-700/70 hover:bg-amber-200 dark:hover:bg-amber-900/50'
                                    : 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800/60 hover:bg-amber-100 dark:hover:bg-amber-950/60'
                                }`}
                                title={existingEv ? 'تعديل تقييم المطبعة' : 'تقييم أداء المطبعة'}
                              >
                                <Star className="w-3.5 h-3.5 fill-amber-400 text-amber-500" />
                                <span>{existingEv ? `${existingEv.overall_score}/5` : 'تقييم'}</span>
                              </button>
                            );
                          })()}
                        </div>
                      </td>
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <td colSpan={canViewPrintingPrices() ? 10 : 8} className="px-6 py-8 text-center text-slate-400 dark:text-slate-500">
                    لا توجد تشغيلات مسجلة للمطابع والتطريز تطابق البحث المحدد.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Modal: Add Dispatch */}
      {showModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 dark:bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl w-[95vw] sm:w-full max-w-lg max-h-[90vh] flex flex-col overflow-hidden shadow-2xl border border-slate-200 dark:border-slate-800 animate-in fade-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between px-6 pt-5 pb-4 border-b border-slate-200 dark:border-slate-800 shrink-0">
              <h3 className="font-extrabold text-base text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <Truck className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                <span>إرسال تشغيلة إلى المطبعة / التطريز</span>
              </h3>
              <button
                onClick={() => setShowModal(false)}
                className="p-1.5 rounded-full text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="flex-1 min-h-0 flex flex-col">
              {/* Scrollable body — keeps the header (close) and footer (submit) pinned */}
              <div className="px-6 py-4 space-y-4 overflow-y-auto flex-1 min-h-0">
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">الموديل *</label>
                <select
                  required
                  value={modelId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setModelId(nextId);
                    const nextCards = readyPartCards.filter((card) => card.model.id === nextId);
                    const firstCard = nextCards[0];
                    if (firstCard?.routingPiece) {
                      setSelectedRoutingPieceId(firstCard.routingPiece.id);
                      setPieceType(firstCard.part);
                      setPrintLocation(firstCard.routingPiece.name);
                      if (Number(firstCard.availableQty || 0) > 0) {
                        setPiecesCount(Number(firstCard.availableQty));
                      }
                    } else {
                      setSelectedRoutingPieceId(null);
                      const nextParts = nextCards.map((card) => card.part);
                      if (nextParts.length && !nextParts.includes(pieceType)) {
                        setPieceType(nextParts[0]);
                      }
                    }
                  }}
                  className="w-full px-4 py-2.5 rounded-xl bg-white dark:bg-slate-800/80 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 text-xs focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 focus:outline-hidden"
                >
                  {readyModels.map((m) => (
                    <option key={m.id} value={m.id}>
                      موديل {m.model_code} ({m.model_type || 'ملابس'})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
                    اسم المطبعة أو ورشة التطريز *
                  </label>
                  {selectedShopWorkshop &&
                    (selectedShopWorkshop.phone || selectedShopWorkshop.whatsapp_group_link) && (
                      <button
                        type="button"
                        onClick={() =>
                          openWhatsAppOrder(
                            selectedShopWorkshop.phone,
                            selectedShopWorkshop.whatsapp_group_link,
                            buildShopWhatsappMessage()
                          )
                        }
                        className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold transition cursor-pointer"
                        title={
                          selectedShopWorkshop.whatsapp_group_link
                            ? 'فتح جروب الواتساب (سيتم نسخ نص الطلب تلقائياً)'
                            : 'إرسال أمر التشغيل عبر واتساب'
                        }
                      >
                        💬 إرسال عبر واتساب
                      </button>
                    )}
                </div>
                <select
                  required
                  value={shopSelection}
                  onChange={(e) => setShopSelection(e.target.value)}
                  className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 text-xs bg-white dark:bg-slate-800/80 text-slate-900 dark:text-slate-100 focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 focus:outline-hidden"
                >
                  <option value="">— اختر المطبعة / ورشة التطريز —</option>
                  {printWorkshops.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name}
                    </option>
                  ))}
                  <option value="__custom__">أخرى / كتابة يدوية</option>
                </select>
                {shopSelection === '__custom__' && (
                  <input
                    type="text"
                    required
                    value={customShopName}
                    onChange={(e) => setCustomShopName(e.target.value)}
                    placeholder="اكتب اسم المطبعة / الورشة يدوياً"
                    className="mt-2 w-full px-4 py-2.5 rounded-xl bg-white dark:bg-slate-800/80 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 placeholder-slate-400 dark:placeholder-slate-500 text-xs focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 focus:outline-hidden"
                  />
                )}
                {printWorkshops.length === 0 && (
                  <p className="mt-1.5 text-[11px] text-amber-600 dark:text-amber-400 font-bold">
                    لا توجد مطابع أو ورش تطريز مسجلة — أضفها من الإعدادات ← المقاسات والموردين والورش.
                  </p>
                )}
              </div>

              {/* نوع القطعة المرسلة (مقسمة حسب قطع الموديل أو قطع خط السير) */}
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  نوع القطعة المرسلة *
                </label>
                {isSelectedModelCustom ? (
                  <div className="flex flex-wrap gap-2">
                    {selectedModelReadyCards.map((card) => {
                      const rp = card.routingPiece;
                      if (!rp) return null;
                      const active = selectedRoutingCard?.routingPiece?.id === rp.id;
                      const cycle = Number(card.cycleNumber || 1);
                      return (
                        <button
                          key={`${rp.id}-s${card.routingStepIndex}`}
                          type="button"
                          onClick={() => {
                            setSelectedRoutingPieceId(rp.id);
                            setPieceType(card.part);
                            setPrintLocation(rp.name);
                            if (Number(card.availableQty || 0) > 0) {
                              setPiecesCount(Number(card.availableQty));
                            }
                          }}
                          className={`py-2 px-3 text-xs font-bold rounded-xl border transition cursor-pointer inline-flex items-center gap-1.5 ${
                            active
                              ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm'
                              : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-300 dark:border-slate-700 hover:border-indigo-400 dark:hover:border-indigo-500/60'
                          }`}
                        >
                          <span>{rp.name}</span>
                          {rp.group_name && (
                            <span className={`text-[10px] ${active ? 'text-indigo-100' : 'text-slate-500 dark:text-slate-400'}`}>
                              (ضمن: {rp.group_name})
                            </span>
                          )}
                          {cycle > 1 && (
                            <span className="px-1.5 py-0.5 rounded-md bg-amber-500 text-white text-[10px] font-black">
                              🔄 دورة {cycle}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <div className="grid grid-cols-3 gap-2">
                    {selectedModelParts.map((part) => {
                      const active = effectivePieceType === part;
                      return (
                        <button
                          key={part}
                          type="button"
                          onClick={() => setPieceType(part)}
                          className={`py-2 px-2 text-xs font-bold rounded-xl border transition cursor-pointer ${
                            active
                              ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm'
                              : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-300 dark:border-slate-700 hover:border-indigo-400 dark:hover:border-indigo-500/60'
                          }`}
                        >
                          {getPartLabel(part)}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    مكان الطباعة (صدر / ظهر / كم / تطريز)
                  </label>
                  <input
                    type="text"
                    value={printLocation}
                    onChange={(e) => setPrintLocation(e.target.value)}
                    placeholder="مثال: صدر + ظهر، كم، تطريز شعار..."
                    className="w-full px-4 py-2.5 rounded-xl bg-white dark:bg-slate-800/80 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 placeholder-slate-400 dark:placeholder-slate-500 text-xs focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 focus:outline-hidden"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    تفاصيل الطباعة
                  </label>
                  <input
                    type="text"
                    value={printDetails}
                    onChange={(e) => setPrintDetails(e.target.value)}
                    placeholder="مثال: طباعة شعار أمامي 3 ألوان..."
                    className="w-full px-4 py-2.5 rounded-xl bg-white dark:bg-slate-800/80 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 placeholder-slate-400 dark:placeholder-slate-500 text-xs focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 focus:outline-hidden"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  عدد القطع المسلمة *
                </label>
                <input
                  type="number"
                  min="1"
                  required
                  value={piecesCount}
                  onChange={(e) => setPiecesCount(parseInt(e.target.value) || 0)}
                  className="w-full px-4 py-2.5 rounded-xl bg-white dark:bg-slate-800/80 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 text-xs text-center font-bold focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 focus:outline-hidden"
                />
              </div>

              {/* سعر الطباعة للقطعة: يظهر فقط لمن يملك صلاحية تعديل أسعار المطابع */}
              {canEditPrintingPrices() && (
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    سعر الطباعة للقطعة (ج.م)
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={printCost}
                    onChange={(e) => setPrintCost(e.target.value)}
                    placeholder="0.00"
                    className="w-full px-4 py-2.5 rounded-xl bg-white dark:bg-slate-800/80 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 placeholder-slate-400 dark:placeholder-slate-500 text-xs text-center font-bold focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 focus:outline-hidden"
                  />
                </div>
              )}

              {/* Expected Delivery Date */}
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  تاريخ الاستلام المتوقع من المطبعة *
                </label>
                <input
                  type="date"
                  required
                  value={expectedDeliveryDate}
                  onChange={(e) => setExpectedDeliveryDate(e.target.value)}
                  className="w-full px-4 py-2.5 rounded-xl bg-white dark:bg-slate-800/80 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 text-xs font-mono font-bold focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 focus:outline-hidden"
                />
                <span className="text-[10px] text-slate-400 dark:text-slate-400 block mt-0.5">
                  يُستخدم لحساب التنبيهات الذكية والإشعارات وقوائم المتأخرات تلقائياً.
                </span>
              </div>

              {/* Notes gated by permission */}
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">ملاحظات التشغيل (اختياري)</label>
                  {!allowPrintNotes && (
                    <span className="inline-flex items-center gap-1 text-[10px] font-bold text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 px-2 py-0.5 rounded-full border border-amber-200 dark:border-amber-800/60">
                      <Lock className="w-3 h-3" />
                      <span>يتطلب صلاحية تسجيل ملاحظات المطابع</span>
                    </span>
                  )}
                </div>
                {allowPrintNotes ? (
                  <textarea
                    rows={2}
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="مثال: يرجى تسليم العينة الأولى للاعتماد قبل إتمام الكمية..."
                    className="w-full px-4 py-2.5 rounded-xl bg-white dark:bg-slate-800/80 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 placeholder-slate-400 dark:placeholder-slate-500 text-xs focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 focus:outline-hidden"
                  ></textarea>
                ) : (
                  <div className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 text-[11px] text-slate-400 dark:text-slate-500">
                    إدخال الملاحظات غير مفعل لحسابك حالياً.
                  </div>
                )}
              </div>

              </div>

              <div className="px-6 py-4 border-t border-slate-200 dark:border-slate-800 flex justify-end gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="px-4 py-2 rounded-xl text-xs font-bold bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={isDispatchSubmitting}
                  className="px-6 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs shadow-sm transition cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  {isDispatchSubmitting ? 'جاري الإرسال...' : 'تأكيد الإرسال للمطبعة'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: تأكيد استلام تشغيلة من المطبعة (تسجيل تاريخ/وقت الاستلام فقط — العد وتقييم الورشة في الفرز) */}
      {receivingDispatch && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 dark:bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4"
          onClick={() => setReceivingDispatch(null)}
        >
          <div
            className="bg-white dark:bg-slate-900 rounded-2xl w-[95vw] sm:w-full max-w-md shadow-2xl border border-slate-200 dark:border-slate-800 animate-in fade-in zoom-in-95 max-h-[90vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between sticky top-0 bg-white dark:bg-slate-900 z-10">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-emerald-600 text-white flex items-center justify-center">
                  <Truck className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-black text-slate-900 dark:text-slate-100 text-base leading-tight">
                    تسجيل استلام من المطبعة / التطريز
                  </h3>
                  <p className="text-[11px] text-slate-600 dark:text-slate-400">
                    {models.find((mm) => mm.id === receivingDispatch.model_id)?.model_code || 'موديل'} •{' '}
                    {receivingDispatch.shop_name} •{' '}
                    {receivingDispatch.piece_label ||
                      getPartLabel(receivingDispatch.piece_type || 'shirt')}
                  </p>
                </div>
              </div>
              <button
                onClick={() => setReceivingDispatch(null)}
                className="w-8 h-8 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 flex items-center justify-center cursor-pointer transition"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={confirmQuickReceive} className="p-6 space-y-4">
              <div className="grid grid-cols-2 gap-2.5">
                <div className="rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 p-3">
                  <span className="block text-[10px] font-bold text-slate-500 dark:text-slate-400 mb-0.5">المطبعة / الورشة</span>
                  <span className="text-xs font-black text-slate-900 dark:text-slate-100 block truncate">
                    {receivingDispatch.shop_name}
                  </span>
                </div>
                <div className="rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 p-3">
                  <span className="block text-[10px] font-bold text-slate-500 dark:text-slate-400 mb-0.5">العدد المرسل</span>
                  <span className="text-xs font-black text-slate-900 dark:text-slate-100">
                    {Number(receivingDispatch.pieces_count || 0).toLocaleString('en-US')} قطعة
                  </span>
                </div>
                <div className="rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 p-3">
                  <span className="block text-[10px] font-bold text-slate-500 dark:text-slate-400 mb-0.5">تاريخ الخروج</span>
                  <span className="text-xs font-mono font-bold text-slate-700 dark:text-slate-200">
                    {receivingDispatch.dispatched_at || '—'}
                  </span>
                </div>
                <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 p-3">
                  <span className="flex items-center gap-1 text-[10px] font-bold text-emerald-700 dark:text-emerald-300 mb-0.5">
                    <Clock className="w-3 h-3" />
                    وقت الاستلام الآن
                  </span>
                  <span className="text-xs font-mono font-black text-emerald-800 dark:text-emerald-200">
                    {new Date().toLocaleString('ar-EG-u-nu-latn', {
                      year: 'numeric',
                      month: '2-digit',
                      day: '2-digit',
                      hour: '2-digit',
                      minute: '2-digit'
                    })}
                  </span>
                </div>
              </div>

              <div className="rounded-xl bg-indigo-50/70 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800/60 px-3.5 py-2.5 text-[11px] font-semibold text-indigo-900 dark:text-indigo-200 leading-relaxed">
                سيتم تسجيل <strong>تاريخ ووقت الاستلام</strong> وتحويل القطعة مباشرة إلى <strong>العد بعد الطباعة (QC)</strong>، حيث يتم إدخال العد الفعلي وتقييم أداء المطبعة.
              </div>

              {allowPrintNotes && (
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    ملاحظات الاستلام (اختياري)
                  </label>
                  <textarea
                    rows={2}
                    value={receiveNotes}
                    onChange={(e) => setReceiveNotes(e.target.value)}
                    placeholder="أي ملاحظات سريعة عند الاستلام..."
                    className="w-full px-4 py-2.5 rounded-xl bg-white dark:bg-slate-800/80 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 placeholder-slate-400 dark:placeholder-slate-500 text-xs focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600 focus:outline-hidden"
                  ></textarea>
                </div>
              )}

              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setReceivingDispatch(null)}
                  className="px-4 py-2 rounded-xl text-xs font-bold bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={isReceivingSubmitting}
                  className="px-6 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shadow-sm transition cursor-pointer disabled:opacity-60"
                >
                  {isReceivingSubmitting ? 'جارٍ التسجيل...' : 'تأكيد الاستلام وتحويل للعد'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Print / Save PDF of the print-shop order */}
      {printTarget && (
        <PrintShopOrderModal dispatch={printTarget} onClose={() => setPrintTarget(null)} />
      )}

      {/* Modal: Workshop Evaluation */}
      <WorkshopEvaluationModal target={evalTarget} onClose={() => setEvalTarget(null)} />
    </div>
  );
};
