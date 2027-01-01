import React, { useState, useEffect, useMemo } from 'react';
import { toLatinDigits } from '../utils/latinDigits';
import { useApp } from '../context/AppContext';
import {
  CheckCircle,
  Printer,
  Search,
  Layers,
  Shirt,
  Sparkles,
  ClipboardCheck,
  X,
  FileText,
  Lock,
  Grid,
  Save,
  Star,
  Factory,
  Clock,
  Loader2,
  AlertTriangle,
  RefreshCw
} from 'lucide-react';
import { QCStageType, Model, ModelRoutingPieceSummary, QCMatrixCellInput, GarmentPart, PartStage, PART_EMOJI, getPartLabel } from '../types';
import {
  QC_STAGE_BANNER_CSS,
  normalizeQcBannerStageLabel,
  renderQcStageBannerHtml
} from '../utils/printManualCountSheet';
import { QCPrintPreviewConfig, QCPrintPreviewModal } from './QCPrintPreviewModal';
import {
  escapeHtml,
  isImageLogo,
  logClientPrintAction,
  openUnifiedPrintWindow,
  renderSignatureBar
} from '../utils/printShared';
import { CompletedModelsToggle, EndedModelBadge } from './CompletedModelsToggle';
import { currentStageLabel, stageRank, stageBeyond } from '../utils/completedModels';
import { resolveDefaultGoodQtyForCell, findSavedQcCell } from '../utils/qcCutDefaults';
import { qcPartStageCounts } from '../utils/qcStageCounts';
import { resolveQCStageWorkshopSummary } from '../utils/qcWorkshopContext';
import { resolveQCFacilityForPrint } from '../utils/printFacilityResolver';
import { ZoomableImage } from './ZoomableImage';
import { SortBySelect, compareNatural, toTimestamp } from './SortBySelect';
import { useModalBackHandler } from '../utils/mobileBackNav';
import {
  InlineEvaluationDraft,
  InlineWorkshopEvaluationBox,
  WorkshopEvaluationModal,
  WorkshopEvaluationTarget,
  createInitialEvaluationDraft
} from './WorkshopEvaluationModal';

type QCPartCard = {
  model: Model;
  part: GarmentPart;
  routingPiece?: ModelRoutingPieceSummary;
  routingGroupId?: number | null;
  routingGroupName?: string;
  routingGroupPieceNames?: string[];
  routingStepIndex?: number;
  cycleNumber?: number;
  expectedQuantity?: number;
};

type ModalRoutingTarget = {
  piece: ModelRoutingPieceSummary;
  groupId?: number | null;
  groupName?: string;
  groupPieceNames?: string[];
  stepIndex: number;
  cycleNumber: number;
  expectedQuantity: number;
};
type QCSortKey = 'newest' | 'oldest' | 'code_asc' | 'code_desc' | 'qty_desc' | 'qty_asc';

const QC_SORT_OPTIONS: { value: QCSortKey; label: string }[] = [
  { value: 'newest', label: 'الأحدث أولاً' },
  { value: 'oldest', label: 'الأقدم أولاً' },
  { value: 'code_asc', label: 'الكود (تصاعدي)' },
  { value: 'code_desc', label: 'الكود (تنازلي)' },
  { value: 'qty_desc', label: 'الكمية (الأكثر أولاً)' },
  { value: 'qty_asc', label: 'الكمية (الأقل أولاً)' }
];

// QC tab -> the per-part stage that belongs in that tab.
const QC_STAGE_TO_PART_STAGE: Record<QCStageType, string> = {
  before_print: 'qc_before_print',
  after_print: 'qc_after_print',
  after_sewing: 'qc_after_sewing'
};

interface QCViewProps {
  initialModelId?: string;
  initialModelTrigger?: number;
  onClearInitialModel?: () => void;
}

