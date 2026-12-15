import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '../context/AppContext';
import { makeIdempotentRequestId } from '../context/appContextTypes';
import {
  Scissors, 
  Printer, 
  Search, 
  CheckCircle, 
  Shirt, 
  X, 
  Layers,
  Truck,
  Calendar,
  AlertTriangle,
  Clock,
  Lock,
  Package,
  PackagePlus,
  ClipboardList,
  Plus,
  Star
} from 'lucide-react';
import { ZoomableImage } from './ZoomableImage';
import {
  Model,
  SewingDispatch,
  GarmentPart,
  ModelAccessory,
  ModelRoutingSewingReadyUnit,
  ModelRoutingSewingWaitingGroup,
  PART_EMOJI,
  getPartLabel,
  PART_STAGE_LABELS,
  PartStage
} from '../types';
import { SewingPrintModal, resolvePartSewingFallbackCount } from './SewingPrintModal';
import { toLatinDigits } from '../utils/latinDigits';
import { CompletedModelsToggle, EndedModelBadge } from './CompletedModelsToggle';
import { stageBeyond } from '../utils/completedModels';
import { printAccessoryIssueOrder } from '../utils/printAccessoryIssueOrder';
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
import {
  AccessoriesGateModalData,
  AccessoriesReadinessGateModal
} from './AccessoriesReadinessGateModal';

type SewingSortKey = 'newest' | 'oldest' | 'code_asc' | 'code_desc' | 'qty_desc' | 'qty_asc';

const SEWING_SORT_OPTIONS: { value: SewingSortKey; label: string }[] = [
  { value: 'newest', label: 'الأحدث أولاً' },
  { value: 'oldest', label: 'الأقدم أولاً' },
  { value: 'code_asc', label: 'الكود (تصاعدي)' },
  { value: 'code_desc', label: 'الكود (تنازلي)' },
  { value: 'qty_desc', label: 'الكمية (الأكثر أولاً)' },
  { value: 'qty_asc', label: 'الكمية (الأقل أولاً)' }
];

// Per-part card styling (kept independent so every part has its own colour identity).
const PART_CARD_STYLES: Record<string, { accentColor: string; badgeColor: string; button: string }> = {
  shirt: {
    accentColor: 'border-blue-200 dark:border-blue-800/60 bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300',
    badgeColor: 'bg-blue-600 text-white',
    button: 'bg-indigo-600 hover:bg-indigo-700 text-white'
  },
  pants: {
    accentColor: 'border-emerald-200 dark:border-emerald-800/60 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300',
    badgeColor: 'bg-emerald-600 text-white',
    button: 'bg-indigo-600 hover:bg-indigo-700 text-white'
  },
  jacket: {
    accentColor: 'border-amber-200 dark:border-amber-800/60 bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300',
    badgeColor: 'bg-amber-500 text-white',
    button: 'bg-indigo-600 hover:bg-indigo-700 text-white'
  },
  single: {
    accentColor: 'border-fuchsia-200 dark:border-fuchsia-800/60 bg-fuchsia-50 dark:bg-fuchsia-950/40 text-fuchsia-700 dark:text-fuchsia-300',
    badgeColor: 'bg-fuchsia-600 text-white',
    button: 'bg-indigo-600 hover:bg-indigo-700 text-white'
  }
};

interface SewingViewProps {
  initialModelId?: string;
  initialModelTrigger?: number;
  onClearInitialModel?: () => void;
}

export const SewingView: React.FC<SewingViewProps> = ({
  initialModelId,
  initialModelTrigger,
  onClearInitialModel
}) => {
  const { 
    models, 
    getModelParts,
    getPartStages,
    sewingDispatches, 
    qcRecords,
    dispatchModelToSewing, 
    receiveModelFromSewing,
    workshops,
    factories,
    workshopEvaluations,
    accessories,
    accessoryItems,
    recordAccessoryTransaction,
    openWhatsAppOrder,
    logAction,
    globalSettings,
    currentUser,
    canViewPreviousModels,
    canAddSewingNotes,
    canViewSewingPrices,
    canEditSewingPrices,
    exportSewingDispatchesCsv
  } = useApp();

  const [searchTerm, setSearchTerm] = useState('');
  const [sortBy, setSortBy] = useState<SewingSortKey>('newest');
  // نافذة أمر التشغيل: الموديل + القطعة المطلوب معاينتها/طباعتها (both = الورقتين معاً)
  const [printTarget, setPrintTarget] = useState<{
    modelId: string;
    tab: 'both' | GarmentPart;
  } | null>(null);
  const [pieceFilter, setPieceFilter] = useState<'all' | GarmentPart>('all');
  const [funnelOpen, setFunnelOpen] = useState(false);
  const [funnelFilter, setFunnelFilter] = useState<AdvancedFunnelFilterState>(
    EMPTY_ADVANCED_FUNNEL_STATE
  );
  const [opsLogFilter, setOpsLogFilter] = useState<OperationsLogFilterState>(
    EMPTY_OPERATIONS_LOG_FILTER
  );
  const [accGateModal, setAccGateModal] = useState<AccessoriesGateModalData | null>(null);
  const pendingOverLimitFlagRef = useRef<boolean>(false);
  const [showCompleted, setShowCompleted] = useState(false);
  const [deepLinkCompletedOverride, setDeepLinkCompletedOverride] = useState(false);
  const effectiveShowCompleted =
    (showCompleted && canViewPreviousModels()) || deepLinkCompletedOverride;
  const lastHandledSewingDeepLinkRef = useRef<string>('');

  useEffect(() => {
    const key = String(initialModelId || '').trim();
    if (!key || !models.length) return;
    const token = `${key}#${initialModelTrigger || 0}`;
    if (lastHandledSewingDeepLinkRef.current === token) return;

    const matched = models.find(
      (m) =>
        !m.is_deleted &&
        (String(m.id) === key || String(m.model_code || '').trim() === key)
    );
    if (!matched) return;
    lastHandledSewingDeepLinkRef.current = token;

    const hasActiveDispatch = sewingDispatches.some(
      (d) => d.model_id === matched.id && d.status !== 'تم الاستلام'
    );
    const stages = getPartStages(matched.id);
    const hasReadyPart = getModelParts(matched.id).some(
      (part) => (stages[part] || 'cutting') === 'sewing'
    );

    setPieceFilter('all');
    setSearchTerm(matched.model_code);
    if (!hasActiveDispatch && !hasReadyPart) {
      setShowCompleted(true);
      setDeepLinkCompletedOverride(true);
    } else {
      setShowCompleted(false);
      setDeepLinkCompletedOverride(false);
    }
    onClearInitialModel?.();
  }, [initialModelId, initialModelTrigger, models, sewingDispatches]);

  // Modal State for Dispatching to Sewing Workshop
  const [showDispatchModal, setShowDispatchModal] = useState(false);
  const [selectedModelId, setSelectedModelId] = useState('');
  const [dispatchPieceType, setDispatchPieceType] = useState<GarmentPart>('shirt');
  const [dispatchPieceLabel, setDispatchPieceLabel] = useState<string>('تيشرت');
  const [dispatchRoutingUnit, setDispatchRoutingUnit] = useState<ModelRoutingSewingReadyUnit | null>(null);
  const [workshopSelection, setWorkshopSelection] = useState('');
  const [customWorkshopName, setCustomWorkshopName] = useState('');
  const [piecesCount, setPiecesCount] = useState<number>(0);
  const [expectedDeliveryDate, setExpectedDeliveryDate] = useState('');
  const [sewingCost, setSewingCost] = useState('');
  const [dispatchNotes, setDispatchNotes] = useState('');

  // Modal State for Receiving from Sewing Workshop (timestamp-only receipt; counting & evaluation happen in QC)
  const [receivingDispatch, setReceivingDispatch] = useState<SewingDispatch | null>(null);
  const [receiveNotes, setReceiveNotes] = useState('');
  const [evalTarget, setEvalTarget] = useState<WorkshopEvaluationTarget | null>(null);

  // صرف إكسسوار إضافي (بدل فاقد/تالف أو زيادة احتياج) لورشة الخياطة.
  const [extraAccessoryDispatch, setExtraAccessoryDispatch] = useState<SewingDispatch | null>(null);
  const [extraAccessoryId, setExtraAccessoryId] = useState('');
  const [extraAccessoryQty, setExtraAccessoryQty] = useState<number>(1);

  useModalBackHandler(showDispatchModal, () => setShowDispatchModal(false));
  useModalBackHandler(Boolean(receivingDispatch), () => setReceivingDispatch(null));
  useModalBackHandler(Boolean(extraAccessoryDispatch), () => {
    setExtraAccessoryDispatch(null);
    setExtraAccessoryId('');
    setExtraAccessoryQty(1);
  });
  useModalBackHandler(Boolean(printTarget), () => setPrintTarget(null));

  const allowSewingNotes = canAddSewingNotes();

  /** طباعة إذن صرف إكسسوارات موديل من شاشة المكن (نفس ورقة مخزن الإكسسوارات). */
  const handlePrintAccessoryPermit = (modelId: string) => {
    const model = models.find((m) => m.id === modelId);
    if (!model) return;
    const modelAccs = accessories.filter((a) => a.model_id === modelId);
    if (modelAccs.length === 0) return;
    const firstIssued = modelAccs.find((a) => a.is_issued);
    printAccessoryIssueOrder({
      siteName: globalSettings?.site_name,
      logo: globalSettings?.logo,
      subBrand:
        model.factory_name || model.factory_logo_url
          ? {
              name: model.factory_name,
              logoUrl: model.factory_logo_url,
              subtitle: model.factory_subtitle,
              phone: model.factory_phone,
              address: model.factory_address
            }
          : null,
      modelId: model.id,
      targetTab: 'sewing',
      modelCode: model.model_code,
      modelType: model.model_type,
      targetQuantity: model.target_cut_quantity,
      issuedTo: modelAccs.find((a) => a.issued_to)?.issued_to || '',
      printedBy: currentUser?.real_name || currentUser?.username || '',
      date: firstIssued?.issued_at || undefined,
      lines: modelAccs.map((a) => {
        const matchedItem = accessoryItems.find(
          (it) =>
            (a.accessory_id && it.id === a.accessory_id) ||
            (a.accessory_code && it.code === a.accessory_code) ||
            it.name === a.accessory_name
        );
        return {
          accessory_name: a.accessory_name,
          accessory_code: a.accessory_code,
          image: a.image || matchedItem?.image || '',
          target_type: a.target_type,
          quantity: a.is_issued
            ? Number(a.issued_quantity ?? a.planned_quantity ?? 0)
            : Number(a.planned_quantity || 0),
          unit: a.unit,
          is_issued: a.is_issued
        };
      })
    });
  };

  /** المتبقي داخل الورشة = الكمية المرسلة − الكمية المستلمة فعلياً. */
  const getRemainingPieces = (dispatch: SewingDispatch) =>
    Math.max(0, Number(dispatch.pieces_count || 0) - Number(dispatch.received_pieces || 0));

  /** إكسسوارات الموديل المرتبطة بنوع القطعة (أو إكسسوارات القطعة الواحدة). */
  const getModelAccessoriesForPart = (modelId?: string, part?: GarmentPart): ModelAccessory[] => {
    if (!modelId) return [];
    const target = part || 'shirt';
    return accessories.filter(
      (acc) =>
        acc.model_id === modelId &&
        (acc.target_type === target || acc.target_type === 'single')
    );
  };

  /** رصيد صنف الإكسسوار في المخزن المقابل لسطر احتياج الموديل. */
  const getAccessoryStock = (acc: ModelAccessory): number => {
    const item = accessoryItems.find(
      (it) =>
        (acc.accessory_id && it.id === acc.accessory_id) ||
        (acc.accessory_code && it.code === acc.accessory_code) ||
        it.name === acc.accessory_name
    );
    return item?.quantity ?? 0;
  };

  /** أصناف المخزن المتاحة للصرف الإضافي لإرسالية معينة. */
  const getDispensableAccessories = (dispatch: SewingDispatch | null) => {
    if (!dispatch) return [] as { acc: ModelAccessory; itemId: string; stock: number }[];
    const rows = getModelAccessoriesForPart(dispatch.model_id, dispatch.piece_type || 'shirt');
    const linked = rows
      .map((acc) => {
        const item = accessoryItems.find(
          (it) =>
            (acc.accessory_id && it.id === acc.accessory_id) ||
            (acc.accessory_code && it.code === acc.accessory_code) ||
            it.name === acc.accessory_name
        );
        return item ? { acc, itemId: item.id, stock: item.quantity } : null;
      })
      .filter((row): row is { acc: ModelAccessory; itemId: string; stock: number } => !!row);
    if (linked.length > 0) return linked;
    // لا توجد إكسسوارات مرتبطة بالموديل → اسمح بالصرف من كل أصناف المخزن.
    return accessoryItems.map((item) => ({
      acc: {
        id: item.id,
        model_id: dispatch.model_id,
        target_type: 'single',
        piece_consumption: 1,
        planned_quantity: 0,
        accessory_id: item.id,
        accessory_code: item.code,
        accessory_name: item.name,
        unit: item.unit
      },
      itemId: item.id,
      stock: item.quantity
    }));
  };

  // Accessories manifest of the model/piece currently selected in the dispatch modal.
  const dispatchManifest = getModelAccessoriesForPart(selectedModelId, dispatchPieceType);
  const extraAccessoryOptions = getDispensableAccessories(extraAccessoryDispatch);

  // ورش المكن / الخياطة فقط.
  const sewingWorkshops = workshops.filter((w) => (w.workshop_type || []).includes('sewing'));
  const selectedSewingWorkshop = sewingWorkshops.find((w) => w.id === workshopSelection) || null;
  const resolvedWorkshopName = selectedSewingWorkshop
    ? selectedSewingWorkshop.name
    : workshopSelection === '__custom__'
      ? customWorkshopName.trim()
      : '';

  const buildSewingWhatsappMessage = (): string => {
    const model = models.find((m) => m.id === selectedModelId);
    return [
      `طلب تشغيلة خياطة${selectedSewingWorkshop ? ` - ${selectedSewingWorkshop.name}` : ''}`,
      `الموديل: ${model?.model_code || ''}`,
      `نوع القطعة: ${dispatchPieceLabel || getPartLabel(dispatchPieceType)}`,
      `عدد القطع: ${piecesCount}`,
      `تاريخ الاستلام المتوقع: ${expectedDeliveryDate || '-'}`,
      dispatchNotes ? `ملاحظات: ${dispatchNotes}` : ''
    ]
      .filter(Boolean)
      .join('\n');
  };

  const resolveGarmentPartForUnit = (garmentType?: string, name?: string): GarmentPart => {
    const gt = (garmentType || '').trim().toLowerCase();
    if (gt === 'shirt' || gt === 'pants' || gt === 'jacket' || gt === 'single') {
      return gt;
    }
    const n = (name || '').trim();
    if (n.includes('بنطلون') || n.includes('شورت') || n.includes('برمودا')) return 'pants';
    if (n.includes('جاكيت') || n.includes('سويت')) return 'jacket';
    return 'shirt';
  };

  // القطع التي لها إرسالية مكن نشطة (أو تم تسليمها بالكامل بالفعل) تختفي فوراً من قائمة «جاهز للمكن»
  // وتُدار بالكامل من جدول «سجلات تشغيل ورش المكن النشطة» بالأسفل — بنفس سلوك قسم المطابع.
  const openSewingKeys = new Set(
    sewingDispatches
      .filter((d) => d.status !== 'تم الاستلام')
      .map((d) => `${d.model_id}-${d.piece_type || 'shirt'}`)
  );

  type ReadySewingCard = {
    model: Model;
    part: GarmentPart;
    routingUnit?: ModelRoutingSewingReadyUnit;
  };

  // Parts currently at the sewing stage AND still awaiting dispatch to a sewing workshop.
  const readyPartCards: ReadySewingCard[] = models.flatMap((m) => {
    if (m.is_deleted) return [] as ReadySewingCard[];
    if (m.routing_mode === 'custom') {
      const units = m.routing_sewing_units?.ready_units || [];
      return units
        .filter((u) => !u.has_open_dispatch)
        .map((u) => ({
          model: m,
          part: resolveGarmentPartForUnit(u.garment_type, u.name),
          routingUnit: u
        }));
    }
    const stages = getPartStages(m.id);
    return getModelParts(m.id)
      .filter((part) => {
        if ((stages[part] || 'cutting') !== 'sewing') return false;
        if (openSewingKeys.has(`${m.id}-${part}`)) return false;
        const partDispatches = sewingDispatches.filter(
          (d) => d.model_id === m.id && (d.piece_type || 'shirt') === part
        );
        if (partDispatches.length > 0) {
          const totalAvailable = resolvePartSewingFallbackCount(m, part, qcRecords);
          const totalDispatched = partDispatches.reduce(
            (sum, d) => sum + (Number(d.pieces_count) || 0),
            0
          );
          // إذا لم تعد هناك كمية متبقية جاهزة للإرسال أو تم استلامها بالكامل -> لا تظهر بالأعلى
          if (totalAvailable <= 0 || totalDispatched >= totalAvailable) return false;
        } else {
          const legacyDispatched =
            (part === 'shirt' && m.sewing_shirt_status === 'في ورشة المكن') ||
            (part === 'pants' && m.sewing_pants_status === 'في ورشة المكن');
          if (legacyDispatched) return false;
        }
        return true;
      })
      .map((part) => ({ model: m, part }));
  });

  // مجموعات خط السير الديناميكي بانتظار اكتمال أجزائها للمكن
  const waitingSewingGroups: Array<{ model: Model; group: ModelRoutingSewingWaitingGroup }> = useMemo(() => {
    const q = toLatinDigits(searchTerm).trim().toLowerCase();
    const list: Array<{ model: Model; group: ModelRoutingSewingWaitingGroup }> = [];
    models.forEach((m) => {
      if (m.is_deleted || m.routing_mode !== 'custom') return;
      const wgs = m.routing_sewing_units?.waiting_groups || [];
      wgs.forEach((group) => {
        const part = resolveGarmentPartForUnit(group.garment_type, group.name);
        if (pieceFilter !== 'all' && part !== pieceFilter) return;
        if (q) {
          const hit =
            toLatinDigits(m.model_code || '').toLowerCase().includes(q) ||
            (m.model_type || '').toLowerCase().includes(q) ||
            (group.name || '').toLowerCase().includes(q) ||
            group.ready_pieces.some((p) => p.name.toLowerCase().includes(q)) ||
            group.pending_pieces.some((p) => p.name.toLowerCase().includes(q));
          if (!hit) return;
        }
        list.push({ model: m, group });
      });
    });
    return list;
  }, [models, searchTerm, pieceFilter]);

  const readyModels = models.filter(
    (m) => !m.is_deleted && readyPartCards.some((card) => card.model.id === m.id)
  );

  type EndedSewingCard = {
    model: Model;
    part: GarmentPart;
    customLabel?: string;
    customStageLabel?: string;
  };

  // القطع التي تجاوزت مرحلة المكن (منتهية من هذا القسم).
  const endedPartCards: EndedSewingCard[] = models.flatMap((m): EndedSewingCard[] => {
    if (m.is_deleted) return [];
    if (m.routing_mode === 'custom') {
      const tracker = m.routing_live_tracker;
      const postSewingStages = new Set(['qc_after_sewing', 'finishing', 'ironing', 'packaging', 'dozens', 'completed']);
      const cards: EndedSewingCard[] = [];
      (tracker?.groups || []).forEach((grp) => {
        if (grp.pieces.length > 0 && grp.pieces.every((p) => postSewingStages.has(p.current_stage_key))) {
          cards.push({
            model: m,
            part: resolveGarmentPartForUnit(grp.garment_type, grp.group_name),
            customLabel: grp.group_name,
            customStageLabel: grp.pieces[0]?.current_stage_label || 'ما بعد المكن'
          });
        }
      });
      (tracker?.standalone_pieces || []).forEach((pc) => {
        if (postSewingStages.has(pc.current_stage_key)) {
          cards.push({
            model: m,
            part: resolveGarmentPartForUnit('custom', pc.piece_name),
            customLabel: pc.piece_name,
            customStageLabel: pc.current_stage_label
          });
        }
      });
      return cards;
    }
    const stages = getPartStages(m.id);
    return getModelParts(m.id)
      .filter((part) => stageBeyond(stages[part], 'sewing'))
      .map((part) => ({ model: m, part }));
  });

  const getCardPiecesCount = (m: Model, part: GarmentPart, routingUnit?: ModelRoutingSewingReadyUnit) => {
    if (routingUnit) {
      return Number(routingUnit.remaining_quantity || routingUnit.available_quantity || 0);
    }
    const openDisp = sewingDispatches.find(
      (d) => d.model_id === m.id && d.piece_type === part && d.status !== 'تم الاستلام'
    );
    if (openDisp && Number(openDisp.pieces_count) > 0) return Number(openDisp.pieces_count);
    const prevPieces =
      part === 'shirt' ? m.sewing_shirt_pieces : part === 'pants' ? m.sewing_pants_pieces : 0;
    return Number(prevPieces) > 0
      ? Number(prevPieces)
      : resolvePartSewingFallbackCount(m, part, qcRecords);
  };

  const sewingFunnelFacilityOptions = useMemo(() => {
    const names = new Set<string>();
    sewingDispatches.forEach((d) => {
      if (d.workshop_name) names.add(d.workshop_name.trim());
    });
    workshops
      .filter((w) => {
        const types = Array.isArray(w.workshop_type) ? w.workshop_type : [];
        return types.length === 0 || types.includes('sewing');
      })
      .forEach((w) => {
        if (w.name) names.add(w.name.trim());
      });
    return Array.from(names).filter(Boolean).sort((a, b) => a.localeCompare(b, 'ar'));
  }, [sewingDispatches, workshops]);

  const sewingPieceOptions = useMemo(
    () =>
      buildPieceFilterOptions([
        ...readyPartCards.map((c) => c.routingUnit?.name || getPartLabel(c.part)),
        ...sewingDispatches.map(
          (d) => d.routing_group_name || d.routing_piece_name || d.piece_label || ''
        )
      ]),
    [readyPartCards, sewingDispatches]
  );

  const sewingModelTypes = useMemo(
    () => Array.from(new Set(models.filter((m) => !m.is_deleted).map((m) => m.model_type || '').filter(Boolean))),
    [models]
  );

  const filteredReadyPartCards = useMemo(() => {
    const q = toLatinDigits(searchTerm).trim().toLowerCase();
    const list = readyPartCards.filter(({ model, part, routingUnit }) => {
      if (pieceFilter !== 'all' && part !== pieceFilter) return false;
      const modelSewingWorkshops = [
        ...sewingDispatches.filter((d) => d.model_id === model.id).map((d) => d.workshop_name),
        model.sewing_workshop,
        model.sewing_shirt_workshop,
        model.sewing_pants_workshop
      ];
      if (
        !matchesAdvancedFunnelFilter(funnelFilter, {
          model,
          facilityNames: modelSewingWorkshops,
          pieceValues: [part, getPartLabel(part), routingUnit?.name, ...(routingUnit?.piece_names || [])]
        })
      ) {
        return false;
      }
      if (!q) return true;
      const openDisp = sewingDispatches.find(
        (d) => d.model_id === model.id && d.piece_type === part && d.status !== 'تم الاستلام'
      );
      return (
        toLatinDigits(model.model_code || '').toLowerCase().includes(q) ||
        (model.model_type || '').toLowerCase().includes(q) ||
        getPartLabel(part).toLowerCase().includes(q) ||
        (routingUnit?.name || '').toLowerCase().includes(q) ||
        (routingUnit?.piece_names || []).some((pn) => pn.toLowerCase().includes(q)) ||
        (openDisp?.workshop_name || '').toLowerCase().includes(q)
      );
    });
    return [...list].sort((a, b) => {
      if (sortBy === 'code_asc') return compareNatural(a.model.model_code, b.model.model_code);
      if (sortBy === 'code_desc') return compareNatural(b.model.model_code, a.model.model_code);
      if (sortBy === 'qty_desc') return getCardPiecesCount(b.model, b.part, b.routingUnit) - getCardPiecesCount(a.model, a.part, a.routingUnit);
      if (sortBy === 'qty_asc') return getCardPiecesCount(a.model, a.part, a.routingUnit) - getCardPiecesCount(b.model, b.part, b.routingUnit);
      if (sortBy === 'oldest') return toTimestamp(a.model.created_at) - toTimestamp(b.model.created_at);
      return toTimestamp(b.model.created_at) - toTimestamp(a.model.created_at);
    });
  }, [readyPartCards, pieceFilter, searchTerm, sortBy, sewingDispatches, qcRecords, funnelFilter]);

  const filteredEndedPartCards = useMemo(() => {
    const q = toLatinDigits(searchTerm).trim().toLowerCase();
    const list = endedPartCards.filter(({ model, part, customLabel }) => {
      if (pieceFilter !== 'all' && part !== pieceFilter) return false;
      const modelSewingWorkshops = [
        ...sewingDispatches.filter((d) => d.model_id === model.id).map((d) => d.workshop_name),
        model.sewing_workshop
      ];
      if (
        !matchesAdvancedFunnelFilter(funnelFilter, {
          model,
          facilityNames: modelSewingWorkshops,
          pieceValues: [part, getPartLabel(part), customLabel]
        })
      ) {
        return false;
      }
      if (!q) return true;
      return (
        toLatinDigits(model.model_code || '').toLowerCase().includes(q) ||
        (model.model_type || '').toLowerCase().includes(q) ||
        getPartLabel(part).toLowerCase().includes(q) ||
        (customLabel || '').toLowerCase().includes(q)
      );
    });
    return [...list].sort((a, b) => {
      if (sortBy === 'code_asc') return compareNatural(a.model.model_code, b.model.model_code);
      if (sortBy === 'code_desc') return compareNatural(b.model.model_code, a.model.model_code);
      if (sortBy === 'qty_desc') return Number(b.model.target_cut_quantity || 0) - Number(a.model.target_cut_quantity || 0);
      if (sortBy === 'qty_asc') return Number(a.model.target_cut_quantity || 0) - Number(b.model.target_cut_quantity || 0);
      if (sortBy === 'oldest') return toTimestamp(a.model.created_at) - toTimestamp(b.model.created_at);
      return toTimestamp(b.model.created_at) - toTimestamp(a.model.created_at);
    });
  }, [endedPartCards, pieceFilter, searchTerm, sortBy, funnelFilter, sewingDispatches]);

  const filteredDispatches = useMemo(() => {
    const q = toLatinDigits(searchTerm).trim().toLowerCase();
    const list = sewingDispatches.filter((disp) => {
      const m = models.find((mod) => mod.id === disp.model_id);
      const code = toLatinDigits(m?.model_code || '');
      const name = disp.workshop_name || '';
      const label = disp.routing_group_name || disp.routing_piece_name || disp.piece_label || '';
      const matchesSearch =
        !q ||
        code.toLowerCase().includes(q) ||
        name.toLowerCase().includes(q) ||
        label.toLowerCase().includes(q);
      const resolvedPart =
        disp.piece_type === 'shirt' || disp.piece_type === 'pants' || disp.piece_type === 'jacket' || disp.piece_type === 'single'
          ? disp.piece_type
          : resolveGarmentPartForUnit(undefined, label);
      const matchesPiece = pieceFilter === 'all' || resolvedPart === pieceFilter;
      if (!matchesSearch || !matchesPiece) return false;
      return matchesAdvancedFunnelFilter(funnelFilter, {
        model: m,
        facilityNames: [disp.workshop_name],
        pieceValues: [resolvedPart, getPartLabel(resolvedPart), label, disp.piece_type]
      });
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
  }, [sewingDispatches, models, searchTerm, pieceFilter, sortBy, funnelFilter]);

  const activeDispatches = filteredDispatches.filter(d => d.status !== 'تم الاستلام');
  const visibleDispatches = effectiveShowCompleted
    ? filteredDispatches.filter(d => d.status === 'تم الاستلام')
    : activeDispatches;

  const opsFacilityOptions = useMemo(
    () => buildFacilityOptionsWithCounts(visibleDispatches.map((d) => d.workshop_name)),
    [visibleDispatches]
  );

  const opsPieceOptions = useMemo(
    () =>
      buildPieceFilterOptions(
        visibleDispatches.map(
          (d) => d.routing_group_name || d.routing_piece_name || d.piece_label || ''
        )
      ),
    [visibleDispatches]
  );

  const opsFilteredDispatches = useMemo(
    () =>
      visibleDispatches.filter((disp) => {
        const m = models.find((mod) => mod.id === disp.model_id);
        const label =
          disp.routing_group_name ||
          disp.routing_piece_name ||
          disp.piece_label ||
          getPartLabel((disp.piece_type as GarmentPart) || 'shirt');
        return matchesOperationsLogFilter(opsLogFilter, {
          searchTexts: [m?.model_code, m?.model_type, disp.workshop_name, label, disp.notes],
          facilityName: disp.workshop_name,
          pieceValues: [disp.piece_type, label, disp.piece_label, disp.routing_group_name, disp.routing_piece_name],
          startDate: disp.dispatched_at,
          factoryId: m?.factory_id || m?.factory || null
        });
      }),
    [visibleDispatches, models, opsLogFilter]
  );

  const openDispatchModal = (
    model: Model,
    pieceType: GarmentPart = 'shirt',
    routingUnit?: ModelRoutingSewingReadyUnit
  ) => {
    setSelectedModelId(model.id);
    setDispatchPieceType(pieceType);
    setDispatchRoutingUnit(routingUnit || null);
    setDispatchPieceLabel(routingUnit ? routingUnit.name : getPartLabel(pieceType));

    if (routingUnit) {
      setPiecesCount(
        Math.max(0, Number(routingUnit.remaining_quantity || routingUnit.available_quantity || 0))
      );
      setWorkshopSelection('');
      setCustomWorkshopName('');
      const futureDate = new Date();
      futureDate.setDate(futureDate.getDate() + 5);
      setExpectedDeliveryDate(futureDate.toISOString().split('T')[0]);
      setDispatchNotes(allowSewingNotes ? (model.design_notes || '') : '');
      setShowDispatchModal(true);
      return;
    }

    // Each part uses ONLY its own available/fallback quantity — never a shared/combined number.
    const partDispatch = sewingDispatches.find(
      (d) => d.model_id === model.id && d.piece_type === pieceType && d.status !== 'تم الاستلام'
    );
    const prevPieces =
      pieceType === 'shirt'
        ? model.sewing_shirt_pieces
        : pieceType === 'pants'
        ? model.sewing_pants_pieces
        : 0;
    const count =
      Number(partDispatch?.pieces_count) ||
      Number(prevPieces) ||
      resolvePartSewingFallbackCount(model, pieceType, qcRecords);
    setPiecesCount(count);

    // لا نسحب اسم ورشة أو تاريخ قطعة أخرى عندما لا توجد إرسالية لهذه القطعة بعد
    const prevWorkshop =
      partDispatch?.workshop_name ||
      (pieceType === 'shirt'
        ? model.sewing_shirt_workshop || ''
        : pieceType === 'pants'
        ? model.sewing_pants_workshop || ''
        : '');
    // إعادة اختيار الورشة السابقة من القائمة، أو فتح وضع الكتابة اليدوية إن لم تكن مسجّلة.
    const matchedPrevWorkshop = sewingWorkshops.find((w) => w.name === prevWorkshop);
    if (matchedPrevWorkshop) {
      setWorkshopSelection(matchedPrevWorkshop.id);
      setCustomWorkshopName('');
    } else if (prevWorkshop) {
      setWorkshopSelection('__custom__');
      setCustomWorkshopName(prevWorkshop);
    } else {
      setWorkshopSelection('');
      setCustomWorkshopName('');
    }

    const prevDate =
      partDispatch?.expected_delivery_date ||
      (pieceType === 'shirt'
        ? model.sewing_shirt_expected_date
        : pieceType === 'pants'
        ? model.sewing_pants_expected_date
        : '');

    if (prevDate) {
      setExpectedDeliveryDate(prevDate);
    } else {
      const futureDate = new Date();
      futureDate.setDate(futureDate.getDate() + 5);
      setExpectedDeliveryDate(futureDate.toISOString().split('T')[0]);
    }

    const defaultNotes = allowSewingNotes
      ? (pieceType === 'shirt' ? (model.notes_shirt || '') : pieceType === 'pants' ? (model.notes_pants || '') : '')
      : '';
    setDispatchNotes(defaultNotes);

    setShowDispatchModal(true);
  };

  const submitLockRef = React.useRef(false);
  const pendingDispatchReqIdRef = React.useRef<string | null>(null);
  const [isDispatchSubmitting, setIsDispatchSubmitting] = useState(false);
  const [isReceivingSubmitting, setIsReceivingSubmitting] = useState(false);
  const [overLimitConfirm, setOverLimitConfirm] = useState<{
    partCut: number;
    alreadySent: number;
    available: number;
    requested: number;
    overBy: number;
  } | null>(null);

  const selectedDispatchLimits = useMemo(() => {
    const model = models.find((m) => m.id === selectedModelId);
    if (!model) return { partCut: 0, alreadySent: 0, available: 0 };
    if (dispatchRoutingUnit) {
      const partCut = Number(dispatchRoutingUnit.available_quantity || 0);
      const alreadySent = Number(dispatchRoutingUnit.already_sent || 0);
      const available = Math.max(0, partCut - alreadySent);
      return { partCut, alreadySent, available };
    }
    let partCut = 0;
    if (dispatchPieceType === 'shirt') partCut = Number(model.cut_shirt_pieces || 0);
    else if (dispatchPieceType === 'pants') partCut = Number(model.cut_pants_pieces || 0);
    else if (dispatchPieceType === 'jacket') partCut = Number(model.cut_jacket_pieces || 0);
    if (partCut <= 0) partCut = Number(model.total_cut_pieces || 0);
    const alreadySent = sewingDispatches
      .filter(
        (d) =>
          d.model_id === model.id &&
          (d.piece_type || 'shirt') === dispatchPieceType
      )
      .reduce((sum, d) => sum + Number(d.pieces_count || 0), 0);
    const available = Math.max(0, partCut - alreadySent);
    return { partCut, alreadySent, available };
  }, [models, selectedModelId, dispatchPieceType, dispatchRoutingUnit, sewingDispatches]);

  const executeDispatchSubmit = async (
    allowOverLimit: boolean,
    overrideOpts?: {
      overrideAccessoriesGate: boolean;
      confirmModelCode: string;
      overrideReason: string;
    }
  ) => {
    if (submitLockRef.current || isDispatchSubmitting) return;
    if (!pendingDispatchReqIdRef.current) {
      pendingDispatchReqIdRef.current = makeIdempotentRequestId('sew-disp');
    }
    pendingOverLimitFlagRef.current = allowOverLimit;
    const reqId = pendingDispatchReqIdRef.current;
    submitLockRef.current = true;
    setIsDispatchSubmitting(true);
    let ok = false;
    try {
      ok = await dispatchModelToSewing({
        modelId: selectedModelId,
        clientId: reqId,
        workshopName: resolvedWorkshopName,
        piecesCount: piecesCount,
        expectedDeliveryDate: expectedDeliveryDate,
        pieceType: dispatchPieceType,
        pieceLabel: dispatchPieceLabel,
        routingGroupId: dispatchRoutingUnit?.routing_group_id ?? null,
        routingPieceId: dispatchRoutingUnit?.routing_piece_id ?? null,
        // يظهر ويُرسل فقط لمن يملك صلاحية تعديل أسعار المكن.
        costPerPiece: canEditSewingPrices() ? Math.max(0, parseFloat(sewingCost) || 0) : undefined,
        notes: allowSewingNotes ? dispatchNotes.trim() : '',
        allowOverLimit,
        ...(overrideOpts
          ? {
              overrideAccessoriesGate: overrideOpts.overrideAccessoriesGate,
              confirmModelCode: overrideOpts.confirmModelCode,
              overrideReason: overrideOpts.overrideReason
            }
          : {}),
        onAccessoriesGateBlocked: (payload) => {
          setAccGateModal({
            modelId: selectedModelId,
            modelCode: payload.model_code || models.find((m) => m.id === selectedModelId)?.model_code || '',
            detail: payload.detail,
            accessoriesSummary: payload.accessories_summary || []
          });
        }
      });
    } finally {
      submitLockRef.current = false;
      setIsDispatchSubmitting(false);
    }

    if (ok) {
      pendingDispatchReqIdRef.current = null;
      setOverLimitConfirm(null);
      setAccGateModal(null);
      setShowDispatchModal(false);
      setSelectedModelId('');
      setDispatchRoutingUnit(null);
      setWorkshopSelection('');
      setCustomWorkshopName('');
      setPiecesCount(0);
      setExpectedDeliveryDate('');
      setSewingCost('');
      setDispatchNotes('');
    }
  };

  const handleSubmitDispatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitLockRef.current || isDispatchSubmitting) return;
    if (!selectedModelId || !resolvedWorkshopName || piecesCount <= 0 || !expectedDeliveryDate) {
      alert('يرجى ملء جميع الحقول المطلوبة وتحديد اسم الورشة وتاريخ الاستلام المتوقع');
      return;
    }

    const { partCut, alreadySent, available } = selectedDispatchLimits;
    if (partCut > 0 && alreadySent + piecesCount > partCut) {
      setOverLimitConfirm({
        partCut,
        alreadySent,
        available,
        requested: piecesCount,
        overBy: alreadySent + piecesCount - partCut
      });
      return;
    }

    await executeDispatchSubmit(false);
  };

  const handleReceive = (dispatch: SewingDispatch) => {
    setReceivingDispatch(dispatch);
    setReceiveNotes('');
  };

  const confirmReceiveFromSewing = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!receivingDispatch || isReceivingSubmitting) return;
    setIsReceivingSubmitting(true);
    try {
      const m = models.find(mod => mod.id === receivingDispatch.model_id);
      const code = m?.model_code || 'الموديل';
      const label = receivingDispatch.piece_label || getPartLabel(receivingDispatch.piece_type || 'shirt');
      const finalNotes = allowSewingNotes ? receiveNotes.trim() : '';

      receiveModelFromSewing(
        receivingDispatch.id,
        receivingDispatch.model_id,
        finalNotes || undefined,
        undefined,
        true
      );
      logAction(
        'قسم المكن',
        `تسجيل استلام تشغيلة خياطة [${label}] موديل ${code} من ورشة ${receivingDispatch.workshop_name} (تحويل للعد بعد المكن)${finalNotes ? ` — ملاحظات: ${finalNotes}` : ''}`
      );
      setReceivingDispatch(null);
      setReceiveNotes('');
    } finally {
      setIsReceivingSubmitting(false);
    }
  };

  /** صرف إكسسوار إضافي لورشة الخياطة (بدل فاقد/تالف أو احتياج زائد). */
  const handleExtraAccessoryDispense = (e: React.FormEvent) => {
    e.preventDefault();
    if (!extraAccessoryDispatch || !extraAccessoryId) {
      alert('اختر صنف الإكسسوار المطلوب صرفه');
      return;
    }
    const qty = Math.round((Number(extraAccessoryQty) || 0) * 1000) / 1000;
    if (qty <= 0) {
      alert('أدخل كمية صرف أكبر من صفر');
      return;
    }
    const item = accessoryItems.find((it) => it.id === extraAccessoryId);
    if (!item) {
      alert('الصنف غير موجود في مخزن الإكسسوارات');
      return;
    }
    const m = models.find((mod) => mod.id === extraAccessoryDispatch.model_id);
    const label =
      extraAccessoryDispatch.piece_label ||
      getPartLabel(extraAccessoryDispatch.piece_type || 'shirt');
    const notes = `صرف إضافي لورشة المكن: ${extraAccessoryDispatch.workshop_name} — موديل ${
      m?.model_code || ''
    } — قطعة ${label}`;

    const result = recordAccessoryTransaction({
      accessoryId: extraAccessoryId,
      operation: 'deduct',
      amount: qty,
      modelCodeRef: m?.model_code,
      notes
    });
    if (!result.success) {
      alert(result.message);
      return;
    }
    logAction(
      'قسم المكن',
      `صرف إكسسوار إضافي (${item.name} × ${qty} ${item.unit || ''}) لورشة ${extraAccessoryDispatch.workshop_name} — موديل ${m?.model_code || ''}`
    );
    setExtraAccessoryDispatch(null);
    setExtraAccessoryId('');
    setExtraAccessoryQty(1);
  };

  // Helper to compute date diff badge
  const getDateStatusBadge = (expectedDateStr?: string, status?: string) => {
    if (!expectedDateStr) return null;
    if (status === 'تم الاستلام') {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
          <CheckCircle className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
          تم الاستلام بالفرز
        </span>
      );
    }

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const target = new Date(expectedDateStr);
    target.setHours(0, 0, 0, 0);
    const diffDays = Math.round((target.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));

    if (diffDays < 0) {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-extrabold bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60 animate-pulse">
          <AlertTriangle className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400" />
          متأخر {Math.abs(diffDays)} يوم عن الموعد!
        </span>
      );
    }
    if (diffDays === 0) {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-extrabold bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60">
          <Clock className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
          موعد الاستلام اليوم
        </span>
      );
    }
    if (diffDays === 1) {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800/60">
          <Calendar className="w-3 h-3 text-blue-600 dark:text-blue-400" />
          موعد الاستلام غداً
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
        <Calendar className="w-3 h-3 text-slate-400 dark:text-slate-500" />
        متبقي {diffDays} أيام ({expectedDateStr})
      </span>
    );
  };

  // الموديل الخاص بنافذة أمر التشغيل المفتوحة
  const printTargetModel = printTarget
    ? models.find((model) => model.id === printTarget.modelId) || null
    : null;

  return (
    <div className="space-y-6 min-w-0 overflow-x-hidden animate-in fade-in duration-200">
      {/* Header — Two-Row Standard Page Header */}
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0">
            <h2 className="text-2xl font-black text-slate-900 dark:text-slate-100 tracking-tight flex items-center gap-2">
              <Scissors className="w-7 h-7 text-indigo-600 dark:text-indigo-400 shrink-0" />
              <span>قسم المكن وخطوط الخياطة</span>
            </h2>
            <p className="text-slate-600 dark:text-slate-400 text-sm mt-0.5">
              مسارات مستقلة لخياطة التيشرت والبنطلون، تحديد ورش ومواعيد استلام منفصلة لكل قطعة، وطباعة أوراق التشغيل بأبعاد صور كاملة بدون أي قص.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0 max-w-full">
            <button
              type="button"
              onClick={exportSewingDispatchesCsv}
              className="flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shadow-sm transition cursor-pointer shrink-0"
            >
              <span>📊 تصدير Excel</span>
            </button>
          </div>
        </div>

        {/* Search & Piece Filter Bar */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-3 shadow-sm flex flex-wrap items-center gap-3">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="w-4 h-4 text-slate-400 dark:text-slate-500 absolute start-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="بحث برقم الموديل أو اسم الورشة..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full ps-9 pe-4 py-2 bg-white dark:bg-slate-800/80 border border-slate-300 dark:border-slate-700 rounded-xl text-xs font-semibold text-slate-900 dark:text-slate-100 placeholder-slate-400 dark:placeholder-slate-500 focus:outline-hidden focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition shadow-xs"
            />
          </div>

          <div className="flex items-center bg-slate-100 dark:bg-slate-800/80 p-1 rounded-xl border border-slate-200 dark:border-slate-700 shrink-0">
            <button
              onClick={() => setPieceFilter('all')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                pieceFilter === 'all'
                  ? 'bg-white dark:bg-slate-900 text-indigo-700 dark:text-indigo-300 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              الكل
            </button>
            <button
              onClick={() => setPieceFilter('shirt')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                pieceFilter === 'shirt'
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              تيشرت
            </button>
            <button
              onClick={() => setPieceFilter('pants')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                pieceFilter === 'pants'
                  ? 'bg-emerald-600 text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              بنطلون
            </button>
          </div>

          <SortBySelect
            value={sortBy}
            onChange={(v) => setSortBy(v as SewingSortKey)}
            options={SEWING_SORT_OPTIONS}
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
            tone="emerald"
          />
        </div>

        <AdvancedFilterFunnelPanel
          open={funnelOpen}
          value={funnelFilter}
          onChange={setFunnelFilter}
          facilityLabel="ورشة المكن"
          facilityOptions={sewingFunnelFacilityOptions}
          pieceOptions={sewingPieceOptions}
          factories={factories}
          modelTypes={sewingModelTypes}
        />
      </div>

      {/* Top Stat Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
        <div className="bg-white dark:bg-slate-900 p-5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between">
          <div>
            <p className="text-xs font-bold text-slate-500 dark:text-slate-400 mb-1">قطع جاهزة للمكن</p>
            <h3 className="text-2xl font-black text-slate-900 dark:text-slate-100">{readyPartCards.length}</h3>
            <span className="text-[11px] text-emerald-600 dark:text-emerald-400 font-semibold mt-1 inline-block">
              {readyModels.length} موديل — كل قطعة مسار عمل مستقل
            </span>
          </div>
          <div className="w-12 h-12 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
            <Layers className="w-6 h-6" />
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 p-5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between">
          <div>
            <p className="text-xs font-bold text-slate-500 dark:text-slate-400 mb-1">تشغيلات قيد الخياطة</p>
            <h3 className="text-2xl font-black text-slate-900 dark:text-slate-100">{activeDispatches.length}</h3>
            <span className="text-[11px] text-indigo-600 dark:text-indigo-400 font-semibold mt-1 inline-block">تشغيلة بورش الخياطة</span>
          </div>
          <div className="w-12 h-12 rounded-2xl bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600 dark:text-indigo-400 flex items-center justify-center">
            <Truck className="w-6 h-6" />
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 p-5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between">
          <div>
            <p className="text-xs font-bold text-slate-500 dark:text-slate-400 mb-1">إجمالي القطع بالمكن</p>
            <h3 className="text-2xl font-black text-slate-900 dark:text-slate-100">
              {activeDispatches.reduce((acc, d) => acc + getRemainingPieces(d), 0).toLocaleString('en-US')}
            </h3>
            <span className="text-[11px] text-slate-500 dark:text-slate-400 font-semibold mt-1 inline-block">قطعة متبقية بالورش</span>
          </div>
          <div className="w-12 h-12 rounded-2xl bg-blue-50 dark:bg-blue-950/40 text-blue-600 dark:text-blue-400 flex items-center justify-center">
            <Shirt className="w-6 h-6" />
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 p-5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between">
          <div>
            <p className="text-xs font-bold text-slate-500 dark:text-slate-400 mb-1">المحطة التالية بعد الاستلام</p>
            <h3 className="text-lg font-black text-slate-900 dark:text-slate-100">العد بعد المكن</h3>
            <span className="text-[11px] text-purple-600 dark:text-purple-400 font-semibold mt-1 inline-block">الفرز والكنترول QC</span>
          </div>
          <div className="w-12 h-12 rounded-2xl bg-purple-50 dark:bg-purple-950/40 text-purple-600 dark:text-purple-400 flex items-center justify-center">
            <CheckCircle className="w-6 h-6" />
          </div>
        </div>
      </div>

      {/* SECTION 1: Ready Models — hidden exclusively when viewing previous/completed models */}
      {!effectiveShowCompleted && (
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 sm:p-6 shadow-sm space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-3 border-b border-slate-100 dark:border-slate-800">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="px-3 py-1 rounded-full text-xs font-black bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60">
                القطع الجاهزة للمكن ({filteredReadyPartCards.length}) — بطاقة مستقلة لكل قطعة (تيشرت / بنطلون / جاكيت)
              </span>
              <span className="text-slate-500 dark:text-slate-400 text-xs">
                (استقلالية كاملة لكل قطعة في تحديد اسم ورشة المكن وتاريخ الاستلام المتوقع)
              </span>
            </div>
            <h3 className="text-base font-black text-slate-900 dark:text-slate-100 mt-1.5">
              اختر خط القطعة (تيشرت أو بنطلون) لتسجيل خروجه إلى ورشة الخياطة الخاصة به
            </h3>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {filteredReadyPartCards.length > 0 ? (
            filteredReadyPartCards
              .map(({ model: m, part, routingUnit }) => {
                const style = PART_CARD_STYLES[part] || PART_CARD_STYLES.shirt;
                if (routingUnit) {
                  const pieces = Math.max(
                    0,
                    Number(routingUnit.remaining_quantity || routingUnit.available_quantity || 0)
                  );
                  return {
                    id: `${m.id}-${routingUnit.unit_key}`,
                    model: m,
                    pieceType: part,
                    pieceLabel: routingUnit.name,
                    routingUnit,
                    accentColor: style.accentColor,
                    badgeColor: routingUnit.unit_type === 'group' ? 'bg-indigo-600 text-white' : style.badgeColor,
                    button: style.button,
                    pieces
                  };
                }
                const isShirt = part === 'shirt';
                const isPants = part === 'pants';
                const prevPieces = isShirt
                  ? m.sewing_shirt_pieces
                  : isPants
                  ? m.sewing_pants_pieces
                  : 0;
                const partDispatches = sewingDispatches.filter(
                  (d) => d.model_id === m.id && (d.piece_type || 'shirt') === part
                );
                const alreadySent = partDispatches.reduce(
                  (sum, d) => sum + (Number(d.pieces_count) || 0),
                  0
                );
                const basePieces =
                  Number(prevPieces) || resolvePartSewingFallbackCount(m, part, qcRecords);
                const pieces = alreadySent > 0 ? Math.max(0, basePieces - alreadySent) : basePieces;

                return {
                  id: `${m.id}-${part}`,
                  model: m,
                  pieceType: part,
                  pieceLabel: getPartLabel(part),
                  routingUnit: undefined as ModelRoutingSewingReadyUnit | undefined,
                  accentColor: style.accentColor,
                  badgeColor: style.badgeColor,
                  button: style.button,
                  pieces
                };
              })
              .map((item) => (
              <div
                key={item.id}
                className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-indigo-300 dark:hover:border-indigo-500/50 rounded-2xl p-4 flex flex-col justify-between transition group shadow-sm"
              >
                <div>
                  {/* Top Bar with Badge */}
                  <div className="flex items-center justify-between gap-2 mb-3">
                    <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-black ${item.badgeColor}`}>
                      {item.routingUnit?.unit_type === 'group' ? '🔗' : PART_EMOJI[item.pieceType]} {item.pieceLabel}
                    </span>
                    <div className="flex items-center gap-1">
                      {accessories.some((a) => a.model_id === item.model.id) && (
                        <button
                          onClick={() => handlePrintAccessoryPermit(item.model.id)}
                          className="p-1.5 rounded-lg bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 transition cursor-pointer"
                          title="طباعة إذن صرف إكسسوارات الموديل (A4)"
                        >
                          <ClipboardList className="w-3.5 h-3.5" />
                        </button>
                      )}
                      <button
                        onClick={() => setPrintTarget({ modelId: item.model.id, tab: item.pieceType })}
                        className="px-2 py-1 rounded-lg bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-700 transition text-xs cursor-pointer flex items-center gap-1"
                        title="طباعة ورقة التشغيل الفردية لهذه القطعة"
                      >
                        <Printer className="w-3.5 h-3.5" />
                        <span className="text-[10px] font-bold">طباعة الورقة</span>
                      </button>
                    </div>
                  </div>

                  {/* Converged Group Pieces Badge */}
                  {item.routingUnit?.unit_type === 'group' && item.routingUnit.piece_names.length > 0 && (
                    <div className="mb-2.5 flex flex-wrap items-center gap-1.5">
                      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg text-[10px] font-black bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60">
                        <span>✅ تجمّعت:</span>
                        <span>{item.routingUnit.piece_names.join(' + ')}</span>
                      </span>
                    </div>
                  )}

                  {/* Thumbnail and Info */}
                  <div className="flex items-center gap-3 mb-3">
                    <div className="w-14 h-14 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 p-1 shrink-0 overflow-hidden flex items-center justify-center">
                      <ZoomableImage
                        src={item.model.image}
                        alt={item.model.model_code}
                        downloadName={`${item.model.model_code}.jpg`}
                        className="w-full h-full object-contain"
                      />
                    </div>
                    <div className="min-w-0 flex-grow">
                      <h4 className="font-black text-sm text-slate-900 dark:text-slate-100 truncate">
                        موديل: {item.model.model_code}
                      </h4>
                      {item.model.model_type && (
                        <span className="inline-block mt-0.5 px-2 py-0.5 rounded-md text-[10px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 truncate max-w-full">
                          {item.model.model_type}
                        </span>
                      )}
                      <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
                        العدد الجاهز:{' '}
                        <strong className="text-indigo-700 dark:text-indigo-400 font-black tabular-nums">
                          {item.pieces.toLocaleString('en-US')} ق
                        </strong>
                      </p>
                    </div>
                  </div>

                  {/* Ready Status Info */}
                  <div className="bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-xl p-2.5 mb-3 text-xs space-y-1">
                    <div className="text-slate-600 dark:text-slate-300 text-[11px] flex items-center gap-1.5">
                      <Clock className="w-3.5 h-3.5 text-amber-500 dark:text-amber-400 shrink-0" />
                      <span>بانتظار تحديد ورشة {item.pieceLabel} للتسليم</span>
                    </div>
                  </div>
                </div>

                {/* Actions: Dispatch ONLY — post-dispatch actions live exclusively in the active dispatches table below */}
                <div className="pt-3 border-t border-slate-100 dark:border-slate-800">
                  <button
                    onClick={() => openDispatchModal(item.model, item.pieceType, item.routingUnit)}
                    className={`w-full py-2 px-3 rounded-xl font-black text-xs transition flex items-center justify-center gap-1.5 shadow-xs cursor-pointer ${
                      item.button || 'bg-indigo-600 hover:bg-indigo-700 text-white'
                    }`}
                  >
                    <Scissors className="w-3.5 h-3.5" />
                    <span>إرسال ورشة {item.pieceLabel}</span>
                  </button>
                </div>
              </div>
            ))
          ) : (
            <div className="col-span-full rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-800/30 p-8 text-center">
              <p className="text-slate-500 dark:text-slate-400 text-xs font-semibold">
                لا توجد قطع بانتظار الإرسال إلى ورش المكن حالياً. كل القطع إما بالورش (بالجدول أدناه) أو بمراحل أخرى.
              </p>
            </div>
          )}
        </div>

        {/* Compact Waiting Groups Section (Dynamic Routing Convergence) */}
        {waitingSewingGroups.length > 0 && (
          <div className="mt-4 pt-4 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-xs font-black text-amber-800 dark:text-amber-300 flex items-center gap-1.5">
                <Clock className="w-4 h-4 text-amber-500 shrink-0" />
                <span>مجموعات بانتظار اكتمال أجزائها للمكن ({waitingSewingGroups.length})</span>
              </h4>
              <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400">
                لا يظهر كارت المجموعة في المكن إلا بعد وصول جميع أجزائها
              </span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              {waitingSewingGroups.map(({ model: wm, group }) => (
                <div
                  key={`${wm.id}-wait-${group.routing_group_id}`}
                  className="rounded-xl border border-amber-200 dark:border-amber-800/60 bg-amber-50/60 dark:bg-amber-950/25 px-3.5 py-2.5 text-xs flex flex-col gap-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-black text-slate-900 dark:text-slate-100">
                      موديل {wm.model_code} — <span className="text-indigo-700 dark:text-indigo-300">{group.name}</span>
                    </span>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-amber-100 dark:bg-amber-900/60 text-amber-800 dark:text-amber-200 border border-amber-200 dark:border-amber-700">
                      {group.ready_pieces_count} / {group.total_pieces_count} جاهز
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    {group.ready_pieces.map((rp) => (
                      <span
                        key={rp.piece_id}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60 font-bold"
                      >
                        ✅ {rp.name} جاهز
                      </span>
                    ))}
                    {group.pending_pieces.map((pp) => (
                      <span
                        key={pp.piece_id}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-white dark:bg-slate-900 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60 font-bold"
                      >
                        ⏳ {pp.name} في {pp.current_step_label}
                      </span>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
      )}

      {/* SECTION 1.b: Ended parts (exclusive view when "الموديلات السابقة" is ON) */}
      {effectiveShowCompleted && (
        <div className="bg-slate-50/70 dark:bg-slate-900/60 rounded-2xl p-6 border-2 border-dashed border-slate-300 dark:border-slate-700 shadow-xs space-y-4">
          <div className="flex items-center justify-between gap-3">
            <h3 className="font-extrabold text-slate-800 dark:text-slate-200 text-sm flex items-center gap-2">
              <Layers className="w-4 h-4 text-slate-500 dark:text-slate-400" />
              <span>الموديلات السابقة / المنتهية من قسم المكن ({filteredEndedPartCards.length}):</span>
            </h3>
            <span className="text-[11px] text-slate-500 dark:text-slate-400 font-normal">
              (تم تحويلها مسبقاً — إعادة الإرسال معطلة)
            </span>
          </div>

          {filteredEndedPartCards.length > 0 ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
              {filteredEndedPartCards
                .map(({ model: m, part, customLabel, customStageLabel }, idx) => {
                  const stage = getPartStages(m.id)[part] || 'cutting';
                  const stageTitle = customStageLabel || PART_STAGE_LABELS[stage as PartStage];
                  return (
                    <div
                      key={`${m.id}-${customLabel || part}-${idx}`}
                      className="bg-white dark:bg-slate-900 rounded-2xl border-2 border-dashed border-slate-300 dark:border-slate-700 p-4 flex flex-col gap-3 shadow-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-slate-600 dark:bg-slate-700 text-white">
                          {customLabel ? `🔗 ${customLabel}` : `${PART_EMOJI[part]} ${getPartLabel(part)}`}
                        </span>
                        <button
                          onClick={() => setPrintTarget({ modelId: m.id, tab: part })}
                          className="p-1.5 rounded-lg bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 transition cursor-pointer"
                          title="طباعة ورقة التشغيل الفردية لهذه القطعة"
                        >
                          <Printer className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      <div className="flex items-center gap-3">
                        <div className="w-12 h-12 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 p-1 shrink-0 overflow-hidden flex items-center justify-center">
                          <ZoomableImage
                            src={m.image}
                            alt={m.model_code}
                            downloadName={`${m.model_code}.jpg`}
                            className="w-full h-full object-contain grayscale-[55%] opacity-90"
                          />
                        </div>
                        <div className="min-w-0 flex-grow">
                          <h4 className="font-black text-sm text-slate-800 dark:text-slate-200 truncate">
                            موديل: {m.model_code}
                          </h4>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400">
                            المرحلة الحالية:{' '}
                            <strong className="text-slate-700 dark:text-slate-200">
                              {stageTitle}
                            </strong>
                          </p>
                        </div>
                      </div>

                      <EndedModelBadge currentStage={stageTitle} />

                      <div className="w-full py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border border-slate-200 dark:border-slate-700 font-bold text-[11px] text-center cursor-not-allowed">
                        <span>🔒 تم الانتهاء وخرج بالفعل من هذه المرحلة</span>
                        <Lock className="w-3.5 h-3.5 inline ms-1" />
                      </div>
                    </div>
                  );
                })}
            </div>
          ) : (
            <p className="text-center text-slate-500 dark:text-slate-400 text-xs py-4">
              لا توجد قطع منتهية من قسم المكن حالياً.
            </p>
          )}
        </div>
      )}

      {/* SECTION 2: Sewing Dispatches Table (Active vs Previous exclusively) */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
        <div className="p-6 border-b border-slate-200 dark:border-slate-800 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Truck className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
              <h3 className="font-extrabold text-base text-slate-900 dark:text-slate-100">
                {effectiveShowCompleted
                  ? 'سجل تشغيلات المكن السابقة (المستلمة)'
                  : 'سجل تشغيلات ورش المكن النشطة'}
              </h3>
            </div>
            <span className="text-xs text-slate-500 dark:text-slate-400 font-semibold">
              المعروض: {toLatinDigits(opsFilteredDispatches.length)} من {toLatinDigits(visibleDispatches.length)}
            </span>
          </div>
          <OperationsLogFilterBar
            value={opsLogFilter}
            onChange={setOpsLogFilter}
            totalCount={visibleDispatches.length}
            filteredCount={opsFilteredDispatches.length}
            facilityMode="workshop"
            facilityOptions={opsFacilityOptions}
            pieceOptions={opsPieceOptions}
            factories={factories}
            placeholder="بحث بكود الموديل أو اسم الورشة أو الملاحظات..."
          />
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs text-start">
            <thead className="bg-slate-50 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 font-bold border-b border-slate-200 dark:border-slate-700">
              <tr>
                <th className="px-6 py-3.5">الموديل وصورته</th>
                <th className="px-6 py-3.5 text-center">القطعة المستهدفة</th>
                <th className="px-6 py-3.5">اسم ورشة المكن / الخياطة</th>
                <th className="px-6 py-3.5 text-center">القطع المرسلة</th>
                {canViewSewingPrices() && (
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
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {opsFilteredDispatches.length > 0 ? (
                opsFilteredDispatches.map((disp) => {
                  const m = models.find((model) => model.id === disp.model_id);
                  const isShirt = disp.piece_type === 'shirt';
                  const totalPieces = Math.max(0, Number(disp.pieces_count || 0));
                  const receivedPieces = Math.max(0, Number(disp.received_pieces || 0));
                  const remainingPieces = Math.max(0, totalPieces - receivedPieces);
                  const progressPct =
                    totalPieces > 0 ? Math.min(100, Math.round((receivedPieces / totalPieces) * 100)) : 0;

                  return (
                    <tr key={disp.id} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition">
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
                            <span className="block text-slate-900 dark:text-slate-100 font-extrabold text-sm">{m?.model_code || '—'}</span>
                            <span className="text-[11px] text-slate-500 dark:text-slate-400">{m?.model_type || 'ملابس جاهزة'}</span>
                            {m?.entered_sewing_without_accessories_confirmation && !m?.accessories_ready_for_sewing && (
                              <span
                                title={`دخل بدون تأكيد الإكسسوارات${
                                  m.sewing_accessories_override_by ? ` • بواسطة: ${m.sewing_accessories_override_by}` : ''
                                }${m.sewing_accessories_override_reason ? ` • السبب: ${m.sewing_accessories_override_reason}` : ''}`}
                                className="mt-1 inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-600/60 text-[10px] font-black"
                              >
                                ⚠️ دخل بدون تأكيد الإكسسوارات
                              </span>
                            )}
                          </div>
                        </div>
                      </td>

                      <td className="px-6 py-4 text-center">
                        <div className="inline-flex flex-col items-center gap-1">
                          <span
                            className={`inline-flex items-center gap-1 px-3 py-1 rounded-full text-xs font-black ${
                              disp.routing_group_id
                                ? 'bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60'
                                : isShirt
                                ? 'bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800/60'
                                : disp.piece_type === 'jacket'
                                ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60'
                                : disp.piece_type === 'single'
                                ? 'bg-purple-50 dark:bg-purple-950/40 text-purple-700 dark:text-purple-300 border border-purple-200 dark:border-purple-800/60'
                                : 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60'
                            }`}
                          >
                            {disp.routing_group_id ? '🔗 ' : ''}
                            {disp.routing_group_name || disp.routing_piece_name || disp.piece_label || getPartLabel(disp.piece_type || 'shirt')}
                          </span>
                          {disp.routing_group_id && (
                            <span className="text-[10px] font-bold text-indigo-600 dark:text-indigo-400">
                              مجموعة خط سير
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="px-6 py-4 font-extrabold text-slate-800 dark:text-slate-200">
                        <div className="flex items-center gap-1.5">
                          <Scissors className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                          <span>{disp.workshop_name}</span>
                        </div>
                        {disp.notes && (
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 font-normal mt-0.5 max-w-xs truncate">
                            {disp.notes}
                          </p>
                        )}
                      </td>

                      <td className="px-6 py-4 text-center font-black text-slate-900 dark:text-slate-100 text-sm">
                        <div>{totalPieces.toLocaleString('en-US')} ق</div>
                        <div className="mt-1.5 w-28 mx-auto">
                          <div className="h-1.5 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                            <div
                              className={`h-full rounded-full ${
                                remainingPieces === 0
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
                            <span className={remainingPieces > 0 ? 'text-amber-700 dark:text-amber-400' : 'text-slate-400 dark:text-slate-500'}>
                              متبقي {remainingPieces.toLocaleString('en-US')}
                            </span>
                          </div>
                        </div>
                        {disp.status === 'استلام جزئي' && (
                          <span className="mt-1 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60">
                            <Clock className="w-3 h-3" />
                            استلام جزئي
                          </span>
                        )}
                      </td>

                      {canViewSewingPrices() && (
                        <>
                          <td className="px-6 py-4 text-center font-mono font-bold text-slate-700 dark:text-slate-300">
                            {disp.cost_per_piece ? `${disp.cost_per_piece} ج.م` : '—'}
                          </td>
                          <td className="px-6 py-4 text-center font-mono font-black text-emerald-700 dark:text-emerald-400">
                            {disp.total_cost
                              ? `${Number(disp.total_cost).toLocaleString('en-US')} ج.م`
                              : '—'}
                          </td>
                        </>
                      )}

                      <td className="px-6 py-4 text-center text-slate-500 dark:text-slate-400 font-mono text-[11px]">
                        {disp.dispatched_at}
                      </td>

                      <td className="px-6 py-4 text-center font-mono font-bold text-slate-800 dark:text-slate-200">
                        <div>{disp.expected_delivery_date || 'غير محدد'}</div>
                        {disp.received_at && (
                          <div className="mt-1 text-[10px] font-bold text-emerald-700 dark:text-emerald-400">
                            استلم: {disp.received_at}
                          </div>
                        )}
                      </td>

                      <td className="px-6 py-4 text-center">
                        {getDateStatusBadge(disp.expected_delivery_date, disp.status)}
                      </td>

                      <td className="px-6 py-4 text-center">
                        <div className="flex items-center justify-center gap-2">
                          {disp.status !== 'تم الاستلام' ? (
                            <button
                              onClick={() => handleReceive(disp)}
                              className="px-3 py-1.5 rounded-xl font-bold text-xs shadow-xs transition flex items-center gap-1 cursor-pointer bg-emerald-600 hover:bg-emerald-700 text-white"
                              title="تسجيل وقت الاستلام وتوجيهها للعد بعد المكن"
                            >
                              <CheckCircle className="w-3.5 h-3.5" />
                              <span>استلام</span>
                            </button>
                          ) : (
                            <span className="text-emerald-700 dark:text-emerald-400 font-bold text-xs flex items-center gap-1">
                              <CheckCircle className="w-3.5 h-3.5" />
                              <span>تم</span>
                            </span>
                          )}

                          <button
                            onClick={() => {
                              setExtraAccessoryDispatch(disp);
                              setExtraAccessoryId('');
                              setExtraAccessoryQty(1);
                            }}
                            className="p-1.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 hover:bg-amber-100 dark:hover:bg-amber-900/50 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60 transition cursor-pointer"
                            title="صرف إكسسوار إضافي للورشة (بدل فاقد/تالف)"
                          >
                            <PackagePlus className="w-4 h-4" />
                          </button>

                          {m && (
                            <button
                              onClick={() =>
                                setPrintTarget({ modelId: m.id, tab: disp.piece_type || 'shirt' })
                              }
                              className="p-1.5 rounded-xl bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-700 transition cursor-pointer"
                              title="طباعة ورقة التشغيل الخاصة بهذه القطعة"
                            >
                              <Printer className="w-4 h-4" />
                            </button>
                          )}

                          {disp.workshop_name && (() => {
                            const existingEv = workshopEvaluations.find(
                              (ev) => ev.sewing_dispatch_id === disp.id && ev.stage === 'sewing'
                            ) || null;
                            const matchedW = workshops.find((w) => w.name === disp.workshop_name);
                            return (
                              <button
                                type="button"
                                onClick={() =>
                                  setEvalTarget({
                                    workshopId: matchedW?.id,
                                    workshopName: disp.workshop_name,
                                    stage: 'sewing',
                                    modelId: disp.model_id,
                                    modelCode: m?.model_code || '—',
                                    sewingDispatchId: disp.id,
                                    expectedDate: disp.expected_delivery_date,
                                    actualDate: disp.received_at,
                                    existing: existingEv
                                  })
                                }
                                className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl font-bold text-xs border transition cursor-pointer whitespace-nowrap ${
                                  existingEv
                                    ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border-amber-300 dark:border-amber-700 hover:bg-amber-200 dark:hover:bg-amber-900/60'
                                    : 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800/60 hover:bg-amber-100 dark:hover:bg-amber-900/50'
                                }`}
                                title={existingEv ? 'تعديل تقييم ورشة المكن' : 'تقييم ورشة المكن'}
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
                  <td colSpan={canViewSewingPrices() ? 10 : 8} className="px-6 py-8 text-center text-slate-400 dark:text-slate-500">
                    لا توجد تشغيلات مسجلة تطابق البحث المحدد.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* DISPATCH TO SEWING MODAL */}
      {showDispatchModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 dark:bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl w-[95vw] sm:w-full max-w-lg max-h-[90vh] overflow-y-auto p-4 sm:p-6 shadow-2xl border border-slate-200 dark:border-slate-800 animate-in fade-in zoom-in-95">
            <div className="flex items-center justify-between pb-4 border-b border-slate-200 dark:border-slate-800">
              <div className="flex items-center gap-2.5">
                <div className={`w-9 h-9 rounded-2xl flex items-center justify-center text-white font-bold ${
                  PART_CARD_STYLES[dispatchPieceType]?.badgeColor || 'bg-indigo-600'
                }`}>
                  <Scissors className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-black text-slate-900 dark:text-slate-100 text-base">
                    تسجيل خروج لورشة الخياطة — [{dispatchPieceLabel}]
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    تحديد اسم ورشة المكن وتاريخ الاستلام المتوقع المستهدف
                  </p>
                </div>
              </div>
              <button
                onClick={() => setShowDispatchModal(false)}
                className="w-8 h-8 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-700 hover:text-slate-700 dark:hover:text-slate-200 flex items-center justify-center cursor-pointer transition"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSubmitDispatch} className="space-y-4 mt-4">
              {/* Piece Selection toggle inside modal */}
              <div>
                <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                  {dispatchRoutingUnit
                    ? dispatchRoutingUnit.unit_type === 'group'
                      ? 'المجموعة المجمّعة المستهدفة للخياطة'
                      : 'القطعة المستهدفة للخياطة'
                    : 'القطعة المستهدفة للخياطة *'}
                </label>
                {dispatchRoutingUnit ? (
                  <div className="rounded-xl border border-indigo-200 dark:border-indigo-800/60 bg-indigo-50/70 dark:bg-indigo-950/40 p-3 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="px-2.5 py-1 rounded-lg bg-indigo-600 text-white text-xs font-black">
                        {dispatchRoutingUnit.unit_type === 'group' ? '🔗 ' : ''}
                        {dispatchRoutingUnit.name}
                      </span>
                      {dispatchRoutingUnit.unit_type === 'group' && dispatchRoutingUnit.piece_names.length > 0 && (
                        <span className="text-[11px] font-bold text-emerald-700 dark:text-emerald-300">
                          تجمّعت: {dispatchRoutingUnit.piece_names.join(' + ')}
                        </span>
                      )}
                    </div>
                    <span className="text-[11px] font-bold text-indigo-800 dark:text-indigo-200">
                      المتاح: {dispatchRoutingUnit.remaining_quantity.toLocaleString('en-US')} ق
                    </span>
                  </div>
                ) : (
                <div className="grid grid-cols-2 gap-2">
                  {(() => {
                    const dm = models.find((m) => m.id === selectedModelId);
                    const sewingParts = dm
                      ? getModelParts(dm.id).filter(
                          (part) => (getPartStages(dm.id)[part] || 'cutting') === 'sewing'
                        )
                      : [];
                    const parts: GarmentPart[] =
                      sewingParts.length > 0
                        ? sewingParts
                        : dm
                        ? getModelParts(dm.id)
                        : (['shirt', 'pants'] as GarmentPart[]);
                    return parts.map((part) => (
                      <button
                        key={part}
                        type="button"
                        onClick={() => {
                          setDispatchPieceType(part);
                          setDispatchPieceLabel(getPartLabel(part));
                        }}
                        className={`py-2 px-3 rounded-xl border text-xs font-bold transition flex items-center justify-center gap-1.5 cursor-pointer ${
                          dispatchPieceType === part
                            ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-800 dark:text-indigo-300 ring-2 ring-indigo-500/20'
                            : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700'
                        }`}
                      >
                        <Shirt className="w-4 h-4" />
                        <span>
                          {PART_EMOJI[part]} خط {getPartLabel(part)}
                        </span>
                      </button>
                    ));
                  })()}
                </div>
                )}
              </div>

              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <label className="block text-xs font-bold text-slate-600 dark:text-slate-300">
                    اسم ورشة المكن / الخياطة *
                  </label>
                  {selectedSewingWorkshop &&
                    (selectedSewingWorkshop.phone || selectedSewingWorkshop.whatsapp_group_link) && (
                      <button
                        type="button"
                        onClick={() =>
                          openWhatsAppOrder(
                            selectedSewingWorkshop.phone,
                            selectedSewingWorkshop.whatsapp_group_link,
                            buildSewingWhatsappMessage()
                          )
                        }
                        className="px-3 py-1.5 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold transition cursor-pointer"
                        title={
                          selectedSewingWorkshop.whatsapp_group_link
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
                  value={workshopSelection}
                  onChange={(e) => setWorkshopSelection(e.target.value)}
                  className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold bg-white dark:bg-slate-800/80 text-slate-900 dark:text-slate-100 focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500 focus:outline-hidden"
                >
                  <option value="">— اختر ورشة المكن / الخياطة —</option>
                  {sewingWorkshops.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name}
                    </option>
                  ))}
                  <option value="__custom__">أخرى / كتابة يدوية</option>
                </select>
                {workshopSelection === '__custom__' && (
                  <input
                    type="text"
                    required
                    placeholder="اكتب اسم ورشة المكن / الخياطة يدوياً"
                    value={customWorkshopName}
                    onChange={(e) => setCustomWorkshopName(e.target.value)}
                    className="mt-2 w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-slate-900 dark:text-slate-100 placeholder-slate-400 dark:placeholder-slate-500 text-xs font-bold focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500 focus:outline-hidden"
                  />
                )}
                {sewingWorkshops.length === 0 && (
                  <p className="mt-1.5 text-[11px] text-amber-600 dark:text-amber-400 font-bold">
                    لا توجد ورش خياطة مسجلة — أضفها من الإعدادات ← المقاسات والموردين والورش.
                  </p>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">عدد القطع المسلمة *</label>
                  <input
                    type="number"
                    required
                    min={1}
                    value={piecesCount}
                    onChange={(e) => setPiecesCount(parseInt(e.target.value) || 0)}
                    className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-slate-900 dark:text-slate-100 text-xs text-center font-bold focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500 focus:outline-hidden"
                  />
                  {selectedDispatchLimits.partCut > 0 && (
                    <p
                      className={`mt-1 text-[10px] font-bold ${
                        selectedDispatchLimits.alreadySent + piecesCount > selectedDispatchLimits.partCut
                          ? 'text-amber-700 dark:text-amber-400'
                          : 'text-slate-500 dark:text-slate-400'
                      }`}
                    >
                      المتاح من المقصوص: {selectedDispatchLimits.available.toLocaleString('en-US')} /{' '}
                      {selectedDispatchLimits.partCut.toLocaleString('en-US')} قطعة
                      {selectedDispatchLimits.alreadySent + piecesCount > selectedDispatchLimits.partCut
                        ? ` (زيادة +${(
                            selectedDispatchLimits.alreadySent +
                            piecesCount -
                            selectedDispatchLimits.partCut
                          ).toLocaleString('en-US')} — يتطلب تأكيداً إضافياً)`
                        : ''}
                    </p>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                    تاريخ الاستلام المتوقع من الورشة *
                  </label>
                  <input
                    type="date"
                    required
                    value={expectedDeliveryDate}
                    onChange={(e) => setExpectedDeliveryDate(e.target.value)}
                    className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-slate-900 dark:text-slate-100 text-xs font-mono font-bold focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500 focus:outline-hidden"
                  />
                </div>
              </div>

              {/* بيان إكسسوارات التشغيلة (المطلوب لكل قطعة × عدد القطع) */}
              <div className="rounded-2xl border border-indigo-200 dark:border-indigo-800/60 bg-indigo-50/60 dark:bg-indigo-950/30 p-3">
                <div className="flex items-center justify-between mb-2">
                  <div className="flex items-center gap-1.5 text-xs font-black text-indigo-900 dark:text-indigo-200">
                    <Package className="w-4 h-4" />
                    بيان إكسسوارات هذه التشغيلة
                  </div>
                  <span className="text-[10px] font-bold text-indigo-700 dark:text-indigo-300">
                    {dispatchPieceLabel} • {piecesCount || 0} قطعة
                  </span>
                </div>
                {dispatchManifest.length === 0 ? (
                  <p className="text-[11px] text-indigo-600 dark:text-indigo-400">
                    لا توجد إكسسوارات مسجلة لهذه القطعة في الموديل.
                  </p>
                ) : (
                  <ul className="space-y-1.5 max-h-40 overflow-y-auto">
                    {dispatchManifest.map((acc) => {
                      const required = Math.ceil(
                        Number(acc.piece_consumption || 1) * Math.max(0, piecesCount)
                      );
                      const stock = getAccessoryStock(acc);
                      const alreadyIssued = Boolean(acc.is_issued);
                      const short = !alreadyIssued && required > stock;
                      return (
                        <li
                          key={acc.id}
                          className="flex items-center justify-between gap-2 rounded-xl bg-white dark:bg-slate-900 border border-indigo-100 dark:border-indigo-900/60 px-2.5 py-1.5 text-[11px]"
                        >
                          <span className="font-bold text-slate-700 dark:text-slate-200 truncate">
                            {acc.accessory_name}
                            {acc.unit ? ` (${acc.unit})` : ''}
                          </span>
                          <span className="flex items-center gap-2 shrink-0 font-bold">
                            <span className="text-indigo-800 dark:text-indigo-300">
                              مطلوب: {required.toLocaleString('en-US')}
                            </span>
                            {alreadyIssued ? (
                              <span className="text-[9px] px-1.5 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60">
                                تم الصرف مسبقاً
                              </span>
                            ) : (
                              <>
                                <span className={short ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-600 dark:text-emerald-400'}>
                                  بالمخزن: {Number(stock).toLocaleString('en-US')}
                                </span>
                                {short && (
                                  <span className="text-[9px] px-1.5 py-0.5 rounded-full bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60">
                                    نقص
                                  </span>
                                )}
                              </>
                            )}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                )}
                <p className="mt-2 text-[10px] text-indigo-600 dark:text-indigo-400 font-normal">
                  تُصرف الإكسسوارات من مخزن الإكسسوارات مع التشغيلة. عند الحاجة لبدل فاقد/تالف استخدم زر
                  «صرف إكسسوار إضافي» في جدول التشغيلات.
                </p>
              </div>

              {/* سعر تشغيل القطعة: يظهر فقط لمن يملك صلاحية تعديل أسعار المكن */}
              {canEditSewingPrices() && (
                <div>
                  <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                    سعر تشغيل القطعة (ج.م)
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={sewingCost}
                    onChange={(e) => setSewingCost(e.target.value)}
                    placeholder="0.00"
                    className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-slate-900 dark:text-slate-100 placeholder-slate-400 dark:placeholder-slate-500 text-xs text-center font-bold focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500 focus:outline-hidden"
                  />
                  <p className="mt-1 text-[10px] text-slate-400 dark:text-slate-500">
                    يُحسب الإجمالي تلقائياً = السعر × عدد القطع المسلمة.
                  </p>
                </div>
              )}

              {/* Optional Sewing Notes gated by can_add_sewing_notes */}
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-xs font-bold text-slate-600 dark:text-slate-300">
                    ملاحظات التشغيل والورشة (اختياري)
                  </label>
                  {!allowSewingNotes && (
                    <span className="inline-flex items-center gap-1 text-[10px] font-bold text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 px-2 py-0.5 rounded-full border border-amber-200 dark:border-amber-800/60">
                      <Lock className="w-3 h-3" />
                      <span>يتطلب صلاحية تسجيل ملاحظات المكن</span>
                    </span>
                  )}
                </div>
                {allowSewingNotes ? (
                  <textarea
                    rows={2}
                    value={dispatchNotes}
                    onChange={(e) => setDispatchNotes(e.target.value)}
                    placeholder="أي تعليمات خاصة بالخياطة، السرفلة، المقاسات، أو الإكسسوارات..."
                    className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-slate-900 dark:text-slate-100 placeholder-slate-400 dark:placeholder-slate-500 text-xs focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500 focus:outline-hidden"
                  ></textarea>
                ) : (
                  <div className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 text-[11px] text-slate-500 dark:text-slate-400">
                    إدخال الملاحظات في قسم المكن غير مفعل لحسابك حالياً.
                  </div>
                )}
              </div>

              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowDispatchModal(false)}
                  className="px-4 py-2 rounded-xl text-xs font-bold bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={isDispatchSubmitting}
                  className="px-6 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs shadow-sm transition cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  {isDispatchSubmitting ? 'جاري الإرسال...' : 'تأكيد الإرسال للورشة'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* RECEIVE FROM SEWING MODAL (TIMESTAMP-ONLY — COUNTING & EVALUATION HAPPEN IN QC) */}
      {receivingDispatch && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 dark:bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4"
          onClick={() => setReceivingDispatch(null)}
        >
          <div
            className="bg-white dark:bg-slate-900 rounded-2xl w-[95vw] sm:w-full max-w-md max-h-[90vh] overflow-y-auto p-4 sm:p-6 shadow-2xl border border-slate-200 dark:border-slate-800 animate-in fade-in zoom-in-95"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-slate-200 dark:border-slate-800">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-2xl bg-emerald-600 text-white flex items-center justify-center">
                  <CheckCircle className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-black text-slate-900 dark:text-slate-100 text-base">
                    تسجيل استلام من ورشة المكن
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {models.find((mm) => mm.id === receivingDispatch.model_id)?.model_code || 'موديل'} •{' '}
                    ورشة {receivingDispatch.workshop_name} •{' '}
                    {receivingDispatch.piece_label || getPartLabel(receivingDispatch.piece_type || 'shirt')}
                  </p>
                </div>
              </div>
              <button
                onClick={() => setReceivingDispatch(null)}
                className="w-8 h-8 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-700 hover:text-slate-700 dark:hover:text-slate-200 flex items-center justify-center cursor-pointer transition"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={confirmReceiveFromSewing} className="space-y-4 mt-4">
              <div className="grid grid-cols-2 gap-2.5">
                <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 p-3">
                  <div className="text-[10px] font-bold text-slate-500 dark:text-slate-400">ورشة المكن</div>
                  <div className="text-xs font-black text-slate-900 dark:text-slate-100 truncate">
                    {receivingDispatch.workshop_name}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 p-3">
                  <div className="text-[10px] font-bold text-slate-500 dark:text-slate-400">العدد المرسل</div>
                  <div className="text-xs font-black text-slate-900 dark:text-slate-100">
                    {Number(receivingDispatch.pieces_count || 0).toLocaleString('en-US')} قطعة
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 p-3">
                  <div className="text-[10px] font-bold text-slate-500 dark:text-slate-400">تاريخ الخروج</div>
                  <div className="text-xs font-mono font-bold text-slate-700 dark:text-slate-300">
                    {receivingDispatch.dispatched_at || '—'}
                  </div>
                </div>
                <div className="rounded-xl border border-emerald-200 dark:border-emerald-800/60 bg-emerald-50 dark:bg-emerald-950/40 p-3">
                  <div className="flex items-center gap-1 text-[10px] font-bold text-emerald-700 dark:text-emerald-300">
                    <Clock className="w-3 h-3" />
                    وقت الاستلام الآن
                  </div>
                  <div className="text-xs font-mono font-black text-emerald-800 dark:text-emerald-200">
                    {new Date().toLocaleString('ar-EG-u-nu-latn', {
                      year: 'numeric',
                      month: '2-digit',
                      day: '2-digit',
                      hour: '2-digit',
                      minute: '2-digit'
                    })}
                  </div>
                </div>
              </div>

              <div className="rounded-xl bg-indigo-50/70 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800/60 px-3.5 py-2.5 text-[11px] font-semibold text-indigo-900 dark:text-indigo-200 leading-relaxed">
                سيتم تسجيل <strong>تاريخ ووقت الاستلام</strong> وتحويل القطعة مباشرة إلى <strong>العد بعد المكن (QC)</strong>، حيث يتم إدخال العد الفعلي وتقييم أداء الورشة.
              </div>

              {allowSewingNotes && (
                <div>
                  <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                    ملاحظات استلام المكن (اختياري)
                  </label>
                  <textarea
                    rows={2}
                    value={receiveNotes}
                    onChange={(e) => setReceiveNotes(e.target.value)}
                    placeholder="أي ملاحظات سريعة عند الاستلام من الورشة..."
                    className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-slate-900 dark:text-slate-100 placeholder-slate-400 dark:placeholder-slate-500 text-xs focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500 focus:outline-hidden"
                  />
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
                  className="px-6 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-300 dark:disabled:bg-slate-700 disabled:text-slate-500 dark:disabled:text-slate-400 text-white font-bold text-xs shadow-sm transition cursor-pointer"
                >
                  {isReceivingSubmitting ? 'جارٍ التسجيل...' : 'تأكيد الاستلام وتحويل للعد'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* EXTRA ACCESSORY DISPENSE MODAL (بدل فاقد/تالف أو احتياج زائد) */}
      {extraAccessoryDispatch && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 dark:bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl w-[95vw] sm:w-full max-w-md max-h-[90vh] overflow-y-auto p-4 sm:p-6 shadow-2xl border border-slate-200 dark:border-slate-800 animate-in fade-in zoom-in-95">
            <div className="flex items-center justify-between pb-3 border-b border-slate-200 dark:border-slate-800">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-2xl bg-amber-500 text-white flex items-center justify-center">
                  <PackagePlus className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-black text-slate-900 dark:text-slate-100 text-base">
                    صرف إكسسوار إضافي لورشة المكن
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    ورشة: {extraAccessoryDispatch.workshop_name} •{' '}
                    {extraAccessoryDispatch.piece_label ||
                      getPartLabel(extraAccessoryDispatch.piece_type || 'shirt')}
                  </p>
                </div>
              </div>
              <button
                onClick={() => {
                  setExtraAccessoryDispatch(null);
                  setExtraAccessoryId('');
                  setExtraAccessoryQty(1);
                }}
                className="w-8 h-8 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-700 hover:text-slate-700 dark:hover:text-slate-200 flex items-center justify-center cursor-pointer transition"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleExtraAccessoryDispense} className="space-y-4 mt-4">
              <div>
                <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                  صنف الإكسسوار *
                </label>
                <select
                  required
                  value={extraAccessoryId}
                  onChange={(e) => setExtraAccessoryId(e.target.value)}
                  className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold bg-white dark:bg-slate-800/80 text-slate-900 dark:text-slate-100 focus:ring-2 focus:ring-amber-500/30 focus:border-amber-500 focus:outline-hidden"
                >
                  <option value="">— اختر صنف الإكسسوار —</option>
                  {extraAccessoryOptions.map((row) => (
                    <option key={row.itemId} value={row.itemId}>
                      {row.acc.accessory_name} — رصيد {Number(row.stock).toLocaleString('en-US')}{' '}
                      {row.acc.unit || ''}
                    </option>
                  ))}
                </select>
                {extraAccessoryOptions.length === 0 && (
                  <p className="mt-1.5 text-[11px] font-bold text-amber-600 dark:text-amber-400">
                    لا توجد أصناف إكسسوارات متاحة للصرف — راجع مخزن الإكسسوارات.
                  </p>
                )}
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                  الكمية المصروفة *
                </label>
                <input
                  type="number"
                  required
                  min="0.001"
                  step="0.001"
                  value={extraAccessoryQty || ''}
                  onChange={(e) => setExtraAccessoryQty(parseFloat(e.target.value) || 0)}
                  className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-sm text-center font-black text-amber-700 dark:text-amber-300 focus:ring-2 focus:ring-amber-500/30 focus:border-amber-500 focus:outline-hidden"
                />
                {(() => {
                  const selected = extraAccessoryOptions.find(
                    (row) => row.itemId === extraAccessoryId
                  );
                  if (!selected) return null;
                  return (
                    <p className="mt-1 text-[10px] font-bold text-slate-500 dark:text-slate-400">
                      الرصيد المتاح بالمخزن: {Number(selected.stock).toLocaleString('en-US')}{' '}
                      {selected.acc.unit || ''}
                    </p>
                  );
                })()}
              </div>

              <div className="rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 px-3 py-2 text-[11px] text-amber-800 dark:text-amber-300 leading-relaxed">
                يُسجَّل الصرف على مخزن الإكسسوارات ويُربط بالموديل والورشة، ويُخصم من الرصيد فوراً.
              </div>

              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setExtraAccessoryDispatch(null);
                    setExtraAccessoryId('');
                    setExtraAccessoryQty(1);
                  }}
                  className="px-4 py-2 rounded-xl text-xs font-bold bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  className="px-6 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-white font-bold text-xs shadow-sm transition cursor-pointer inline-flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" />
                  تأكيد الصرف
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* نافذة تأكيد تجاوز العدد المقصوص عند الإرسال لورشة المكن */}
      {overLimitConfirm && (
        <div className="fixed inset-0 z-[60] bg-slate-900/70 dark:bg-slate-950/80 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl w-full max-w-md p-6 shadow-2xl border border-amber-200 dark:border-amber-800/60 animate-in fade-in zoom-in-95 space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-11 h-11 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-amber-700 dark:text-amber-300 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-6 h-6" />
              </div>
              <div>
                <h3 className="font-black text-slate-900 dark:text-slate-100 text-base">
                  تأكيد تجاوز العدد المقصوص للمكن
                </h3>
                <p className="text-xs text-slate-600 dark:text-slate-300 mt-1 leading-relaxed">
                  الكمية المدخلة أكبر من الكمية المتاحة من المقصوص لهذه القطعة. سيتم تسجيل هذا التجاوز في سجل المراقبة (Audit Log).
                </p>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2 text-center bg-amber-50/70 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 rounded-xl p-3">
              <div>
                <span className="block text-[10px] font-bold text-slate-500 dark:text-slate-400">المتاح للإرسال</span>
                <strong className="text-sm font-black font-mono text-slate-900 dark:text-slate-100">
                  {overLimitConfirm.available.toLocaleString('en-US')}
                </strong>
              </div>
              <div>
                <span className="block text-[10px] font-bold text-slate-500 dark:text-slate-400">الكمية المدخلة</span>
                <strong className="text-sm font-black font-mono text-indigo-700 dark:text-indigo-400">
                  {overLimitConfirm.requested.toLocaleString('en-US')}
                </strong>
              </div>
              <div>
                <span className="block text-[10px] font-bold text-amber-700 dark:text-amber-300">مقدار الزيادة</span>
                <strong className="text-sm font-black font-mono text-rose-700 dark:text-rose-400">
                  +{overLimitConfirm.overBy.toLocaleString('en-US')}
                </strong>
              </div>
            </div>

            <p className="text-[11px] font-bold text-slate-500 dark:text-slate-400">
              إجمالي المقصوص للقطعة: <span className="font-mono text-slate-800 dark:text-slate-200">{overLimitConfirm.partCut.toLocaleString('en-US')}</span> قطعة
              {overLimitConfirm.alreadySent > 0
                ? ` • مُرسل سابقاً: ${overLimitConfirm.alreadySent.toLocaleString('en-US')} قطعة`
                : ''}
            </p>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setOverLimitConfirm(null)}
                disabled={isDispatchSubmitting}
                className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-black transition cursor-pointer"
              >
                تراجع وتعديل الكمية
              </button>
              <button
                type="button"
                disabled={isDispatchSubmitting}
                onClick={() => void executeDispatchSubmit(true)}
                className="px-5 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-black shadow-sm transition cursor-pointer disabled:opacity-60"
              >
                {isDispatchSubmitting ? 'جاري الإرسال...' : 'تأكيد الإرسال بالتجاوز'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* أمر التشغيل النظيف (بنفس تنسيق أوردر القص) — معاينة + قص صورة مؤقت + طباعة A4 */}
      {printTargetModel && (
        <SewingPrintModal
          model={printTargetModel}
          initialTab={printTarget?.tab || 'both'}
          onClose={() => setPrintTarget(null)}
        />
      )}

      {/* نافذة تقييم ورشة المكن */}
      <WorkshopEvaluationModal target={evalTarget} onClose={() => setEvalTarget(null)} />

      {/* بوابة تأكيد جاهزية الإكسسوارات (Soft-Gate Override Modal) */}
      <AccessoriesReadinessGateModal
        data={accGateModal}
        submitting={isDispatchSubmitting}
        onCancel={() => setAccGateModal(null)}
        onConfirmOverride={({ confirmModelCode, overrideReason }) => {
          void executeDispatchSubmit(pendingOverLimitFlagRef.current, {
            overrideAccessoriesGate: true,
            confirmModelCode,
            overrideReason
          });
        }}
      />
    </div>
  );
};