export const QCView: React.FC<QCViewProps> = ({
  initialModelId,
  initialModelTrigger,
  onClearInitialModel
}) => {
  const {
    models,
    qcRecords,
    cuttingRecords,
    printDispatches,
    sewingDispatches,
    workshops,
    workshopEvaluations,
    submitWorkshopEvaluation,
    normalizePartKey,
    getModelParts,
    getPartStages,
    getModelColorList,
    getModelSizeList,
    saveQCMatrix,
    recordQCStageCount,
    canAddQCBeforePrintNotes,
    canAddQCAfterPrintNotes,
    canViewPreviousModels,
    hasPermission,
    globalSettings,
    isInitialStateLoading,
    stateLoadError,
    refreshState
  } = useApp();

  const canEdit = hasPermission('qc', true);

  const [activeTab, setActiveTab] = useState<QCStageType>('before_print');
  const [searchTerm, setSearchTerm] = useState('');
  const [sortBy, setSortBy] = useState<QCSortKey>('newest');
  const [showCompleted, setShowCompleted] = useState(false);
  const [deepLinkCompletedOverride, setDeepLinkCompletedOverride] = useState(false);
  const effectiveShowCompleted =
    (showCompleted && canViewPreviousModels()) || deepLinkCompletedOverride;
  const [showPrintModal, setShowPrintModal] = useState(false);
  const [qcPrintPreview, setQcPrintPreview] = useState<QCPrintPreviewConfig | null>(null);
  const [countingModel, setCountingModel] = useState<Model | null>(null);
  const [modalPart, setModalPart] = useState<GarmentPart>('shirt');
  const [modalRoutingTarget, setModalRoutingTarget] = useState<ModalRoutingTarget | null>(null);
  const [evalTarget, setEvalTarget] = useState<WorkshopEvaluationTarget | null>(null);
  const [evalDraft, setEvalDraft] = useState<InlineEvaluationDraft>(() =>
    createInitialEvaluationDraft()
  );

  useModalBackHandler(Boolean(countingModel), () => {
    setCountingModel(null);
    setModalRoutingTarget(null);
  });
  useModalBackHandler(showPrintModal, () => setShowPrintModal(false));
  useModalBackHandler(Boolean(qcPrintPreview), () => setQcPrintPreview(null));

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

  // Only parts currently waiting in this QC stage can be counted here, plus the
  // specifically selected part (so ended parts can still be reviewed/edited).
  const modalParts: GarmentPart[] =
    countingModel && !modalRoutingTarget
      ? getModelParts(countingModel.id).filter(
          (part) =>
            part === modalPart ||
            (getPartStages(countingModel.id)[part] || 'cutting') ===
              QC_STAGE_TO_PART_STAGE[activeTab]
        )
      : [];

  // هل تجاوزت القطعة المختارة مرحلة التبويب الحالي (أي خرجت من هذه المرحلة)؟
  const isModalPartEnded = countingModel
    ? modalRoutingTarget
      ? (() => {
          const liveModel = models.find((m) => m.id === countingModel.id) || countingModel;
          const livePiece = (liveModel.routing_pieces || liveModel.routing_pieces_summary || []).find(
            (p) => p.id === modalRoutingTarget.piece.id
          );
          if (!livePiece) return false;
          return Number(livePiece.current_step_index || 1) > Number(modalRoutingTarget.stepIndex);
        })()
      : stageBeyond(
          getPartStages(countingModel.id)[modalPart],
          QC_STAGE_TO_PART_STAGE[activeTab] as PartStage
        )
    : false;

  // Matrix state: key is `${color}___${size}` -> { good: number, defect: number }
  const [matrixState, setMatrixState] = useState<
    Record<string, { good: number; defect: number }>
  >({});
  const [qcNotes, setQcNotes] = useState('');

  const canWriteNotesForCurrentStage =
    activeTab === 'before_print'
      ? canAddQCBeforePrintNotes()
      : canAddQCAfterPrintNotes();

  // Filter part cards based on the active tab: every garment part (or routing piece) is its own card.
  const getPartCardsForStage = (stage: QCStageType): QCPartCard[] => {
    const targetStage = QC_STAGE_TO_PART_STAGE[stage];
    const cards: QCPartCard[] = [];
    models.forEach((model) => {
      if (model.is_deleted) return;
      if (model.routing_mode === 'custom') {
        const pieces = model.routing_pieces || model.routing_pieces_summary || [];
        if (stage === 'after_sewing') {
          // بعد المكن: القطع المتجمعة داخل مجموعة واحدة (مثل تيشرت = صدر + كم) تظهر ككارت مجموعة واحدة
          const groups = model.routing_groups || [];
          const groupedSeen = new Set<number>();
          pieces.forEach((piece) => {
            if (piece.current_stage_key !== targetStage) return;
            if (piece.group_id) {
              if (groupedSeen.has(piece.group_id)) return;
              groupedSeen.add(piece.group_id);
              const grp = groups.find((g) => Number(g.id) === Number(piece.group_id));
              const grpPieces = pieces.filter((p) => p.group_id === piece.group_id);
              const grpQty = Math.min(
                ...grpPieces.map((p) => Number(p.expected_quantity || 0)).filter((v) => v > 0),
                Number(piece.expected_quantity || 0) || Infinity
              );
              cards.push({
                model,
                part: resolveRoutingPiecePart(piece),
                routingPiece: piece,
                routingGroupId: piece.group_id,
                routingGroupName: grp?.name || piece.group_name || piece.name,
                routingGroupPieceNames: grpPieces.map((p) => p.name),
                routingStepIndex: piece.current_step_index,
                cycleNumber: piece.current_cycle_number || 1,
                expectedQuantity: Number.isFinite(grpQty) ? grpQty : Number(piece.expected_quantity || 0)
              });
              return;
            }
            cards.push({
              model,
              part: resolveRoutingPiecePart(piece),
              routingPiece: piece,
              routingGroupId: null,
              routingStepIndex: piece.current_step_index,
              cycleNumber: piece.current_cycle_number || 1,
              expectedQuantity: Number(piece.expected_quantity || 0)
            });
          });
          return;
        }
        pieces.forEach((piece) => {
          if (piece.current_stage_key === targetStage) {
            cards.push({
              model,
              part: resolveRoutingPiecePart(piece),
              routingPiece: piece,
              routingStepIndex: piece.current_step_index,
              cycleNumber: piece.current_cycle_number || 1,
              expectedQuantity: Number(piece.expected_quantity || 0)
            });
          }
        });
        return;
      }
      const stages = getPartStages(model.id);
      getModelParts(model.id).forEach((part) => {
        if ((stages[part] || 'cutting') === targetStage) {
          cards.push({ model, part });
        }
      });
    });
    return cards;
  };

  const sortQCCards = (cards: QCPartCard[]): QCPartCard[] =>
    [...cards].sort((a, b) => {
      if (sortBy === 'code_asc') return compareNatural(a.model.model_code, b.model.model_code);
      if (sortBy === 'code_desc') return compareNatural(b.model.model_code, a.model.model_code);
      if (sortBy === 'qty_desc') {
        const qa = Number(a.expectedQuantity ?? a.model.cut_summary?.[a.part] ?? a.model.target_cut_quantity ?? 0);
        const qb = Number(b.expectedQuantity ?? b.model.cut_summary?.[b.part] ?? b.model.target_cut_quantity ?? 0);
        return qb - qa;
      }
      if (sortBy === 'qty_asc') {
        const qa = Number(a.expectedQuantity ?? a.model.cut_summary?.[a.part] ?? a.model.target_cut_quantity ?? 0);
        const qb = Number(b.expectedQuantity ?? b.model.cut_summary?.[b.part] ?? b.model.target_cut_quantity ?? 0);
        return qa - qb;
      }
      if (sortBy === 'oldest') return toTimestamp(a.model.created_at) - toTimestamp(b.model.created_at);
      return toTimestamp(b.model.created_at) - toTimestamp(a.model.created_at);
    });

  const currentTabCards = useMemo(() => {
    const q = toLatinDigits(searchTerm).trim().toLowerCase();
    const list = getPartCardsForStage(activeTab).filter(({ model, part, routingPiece }) => {
      if (!q) return true;
      const ws = resolveQCStageWorkshopSummary({
        stage: activeTab,
        model,
        part,
        printDispatches,
        sewingDispatches,
        workshops,
        workshopEvaluations,
        normalizePartKey
      });
      return (
        model.model_code.toLowerCase().includes(q) ||
        (model.model_type && model.model_type.toLowerCase().includes(q)) ||
        getPartLabel(part).toLowerCase().includes(q) ||
        (routingPiece?.name || '').toLowerCase().includes(q) ||
        (routingPiece?.group_name || '').toLowerCase().includes(q) ||
        (ws?.workshopName || '').toLowerCase().includes(q)
      );
    });
    return sortQCCards(list);
  }, [models, activeTab, searchTerm, sortBy, printDispatches, sewingDispatches, workshops, workshopEvaluations]);

  // القطع التي تجاوزت مرحلة هذا التبويب (منتهية من هذا القسم).
  const getEndedPartCards = (stage: QCStageType): QCPartCard[] => {
    const targetStageKey = QC_STAGE_TO_PART_STAGE[stage];
    const targetRank = stageRank(targetStageKey);
    const cards: QCPartCard[] = [];
    models.forEach((model) => {
      if (model.is_deleted) return;
      if (model.routing_mode === 'custom') {
        const pieces = model.routing_pieces || model.routing_pieces_summary || [];
        pieces.forEach((piece) => {
          const completedSteps = (piece.steps || []).filter(
            (s) => s.stage_key === targetStageKey && Number(s.step_index) < Number(piece.current_step_index || 1)
          );
          if (completedSteps.length > 0) {
            const latestStep = completedSteps[completedSteps.length - 1];
            cards.push({
              model,
              part: resolveRoutingPiecePart(piece),
              routingPiece: piece,
              routingStepIndex: latestStep.step_index,
              cycleNumber: latestStep.cycle_number || 1,
              expectedQuantity: Number(piece.expected_quantity || 0)
            });
          }
        });
        return;
      }
      const stages = getPartStages(model.id);
      getModelParts(model.id).forEach((part) => {
        if (stageRank(stages[part] || 'cutting') > targetRank) {
          cards.push({ model, part });
        }
      });
    });
    return cards;
  };

  const endedTabCards = useMemo(() => {
    const q = toLatinDigits(searchTerm).trim().toLowerCase();
    const list = getEndedPartCards(activeTab).filter(({ model, part, routingPiece }) => {
      if (!q) return true;
      const ws = resolveQCStageWorkshopSummary({
        stage: activeTab,
        model,
        part,
        printDispatches,
        sewingDispatches,
        workshops,
        workshopEvaluations,
        normalizePartKey
      });
      return (
        model.model_code.toLowerCase().includes(q) ||
        (model.model_type && model.model_type.toLowerCase().includes(q)) ||
        getPartLabel(part).toLowerCase().includes(q) ||
        (routingPiece?.name || '').toLowerCase().includes(q) ||
        (routingPiece?.group_name || '').toLowerCase().includes(q) ||
        (ws?.workshopName || '').toLowerCase().includes(q)
      );
    });
    return sortQCCards(list);
  }, [models, activeTab, searchTerm, sortBy, printDispatches, sewingDispatches, workshops, workshopEvaluations]);

  const modalWorkshopSummary = useMemo(() => {
    if (!countingModel) return null;
    return resolveQCStageWorkshopSummary({
      stage: activeTab,
      model: countingModel,
      part: modalPart,
      printDispatches,
      sewingDispatches,
      workshops,
      workshopEvaluations,
      normalizePartKey
    });
  }, [
    countingModel,
    activeTab,
    modalPart,
    printDispatches,
    sewingDispatches,
    workshops,
    workshopEvaluations,
    normalizePartKey
  ]);

  useEffect(() => {
    if (!countingModel) return;
    if (modalWorkshopSummary) {
      setEvalDraft(
        createInitialEvaluationDraft(
          modalWorkshopSummary.expectedDate,
          modalWorkshopSummary.receivedAt,
          modalWorkshopSummary.existingEvaluation,
          modalWorkshopSummary.stage
        )
      );
    } else {
      setEvalDraft(createInitialEvaluationDraft());
    }
  }, [
    countingModel?.id,
    modalPart,
    activeTab,
    modalWorkshopSummary?.workshopName,
    modalWorkshopSummary?.existingEvaluation?.id
  ]);

  const beforePrintCount = getPartCardsForStage('before_print').length;
  const afterPrintCount = getPartCardsForStage('after_print').length;
  const afterSewingCount = getPartCardsForStage('after_sewing').length;
  const totalQCModels = beforePrintCount + afterPrintCount + afterSewingCount;

  const makeCellKey = (color: string, size: string) => `${color}___${size}`;

  /**
   * العدد الافتراضي لخانة "السليم" في جدول العد لهذا (اللون × المقاس):
   * العدد المقصوص الفعلي من فرشات القص، أو العدد المعتمد من المرحلة السابقة
   * (بعد الطباعة / بعد المكن) إن وُجد أكبر من صفر.
   */
  const getDefaultGoodQtyForCell = (
    modelId: string,
    part: GarmentPart,
    stage: QCStageType,
    colorName: string,
    sizeName: string,
    allColors: string[],
    allSizes: string[]
  ): number =>
    resolveDefaultGoodQtyForCell(
      { cuttingRecords, qcRecords, normalizePartKey },
      modelId,
      part,
      stage,
      colorName,
      sizeName,
      allColors,
      allSizes
    );

  const handleOpenCountModal = (
    model: Model,
    part: GarmentPart,
    routingTarget?: ModalRoutingTarget | null
  ) => {
    setModalPart(part);
    setModalRoutingTarget(routingTarget || null);
    setCountingModel(model);
  };

  // QR deep-link handler: navigates directly to the right QC stage tab, enables completed view if needed,
  // and opens the exact model directly (even if completed / archived).
  const lastHandledQcDeepLinkRef = React.useRef<string>('');
  useEffect(() => {
    const key = String(initialModelId || '').trim();
    if (!key || !models.length) return;
    const token = `${key}#${initialModelTrigger || 0}`;
    if (lastHandledQcDeepLinkRef.current === token) return;

    const matched = models.find(
      (m) =>
        !m.is_deleted &&
        (String(m.id) === key || String(m.model_code || '').trim() === key)
    );
    if (!matched) return;
    lastHandledQcDeepLinkRef.current = token;

    const parts = getModelParts(matched.id);
    const stages = getPartStages(matched.id);
    const activeBeforePart = parts.find((p) => (stages[p] || 'cutting') === 'qc_before_print');
    const activeAfterPrintPart = parts.find((p) => (stages[p] || 'cutting') === 'qc_after_print');
    const activeAfterSewingPart = parts.find((p) => (stages[p] || 'cutting') === 'qc_after_sewing');

    let targetTab: QCStageType = 'before_print';
    let targetPart: GarmentPart = parts[0] || 'shirt';
    let isCompletedForTab = false;

    if (activeAfterSewingPart) {
      targetTab = 'after_sewing';
      targetPart = activeAfterSewingPart;
    } else if (activeAfterPrintPart) {
      targetTab = 'after_print';
      targetPart = activeAfterPrintPart;
    } else if (activeBeforePart) {
      targetTab = 'before_print';
      targetPart = activeBeforePart;
    } else {
      isCompletedForTab = true;
      const modelRecs = qcRecords.filter((r) => r.model_id === matched.id);
      if (modelRecs.some((r) => r.stage === 'after_sewing')) targetTab = 'after_sewing';
      else if (modelRecs.some((r) => r.stage === 'after_print')) targetTab = 'after_print';
      else targetTab = 'before_print';
    }

    setActiveTab(targetTab);
    setSearchTerm(matched.model_code);
    if (isCompletedForTab) {
      setShowCompleted(true);
      setDeepLinkCompletedOverride(true);
    } else {
      setDeepLinkCompletedOverride(false);
    }
    setModalPart(targetPart);
    setModalRoutingTarget(null);
    setCountingModel(matched);
    onClearInitialModel?.();
  }, [initialModelId, initialModelTrigger, models, qcRecords]);

  // Loads the matrix for the currently selected part (or routing piece + step + cycle).
  useEffect(() => {
    if (!countingModel) return;
    const rawColors = getModelColorList(countingModel.id, modalPart);
    const colors =
      rawColors.length > 0
        ? rawColors
        : modalRoutingTarget
        ? getModelColorList(countingModel.id)
        : rawColors;
    const sizes = getModelSizeList(countingModel.id);
    const existingStageRecs = qcRecords.filter((r) => {
      if (r.model_id !== countingModel.id || r.stage !== activeTab) return false;
      if (modalRoutingTarget) {
        return (
          Number(r.routing_piece_id ?? r.routingPieceId ?? 0) === modalRoutingTarget.piece.id &&
          Number(r.routing_step_index ?? r.routingStepIndex ?? 0) === modalRoutingTarget.stepIndex &&
          Number(r.cycle_number ?? r.cycleNumber ?? 1) === modalRoutingTarget.cycleNumber
        );
      }
      return (
        !(r.routing_piece_id ?? r.routingPieceId) &&
        normalizePartKey(r.part_type || r.partType) === modalPart
      );
    });
    // الخلايا المحفوظة تظهر بقيمها المحفوظة، والخلايا التي لم تُعدّ بعد تُملأ تلقائياً
    // بالعدد المتوقع للخطوة أو العدد المقصوص (لون × مقاس) حتى يراجع المستخدم ويعتمد مباشرة.
    const initialMatrix: Record<string, { good: number; defect: number }> = {};
    let existingNote = '';

    const totalCells = Math.max(1, colors.length * sizes.length);
    const routingExpected = modalRoutingTarget ? Math.max(0, Number(modalRoutingTarget.expectedQuantity || 0)) : 0;

    let cellIdx = 0;
    colors.forEach((col) => {
      sizes.forEach((sz) => {
        const match = findSavedQcCell(existingStageRecs, col, sz);

        if (match) {
          initialMatrix[makeCellKey(col, sz)] = {
            good: Number(match.good_qty ?? match.counted_pieces ?? 0),
            defect: Number(match.defect_qty ?? match.defect_pieces ?? 0)
          };
        } else if (modalRoutingTarget && routingExpected > 0) {
          const base = Math.floor(routingExpected / totalCells);
          const rem = routingExpected % totalCells;
          initialMatrix[makeCellKey(col, sz)] = {
            good: base + (cellIdx < rem ? 1 : 0),
            defect: 0
          };
        } else {
          initialMatrix[makeCellKey(col, sz)] = {
            good: getDefaultGoodQtyForCell(
              countingModel.id,
              modalPart,
              activeTab,
              col,
              sz,
              colors,
              sizes
            ),
            defect: 0
          };
        }
        if (match?.notes && !existingNote) {
          existingNote = match.notes;
        }
        cellIdx += 1;
      });
    });

    setMatrixState(initialMatrix);
    setQcNotes(existingNote);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [countingModel, modalPart, modalRoutingTarget, activeTab, qcRecords, cuttingRecords]);

  // زر "ملء تلقائي من أعداد القص": يعيد ملء خانات السليم بالعدد المقصوص في أي وقت.
  const handleFillGoodFromCutting = () => {
    if (!countingModel) return;
    const colors = getModelColorList(countingModel.id, modalPart);
    const sizes = getModelSizeList(countingModel.id);
    const nextMatrix: Record<string, { good: number; defect: number }> = {};
    colors.forEach((col) => {
      sizes.forEach((sz) => {
        const key = makeCellKey(col, sz);
        nextMatrix[key] = {
          good: getDefaultGoodQtyForCell(
            countingModel.id,
            modalPart,
            activeTab,
            col,
            sz,
            colors,
            sizes
          ),
          defect: Number(matrixState[key]?.defect) || 0
        };
      });
    });
    setMatrixState(nextMatrix);
  };

  const handleCellChange = (
    color: string,
    size: string,
    field: 'good' | 'defect',
    value: number
  ) => {
    const key = makeCellKey(color, size);
    setMatrixState((prev) => ({
      ...prev,
      [key]: {
        good: prev[key]?.good ?? 0,
        defect: prev[key]?.defect ?? 0,
        [field]: Math.max(0, value)
      }
    }));
  };

  const buildMatrixEntriesFromState = (model: Model): QCMatrixCellInput[] => {
    const partCols = getModelColorList(model.id, modalPart);
    const colors =
      partCols.length > 0 ? partCols : modalRoutingTarget ? getModelColorList(model.id) : partCols;
    const sizes = getModelSizeList(model.id);
    const entries: QCMatrixCellInput[] = [];

    colors.forEach((col) => {
      sizes.forEach((sz) => {
        const cell = matrixState[makeCellKey(col, sz)] || { good: 0, defect: 0 };
        entries.push({
          part_type: modalPart,
          color_name: col,
          size: sz,
          good_qty: Number(cell.good) || 0,
          defect_qty: Number(cell.defect) || 0,
          notes: canWriteNotesForCurrentStage ? qcNotes.trim() : ''
        });
      });
    });
    return entries;
  };

  const submitModalWorkshopEvalIfEnabled = async () => {
    if (!countingModel || !modalWorkshopSummary || !evalDraft.enabled) return;
    await submitWorkshopEvaluation({
      workshopId: modalWorkshopSummary.workshopId,
      workshopName: modalWorkshopSummary.workshopName,
      stage: modalWorkshopSummary.stage,
      modelId: countingModel.id,
      printDispatchId: modalWorkshopSummary.printDispatchId,
      sewingDispatchId: modalWorkshopSummary.sewingDispatchId,
      deliveryTimeliness: evalDraft.deliveryTimeliness,
      workQuality: evalDraft.workQuality,
      finishingQuality: evalDraft.finishingQuality,
      criteriaScores: evalDraft.criteriaScores,
      notes: evalDraft.notes
    });
  };

  const confirmBeforePrintOverCut = (totalGood: number, totalDefect: number): boolean => {
    if (activeTab !== 'before_print' || !countingModel) return true;
    const cutPieces = modalRoutingTarget
      ? Number(modalRoutingTarget.expectedQuantity || 0)
      : modalCounts?.cutPieces || Number(countingModel.cut_summary?.[modalPart] ?? 0);
    if (cutPieces <= 0) return true;
    const totalEntered = totalGood + totalDefect;
    if (totalGood > cutPieces) {
      return window.confirm(
        `⚠️ تنبيه: العدد المدخل (${totalGood}) أكبر من العدد المقصوص للقطعة (${cutPieces}). هل أنت متأكد من المتابعة وتسجيل هذا العدد؟`
      );
    }
    if (totalEntered > cutPieces) {
      return window.confirm(
        `⚠️ تنبيه: إجمالي العدد المدخل (${totalEntered} = ${totalGood} سليم + ${totalDefect} تالف) أكبر من العدد المقصوص للقطعة (${cutPieces}). هل أنت متأكد من المتابعة وتسجيل هذا العدد؟`
      );
    }
    return true;
  };

  const handleSaveMatrixOnly = async () => {
    if (!countingModel) return;
    const entries = buildMatrixEntriesFromState(countingModel);
    const totalGood = entries.reduce((sum, item) => sum + item.good_qty, 0);
    const totalDefect = entries.reduce((sum, item) => sum + item.defect_qty, 0);
    if (!confirmBeforePrintOverCut(totalGood, totalDefect)) {
      return;
    }
    saveQCMatrix({
      modelId: countingModel.id,
      stage: activeTab,
      partType: modalPart,
      ...(modalRoutingTarget
        ? {
            routingGroupId: modalRoutingTarget.groupId ?? null,
            routingPieceId: modalRoutingTarget.piece.id,
            routingStepIndex: modalRoutingTarget.stepIndex,
            cycleNumber: modalRoutingTarget.cycleNumber
          }
        : {}),
      matrixEntries: entries,
      notes: canWriteNotesForCurrentStage ? qcNotes.trim() : ''
    });
    await submitModalWorkshopEvalIfEnabled();
  };

  const handleApproveAndAdvance = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!countingModel) return;
    if (isModalPartEnded) {
      alert('تم الانتهاء وخرجت هذه القطعة من المرحلة بالفعل ولا يمكن إعادة ترحيلها.');
      return;
    }

    const entries = buildMatrixEntriesFromState(countingModel);
    const totalGood = entries.reduce((sum, item) => sum + item.good_qty, 0);
    const totalDefect = entries.reduce((sum, item) => sum + item.defect_qty, 0);

    if (totalGood === 0 && totalDefect === 0) {
      if (
        !window.confirm(
          'جميع خلايا الجدول (السليم والتالف) تساوي صفر. هل أنت متأكد من المتابعة؟'
        )
      ) {
        return;
      }
    }

    if (!confirmBeforePrintOverCut(totalGood, totalDefect)) {
      return;
    }

    recordQCStageCount({
      modelId: countingModel.id,
      stage: activeTab,
      partType: modalPart,
      ...(modalRoutingTarget
        ? {
            routingGroupId: modalRoutingTarget.groupId ?? null,
            routingPieceId: modalRoutingTarget.piece.id,
            routingStepIndex: modalRoutingTarget.stepIndex,
            cycleNumber: modalRoutingTarget.cycleNumber
          }
        : {}),
      piecesCounted: totalGood,
      defectQty: totalDefect,
      matrixEntries: entries,
      defectNotes: canWriteNotesForCurrentStage ? qcNotes.trim() : '',
      advanceStage: true
    });

    await submitModalWorkshopEvalIfEnabled();
    setCountingModel(null);
    setModalRoutingTarget(null);
  };

  const getStageTitle = (stage: QCStageType) => {
    switch (stage) {
      case 'before_print':
        return 'العد قبل الطباعة (المحول من القص)';
      case 'after_print':
        return 'العد بعد الطباعة (المستلم من المطبعة)';
      case 'after_sewing':
        return 'العد بعد المكن (الفحص النهائي)';
    }
  };

  // Opens the QC Print Preview & Image Cropper modal before printing a blank A4 manual-count sheet.
  const handlePrintManualSheet = (
    model: Model,
    onlyPart?: GarmentPart,
    routingCtx?: {
      routingPieceId?: number | null;
      routingGroupId?: number | null;
      cycleNumber?: number | null;
      pieceLabel?: string;
    }
  ) => {
    const parts = onlyPart ? [onlyPart] : getModelParts(model.id);
    const facility = resolveQCFacilityForPrint({
      stage: activeTab,
      model,
      part: onlyPart,
      routingGroupId: routingCtx?.routingGroupId ?? null,
      routingPieceId: routingCtx?.routingPieceId ?? null,
      cycleNumber: routingCtx?.cycleNumber ?? null,
      pieceLabel: routingCtx?.pieceLabel,
      printDispatches,
      sewingDispatches,
      normalizePartKey
    });
    setQcPrintPreview({
      mode: 'manual',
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
      imageUrl: model.image,
      modelId: model.id,
      modelCode: model.model_code,
      modelType: model.model_type,
      stageLabel: getStageTitle(activeTab) || '',
      sizes: getModelSizeList(model.id),
      parts: parts.map((part) => ({
        key: part,
        colors: getModelColorList(model.id, part)
      })),
      ...(facility
        ? {
            facilityLabel: facility.facilityLabel,
            facilityName: facility.facilityName,
            printshopName: facility.printshopName,
            sewingWorkshopName: facility.sewingWorkshopName
          }
        : {})
    });
  };

  const getNextStageLabel = (stage: QCStageType) => {
    switch (stage) {
      case 'before_print':
        return 'التحويل لقسم المطابع والتطريز';
      case 'after_print':
        return 'التحويل لقسم المكن (الخياطة)';
      case 'after_sewing':
        return 'التحويل لقسم التشطيب';
    }
  };

  // Compute active modal matrix dimensions & totals
  const modalColors = countingModel
    ? (() => {
        const partCols = getModelColorList(countingModel.id, modalPart);
        return partCols.length > 0 ? partCols : modalRoutingTarget ? getModelColorList(countingModel.id) : partCols;
      })()
    : [];
  const modalSizes = countingModel ? getModelSizeList(countingModel.id) : [];

  const modalTotalGood = Object.values(matrixState).reduce(
    (sum, cell) => sum + (Number(cell.good) || 0),
    0
  );
  const modalTotalDefect = Object.values(matrixState).reduce(
    (sum, cell) => sum + (Number(cell.defect) || 0),
    0
  );

  // أرقام القطعة المختارة داخل النافذة (من سجلات القص/المطابع/المكن — وليس إجمالي الموديل).
  const modalCounts = countingModel
    ? qcPartStageCounts({
        model: countingModel,
        part: modalPart,
        qcRecords,
        printDispatches,
        sewingDispatches,
        normalizePartKey
      })
    : null;

  const handlePrintStageReport = () => {
    const stageTitle = getStageTitle(activeTab);
    logClientPrintAction(
      'العد والجودة',
      `طباعة تقرير جرد مرحلة ${stageTitle}`,
      stageTitle
    );

    const rowsHtml = currentTabCards
      .map(({ model, part }, idx) => {
        const counts = qcPartStageCounts({
          model,
          part,
          qcRecords,
          printDispatches,
          sewingDispatches,
          normalizePartKey
        });
        const cut = counts.cutPieces;
        const actual =
          activeTab === 'before_print'
            ? counts.beforePrintGood
            : activeTab === 'after_print'
            ? counts.afterPrintGood
            : counts.afterSewingGood;
        const stageDefects =
          activeTab === 'before_print'
            ? counts.beforePrintDefect
            : activeTab === 'after_print'
            ? counts.afterPrintDefect
            : counts.afterSewingDefect;
        const stageEntry =
          activeTab === 'before_print'
            ? cut
            : activeTab === 'after_print'
            ? counts.printReceived + counts.embroideryReceived ||
              counts.beforePrintGood ||
              cut
            : counts.sewingReceived ||
              counts.sewingSent ||
              counts.afterPrintGood ||
              cut;
        const deficit = stageEntry - actual;
        const deficitHtml =
          actual > 0
            ? deficit > 0
              ? `<span class="bad">${deficit.toLocaleString('en-US')} (عجز)</span>`
              : deficit < 0
              ? `<span class="warn">${Math.abs(deficit).toLocaleString('en-US')} (زيادة)</span>`
              : '<span class="ok">مطابق (0)</span>'
            : '—';
        const note = model.design_notes || model.notes_shirt || model.notes_pants || '—';

        return `<tr>
          <td class="num muted">${idx + 1}</td>
          <td class="text-right"><strong>${escapeHtml(model.model_code)}</strong></td>
          <td><strong>${escapeHtml(getPartLabel(part))}</strong></td>
          <td>${escapeHtml(model.model_type || '—')}</td>
          <td>${escapeHtml(model.cutter_name || '—')}</td>
          <td class="num">${stageEntry.toLocaleString('en-US')}</td>
          <td class="num"><strong>${cut.toLocaleString('en-US')}</strong></td>
          <td class="num ok">${actual > 0 ? actual.toLocaleString('en-US') : 'قيد العد'}</td>
          <td class="num ${stageDefects > 0 ? 'bad' : 'muted'}">${stageDefects.toLocaleString('en-US')}</td>
          <td class="num">${deficitHtml}</td>
          <td class="text-right">${escapeHtml(note)}</td>
        </tr>`;
      })
      .join('');

    const bannerStage = normalizeQcBannerStageLabel(stageTitle);
    const bodyHtml = `
      ${renderQcStageBannerHtml(stageTitle)}
      <table>
        <thead>
          <tr>
            <th style="width:4%">#</th>
            <th class="text-right" style="width:11%">كود الموديل</th>
            <th style="width:8%">القطعة</th>
            <th style="width:9%">نوع الموديل</th>
            <th style="width:10%">المقصدار</th>
            <th style="width:8%">الداخل للمرحلة</th>
            <th style="width:8%">المقصوص</th>
            <th style="width:8%">العدد السليم</th>
            <th style="width:6%">التالف</th>
            <th style="width:10%">العجز / الفاقد</th>
            <th class="text-right" style="width:18%">ملاحظات</th>
          </tr>
        </thead>
        <tbody>${rowsHtml || '<tr><td colspan="11" class="muted">لا توجد قطع مسجلة في هذه المرحلة.</td></tr>'}</tbody>
      </table>
      ${renderSignatureBar(['مسؤول الفرز والكنترول', 'مشرف الجودة', 'مدير الإنتاج'], true)}
    `;

    openUnifiedPrintWindow({
      documentTitle: `تقرير جرد مرحلة الفرز - ${bannerStage}`,
      mode: 'multi-page-table',
      orientation: 'landscape',
      header: {
        siteName: globalSettings?.site_name,
        logo: globalSettings?.logo,
        title: `تقرير تدقيق ومطابقة مرحلة الفرز: ${bannerStage}`,
        subtitle: 'كشف تفصيلي (الداخل للمرحلة، المقصوص، السليم، التالف، والعجز)',
        metaItems: [`عدد قطع الفرز: ${currentTabCards.length.toLocaleString('en-US')}`]
      },
      bodyHtml,
      extraCss: QC_STAGE_BANNER_CSS,
      popupBlockedMessage: 'يرجى السماح بالنوافذ المنبثقة (Pop-ups) لطباعة تقرير الفرز.'
    });
  };

  return (
    <div className="space-y-6 min-w-0 overflow-x-hidden animate-in fade-in duration-200">
      {/* Top Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0">
          <h2 className="text-2xl font-black text-slate-900 dark:text-[#e3e3e3] tracking-tight flex items-center gap-2">
            <ClipboardCheck className="w-7 h-7 text-indigo-600 dark:text-indigo-400 shrink-0" />
            <span>قسم الفرز والكنترول والجودة</span>
          </h2>
          <p className="text-slate-600 dark:text-[#9aa0a6] text-sm mt-0.5">
            مصفوفة الفرز الديناميكية (الألوان × المقاسات) لتسجيل القطع السليمة والتالفة لكل تقاطع بدقة عبر المراحل الثلاث.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0 max-w-full">
          <button
            onClick={() => setShowPrintModal(true)}
            className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-800 dark:text-[#e3e3e3] hover:bg-slate-50 dark:hover:bg-[#323438] font-bold text-sm shadow-sm transition-all cursor-pointer shrink-0"
          >
            <Printer className="w-4 h-4 shrink-0" />
            <span>طباعة جرد المرحلة الحالية</span>
          </button>
        </div>
      </div>

      {/* Top Stat Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white dark:bg-[#1e1f20] p-5 rounded-2xl border border-slate-200 dark:border-[#3c4043] shadow-sm flex items-center justify-between">
          <div>
            <p className="text-xs font-bold text-slate-600 dark:text-[#9aa0a6] mb-1">إجمالي قطع الفرز</p>
            <h3 className="text-2xl font-black text-slate-900 dark:text-[#e3e3e3]">{totalQCModels}</h3>
            <span className="text-xs text-indigo-600 dark:text-indigo-400 font-semibold mt-1 inline-block">جميع مراحل الجودة</span>
          </div>
          <div className="w-12 h-12 rounded-xl bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600 dark:text-indigo-400 flex items-center justify-center">
            <Layers className="w-6 h-6" />
          </div>
        </div>

        <div
          onClick={() => setActiveTab('before_print')}
          className={`p-5 rounded-2xl border cursor-pointer transition-all shadow-sm flex items-center justify-between ${
            activeTab === 'before_print'
              ? 'bg-indigo-50/70 dark:bg-indigo-950/40 border-indigo-300 dark:border-indigo-700 ring-2 ring-indigo-500/20'
              : 'bg-white dark:bg-[#1e1f20] border-slate-200 dark:border-[#3c4043] hover:border-indigo-300 dark:hover:border-indigo-500/50'
          }`}
        >
          <div>
            <p className="text-xs font-bold text-slate-600 dark:text-[#9aa0a6] mb-1">العد قبل الطباعة</p>
            <h3 className="text-2xl font-black text-amber-700 dark:text-amber-300">{beforePrintCount}</h3>
            <span className="text-xs text-amber-600 dark:text-amber-400 font-semibold mt-1 inline-block">من قسم القص</span>
          </div>
          <div className="w-12 h-12 rounded-xl bg-amber-50 dark:bg-amber-950/40 text-amber-600 dark:text-amber-400 flex items-center justify-center font-bold">
            1
          </div>
        </div>

        <div
          onClick={() => setActiveTab('after_print')}
          className={`p-5 rounded-2xl border cursor-pointer transition-all shadow-sm flex items-center justify-between ${
            activeTab === 'after_print'
              ? 'bg-indigo-50/70 dark:bg-indigo-950/40 border-indigo-300 dark:border-indigo-700 ring-2 ring-indigo-500/20'
              : 'bg-white dark:bg-[#1e1f20] border-slate-200 dark:border-[#3c4043] hover:border-indigo-300 dark:hover:border-indigo-500/50'
          }`}
        >
          <div>
            <p className="text-xs font-bold text-slate-600 dark:text-[#9aa0a6] mb-1">العد بعد الطباعة</p>
            <h3 className="text-2xl font-black text-blue-700 dark:text-blue-300">{afterPrintCount}</h3>
            <span className="text-xs text-blue-600 dark:text-blue-400 font-semibold mt-1 inline-block">من المطابع والتطريز</span>
          </div>
          <div className="w-12 h-12 rounded-xl bg-blue-50 dark:bg-blue-950/40 text-blue-600 dark:text-blue-400 flex items-center justify-center font-bold">
            2
          </div>
        </div>

        <div
          onClick={() => setActiveTab('after_sewing')}
          className={`p-5 rounded-2xl border cursor-pointer transition-all shadow-sm flex items-center justify-between ${
            activeTab === 'after_sewing'
              ? 'bg-indigo-50/70 dark:bg-indigo-950/40 border-indigo-300 dark:border-indigo-700 ring-2 ring-indigo-500/20'
              : 'bg-white dark:bg-[#1e1f20] border-slate-200 dark:border-[#3c4043] hover:border-indigo-300 dark:hover:border-indigo-500/50'
          }`}
        >
          <div>
            <p className="text-xs font-bold text-slate-600 dark:text-[#9aa0a6] mb-1">العد بعد المكن</p>
            <h3 className="text-2xl font-black text-emerald-700 dark:text-emerald-300">{afterSewingCount}</h3>
            <span className="text-xs text-emerald-600 dark:text-emerald-400 font-semibold mt-1 inline-block">من خط الخياطة</span>
          </div>
          <div className="w-12 h-12 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400 flex items-center justify-center font-bold">
            3
          </div>
        </div>
      </div>

      {/* Tabs Bar & Search */}
      <div className="bg-white dark:bg-[#1e1f20] rounded-2xl p-3 border border-slate-200 dark:border-[#3c4043] shadow-sm flex flex-wrap items-center justify-between gap-3">
        {/* 3 Main Internal Tabs */}
        <div className="flex flex-wrap bg-slate-100 dark:bg-[#28292c] p-1 rounded-xl border border-slate-200/80 dark:border-[#3c4043] w-full sm:w-auto max-w-full">
          <button
            onClick={() => setActiveTab('before_print')}
            className={`flex-1 sm:flex-none px-5 py-2.5 rounded-lg font-bold text-xs transition-all flex items-center justify-center gap-2 cursor-pointer ${
              activeTab === 'before_print'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'text-slate-600 dark:text-[#c4c7c5] hover:text-slate-900 dark:hover:text-[#e3e3e3]'
            }`}
          >
            <span>العد قبل الطباعة</span>
            <span
              className={`px-2 py-0.5 rounded-full text-[10px] ${
                activeTab === 'before_print'
                  ? 'bg-white/20 text-white'
                  : 'bg-slate-200 dark:bg-[#323438] text-slate-700 dark:text-[#e3e3e3]'
              }`}
            >
              {beforePrintCount}
            </span>
          </button>

          <button
            onClick={() => setActiveTab('after_print')}
            className={`flex-1 sm:flex-none px-5 py-2.5 rounded-lg font-bold text-xs transition-all flex items-center justify-center gap-2 cursor-pointer ${
              activeTab === 'after_print'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'text-slate-600 dark:text-[#c4c7c5] hover:text-slate-900 dark:hover:text-[#e3e3e3]'
            }`}
          >
            <span>العد بعد الطباعة</span>
            <span
              className={`px-2 py-0.5 rounded-full text-[10px] ${
                activeTab === 'after_print'
                  ? 'bg-white/20 text-white'
                  : 'bg-slate-200 dark:bg-[#323438] text-slate-700 dark:text-[#e3e3e3]'
              }`}
            >
              {afterPrintCount}
            </span>
          </button>

          <button
            onClick={() => setActiveTab('after_sewing')}
            className={`flex-1 sm:flex-none px-5 py-2.5 rounded-lg font-bold text-xs transition-all flex items-center justify-center gap-2 cursor-pointer ${
              activeTab === 'after_sewing'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'text-slate-600 dark:text-[#c4c7c5] hover:text-slate-900 dark:hover:text-[#e3e3e3]'
            }`}
          >
            <span>العد بعد المكن</span>
            <span
              className={`px-2 py-0.5 rounded-full text-[10px] ${
                activeTab === 'after_sewing'
                  ? 'bg-white/20 text-white'
                  : 'bg-slate-200 dark:bg-[#323438] text-slate-700 dark:text-[#e3e3e3]'
              }`}
            >
              {afterSewingCount}
            </span>
          </button>
        </div>

        {/* Search + Sort + Completed models toggle */}
        <div className="flex flex-wrap items-center gap-2 flex-1 min-w-0 justify-end">
          <div className="relative flex-1 min-w-0 sm:min-w-[180px]">
            <Search className="w-4 h-4 text-slate-400 dark:text-[#9aa0a6] absolute start-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="بحث برقم الموديل أو الورشة..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full ps-9 pe-4 py-2 bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] rounded-xl text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition"
            />
          </div>
          <SortBySelect
            value={sortBy}
            onChange={(v) => setSortBy(v as QCSortKey)}
            options={QC_SORT_OPTIONS}
          />
          <CompletedModelsToggle
            enabled={effectiveShowCompleted}
            count={endedTabCards.length}
            onChange={setShowCompleted}
            tone="purple"
          />
        </div>
      </div>

      {/* Section Sub-banner info */}
      <div className="bg-indigo-50/70 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800/60 rounded-2xl p-3 px-5 flex flex-wrap items-center justify-between gap-2 text-xs text-indigo-900 dark:text-indigo-200 font-semibold">
        <div className="flex items-center gap-2">
          <Sparkles className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
          <span>
            المرحلة الحالية: <strong>{getStageTitle(activeTab)}</strong>
          </span>
        </div>
        <span className="text-indigo-700 dark:text-indigo-300 font-bold">
          الخطوة التالية بعد الاعتماد: {getNextStageLabel(activeTab)}
        </span>
      </div>

      {/* Grid of Active Models in this stage — hidden exclusively when viewing previous models */}
      {!effectiveShowCompleted && (
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
        {currentTabCards.length > 0 ? (
          currentTabCards.map(({ model, part, routingPiece, routingGroupId, routingGroupName, routingGroupPieceNames, routingStepIndex, cycleNumber, expectedQuantity }) => {
            // كل رقم هنا يخص هذه القطعة وحدها (وليس إجمالي الموديل).
            const counts = qcPartStageCounts({
              model,
              part,
              qcRecords,
              printDispatches,
              sewingDispatches,
              normalizePartKey
            });
            const workshopSummary = resolveQCStageWorkshopSummary({
              stage: activeTab,
              model,
              part,
              printDispatches,
              sewingDispatches,
              workshops,
              workshopEvaluations,
              normalizePartKey
            });
            const rawColors = getModelColorList(model.id, part);
            const mColors =
              rawColors.length > 0 ? rawColors : routingPiece ? getModelColorList(model.id) : rawColors;
            const mSizes = getModelSizeList(model.id);

            const routingStepRecs = routingPiece
              ? qcRecords.filter(
                  (r) =>
                    r.model_id === model.id &&
                    r.stage === activeTab &&
                    Number(r.routing_piece_id ?? r.routingPieceId ?? 0) === routingPiece.id &&
                    Number(r.routing_step_index ?? r.routingStepIndex ?? 0) === Number(routingStepIndex || routingPiece.current_step_index || 1) &&
                    Number(r.cycle_number ?? r.cycleNumber ?? 1) === Number(cycleNumber || 1)
                )
              : [];

            const stageGood = routingPiece
              ? routingStepRecs.reduce((s, r) => s + Number(r.good_qty ?? r.counted_pieces ?? 0), 0)
              : activeTab === 'before_print'
              ? counts.beforePrintGood
              : activeTab === 'after_print'
              ? counts.afterPrintGood
              : counts.afterSewingGood;
            const stageDefect = routingPiece
              ? routingStepRecs.reduce((s, r) => s + Number(r.defect_qty ?? r.defect_pieces ?? 0), 0)
              : activeTab === 'before_print'
              ? counts.beforePrintDefect
              : activeTab === 'after_print'
              ? counts.afterPrintDefect
              : counts.afterSewingDefect;
            // العدد الذي دخل هذه المرحلة فعلياً لهذه القطعة (دون عد مزدوج عند المرور بطباعة + تطريز معاً).
            const beforeCap = counts.beforePrintGood || counts.cutPieces;
            const bothPrintAndEmb = counts.printSent > 0 && counts.embroiderySent > 0;
            const isSequentialBoth =
              bothPrintAndEmb &&
              (beforeCap > 0 ? counts.printSent + counts.embroiderySent > beforeCap : true);
            const effectiveAfterPrintReceived = isSequentialBoth
              ? counts.printReceived > 0 && counts.embroideryReceived > 0
                ? Math.min(counts.printReceived, counts.embroideryReceived)
                : Math.max(counts.printReceived, counts.embroideryReceived)
              : counts.printReceived + counts.embroideryReceived;
            const stageEntry = routingPiece
              ? Number(expectedQuantity || 0)
              : activeTab === 'before_print'
              ? counts.cutPieces
              : activeTab === 'after_print'
              ? effectiveAfterPrintReceived ||
                counts.beforePrintGood ||
                counts.cutPieces
              : counts.sewingReceived ||
                counts.sewingSent ||
                counts.afterPrintGood ||
                counts.cutPieces;
            const stageLoss = Math.max(0, stageEntry - stageGood);
            const hasStageData = stageGood > 0 || stageDefect > 0;
            const cardKey = routingPiece
              ? `${model.id}-rp-${routingPiece.id}-s${routingStepIndex || routingPiece.current_step_index}`
              : `${model.id}-${part}`;
            const resolvedCycle = Number(cycleNumber || 1);
            const routingTargetPayload: ModalRoutingTarget | null = routingPiece
              ? {
                  piece: routingPiece,
                  groupId: routingGroupId ?? null,
                  groupName: routingGroupName,
                  groupPieceNames: routingGroupPieceNames,
                  stepIndex: Number(routingStepIndex || routingPiece.current_step_index || 1),
                  cycleNumber: resolvedCycle,
                  expectedQuantity: Number(expectedQuantity || 0)
                }
              : null;

            return (
              <div
                key={cardKey}
                className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] hover:border-indigo-300 dark:hover:border-indigo-500/50 shadow-sm hover:shadow-md transition-all duration-200 overflow-hidden flex flex-col justify-between group"
              >
                <div className="h-52 w-full overflow-hidden bg-slate-50 dark:bg-[#28292c] border-b border-slate-100 dark:border-[#3c4043] relative">
                  {model.image ? (
                    <ZoomableImage
                      src={model.image}
                      alt={model.model_code}
                      downloadName={`${model.model_code}.jpg`}
                      className="w-full h-full object-contain bg-slate-50 dark:bg-[#28292c] group-hover:scale-105 transition-transform duration-300"
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-slate-400 dark:text-[#9aa0a6]">
                      <Shirt className="w-10 h-10 opacity-40" />
                    </div>
                  )}

                  <span className="absolute top-3 end-3 px-3 py-1 rounded-full text-[11px] font-bold bg-indigo-600 text-white shadow-xs">
                    {routingGroupName
                      ? `🔗 ${routingGroupName}`
                      : routingPiece
                      ? routingPiece.name
                      : `${PART_EMOJI[part]} ${getPartLabel(part)}`}
                  </span>

                  {routingGroupPieceNames && routingGroupPieceNames.length > 1 && (
                    <span className="absolute top-11 end-3 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-600/95 text-white shadow-xs">
                      تجمّعت: {routingGroupPieceNames.join(' + ')}
                    </span>
                  )}

                  {routingPiece && resolvedCycle > 1 && (
                    <span className="absolute top-3 start-3 px-2.5 py-1 rounded-full text-[11px] font-black bg-amber-500 text-white shadow-xs">
                      🔄 دورة {resolvedCycle}
                    </span>
                  )}

                  <span className="absolute bottom-3 start-3 px-2.5 py-0.5 rounded-lg text-[10px] font-bold bg-white/90 dark:bg-[#1e1f20]/90 text-slate-800 dark:text-[#e3e3e3] border border-slate-200/80 dark:border-[#3c4043] backdrop-blur-xs">
                    {model.status}
                  </span>

                  {model.cutter_name && (
                    <span className="absolute bottom-3 end-3 px-2.5 py-0.5 rounded-lg text-[10px] font-bold bg-white/90 dark:bg-[#1e1f20]/90 text-slate-700 dark:text-[#e3e3e3] border border-slate-200/80 dark:border-[#3c4043] backdrop-blur-xs">
                      مقصدار: {model.cutter_name}
                    </span>
                  )}
                </div>

                <div className="p-4 sm:p-5 flex flex-col justify-between flex-grow space-y-4">
                  <div>
                    {/* Compact subtle workshop summary pill for post-stage QC */}
                    {workshopSummary && (
                      <div className="mb-2.5 px-2.5 py-1.5 rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] text-[10px] text-slate-600 dark:text-[#c4c7c5] flex flex-wrap items-center gap-x-2 gap-y-0.5 leading-snug">
                        <span className="inline-flex items-center gap-1 font-extrabold text-slate-900 dark:text-[#e3e3e3]">
                          <Factory className="w-3 h-3 text-indigo-600 dark:text-indigo-400 shrink-0" />
                          <span className="truncate max-w-[120px]">{workshopSummary.workshopName}</span>
                        </span>
                        {workshopSummary.dispatchedAt && (
                          <span className="text-slate-500 dark:text-[#9aa0a6] font-mono">
                            • خروج: {workshopSummary.dispatchedAt}
                          </span>
                        )}
                        {workshopSummary.receivedAt && (
                          <span className="text-emerald-700 dark:text-emerald-400 font-mono font-bold">
                            • استلام: {workshopSummary.receivedAt}
                          </span>
                        )}
                      </div>
                    )}

                    <div className="flex items-center justify-between gap-2 mb-1">
                      <h3 className="text-xl font-extrabold text-slate-900 dark:text-[#e3e3e3] truncate">
                        {model.model_code}
                      </h3>
                      <span className="text-xs px-2.5 py-0.5 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 border border-indigo-200/70 dark:border-indigo-800/60 rounded-lg font-bold shrink-0">
                        {routingPiece ? routingPiece.name : `${PART_EMOJI[part]} ${getPartLabel(part)}`}
                      </span>
                    </div>

                    {routingPiece && (routingPiece.group_name || resolvedCycle > 1) && (
                      <div className="flex items-center gap-1.5 flex-wrap mb-1.5">
                        {routingPiece.group_name && (
                          <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] border border-slate-200 dark:border-[#3c4043] text-[10px] font-bold">
                            ضمن: {routingPiece.group_name}
                          </span>
                        )}
                        {resolvedCycle > 1 && (
                          <span className="px-2 py-0.5 rounded-md bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60 text-[10px] font-black">
                            🔄 دورة {resolvedCycle}
                          </span>
                        )}
                      </div>
                    )}

                    <div className="flex items-center gap-1.5 flex-wrap mt-1 text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                      <span className="px-2 py-0.5 rounded-md bg-purple-50 dark:bg-purple-950/40 text-purple-800 dark:text-purple-300 border border-purple-200 dark:border-purple-800/60">
                        {mColors.length} ألوان
                      </span>
                      <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#c4c7c5] border border-slate-200 dark:border-[#3c4043]">
                        مقاسات: {mSizes.join('، ')}
                      </span>
                    </div>

                    {/* Stats summary table — كل الأرقام لهذه القطعة فقط */}
                    <div className="bg-slate-50 dark:bg-[#28292c] rounded-xl p-3 border border-slate-200/80 dark:border-[#3c4043] space-y-1.5 text-xs mt-3">
                      {routingPiece ? (
                        <div className="flex justify-between items-center text-slate-600 dark:text-[#9aa0a6]">
                          <span>العدد المتوقع لهذه الخطوة:</span>
                          <strong className="text-indigo-700 dark:text-indigo-300 font-extrabold">
                            {Number(expectedQuantity || 0).toLocaleString('en-US')} ق
                          </strong>
                        </div>
                      ) : (
                        <>
                          <div className="flex justify-between items-center text-slate-600 dark:text-[#9aa0a6]">
                            <span>المقصوص لهذه القطعة:</span>
                            <strong className="text-indigo-700 dark:text-indigo-300 font-extrabold">
                              {counts.cutPieces.toLocaleString('en-US')} ق
                            </strong>
                          </div>

                          {activeTab === 'before_print' && (
                            <div className="flex justify-between items-center text-slate-600 dark:text-[#9aa0a6]">
                              <span>المستهدف (الموديل):</span>
                              <strong className="text-slate-900 dark:text-[#e3e3e3]">
                                {counts.targetPieces.toLocaleString('en-US')} ق
                              </strong>
                            </div>
                          )}

                          {activeTab === 'after_print' && (
                            <>
                              <div className="flex justify-between items-center text-slate-600 dark:text-[#9aa0a6]">
                                <span>السليم قبل الطباعة:</span>
                                <strong className="text-blue-700 dark:text-blue-400 font-bold">
                                  {counts.beforePrintGood.toLocaleString('en-US')} ق
                                </strong>
                              </div>
                              <div className="flex justify-between items-center text-slate-600 dark:text-[#9aa0a6]">
                                <span>الداخل من الطباعة/التطريز:</span>
                                <strong className="text-indigo-700 dark:text-indigo-400 font-bold">
                                  {(counts.printReceived + counts.embroideryReceived).toLocaleString('en-US')} ق
                                </strong>
                              </div>
                            </>
                          )}

                          {activeTab === 'after_sewing' && (
                            <>
                              <div className="flex justify-between items-center text-slate-600 dark:text-[#9aa0a6]">
                                <span>المسلّم للمكن:</span>
                                <strong className="text-amber-700 dark:text-amber-400 font-bold">
                                  {counts.sewingSent.toLocaleString('en-US')} ق
                                </strong>
                              </div>
                              <div className="flex justify-between items-center text-slate-600 dark:text-[#9aa0a6]">
                                <span>الداخل من المكن:</span>
                                <strong className="text-emerald-700 dark:text-emerald-400 font-bold">
                                  {counts.sewingReceived.toLocaleString('en-US')} ق
                                </strong>
                              </div>
                            </>
                          )}
                        </>
                      )}

                      <div className="flex justify-between items-center text-emerald-700 dark:text-emerald-400 pt-1 border-t border-slate-200/80 dark:border-[#3c4043]">
                        <span>{hasStageData ? 'مسجل بالجدول هنا:' : 'لا يوجد عد مسجّل لهذه القطعة بعد:'}</span>
                        <strong className="font-black">
                          {hasStageData
                            ? `سليم: ${stageGood} | تالف: ${stageDefect}`
                            : '—'}
                        </strong>
                      </div>

                      {hasStageData && (
                        <div
                          className={`flex justify-between items-center font-bold ${
                            stageLoss > 0 ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-600 dark:text-emerald-400'
                          }`}
                        >
                          <span>{stageLoss > 0 ? 'فاقد هذه المرحلة:' : 'مطابق تماماً (لا فاقد):'}</span>
                          <strong className="font-black">
                            {stageLoss.toLocaleString('en-US')} ق
                          </strong>
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="space-y-2">
                    <button
                      onClick={() => handleOpenCountModal(model, part, routingTargetPayload)}
                      className="w-full py-2.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs transition shadow-sm flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Grid className="w-4 h-4" />
                      <span>فتح جدول الفرز (الألوان × المقاسات)</span>
                    </button>
                    {workshopSummary && canEdit && (
                      <button
                        type="button"
                        onClick={() =>
                          setEvalTarget({
                            workshopId: workshopSummary.workshopId,
                            workshopName: workshopSummary.workshopName,
                            stage: workshopSummary.stage,
                            modelId: model.id,
                            modelCode: model.model_code,
                            printDispatchId: workshopSummary.printDispatchId,
                            sewingDispatchId: workshopSummary.sewingDispatchId,
                            expectedDate: workshopSummary.expectedDate,
                            actualDate: workshopSummary.receivedAt,
                            existing: workshopSummary.existingEvaluation
                          })
                        }
                        className={`w-full py-2 px-4 rounded-xl font-bold text-xs border transition flex items-center justify-center gap-1.5 cursor-pointer ${
                          workshopSummary.existingEvaluation
                            ? 'bg-amber-100 dark:bg-amber-950/50 hover:bg-amber-200 dark:hover:bg-amber-900/50 text-amber-900 dark:text-amber-200 border-amber-300 dark:border-amber-700/70'
                            : 'bg-amber-50 dark:bg-amber-950/40 hover:bg-amber-100 dark:hover:bg-amber-950/60 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800/60'
                        }`}
                      >
                        <Star className="w-3.5 h-3.5 fill-amber-400 text-amber-500" />
                        <span>
                          {workshopSummary.existingEvaluation
                            ? `تقييم الورشة: ${workshopSummary.existingEvaluation.overall_score}/5 (تعديل)`
                            : 'تقييم أداء الورشة'}
                        </span>
                      </button>
                    )}
                    <button
                      onClick={() =>
                        handlePrintManualSheet(model, part, {
                          routingPieceId: routingPiece?.id ?? null,
                          routingGroupId: routingGroupId ?? null,
                          cycleNumber: cycleNumber ?? null,
                          pieceLabel: routingGroupName || routingPiece?.name
                        })
                      }
                      className="w-full py-2 px-4 rounded-xl bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-800 dark:text-[#e3e3e3] hover:bg-slate-50 dark:hover:bg-[#323438] font-bold text-xs transition flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Printer className="w-4 h-4" />
                      <span>🖐️ طباعة ورقة جرد يدوي (فارغة)</span>
                    </button>
                  </div>
                </div>
              </div>
            );
          })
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
                <div className="h-9 w-full rounded-xl bg-slate-100 dark:bg-[#28292c]" />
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
          <div className="col-span-full py-16 text-center bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] p-8 text-slate-400 dark:text-[#9aa0a6] shadow-sm">
            <ClipboardCheck className="w-12 h-12 mx-auto mb-2 text-indigo-300 dark:text-indigo-500/60" />
            <p className="font-bold text-slate-700 dark:text-[#e3e3e3] text-base">
              لا توجد قطع في مرحلة "{getStageTitle(activeTab)}" حالياً
            </p>
            <p className="text-xs text-slate-400 dark:text-[#9aa0a6] mt-1">
              كل قطعة (تيشرت / بنطلون / جاكيت) تظهر هنا بشكل مستقل عند وصولها للمرحلة.
            </p>
          </div>
        )}
      </div>
      )}

      {/* Ended parts in this QC stage (exclusive view when "الموديلات السابقة" is ON) */}
      {effectiveShowCompleted && (
        <div className="space-y-4 pt-2">
          <div className="flex items-center gap-3">
            <span className="h-px flex-grow bg-slate-200 dark:bg-[#28292c]" />
            <h3 className="text-sm font-black text-slate-700 dark:text-[#e3e3e3] whitespace-nowrap">
              الموديلات السابقة / المنتهية من "{getStageTitle(activeTab)}" ({endedTabCards.length})
            </h3>
            <span className="h-px flex-grow bg-slate-200 dark:bg-[#28292c]" />
          </div>

          {endedTabCards.length > 0 ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
              {endedTabCards.map(({ model, part, routingPiece, routingStepIndex, cycleNumber, expectedQuantity }) => (
                <div
                  key={
                    routingPiece
                      ? `${model.id}-ended-rp-${routingPiece.id}-s${routingStepIndex}`
                      : `${model.id}-${part}`
                  }
                  className="bg-slate-50/90 dark:bg-[#1e1f20]/70 rounded-2xl border-2 border-dashed border-slate-300 dark:border-[#3c4043] shadow-sm overflow-hidden flex flex-col justify-between"
                >
                  <div className="h-40 w-full overflow-hidden bg-slate-100 dark:bg-[#28292c] relative">
                    {model.image ? (
                      <ZoomableImage
                        src={model.image}
                        alt={model.model_code}
                        downloadName={`${model.model_code}.jpg`}
                        className="w-full h-full object-contain bg-white dark:bg-[#1e1f20] grayscale-[55%] opacity-90"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-slate-400 dark:text-[#9aa0a6]">
                        <Shirt className="w-8 h-8 opacity-40" />
                      </div>
                    )}
                    <span className="absolute top-3 end-3 px-2.5 py-1 rounded-full text-[10px] font-bold bg-slate-600 text-white">
                      {routingPiece ? routingPiece.name : `${PART_EMOJI[part]} ${getPartLabel(part)}`}
                    </span>
                    <span className="absolute bottom-3 start-3 px-2 py-0.5 rounded-lg text-[10px] font-bold bg-white/90 dark:bg-[#1e1f20]/90 text-slate-700 dark:text-[#e3e3e3] border border-slate-200/80 dark:border-[#3c4043]">
                      {model.status}
                    </span>
                  </div>

                  <div className="p-4 space-y-2">
                    <EndedModelBadge currentStage={currentStageLabel(model)} />
                    <h3 className="text-lg font-extrabold text-slate-900 dark:text-[#e3e3e3]">{model.model_code}</h3>
                    {routingPiece && (
                      <div className="flex flex-wrap items-center gap-1">
                        {routingPiece.group_name && (
                          <span className="px-2 py-0.5 rounded-md bg-slate-200 dark:bg-[#28292c] text-slate-700 dark:text-[#c4c7c5] text-[10px] font-bold">
                            ضمن: {routingPiece.group_name}
                          </span>
                        )}
                        {Number(cycleNumber || 1) > 1 && (
                          <span className="px-2 py-0.5 rounded-md bg-amber-100 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 text-[10px] font-bold">
                            🔄 دورة {cycleNumber}
                          </span>
                        )}
                      </div>
                    )}
                    <p className="text-[11px] text-slate-600 dark:text-[#9aa0a6] font-semibold">
                      تجاوزت هذه القطعة مرحلة {getStageTitle(activeTab)} بالفعل.
                    </p>
                    <div className="space-y-1.5 pt-1">
                      <button
                        onClick={() =>
                          handleOpenCountModal(
                            model,
                            part,
                            routingPiece
                              ? {
                                  piece: routingPiece,
                                  stepIndex: Number(routingStepIndex || routingPiece.current_step_index || 1),
                                  cycleNumber: Number(cycleNumber || 1),
                                  expectedQuantity: Number(expectedQuantity || 0)
                                }
                              : null
                          )
                        }
                        className="w-full py-2 px-4 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] border border-slate-200 dark:border-[#3c4043] font-bold text-xs transition flex items-center justify-center gap-1.5 cursor-pointer"
                      >
                        <Grid className="w-4 h-4" />
                        <span>عرض / تعديل جدول الفرز</span>
                      </button>
                      <div className="w-full py-2 rounded-xl bg-slate-100 dark:bg-[#28292c] text-slate-500 dark:text-[#9aa0a6] border border-slate-200 dark:border-[#3c4043] font-bold text-xs text-center cursor-not-allowed inline-flex items-center justify-center gap-1.5">
                        <Lock className="w-3.5 h-3.5" />
                        <span>تم تحويله مسبقاً — لا يمكن إعادة الترحيل</span>
                      </div>
                      <button
                        onClick={() =>
                          handlePrintManualSheet(model, part, {
                            routingPieceId: routingPiece?.id ?? null,
                            routingGroupId: routingPiece?.group_id ?? null,
                            cycleNumber: cycleNumber ?? null,
                            pieceLabel: routingPiece?.group_name || routingPiece?.name
                          })
                        }
                        className="w-full py-2 px-4 rounded-xl bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-800 dark:text-[#e3e3e3] hover:bg-slate-50 dark:hover:bg-[#323438] font-bold text-xs transition flex items-center justify-center gap-1.5 cursor-pointer"
                      >
                        <Printer className="w-4 h-4" />
                        <span>طباعة ورقة جرد يدوي (فارغة)</span>
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="py-8 text-center bg-white dark:bg-[#1e1f20] rounded-2xl border border-dashed border-slate-300 dark:border-[#3c4043] text-slate-400 dark:text-[#9aa0a6] text-sm font-bold">
              لا توجد قطع منتهية من مرحلة "{getStageTitle(activeTab)}" حالياً.
            </div>
          )}
        </div>
      )}

      {/* MODAL 1: Dynamic Matrix (Color x Size) for Good & Defect Counts */}
      {countingModel && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 dark:bg-black/75 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4 overflow-y-auto">
          <div className="bg-white dark:bg-[#1e1f20] rounded-2xl w-[95vw] sm:w-full max-w-6xl p-4 sm:p-6 shadow-2xl border border-slate-200 dark:border-[#3c4043] animate-in zoom-in-95 duration-150 my-auto max-h-[90vh] flex flex-col overflow-hidden">
            {/* Modal Header */}
            <div className="flex items-center justify-between pb-4 border-b border-slate-200 dark:border-[#3c4043] shrink-0">
              <div className="flex items-center gap-3">
                <div className="w-11 h-11 rounded-xl bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600 dark:text-indigo-400 flex items-center justify-center">
                  <Grid className="w-6 h-6" />
                </div>
                <div>
                  <h3 className="font-extrabold text-slate-900 dark:text-[#e3e3e3] text-base sm:text-lg flex flex-wrap items-center gap-2">
                    <span>مصفوفة الفرز والعد للموديل: {countingModel.model_code}</span>
                    {modalRoutingTarget && (
                      <span className="px-2.5 py-0.5 rounded-full text-xs font-black bg-indigo-600 text-white">
                        {modalRoutingTarget.piece.name}
                      </span>
                    )}
                    {modalRoutingTarget?.piece.group_name && (
                      <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] border border-slate-200 dark:border-[#3c4043]">
                        ضمن: {modalRoutingTarget.piece.group_name}
                      </span>
                    )}
                    {modalRoutingTarget && modalRoutingTarget.cycleNumber > 1 && (
                      <span className="px-2.5 py-0.5 rounded-full text-[11px] font-black bg-amber-500 text-white">
                        🔄 دورة {modalRoutingTarget.cycleNumber}
                      </span>
                    )}
                  </h3>
                  <p className="text-xs text-indigo-600 dark:text-indigo-400 font-bold">
                    المرحلة: {getStageTitle(activeTab)} — القطعة:{' '}
                    {modalRoutingTarget ? modalRoutingTarget.piece.name : getPartLabel(modalPart)} — إدخال (السليم والتالف) لكل لون ومقاس على حدة
                  </p>
                </div>
              </div>
              <button
                onClick={() => {
                  setCountingModel(null);
                  setModalRoutingTarget(null);
                }}
                className="w-8 h-8 rounded-full bg-slate-100 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] hover:bg-slate-200 dark:hover:bg-[#323438] flex items-center justify-center cursor-pointer transition"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Per-part selector: every garment part is counted independently */}
            {modalParts.length > 0 && (
              <div className="flex items-center gap-2 flex-wrap pt-3 shrink-0">
                <span className="text-xs font-bold text-slate-600 dark:text-[#9aa0a6]">القطعة:</span>
                {modalParts.map((part) => (
                  <button
                    key={part}
                    type="button"
                    onClick={() => setModalPart(part)}
                    className={`px-4 py-1.5 rounded-xl text-xs font-bold border transition cursor-pointer ${
                      modalPart === part
                        ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm'
                        : 'bg-white dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] border-slate-200 dark:border-[#3c4043] hover:border-indigo-400 dark:hover:border-indigo-500/60'
                    }`}
                  >
                    {getPartLabel(part)}
                  </button>
                ))}
                <span className="text-[11px] font-bold text-indigo-600 dark:text-indigo-400 ms-auto">
                  العدد المتاح للقطعة:{' '}
                  {Number(countingModel?.sewing_available?.[modalPart] ?? countingModel?.cut_summary?.[modalPart] ?? 0).toLocaleString('en-US')} قطعة
                </span>
              </div>
            )}

            {/* Compact subtle workshop summary pill in post-stage QC modal */}
            {modalWorkshopSummary && (
              <div className="mt-3 px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] flex flex-wrap items-center justify-between gap-2 text-[11px] shrink-0">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-slate-600 dark:text-[#c4c7c5]">
                  <span className="inline-flex items-center gap-1.5 font-extrabold text-slate-900 dark:text-[#e3e3e3]">
                    <Factory className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                    <span>
                      {activeTab === 'after_print' ? 'المطبعة / الورشة:' : 'ورشة المكن:'}{' '}
                      {modalWorkshopSummary.workshopName}
                    </span>
                  </span>
                  <span className="inline-flex items-center gap-1 font-mono text-slate-500 dark:text-[#9aa0a6]">
                    <Clock className="w-3 h-3 text-slate-400" />
                    <span>الخروج: {modalWorkshopSummary.dispatchedAt || '—'}</span>
                  </span>
                  <span className="inline-flex items-center gap-1 font-mono font-bold text-emerald-700 dark:text-emerald-400">
                    <CheckCircle className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                    <span>الاستلام: {modalWorkshopSummary.receivedAt || '—'}</span>
                  </span>
                </div>
                {modalWorkshopSummary.existingEvaluation && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60 font-black text-[10px]">
                    <Star className="w-3 h-3 fill-amber-400 text-amber-500" />
                    <span>تقييم مسجّل: {modalWorkshopSummary.existingEvaluation.overall_score}/5</span>
                  </span>
                )}
              </div>
            )}

            <form
              onSubmit={handleApproveAndAdvance}
              className="space-y-4 pt-4 overflow-y-auto flex-grow"
            >
              {/* Reference Summary Banner — أرقام القطعة المختارة فقط */}
              <div className="bg-slate-50 dark:bg-[#28292c] rounded-xl p-3.5 border border-slate-200 dark:border-[#3c4043] grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 text-xs">
                <div>
                  <span className="text-slate-600 dark:text-[#9aa0a6] block">
                    {modalRoutingTarget
                      ? `المتوقع لهذه الخطوة (${modalRoutingTarget.piece.name}):`
                      : `المقصوص الفعلي (${getPartLabel(modalPart)}):`}
                  </span>
                  <strong className="text-slate-900 dark:text-[#e3e3e3] text-sm font-black">
                    {(modalRoutingTarget ? modalRoutingTarget.expectedQuantity : modalCounts?.cutPieces || 0).toLocaleString('en-US')} قطعة
                  </strong>
                </div>

                {activeTab === 'before_print' && (
                  <div>
                    <span className="text-slate-600 dark:text-[#9aa0a6] block">المستهدف (الموديل):</span>
                    <strong className="text-slate-900 dark:text-[#e3e3e3] text-sm font-black">
                      {(countingModel.target_cut_quantity || 0).toLocaleString('en-US')} قطعة
                    </strong>
                  </div>
                )}

                {activeTab === 'after_print' && (
                  <>
                    <div>
                      <span className="text-slate-600 dark:text-[#9aa0a6] block">
                        السليم قبل الطباعة ({getPartLabel(modalPart)}):
                      </span>
                      <strong className="text-blue-700 dark:text-blue-400 text-sm font-black">
                        {(modalCounts?.beforePrintGood || 0).toLocaleString('en-US')} قطعة
                      </strong>
                    </div>
                    <div>
                      <span className="text-slate-600 dark:text-[#9aa0a6] block">الداخل من الطباعة/التطريز:</span>
                      <strong className="text-indigo-700 dark:text-indigo-400 text-sm font-black">
                        {(
                          (modalCounts?.printReceived || 0) +
                          (modalCounts?.embroideryReceived || 0)
                        ).toLocaleString('en-US')}{' '}
                        قطعة
                      </strong>
                      <span className="block text-[10px] text-slate-400 dark:text-[#9aa0a6]">
                        مرسل: {(
                          (modalCounts?.printSent || 0) +
                          (modalCounts?.embroiderySent || 0)
                        ).toLocaleString('en-US')}
                      </span>
                    </div>
                  </>
                )}

                {activeTab === 'after_sewing' && (
                  <>
                    <div>
                      <span className="text-slate-600 dark:text-[#9aa0a6] block">المسلّم للمكن:</span>
                      <strong className="text-amber-700 dark:text-amber-400 text-sm font-black">
                        {(modalCounts?.sewingSent || 0).toLocaleString('en-US')} قطعة
                      </strong>
                    </div>
                    <div>
                      <span className="text-slate-600 dark:text-[#9aa0a6] block">الداخل من المكن:</span>
                      <strong className="text-emerald-700 dark:text-emerald-400 text-sm font-black">
                        {(modalCounts?.sewingReceived || 0).toLocaleString('en-US')} قطعة
                      </strong>
                    </div>
                  </>
                )}

                <div className="bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 rounded-xl px-3 py-1.5">
                  <span className="text-emerald-700 dark:text-emerald-300 font-bold block">إجمالي السليم بالجدول:</span>
                  <strong className="text-emerald-900 dark:text-emerald-200 text-base font-black">
                    {modalTotalGood.toLocaleString('en-US')} قطعة
                  </strong>
                </div>
                <div className="bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 rounded-xl px-3 py-1.5">
                  <span className="text-rose-700 dark:text-rose-300 font-bold block">إجمالي التالف (الهالك):</span>
                  <strong className="text-rose-900 dark:text-rose-200 text-base font-black">
                    {modalTotalDefect.toLocaleString('en-US')} قطعة
                  </strong>
                </div>
              </div>

              {/* Auto-fill good cells from cutting spreads */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-bold text-slate-600 dark:text-[#9aa0a6]">
                  خانة "السليم" تُملأ تلقائياً بالعدد المقصوص الفعلي لكل لون ومقاس — راجع الأرقام ثم اعتمد.
                </span>
                <button
                  type="button"
                  onClick={handleFillGoodFromCutting}
                  disabled={!canEdit}
                  title="يملأ خانة السليم في كل الخلايا بالعدد المقصوص المحسوب من فرشات القص"
                  className="flex items-center gap-1.5 px-4 py-1.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 hover:bg-emerald-100 dark:hover:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800/60 font-bold text-[11px] shadow-2xs transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>🔄 ملء تلقائي من أعداد القص</span>
                </button>
              </div>

              {/* DYNAMIC MATRIX TABLE (Colors x Sizes) */}
              <div className="rounded-2xl border border-slate-200 dark:border-[#3c4043] overflow-x-auto shadow-sm">
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="bg-slate-50 dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] font-bold">
                      <th className="p-3 text-right border-b border-e border-slate-200 dark:border-[#3c4043] min-w-[170px] text-slate-900 dark:text-[#e3e3e3]">
                        اللون / المقاس
                      </th>
                      {modalSizes.map((sz) => (
                        <th
                          key={sz}
                          className="p-2.5 text-center border-b border-e border-slate-200 dark:border-[#3c4043] min-w-[125px]"
                        >
                          <div className="text-sm font-black text-slate-900 dark:text-[#e3e3e3] mb-1">
                            مقاس {sz}
                          </div>
                          <div className="grid grid-cols-2 gap-1 text-[10px] font-extrabold">
                            <span className="bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 py-0.5 rounded">
                              سليم
                            </span>
                            <span className="bg-rose-100 dark:bg-rose-950/60 text-rose-800 dark:text-rose-300 py-0.5 rounded">
                              تالف
                            </span>
                          </div>
                        </th>
                      ))}
                      <th className="p-3 text-center border-b border-slate-200 dark:border-[#3c4043] bg-slate-100 dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] min-w-[120px]">
                        إجمالي اللون
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-[#3c4043]/70">
                    {modalColors.map((colName) => {
                      let rowGood = 0;
                      let rowDefect = 0;
                      modalSizes.forEach((sz) => {
                        const cell = matrixState[makeCellKey(colName, sz)];
                        rowGood += Number(cell?.good) || 0;
                        rowDefect += Number(cell?.defect) || 0;
                      });

                      return (
                        <tr key={colName} className="hover:bg-slate-50/80 dark:hover:bg-[#28292c]/70 transition">
                          <td className="p-3 font-black text-slate-900 dark:text-[#e3e3e3] bg-slate-50 dark:bg-[#28292c]/70 border-e border-slate-200 dark:border-[#3c4043]">
                            🎨 {colName}
                          </td>

                          {modalSizes.map((sz) => {
                            const cell = matrixState[makeCellKey(colName, sz)] || {
                              good: 0,
                              defect: 0
                            };
                            return (
                              <td
                                key={sz}
                                className="p-2 border-e border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] align-middle"
                              >
                                <div className="grid grid-cols-2 gap-1.5">
                                  {/* Good pieces input */}
                                  <div>
                                    <input
                                      type="number"
                                      min={0}
                                      disabled={!canEdit}
                                      value={cell.good === 0 ? '' : cell.good}
                                      placeholder="0"
                                      onChange={(e) =>
                                        handleCellChange(
                                          colName,
                                          sz,
                                          'good',
                                          parseInt(e.target.value) || 0
                                        )
                                      }
                                      title={`القطع السليمة (${colName} - مقاس ${sz})`}
                                      className="w-full px-1.5 py-1.5 rounded-lg border-2 border-emerald-300 dark:border-emerald-700/80 bg-emerald-50/30 dark:bg-emerald-950/30 text-center font-black text-emerald-900 dark:text-emerald-200 placeholder-slate-400 dark:placeholder-[#8e918f] text-xs focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
                                    />
                                  </div>
                                  {/* Defect pieces input */}
                                  <div>
                                    <input
                                      type="number"
                                      min={0}
                                      disabled={!canEdit}
                                      value={cell.defect === 0 ? '' : cell.defect}
                                      placeholder="0"
                                      onChange={(e) =>
                                        handleCellChange(
                                          colName,
                                          sz,
                                          'defect',
                                          parseInt(e.target.value) || 0
                                        )
                                      }
                                      title={`القطع التالفة (${colName} - مقاس ${sz})`}
                                      className="w-full px-1.5 py-1.5 rounded-lg border-2 border-rose-300 dark:border-rose-700/80 bg-rose-50/30 dark:bg-rose-950/30 text-center font-black text-rose-900 dark:text-rose-200 placeholder-slate-400 dark:placeholder-[#8e918f] text-xs focus:outline-hidden focus:ring-2 focus:ring-rose-500"
                                    />
                                  </div>
                                </div>
                              </td>
                            );
                          })}

                          {/* Row Totals */}
                          <td className="p-2.5 text-center bg-slate-50 dark:bg-[#28292c]/70 font-bold">
                            <div className="flex flex-col gap-0.5 text-[11px]">
                              <span className="text-emerald-700 dark:text-emerald-400 font-black">
                                سليم: {rowGood}
                              </span>
                              <span className="text-rose-600 dark:text-rose-400 font-bold">
                                تالف: {rowDefect}
                              </span>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>

                  {/* Column Totals Footer */}
                  <tfoot>
                    <tr className="bg-slate-100 dark:bg-[#28292c] border-t-2 border-slate-200 dark:border-[#3c4043] font-bold">
                      <td className="p-3 text-slate-900 dark:text-[#e3e3e3] font-black border-e border-slate-200 dark:border-[#3c4043]">
                        إجمالي المقاس
                      </td>
                      {modalSizes.map((sz) => {
                        let colGood = 0;
                        let colDefect = 0;
                        modalColors.forEach((colName) => {
                          const cell = matrixState[makeCellKey(colName, sz)];
                          colGood += Number(cell?.good) || 0;
                          colDefect += Number(cell?.defect) || 0;
                        });
                        return (
                          <td
                            key={sz}
                            className="p-2 text-center border-e border-slate-200 dark:border-[#3c4043]"
                          >
                            <div className="grid grid-cols-2 gap-1 text-[11px]">
                              <span className="px-1 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950/60 text-emerald-900 dark:text-emerald-300 font-black">
                                {colGood}
                              </span>
                              <span className="px-1 py-0.5 rounded bg-rose-100 dark:bg-rose-950/60 text-rose-900 dark:text-rose-300 font-black">
                                {colDefect}
                              </span>
                            </div>
                          </td>
                        );
                      })}
                      <td className="p-2.5 text-center bg-indigo-50 dark:bg-indigo-950/50 text-indigo-950 dark:text-indigo-200 font-black">
                        <div className="text-xs">سليم: {modalTotalGood}</div>
                        <div className="text-[11px] text-rose-700 dark:text-rose-400">
                          تالف: {modalTotalDefect}
                        </div>
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>

              {/* Deficit Calculation Preview against Cut Pieces / Expected Qty */}
              {(() => {
                const cutCount = modalRoutingTarget
                  ? Number(modalRoutingTarget.expectedQuantity || 0)
                  : modalCounts?.cutPieces || 0;
                const deficit = cutCount - modalTotalGood;
                return (
                  <div
                    className={`p-3 rounded-xl border text-xs flex items-center justify-between ${
                      deficit > 0
                        ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800/60 text-amber-900 dark:text-amber-200'
                        : deficit < 0
                        ? 'bg-blue-50 dark:bg-blue-950/40 border-blue-200 dark:border-blue-800/60 text-blue-900 dark:text-blue-200'
                        : 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800/60 text-emerald-900 dark:text-emerald-200'
                    }`}
                  >
                    <span className="font-bold">
                      {deficit > 0
                        ? '⚠️ الفرق بين المقصوص وإجمالي السليم بالجدول:'
                        : deficit < 0
                        ? 'زيادة عن المقصوص:'
                        : '✅ إجمالي السليم بالجدول مطابق للمقصوص تماماً:'}
                    </span>
                    <strong className="text-sm font-black">
                      {Math.abs(deficit).toLocaleString('en-US')} قطعة{' '}
                      {deficit > 0 ? 'عجز / هالك' : deficit < 0 ? 'زيادة' : ''}
                    </strong>
                  </div>
                );
              })()}

              {/* QC Notes gated by stage-specific notes permission */}
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-xs font-bold text-slate-700 dark:text-[#c4c7c5] flex items-center gap-1.5">
                    <FileText className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                    <span>
                      ملاحظات{' '}
                      {activeTab === 'before_print'
                        ? 'الفرز قبل الطباعة'
                        : activeTab === 'after_print'
                        ? 'الفرز بعد الطباعة'
                        : 'الفرز بعد المكن'}{' '}
                      (اختياري)
                    </span>
                  </label>
                  {!canWriteNotesForCurrentStage && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60 text-[10px] font-bold">
                      <Lock className="w-3 h-3" />
                      يتطلب صلاحية ملاحظات{' '}
                      {activeTab === 'before_print'
                        ? 'الفرز قبل الطباعة'
                        : 'الفرز بعد الطباعة'}
                    </span>
                  )}
                </div>
                <textarea
                  rows={2}
                  disabled={!canWriteNotesForCurrentStage}
                  value={qcNotes}
                  onChange={(e) => setQcNotes(e.target.value)}
                  placeholder={
                    canWriteNotesForCurrentStage
                      ? 'أي ملاحظات حول عيوب الألوان والمقاسات، الطباعة، نظافة التشغيل، الخ (اختياري)...'
                      : 'ليس لديك صلاحية كتابة ملاحظات في هذه المرحلة'
                  }
                  className="w-full px-3 py-2 bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] rounded-xl text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 disabled:bg-slate-100 dark:disabled:bg-[#28292c]/50 disabled:text-slate-400 dark:disabled:text-[#8e918f]"
                />
              </div>

              {/* Post-stage QC Workshop Evaluation (delivery timeliness, work quality, finishing quality) */}
              {modalWorkshopSummary && canEdit && (
                <InlineWorkshopEvaluationBox
                  workshopName={modalWorkshopSummary.workshopName}
                  stage={modalWorkshopSummary.stage}
                  expectedDate={modalWorkshopSummary.expectedDate}
                  actualDate={modalWorkshopSummary.receivedAt}
                  title={
                    activeTab === 'after_print'
                      ? `تقييم أداء المطبعة / الورشة (${modalWorkshopSummary.workshopName})`
                      : `تقييم أداء ورشة المكن (${modalWorkshopSummary.workshopName})`
                  }
                  isEditing={Boolean(modalWorkshopSummary.existingEvaluation)}
                  draft={evalDraft}
                  onChange={setEvalDraft}
                />
              )}

              <div className="pt-3 flex flex-wrap items-center justify-end gap-2.5 border-t border-slate-200 dark:border-[#3c4043]">
                <button
                  type="button"
                  onClick={() => setCountingModel(null)}
                  className="px-5 py-2.5 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] font-bold text-xs transition cursor-pointer"
                >
                  إغلاق
                </button>
                {canEdit && (
                  <>
                    <button
                      type="button"
                      onClick={handleSaveMatrixOnly}
                      className="px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs shadow-sm transition flex items-center gap-1.5 cursor-pointer"
                    >
                      <Save className="w-4 h-4" />
                      <span>حفظ الجدول فقط (بدون ترحيل المرحلة)</span>
                    </button>
                    {isModalPartEnded ? (
                      <button
                        type="button"
                        disabled
                        className="px-6 py-2.5 rounded-xl bg-slate-100 dark:bg-[#28292c] text-slate-500 dark:text-[#9aa0a6] border border-slate-200 dark:border-[#3c4043] font-bold text-xs flex items-center gap-2 cursor-not-allowed"
                      >
                        <Lock className="w-4 h-4" />
                        <span>
                          🔒 تم الانتهاء وخرج بالفعل من هذه المرحلة ({currentStageLabel(countingModel)})
                        </span>
                      </button>
                    ) : (
                      <button
                        type="submit"
                        className="px-6 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shadow-sm transition flex items-center gap-2 cursor-pointer"
                      >
                        <CheckCircle className="w-4 h-4" />
                        <span>اعتماد جدول العد وتوجيه الموديل للخطوة التالية</span>
                      </button>
                    )}
                  </>
                )}
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 2: Printable Stage Inventory Report */}
      {showPrintModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 dark:bg-black/75 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4">
          <div className="bg-white dark:bg-[#1e1f20] rounded-2xl w-[95vw] sm:w-full max-w-4xl p-4 sm:p-6 shadow-2xl border border-slate-200 dark:border-[#3c4043] flex flex-col max-h-[90vh] overflow-hidden">
            <div className="flex items-center justify-between pb-4 border-b border-slate-200 dark:border-[#3c4043]">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600 dark:text-indigo-400 flex items-center justify-center">
                  <Printer className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-extrabold text-slate-900 dark:text-[#e3e3e3] text-lg">
                    تقرير جرد مرحلة: {getStageTitle(activeTab)}
                  </h3>
                  <p className="text-xs text-slate-600 dark:text-[#9aa0a6]">
                    كشف تفصيلي يبين (العدد المقصوص، العدد الفعلي السليم، التالف، والعجز)
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handlePrintStageReport}
                  className="px-4 py-2 rounded-xl bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-800 dark:text-[#e3e3e3] hover:bg-slate-50 dark:hover:bg-[#323438] font-bold text-xs shadow-sm transition flex items-center gap-1.5 cursor-pointer"
                >
                  <Printer className="w-4 h-4" />
                  <span>طباعة فورية</span>
                </button>
                <button
                  onClick={() => setShowPrintModal(false)}
                  className="w-8 h-8 rounded-full bg-slate-100 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] hover:bg-slate-200 dark:hover:bg-[#323438] flex items-center justify-center cursor-pointer transition"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Printable Content Area — Print-Protected pure white sheet */}
            <div
              className="overflow-auto flex-grow p-3 sm:p-4 mt-3 rounded-xl bg-white text-black border border-slate-200 print:p-0 print:mt-0 print:border-0"
              id="qc-printable-report"
            >
              <div className="text-center mb-6 border-b border-slate-300 pb-4">
                <div className="flex items-center justify-center mb-1">
                  {isImageLogo(globalSettings?.logo) ? (
                    <img
                      src={globalSettings?.logo}
                      alt={globalSettings?.site_name || 'شعار المصنع'}
                      className="h-12 w-auto max-w-[170px] object-contain"
                      onError={(e) => {
                        (e.target as HTMLImageElement).style.display = 'none';
                      }}
                    />
                  ) : (
                    <span className="text-3xl leading-none">
                      {globalSettings?.logo || '🏭'}
                    </span>
                  )}
                </div>
                <h1 className="text-xl font-black text-slate-900">
                  {globalSettings?.site_name ||
                    'مصنع الملابس الجاهزة - نظام إدارة الإنتاج'}
                </h1>
                <h2 className="text-base font-bold text-purple-800 mt-1">
                  تقرير تدقيق ومطابقة مرحلة الفرز: {getStageTitle(activeTab)}
                </h2>
                <div className="text-xs text-slate-500 mt-1 flex justify-center gap-6">
                  <span>تاريخ التقرير: {new Date().toLocaleDateString('ar-EG-u-nu-latn')}</span>
                  <span>عدد قطع الفرز: {currentTabCards.length}</span>
                </div>
              </div>

              <table className="w-full text-right border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-100 border-y border-slate-300 text-slate-700 font-bold">
                    <th className="py-2.5 px-3">#</th>
                    <th className="py-2.5 px-3">كود الموديل</th>
                    <th className="py-2.5 px-3">القطعة</th>
                    <th className="py-2.5 px-3">نوع الموديل</th>
                    <th className="py-2.5 px-3">المقصدار</th>
                    <th className="py-2.5 px-3 text-center">الداخل للمرحلة</th>
                    <th className="py-2.5 px-3 text-center">المقصوص لهذه القطعة</th>
                    <th className="py-2.5 px-3 text-center">العدد السليم</th>
                    <th className="py-2.5 px-3 text-center">التالف</th>
                    <th className="py-2.5 px-3 text-center">العجز / الفاقد</th>
                    <th className="py-2.5 px-3">ملاحظات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {currentTabCards.map(({ model, part }, idx) => {
                    // أرقام هذه القطعة فقط (وليس إجمالي الموديل) — نفس مصدر بطاقة الفرز.
                    const counts = qcPartStageCounts({
                      model,
                      part,
                      qcRecords,
                      printDispatches,
                      sewingDispatches,
                      normalizePartKey
                    });
                    const cut = counts.cutPieces;
                    const actual =
                      activeTab === 'before_print'
                        ? counts.beforePrintGood
                        : activeTab === 'after_print'
                        ? counts.afterPrintGood
                        : counts.afterSewingGood;
                    const stageDefects =
                      activeTab === 'before_print'
                        ? counts.beforePrintDefect
                        : activeTab === 'after_print'
                        ? counts.afterPrintDefect
                        : counts.afterSewingDefect;
                    // العدد الذي دخل هذه المرحلة فعلياً لهذه القطعة (دون عد مزدوج عند المرور بطباعة + تطريز معاً).
                    const beforeCap = counts.beforePrintGood || cut;
                    const bothPrintAndEmb = counts.printSent > 0 && counts.embroiderySent > 0;
                    const isSequentialBoth =
                      bothPrintAndEmb &&
                      (beforeCap > 0 ? counts.printSent + counts.embroiderySent > beforeCap : true);
                    const effectiveAfterPrintReceived = isSequentialBoth
                      ? counts.printReceived > 0 && counts.embroideryReceived > 0
                        ? Math.min(counts.printReceived, counts.embroideryReceived)
                        : Math.max(counts.printReceived, counts.embroideryReceived)
                      : counts.printReceived + counts.embroideryReceived;
                    const stageEntry =
                      activeTab === 'before_print'
                        ? cut
                        : activeTab === 'after_print'
                        ? effectiveAfterPrintReceived ||
                          counts.beforePrintGood ||
                          cut
                        : counts.sewingReceived ||
                          counts.sewingSent ||
                          counts.afterPrintGood ||
                          cut;
                    const deficit = stageEntry - actual;

                    return (
                      <tr key={`${model.id}-${part}`} className="hover:bg-slate-50">
                        <td className="py-2 px-3 font-semibold text-slate-400">
                          {idx + 1}
                        </td>
                        <td className="py-2 px-3 font-black text-slate-900">
                          {model.model_code}
                        </td>
                        <td className="py-2 px-3 text-purple-800 font-bold">
                          {PART_EMOJI[part]} {getPartLabel(part)}
                        </td>
                        <td className="py-2 px-3 text-slate-700">
                          {model.model_type || '-'}
                        </td>
                        <td className="py-2 px-3 text-slate-700">
                          {model.cutter_name || '-'}
                        </td>
                        <td className="py-2 px-3 text-center text-slate-600">
                          {stageEntry.toLocaleString('en-US')}
                        </td>
                        <td className="py-2 px-3 text-center font-bold text-slate-900">
                          {cut.toLocaleString('en-US')}
                        </td>
                        <td className="py-2 px-3 text-center font-extrabold text-emerald-700">
                          {actual > 0 ? actual.toLocaleString('en-US') : 'قيد العد'}
                        </td>
                        <td className="py-2 px-3 text-center font-bold text-rose-600">
                          {stageDefects > 0
                            ? stageDefects.toLocaleString('en-US')
                            : '0'}
                        </td>
                        <td className="py-2 px-3 text-center">
                          {actual > 0 ? (
                            deficit > 0 ? (
                              <span className="font-black text-red-600">
                                {deficit.toLocaleString('en-US')} (عجز)
                              </span>
                            ) : deficit < 0 ? (
                              <span className="font-bold text-blue-600">
                                {Math.abs(deficit).toLocaleString('en-US')} (زيادة)
                              </span>
                            ) : (
                              <span className="font-bold text-emerald-600">
                                مطابق (0)
                              </span>
                            )
                          ) : (
                            '-'
                          )}
                        </td>
                        <td className="py-2 px-3 text-slate-500 text-[11px]">
                          {model.design_notes ||
                            model.notes_shirt ||
                            model.notes_pants ||
                            '-'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>

              <div className="mt-6 pt-4 border-t border-slate-300 grid grid-cols-2 gap-4 text-xs text-slate-700 font-bold px-2">
                <div className="border border-slate-400 rounded-lg p-3 min-h-[82px] flex flex-col justify-between text-center bg-white">
                  <div>توقيع مسؤول الفرز والكنترول</div>
                  <div className="border-t border-dashed border-slate-400 w-4/5 mx-auto" />
                </div>
                <div className="border border-slate-400 rounded-lg p-3 min-h-[82px] flex flex-col justify-between text-center bg-white">
                  <div>توقيع مدير الإنتاج</div>
                  <div className="border-t border-dashed border-slate-400 w-4/5 mx-auto" />
                </div>
              </div>
            </div>

            <div className="pt-4 mt-3 border-t border-slate-200 dark:border-[#3c4043] flex justify-end">
              <button
                onClick={() => setShowPrintModal(false)}
                className="px-6 py-2 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] font-bold text-xs transition cursor-pointer"
              >
                إغلاق
              </button>
            </div>
          </div>
        </div>
      )}

      {qcPrintPreview && (
        <QCPrintPreviewModal
          config={qcPrintPreview}
          onClose={() => setQcPrintPreview(null)}
        />
      )}

      <WorkshopEvaluationModal target={evalTarget} onClose={() => setEvalTarget(null)} />
    </div>
  );
};