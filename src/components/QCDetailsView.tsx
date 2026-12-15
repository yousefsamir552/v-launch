import React, { useState, useEffect, useMemo } from 'react';
import { useApp } from '../context/AppContext';
import {
  ArrowRight,
  Printer,
  CheckCircle2,
  FileSpreadsheet,
  FileText,
  Lock,
  Grid,
  Save,
  Sparkles,
  Factory,
  Clock,
  Star
} from 'lucide-react';
import {
  QCStageType,
  QCMatrixCellInput,
  GarmentPart,
  ModelRoutingPieceSummary,
  PART_EMOJI,
  PART_STAGE_LABELS,
  PartStage,
  getPartLabel
} from '../types';
import { QCPrintPreviewConfig, QCPrintPreviewModal } from './QCPrintPreviewModal';
import { stageBeyond } from '../utils/completedModels';
import { ZoomableImage } from './ZoomableImage';
import {
  resolveDefaultGoodQtyForCell,
  findSavedQcCell
} from '../utils/qcCutDefaults';
import { qcPartStageCounts } from '../utils/qcStageCounts';
import { resolveQCStageWorkshopSummary } from '../utils/qcWorkshopContext';
import { resolveQCFacilityForPrint } from '../utils/printFacilityResolver';
import { useModalBackHandler } from '../utils/mobileBackNav';
import {
  InlineEvaluationDraft,
  InlineWorkshopEvaluationBox,
  WorkshopEvaluationModal,
  WorkshopEvaluationTarget,
  createInitialEvaluationDraft
} from './WorkshopEvaluationModal';

interface QCDetailsViewProps {
  modelId: string;
  onBack: () => void;
  onFinishedApproval: () => void;
}

export const QCDetailsView: React.FC<QCDetailsViewProps> = ({
  modelId,
  onBack,
  onFinishedApproval
}) => {
  const {
    models,
    getModelParts,
    getPartStages,
    getModelColorList,
    getModelSizeList,
    qcRecords,
    cuttingRecords,
    printDispatches,
    sewingDispatches,
    workshops,
    workshopEvaluations,
    submitWorkshopEvaluation,
    normalizePartKey,
    saveQCMatrix,
    recordQCStageCount,
    exportQcCsv,
    hasPermission,
    canAddQCBeforePrintNotes,
    canAddQCAfterPrintNotes,
    globalSettings
  } = useApp();

  const canEdit = hasPermission('qc', true);
  const model = models.find((m) => m.id === modelId);
  const modelParts = getModelParts(modelId);
  const isCustomRouting = model?.routing_mode === 'custom';
  const routingPieces: ModelRoutingPieceSummary[] = useMemo(
    () => (isCustomRouting && model ? model.routing_pieces || model.routing_pieces_summary || [] : []),
    [isCustomRouting, model]
  );

  const [selectedStage, setSelectedStage] = useState<QCStageType>(() => {
    if (model?.routing_mode === 'custom') {
      const pcs = model.routing_pieces || model.routing_pieces_summary || [];
      if (pcs.some((p) => p.current_stage_key === 'qc_after_sewing')) return 'after_sewing';
      if (pcs.some((p) => p.current_stage_key === 'qc_after_print')) return 'after_print';
      if (pcs.some((p) => p.current_stage_key === 'qc_before_print')) return 'before_print';
    }
    // Prefer the stage implied by the per-part tracking so the right tab opens.
    const stages = Object.values(getPartStages(modelId));
    if (stages.includes('qc_after_sewing')) return 'after_sewing';
    if (stages.includes('qc_after_print')) return 'after_print';
    if (stages.includes('qc_before_print')) return 'before_print';
    if (model?.status === 'العد بعد الطباعة') return 'after_print';
    if (model?.status === 'العد بعد المكن') return 'after_sewing';
    return 'before_print';
  });

  const [selectedPart, setSelectedPart] = useState<GarmentPart>(() => {
    const targetStage =
      selectedStage === 'before_print'
        ? 'qc_before_print'
        : selectedStage === 'after_print'
        ? 'qc_after_print'
        : 'qc_after_sewing';
    const stages = getPartStages(modelId);
    return modelParts.find((part) => stages[part] === targetStage) || modelParts[0] || 'shirt';
  });

  const [selectedRoutingPieceId, setSelectedRoutingPieceId] = useState<number | null>(() => {
    if (model?.routing_mode !== 'custom') return null;
    const pcs = model.routing_pieces || model.routing_pieces_summary || [];
    const targetStage =
      selectedStage === 'before_print'
        ? 'qc_before_print'
        : selectedStage === 'after_print'
        ? 'qc_after_print'
        : 'qc_after_sewing';
    const matching = pcs.find((p) => p.current_stage_key === targetStage);
    return matching?.id ?? pcs[0]?.id ?? null;
  });

  const activeRoutingPiece = useMemo(() => {
    if (!isCustomRouting || routingPieces.length === 0) return null;
    return routingPieces.find((p) => p.id === selectedRoutingPieceId) || routingPieces[0] || null;
  }, [isCustomRouting, routingPieces, selectedRoutingPieceId]);

  const activeRoutingStageKey =
    selectedStage === 'before_print'
      ? 'qc_before_print'
      : selectedStage === 'after_print'
      ? 'qc_after_print'
      : 'qc_after_sewing';

  const activeRoutingStepInfo = useMemo(() => {
    if (!activeRoutingPiece) return null;
    const steps = activeRoutingPiece.steps || [];
    const curIdx = Number(activeRoutingPiece.current_step_index || 1);
    const curStep = steps.find(
      (s) => Number(s.step_index) === curIdx && s.stage_key === activeRoutingStageKey
    );
    if (curStep) {
      return {
        stepIndex: curStep.step_index,
        cycleNumber: Number(curStep.cycle_number || 1),
        isEnded: false,
        expectedQuantity: Number(activeRoutingPiece.expected_quantity || 0)
      };
    }
    const pastSteps = steps.filter(
      (s) => s.stage_key === activeRoutingStageKey && Number(s.step_index) < curIdx
    );
    if (pastSteps.length > 0) {
      const last = pastSteps[pastSteps.length - 1];
      return {
        stepIndex: last.step_index,
        cycleNumber: Number(last.cycle_number || 1),
        isEnded: true,
        expectedQuantity: Number(activeRoutingPiece.expected_quantity || 0)
      };
    }
    const futureStep = steps.find((s) => s.stage_key === activeRoutingStageKey);
    return {
      stepIndex: futureStep ? futureStep.step_index : curIdx,
      cycleNumber: futureStep ? Number(futureStep.cycle_number || 1) : 1,
      isEnded: !futureStep,
      expectedQuantity: Number(activeRoutingPiece.expected_quantity || 0)
    };
  }, [activeRoutingPiece, activeRoutingStageKey]);

  const effectiveSelectedPart: GarmentPart = useMemo(() => {
    if (isCustomRouting && activeRoutingPiece) {
      if (
        activeRoutingPiece.group_garment_type === 'shirt' ||
        activeRoutingPiece.group_garment_type === 'pants' ||
        activeRoutingPiece.group_garment_type === 'jacket' ||
        activeRoutingPiece.group_garment_type === 'single'
      ) {
        return activeRoutingPiece.group_garment_type;
      }
      return normalizePartKey(activeRoutingPiece.group_name || activeRoutingPiece.name);
    }
    return selectedPart;
  }, [isCustomRouting, activeRoutingPiece, selectedPart, normalizePartKey]);

  const [qcPrintPreview, setQcPrintPreview] = useState<QCPrintPreviewConfig | null>(null);
  const [evalTarget, setEvalTarget] = useState<WorkshopEvaluationTarget | null>(null);
  const [evalDraft, setEvalDraft] = useState<InlineEvaluationDraft>(() =>
    createInitialEvaluationDraft()
  );

  useModalBackHandler(Boolean(qcPrintPreview), () => setQcPrintPreview(null));

  const workshopSummary = useMemo(() => {
    if (!model) return null;
    return resolveQCStageWorkshopSummary({
      stage: selectedStage,
      model,
      part: selectedPart,
      printDispatches,
      sewingDispatches,
      workshops,
      workshopEvaluations,
      normalizePartKey
    });
  }, [
    model,
    selectedStage,
    selectedPart,
    printDispatches,
    sewingDispatches,
    workshops,
    workshopEvaluations,
    normalizePartKey
  ]);

  useEffect(() => {
    if (workshopSummary) {
      setEvalDraft(
        createInitialEvaluationDraft(
          workshopSummary.expectedDate,
          workshopSummary.receivedAt,
          workshopSummary.existingEvaluation,
          workshopSummary.stage
        )
      );
    } else {
      setEvalDraft(createInitialEvaluationDraft());
    }
  }, [
    modelId,
    selectedStage,
    selectedPart,
    workshopSummary?.workshopName,
    workshopSummary?.existingEvaluation?.id
  ]);

  const selectedPartStages = getPartStages(modelId);
  const selectedStageKey = (
    selectedStage === 'before_print'
      ? 'qc_before_print'
      : selectedStage === 'after_print'
      ? 'qc_after_print'
      : 'qc_after_sewing'
  ) as PartStage;
  // قطعة غادرت مرحلة الفرز المختارة بالفعل لا يمكن ترحيلها مرة أخرى.
  const isSelectedPartEnded = isCustomRouting && activeRoutingStepInfo
    ? activeRoutingStepInfo.isEnded
    : stageBeyond(selectedPartStages[selectedPart], selectedStageKey);

  const canWriteNotes =
    selectedStage === 'before_print'
      ? canAddQCBeforePrintNotes()
      : canAddQCAfterPrintNotes();

  const rawColorList = getModelColorList(modelId, effectiveSelectedPart);
  const colorList =
    rawColorList.length > 0
      ? rawColorList
      : isCustomRouting
      ? getModelColorList(modelId)
      : rawColorList;
  const sizeList = getModelSizeList(modelId);

  const makeCellKey = (color: string, size: string) => `${color}___${size}`;

  const [matrixState, setMatrixState] = useState<
    Record<string, { good: number; defect: number }>
  >({});
  const [defectNotes, setDefectNotes] = useState('');

  /**
   * العدد الافتراضي لخانة "السليم" في جدول العد لهذا (اللون × المقاس):
   * العدد المقصوص الفعلي من فرشات القص، أو العدد المعتمد من المرحلة السابقة
   * (بعد الطباعة / بعد المكن) إن وُجد أكبر من صفر.
   */
  const getDefaultGoodQtyForCell = (
    targetModelId: string,
    part: GarmentPart,
    stage: QCStageType,
    colorName: string,
    sizeName: string,
    allColors: string[],
    allSizes: string[]
  ): number =>
    resolveDefaultGoodQtyForCell(
      { cuttingRecords, qcRecords, normalizePartKey },
      targetModelId,
      part,
      stage,
      colorName,
      sizeName,
      allColors,
      allSizes
    );

  useEffect(() => {
    const stageRecs = qcRecords.filter((r) => {
      if (r.model_id !== modelId || r.stage !== selectedStage) return false;
      if (isCustomRouting && activeRoutingPiece && activeRoutingStepInfo) {
        return (
          Number(r.routing_piece_id ?? r.routingPieceId ?? 0) === activeRoutingPiece.id &&
          Number(r.routing_step_index ?? r.routingStepIndex ?? 0) === activeRoutingStepInfo.stepIndex &&
          Number(r.cycle_number ?? r.cycleNumber ?? 1) === activeRoutingStepInfo.cycleNumber
        );
      }
      return (
        !(r.routing_piece_id ?? r.routingPieceId) &&
        normalizePartKey(r.part_type || r.partType) === selectedPart
      );
    });
    // الخلايا المحفوظة تظهر بقيمها المحفوظة، والخلايا التي لم تُعدّ بعد تُملأ تلقائياً
    // بالعدد المتوقع للخطوة أو العدد المقصوص (لون × مقاس) حتى يراجع المستخدم ويعتمد مباشرة.
    const nextMatrix: Record<string, { good: number; defect: number }> = {};
    let existingNote = '';

    const totalCells = Math.max(1, colorList.length * sizeList.length);
    const routingExpected =
      isCustomRouting && activeRoutingStepInfo
        ? Math.max(0, Number(activeRoutingStepInfo.expectedQuantity || 0))
        : 0;
    let cellIdx = 0;

    colorList.forEach((col) => {
      sizeList.forEach((sz) => {
        const match = findSavedQcCell(stageRecs, col, sz);

        if (match) {
          nextMatrix[makeCellKey(col, sz)] = {
            good: Number(match.good_qty ?? match.counted_pieces ?? 0),
            defect: Number(match.defect_qty ?? match.defect_pieces ?? 0)
          };
        } else if (isCustomRouting && activeRoutingPiece && routingExpected > 0) {
          const base = Math.floor(routingExpected / totalCells);
          const rem = routingExpected % totalCells;
          nextMatrix[makeCellKey(col, sz)] = {
            good: base + (cellIdx < rem ? 1 : 0),
            defect: 0
          };
        } else {
          nextMatrix[makeCellKey(col, sz)] = {
            good: getDefaultGoodQtyForCell(
              modelId,
              effectiveSelectedPart,
              selectedStage,
              col,
              sz,
              colorList,
              sizeList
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

    setMatrixState(nextMatrix);
    setDefectNotes(existingNote);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    modelId,
    selectedStage,
    selectedPart,
    activeRoutingPiece?.id,
    activeRoutingStepInfo?.stepIndex,
    activeRoutingStepInfo?.cycleNumber,
    qcRecords,
    cuttingRecords,
    colorList.join('|'),
    sizeList.join('|')
  ]);

  // زر "ملء تلقائي من أعداد القص": يعيد ملء خانات السليم بالعدد المقصوص في أي وقت.
  const handleFillGoodFromCutting = () => {
    const nextMatrix: Record<string, { good: number; defect: number }> = {};
    colorList.forEach((col) => {
      sizeList.forEach((sz) => {
        const key = makeCellKey(col, sz);
        nextMatrix[key] = {
          good: getDefaultGoodQtyForCell(
            modelId,
            selectedPart,
            selectedStage,
            col,
            sz,
            colorList,
            sizeList
          ),
          defect: Number(matrixState[key]?.defect) || 0
        };
      });
    });
    setMatrixState(nextMatrix);
  };

  // Build a per-part (color × size) snapshot from the saved QC records so the printed
  // worker sheet includes EVERY model part, not only the currently selected one.
  const printMatrixByPart = useMemo(() => {
    const result: Record<
      string,
      { colors: string[]; matrix: Record<string, { good: number; defect: number }> }
    > = {};
    modelParts.forEach((part) => {
      const partColors = getModelColorList(modelId, part);
      const partRecs = qcRecords.filter(
        (r) =>
          r.model_id === modelId &&
          r.stage === selectedStage &&
          normalizePartKey(r.part_type || r.partType || 'shirt') === part
      );
      const matrix: Record<string, { good: number; defect: number }> = {};
      partColors.forEach((col) => {
        sizeList.forEach((sz) => {
          const match = findSavedQcCell(partRecs, col, sz);
          matrix[makeCellKey(col, sz)] = {
            good: match ? Number(match.good_qty ?? match.counted_pieces ?? 0) : 0,
            defect: match ? Number(match.defect_qty ?? match.defect_pieces ?? 0) : 0
          };
        });
      });
      result[part] = { colors: partColors, matrix };
    });
    return result;
  }, [modelParts.join('|'), modelId, selectedStage, qcRecords, sizeList.join('|'), getModelColorList]);

  if (!model) {
    return (
      <div className="bg-white dark:bg-slate-900 rounded-2xl p-8 text-center text-slate-600 dark:text-slate-400 border border-slate-200 dark:border-slate-800 shadow-sm">
        <p className="font-bold text-lg text-slate-900 dark:text-slate-100">الموديل غير موجود</p>
        <button
          onClick={onBack}
          className="mt-4 px-6 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-bold text-xs transition cursor-pointer"
        >
          العودة لقائمة الفرز
        </button>
      </div>
    );
  }

  // أرقام القطعة المختارة فقط (من سجلات القص/المطابع/المكن) — شريط مرجعي قبل الجدول.
  const partCounts = qcPartStageCounts({
    model,
    part: selectedPart,
    qcRecords,
    printDispatches,
    sewingDispatches,
    normalizePartKey
  });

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

  const buildMatrixEntries = (): QCMatrixCellInput[] => {
    const entries: QCMatrixCellInput[] = [];
    colorList.forEach((col) => {
      sizeList.forEach((sz) => {
        const cell = matrixState[makeCellKey(col, sz)] || { good: 0, defect: 0 };
        entries.push({
          part_type: selectedPart,
          color_name: col,
          size: sz,
          good_qty: Number(cell.good) || 0,
          defect_qty: Number(cell.defect) || 0,
          notes: canWriteNotes ? defectNotes.trim() : ''
        });
      });
    });
    return entries;
  };

  const submitWorkshopEvalIfEnabled = async () => {
    if (!workshopSummary || !evalDraft.enabled) return;
    await submitWorkshopEvaluation({
      workshopId: workshopSummary.workshopId,
      workshopName: workshopSummary.workshopName,
      stage: workshopSummary.stage,
      modelId,
      printDispatchId: workshopSummary.printDispatchId,
      sewingDispatchId: workshopSummary.sewingDispatchId,
      deliveryTimeliness: evalDraft.deliveryTimeliness,
      workQuality: evalDraft.workQuality,
      finishingQuality: evalDraft.finishingQuality,
      criteriaScores: evalDraft.criteriaScores,
      notes: evalDraft.notes
    });
  };

  const confirmBeforePrintOverCut = (sumGood: number, sumDefect: number): boolean => {
    if (selectedStage !== 'before_print') return true;
    const cutPieces =
      partCounts.cutPieces || Number(model.cut_summary?.[selectedPart] ?? 0);
    if (cutPieces <= 0) return true;
    const totalEntered = sumGood + sumDefect;
    if (sumGood > cutPieces) {
      return window.confirm(
        `⚠️ تنبيه: العدد المدخل (${sumGood}) أكبر من العدد المقصوص للقطعة (${cutPieces}). هل أنت متأكد من المتابعة وتسجيل هذا العدد؟`
      );
    }
    if (totalEntered > cutPieces) {
      return window.confirm(
        `⚠️ تنبيه: إجمالي العدد المدخل (${totalEntered} = ${sumGood} سليم + ${sumDefect} تالف) أكبر من العدد المقصوص للقطعة (${cutPieces}). هل أنت متأكد من المتابعة وتسجيل هذا العدد؟`
      );
    }
    return true;
  };

  const handleSaveMatrix = async (e: React.FormEvent) => {
    e.preventDefault();
    const entries = buildMatrixEntries();
    const sumGood = entries.reduce((s, item) => s + item.good_qty, 0);
    const sumDefect = entries.reduce((s, item) => s + item.defect_qty, 0);
    if (!confirmBeforePrintOverCut(sumGood, sumDefect)) {
      return;
    }
    saveQCMatrix({
      modelId,
      stage: selectedStage,
      partType: effectiveSelectedPart,
      ...(isCustomRouting && activeRoutingPiece && activeRoutingStepInfo
        ? {
            routingPieceId: activeRoutingPiece.id,
            routingStepIndex: activeRoutingStepInfo.stepIndex,
            cycleNumber: activeRoutingStepInfo.cycleNumber
          }
        : {}),
      matrixEntries: entries,
      notes: canWriteNotes ? defectNotes.trim() : ''
    });
    await submitWorkshopEvalIfEnabled();
  };

  const handleFinishQC = async () => {
    if (isSelectedPartEnded) {
      alert('تم الانتهاء وخرجت هذه القطعة من المرحلة بالفعل ولا يمكن إعادة ترحيلها.');
      return;
    }
    const entries = buildMatrixEntries();
    const sumGood = entries.reduce((s, item) => s + item.good_qty, 0);
    const sumDefect = entries.reduce((s, item) => s + item.defect_qty, 0);

    if (sumGood === 0 && sumDefect === 0) {
      alert('يرجى إدخال أعداد القطع السليمة أو التالفة في جدول المصفوفة قبل الاعتماد!');
      return;
    }
    if (!confirmBeforePrintOverCut(sumGood, sumDefect)) {
      return;
    }
    if (
      window.confirm(
        'هل أنت متأكد من اعتماد مصفوفة الفرز وتحويل القطعة للمرحلة التالية؟'
      )
    ) {
      recordQCStageCount({
        modelId,
        stage: selectedStage,
        partType: effectiveSelectedPart,
        ...(isCustomRouting && activeRoutingPiece && activeRoutingStepInfo
          ? {
              routingPieceId: activeRoutingPiece.id,
              routingStepIndex: activeRoutingStepInfo.stepIndex,
              cycleNumber: activeRoutingStepInfo.cycleNumber
            }
          : {}),
        piecesCounted: sumGood,
        defectQty: sumDefect,
        matrixEntries: entries,
        defectNotes: canWriteNotes ? defectNotes.trim() : '',
        advanceStage: true
      });
      await submitWorkshopEvalIfEnabled();

      if (isCustomRouting && activeRoutingPiece) {
        const remainingPieces = routingPieces.filter(
          (p) => p.id !== activeRoutingPiece.id && p.current_stage_key === activeRoutingStageKey
        );
        if (remainingPieces.length === 0) {
          onFinishedApproval();
        }
        return;
      }

      // Stay on the screen while another part is still waiting in this stage.
      const stageKey =
        selectedStage === 'before_print'
          ? 'qc_before_print'
          : selectedStage === 'after_print'
          ? 'qc_after_print'
          : 'qc_after_sewing';
      const remainingParts = modelParts.filter(
        (part) =>
          part !== selectedPart &&
          (selectedPartStages[part] || 'cutting') === stageKey
      );
      if (remainingParts.length === 0) {
        onFinishedApproval();
      }
    }
  };

  const totalGood = Object.values(matrixState).reduce(
    (sum, c) => sum + (Number(c.good) || 0),
    0
  );
  const totalDefect = Object.values(matrixState).reduce(
    (sum, c) => sum + (Number(c.defect) || 0),
    0
  );
  const totalCounted = totalGood + totalDefect;
  const defectRate =
    totalCounted > 0 ? ((totalDefect / totalCounted) * 100).toFixed(1) : '0';

  const modelQCRecords = qcRecords.filter(
    (r) =>
      r.model_id === modelId &&
      r.stage === selectedStage &&
      (r.part_type || 'shirt') === selectedPart
  );

  const printStageLabel =
    selectedStage === 'before_print'
      ? 'العد قبل الطباعة'
      : selectedStage === 'after_print'
      ? 'العد بعد الطباعة'
      : 'العد بعد المكن';

  const resolvedPrintFacility = resolveQCFacilityForPrint({
    stage: selectedStage,
    model,
    part: selectedPart,
    printDispatches,
    sewingDispatches,
    normalizePartKey
  });

  const handlePrintWorkerSheet = () => {
    const notesText = [model.design_notes, model.notes_shirt, model.notes_pants, model.notes_jacket]
      .filter((t) => t && String(t).trim())
      .join(' • ');

    setQcPrintPreview({
      mode: 'worker_matrix',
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
      stageLabel: printStageLabel,
      sizes: sizeList,
      parts: modelParts.map((part) => ({
        key: part,
        colors: printMatrixByPart[part]?.colors || [],
        matrix: printMatrixByPart[part]?.matrix || {}
      })),
      notes: notesText,
      ...(resolvedPrintFacility
        ? {
            facilityLabel: resolvedPrintFacility.facilityLabel,
            facilityName: resolvedPrintFacility.facilityName,
            printshopName: resolvedPrintFacility.printshopName,
            sewingWorkshopName: resolvedPrintFacility.sewingWorkshopName
          }
        : {})
    });
  };

  return (
    <div className="space-y-6 animate-in fade-in duration-200">
      {/* Top action buttons (hidden on print) */}
      <div className="no-print flex items-center justify-between flex-wrap gap-3">
        <button
          onClick={onBack}
          className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-extrabold transition cursor-pointer"
        >
          <ArrowRight className="w-4 h-4" />
          <span>← العودة لقائمة الفرز</span>
        </button>

        <div className="flex flex-wrap items-center gap-2">
          {modelQCRecords.length > 0 && (
            <button
              type="button"
              onClick={() => exportQcCsv(modelId)}
              className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shadow-sm transition cursor-pointer"
            >
              <FileSpreadsheet className="w-4 h-4" />
              <span>📥 تصدير المصفوفة Excel</span>
            </button>
          )}
          <button
            type="button"
            onClick={() =>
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
                stageLabel: printStageLabel,
                sizes: sizeList,
                parts: modelParts.map((part) => ({
                  key: part,
                  colors: getModelColorList(modelId, part)
                })),
                ...(resolvedPrintFacility
                  ? {
                      facilityLabel: resolvedPrintFacility.facilityLabel,
                      facilityName: resolvedPrintFacility.facilityName,
                      printshopName: resolvedPrintFacility.printshopName,
                      sewingWorkshopName: resolvedPrintFacility.sewingWorkshopName
                    }
                  : {})
              })
            }
            className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-700 font-bold text-xs shadow-sm transition cursor-pointer"
          >
            <Printer className="w-4 h-4" />
            <span>🖐️ ورقة جرد يدوي (فارغة)</span>
          </button>
          <button
            type="button"
            onClick={handlePrintWorkerSheet}
            className="flex items-center gap-2 px-4 py-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-700 font-bold text-xs shadow-sm transition cursor-pointer"
          >
            <Printer className="w-4 h-4" />
            <span>🖨️ طباعة ورقة الجرد للعامل</span>
          </button>
        </div>
      </div>

      {/* Model Info Header Card */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl p-4 sm:p-6 border border-slate-200 dark:border-slate-800 shadow-sm flex flex-col md:flex-row items-start md:items-center justify-between gap-4 sm:gap-6">
        <div className="flex flex-col sm:flex-row sm:items-center gap-4 sm:gap-6 min-w-0 w-full md:w-auto">
          <div className="w-24 h-24 sm:w-28 sm:h-28 rounded-xl overflow-hidden bg-slate-50 dark:bg-slate-800/80 shrink-0 border border-slate-200 dark:border-slate-700">
            <ZoomableImage
              src={model.image}
              alt={model.model_code}
              downloadName={`${model.model_code}.jpg`}
              className="w-full h-full object-contain bg-slate-50 dark:bg-slate-800/80"
            />
          </div>

          <div className="flex-grow min-w-0">
            <h1 className="text-xl sm:text-2xl font-black text-slate-900 dark:text-slate-100 tracking-tight mb-1 break-words">
              مصفوفة فرز موديل:{' '}
              <span className="text-indigo-600 dark:text-indigo-400">{model.model_code}</span>
            </h1>
            <p className="text-xs text-slate-600 dark:text-slate-400 font-semibold mb-1.5">
              ألوان قطعة {getPartLabel(selectedPart)}:{' '}
              <span className="text-slate-900 dark:text-slate-100">
                {colorList.join('، ') || 'غير محدد'}
              </span>
            </p>
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-xs text-slate-600 dark:text-slate-400 font-medium">
                المقاسات المتاحة:
              </span>
              {sizeList.map((s) => (
                <span
                  key={s}
                  className="px-2.5 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 text-xs font-bold border border-slate-200 dark:border-slate-700"
                >
                  {s}
                </span>
              ))}
            </div>
          </div>
        </div>

        {/* Stage Selector Tabs */}
        <div className="no-print flex flex-wrap gap-1 w-full md:w-auto bg-slate-100 dark:bg-slate-800/80 p-1.5 rounded-xl border border-slate-200 dark:border-slate-700">
          {(
            [
              ['before_print', 'العد قبل الطباعة'],
              ['after_print', 'العد بعد الطباعة'],
              ['after_sewing', 'العد بعد المكن']
            ] as [QCStageType, string][]
          ).map(([st, label]) => (
            <button
              key={st}
              type="button"
              onClick={() => setSelectedStage(st)}
              className={`px-3.5 py-2 rounded-lg text-xs font-bold transition cursor-pointer ${
                selectedStage === st
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Compact subtle workshop summary pill for post-stage QC */}
      {workshopSummary && (
        <div className="no-print px-4 py-2.5 rounded-2xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-slate-600 dark:text-slate-300">
            <span className="inline-flex items-center gap-1.5 font-extrabold text-slate-900 dark:text-slate-100">
              <Factory className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
              <span>
                {selectedStage === 'after_print' ? 'المطبعة / الورشة:' : 'ورشة المكن:'}{' '}
                {workshopSummary.workshopName}
              </span>
            </span>
            <span className="inline-flex items-center gap-1 font-mono text-slate-500 dark:text-slate-400">
              <Clock className="w-3.5 h-3.5 text-slate-400" />
              <span>الخروج: {workshopSummary.dispatchedAt || '—'}</span>
            </span>
            <span className="inline-flex items-center gap-1 font-mono font-bold text-emerald-700 dark:text-emerald-400">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>الاستلام: {workshopSummary.receivedAt || '—'}</span>
            </span>
          </div>
          {canEdit && (
            <button
              type="button"
              onClick={() =>
                setEvalTarget({
                  workshopId: workshopSummary.workshopId,
                  workshopName: workshopSummary.workshopName,
                  stage: workshopSummary.stage,
                  modelId,
                  modelCode: model.model_code,
                  printDispatchId: workshopSummary.printDispatchId,
                  sewingDispatchId: workshopSummary.sewingDispatchId,
                  expectedDate: workshopSummary.expectedDate,
                  actualDate: workshopSummary.receivedAt,
                  existing: workshopSummary.existingEvaluation
                })
              }
              className={`inline-flex items-center gap-1 px-3 py-1 rounded-full text-[11px] font-bold border transition cursor-pointer ${
                workshopSummary.existingEvaluation
                  ? 'bg-amber-100 dark:bg-amber-950/50 hover:bg-amber-200 dark:hover:bg-amber-900/50 text-amber-900 dark:text-amber-200 border-amber-300 dark:border-amber-700/70'
                  : 'bg-amber-50 dark:bg-amber-950/40 hover:bg-amber-100 dark:hover:bg-amber-950/60 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800/60'
              }`}
            >
              <Star className="w-3.5 h-3.5 fill-amber-400 text-amber-500" />
              <span>
                {workshopSummary.existingEvaluation
                  ? `تقييم الورشة: ${workshopSummary.existingEvaluation.overall_score}/5`
                  : 'تقييم الورشة'}
              </span>
            </button>
          )}
        </div>
      )}

      {/* Garment part / Routing piece selector — each piece is counted independently */}
      <div className="no-print flex items-center gap-2 flex-wrap bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 px-4 py-3 shadow-sm">
        <span className="text-xs font-extrabold text-slate-600 dark:text-slate-400">القطعة:</span>
        {isCustomRouting && routingPieces.length > 0
          ? routingPieces.map((piece) => {
              const active = activeRoutingPiece?.id === piece.id;
              const cycle = Number(piece.current_cycle_number || 1);
              return (
                <button
                  key={piece.id}
                  type="button"
                  onClick={() => setSelectedRoutingPieceId(piece.id)}
                  title={piece.current_step_label || ''}
                  className={`px-4 py-1.5 rounded-xl text-xs font-bold border transition cursor-pointer inline-flex items-center gap-1.5 ${
                    active
                      ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm'
                      : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:border-indigo-400 dark:hover:border-indigo-500/60'
                  }`}
                >
                  <span>{piece.name}</span>
                  {piece.group_name && (
                    <span
                      className={`text-[10px] font-semibold ${
                        active ? 'text-indigo-100' : 'text-slate-500 dark:text-slate-400'
                      }`}
                    >
                      (ضمن: {piece.group_name})
                    </span>
                  )}
                  {cycle > 1 && (
                    <span className="px-1.5 py-0.5 rounded-md bg-amber-500 text-white text-[10px] font-black">
                      🔄 دورة {cycle}
                    </span>
                  )}
                </button>
              );
            })
          : modelParts.map((part) => {
              const partStage = selectedPartStages[part] || 'cutting';
              return (
                <button
                  key={part}
                  type="button"
                  onClick={() => setSelectedPart(part)}
                  title={`المرحلة الحالية: ${PART_STAGE_LABELS[partStage]}`}
                  className={`px-4 py-1.5 rounded-xl text-xs font-bold border transition cursor-pointer ${
                    selectedPart === part
                      ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm'
                      : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:border-indigo-400 dark:hover:border-indigo-500/60'
                  }`}
                >
                  <span>
                    {PART_EMOJI[part]} {getPartLabel(part)}
                  </span>
                  <span
                    className={`ms-1 text-[10px] font-semibold ${
                      selectedPart === part ? 'text-indigo-100' : 'text-slate-400 dark:text-slate-400'
                    }`}
                  >
                    — {PART_STAGE_LABELS[partStage]}
                  </span>
                </button>
              );
            })}
        <span className="ms-auto text-[11px] font-bold text-indigo-700 dark:text-indigo-400">
          {isCustomRouting && activeRoutingStepInfo
            ? `المتوقع لهذه الخطوة: ${Number(activeRoutingStepInfo.expectedQuantity || 0).toLocaleString('en-US')} قطعة`
            : `المتاح للخياطة: ${Number(
                model.sewing_available?.[selectedPart] ??
                  model.cut_summary?.[selectedPart] ??
                  0
              ).toLocaleString('en-US')} قطعة`}
        </span>
      </div>

      {/* Interactive Matrix Table & Summary */}
      <div className="no-print bg-white dark:bg-slate-900 rounded-2xl p-6 border border-slate-200 dark:border-slate-800 shadow-sm border-t-4 border-t-indigo-600 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-extrabold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Grid className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
              <span>
                📊 جدول مصفوفة الفرز (الألوان × المقاسات) —{' '}
                {selectedStage === 'before_print'
                  ? 'العد قبل الطباعة'
                  : selectedStage === 'after_print'
                  ? 'العد بعد الطباعة'
                  : 'العد بعد المكن'}
              </span>
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
              أدخل عدد القطع السليمة وعدد القطع التالفة لكل تقاطع بين اللون والمقاس.
            </p>
          </div>

          <div className="grid grid-cols-3 gap-2 text-center text-xs min-w-[280px]">
            <div className="p-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60">
              <span className="text-[10px] text-emerald-700 dark:text-emerald-300 font-bold block">
                إجمالي السليم
              </span>
              <strong className="text-base text-emerald-900 dark:text-emerald-200 font-black">
                {totalGood}
              </strong>
            </div>
            <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60">
              <span className="text-[10px] text-rose-700 dark:text-rose-300 font-bold block">
                إجمالي التالف
              </span>
              <strong className="text-base text-rose-900 dark:text-rose-200 font-black">
                {totalDefect}
              </strong>
            </div>
            <div className="p-2.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800/60">
              <span className="text-[10px] text-indigo-700 dark:text-indigo-300 font-bold block">
                نسبة التالف
              </span>
              <strong className="text-base text-indigo-900 dark:text-indigo-200 font-black">
                {defectRate}%
              </strong>
            </div>
          </div>
        </div>

        {/* شريط مرجعي موحّد: من أين دخلت قطع هذه القطعة، وما المتوقع، وما سُجّل فعلياً */}
        {(() => {
          // عند مرور نفس القطعة بطباعة + تطريز معاً لا نجمع الإرساليتين مرتين.
          const beforeCap = partCounts.beforePrintGood || partCounts.cutPieces;
          const bothPrintAndEmbroidery =
            partCounts.printSent > 0 && partCounts.embroiderySent > 0;
          const isSequentialBoth =
            bothPrintAndEmbroidery &&
            (beforeCap > 0
              ? partCounts.printSent + partCounts.embroiderySent > beforeCap
              : true);
          const effectiveAfterPrintReceived = isSequentialBoth
            ? partCounts.printReceived > 0 && partCounts.embroideryReceived > 0
              ? Math.min(partCounts.printReceived, partCounts.embroideryReceived)
              : Math.max(partCounts.printReceived, partCounts.embroideryReceived)
            : partCounts.printReceived + partCounts.embroideryReceived;
          const effectiveAfterPrintSent = isSequentialBoth
            ? Math.max(partCounts.printSent, partCounts.embroiderySent)
            : partCounts.printSent + partCounts.embroiderySent;

          const stageEntry =
            selectedStage === 'before_print'
              ? partCounts.cutPieces
              : selectedStage === 'after_print'
              ? effectiveAfterPrintReceived ||
                partCounts.beforePrintGood ||
                partCounts.cutPieces
              : partCounts.sewingReceived ||
                partCounts.sewingSent ||
                partCounts.afterPrintGood ||
                partCounts.cutPieces;
          const stageDiff = Math.max(0, stageEntry - totalGood);
          return (
            <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 p-3.5">
              <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-3 lg:grid-cols-5">
                <div>
                  <span className="block text-slate-600 dark:text-slate-400">
                    المقصوص الفعلي ({getPartLabel(selectedPart)}):
                  </span>
                  <strong className="text-sm font-black text-slate-900 dark:text-slate-100">
                    {partCounts.cutPieces.toLocaleString('en-US')}
                  </strong>
                </div>

                {selectedStage === 'before_print' && (
                  <div>
                    <span className="block text-slate-600 dark:text-slate-400">التالف قبل الطباعة:</span>
                    <strong className="text-sm font-black text-rose-700 dark:text-rose-400">
                      {partCounts.beforePrintDefect.toLocaleString('en-US')}
                    </strong>
                  </div>
                )}

                {selectedStage === 'after_print' && (
                  <>
                    <div>
                      <span className="block text-slate-600 dark:text-slate-400">السليم قبل الطباعة:</span>
                      <strong className="text-sm font-black text-blue-700 dark:text-blue-400">
                        {partCounts.beforePrintGood.toLocaleString('en-US')}
                      </strong>
                    </div>
                    <div>
                      <span className="block text-slate-600 dark:text-slate-400">الداخل من الطباعة/التطريز:</span>
                      <strong className="text-sm font-black text-indigo-700 dark:text-indigo-400">
                        {effectiveAfterPrintReceived.toLocaleString('en-US')}
                      </strong>
                      <span className="block text-[10px] text-slate-400 dark:text-slate-400">
                        مرسل: {effectiveAfterPrintSent.toLocaleString('en-US')}
                        {partCounts.printSent > 0 && partCounts.embroiderySent > 0
                          ? ` • طباعة: ${partCounts.printReceived.toLocaleString('en-US')}/${partCounts.printSent.toLocaleString('en-US')} • تطريز: ${partCounts.embroideryReceived.toLocaleString('en-US')}/${partCounts.embroiderySent.toLocaleString('en-US')}`
                          : partCounts.embroiderySent > 0
                          ? ` • تطريز: ${partCounts.embroideryReceived.toLocaleString('en-US')}/${partCounts.embroiderySent.toLocaleString('en-US')}`
                          : ''}
                      </span>
                    </div>
                  </>
                )}

                {selectedStage === 'after_sewing' && (
                  <>
                    <div>
                      <span className="block text-slate-600 dark:text-slate-400">المسلّم للمكن:</span>
                      <strong className="text-sm font-black text-amber-700 dark:text-amber-400">
                        {partCounts.sewingSent.toLocaleString('en-US')}
                      </strong>
                    </div>
                    <div>
                      <span className="block text-slate-600 dark:text-slate-400">الداخل من المكن:</span>
                      <strong className="text-sm font-black text-emerald-700 dark:text-emerald-400">
                        {partCounts.sewingReceived.toLocaleString('en-US')}
                      </strong>
                    </div>
                  </>
                )}

                <div className="rounded-xl border border-emerald-200 dark:border-emerald-800/60 bg-emerald-50 dark:bg-emerald-950/40 px-3 py-1.5">
                  <span className="block font-bold text-emerald-700 dark:text-emerald-300">المسجل هنا (سليم):</span>
                  <strong className="text-base font-black text-emerald-900 dark:text-emerald-200">
                    {totalGood.toLocaleString('en-US')}
                  </strong>
                </div>
                <div className="rounded-xl border border-rose-200 dark:border-rose-800/60 bg-rose-50 dark:bg-rose-950/40 px-3 py-1.5">
                  <span className="block font-bold text-rose-700 dark:text-rose-300">فرق هذه المرحلة:</span>
                  <strong className="text-base font-black text-rose-900 dark:text-rose-200">
                    {stageDiff.toLocaleString('en-US')}
                  </strong>
                </div>
              </div>
            </div>
          );
        })()}

        <form onSubmit={handleSaveMatrix} className="space-y-5">
          {/* Auto-fill good cells from cutting spreads */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-bold text-slate-600 dark:text-slate-400">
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

          {/* Matrix Table */}
          <div className="rounded-2xl border border-slate-200 dark:border-slate-700 overflow-x-auto shadow-sm">
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="bg-slate-50 dark:bg-slate-800/80 text-slate-700 dark:text-slate-200 font-bold">
                  <th className="p-3.5 text-right border-b border-e border-slate-200 dark:border-slate-700 min-w-[180px] text-slate-900 dark:text-slate-100">
                    اللون / المقاس
                  </th>
                  {sizeList.map((sz) => (
                    <th
                      key={sz}
                      className="p-2.5 text-center border-b border-e border-slate-200 dark:border-slate-700 min-w-[130px]"
                    >
                      <div className="text-sm font-black text-slate-900 dark:text-slate-100 mb-1">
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
                  <th className="p-3.5 text-center border-b border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100 min-w-[120px]">
                    إجمالي اللون
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {colorList.map((colName) => {
                  let rowGood = 0;
                  let rowDefect = 0;
                  sizeList.forEach((sz) => {
                    const cell = matrixState[makeCellKey(colName, sz)];
                    rowGood += Number(cell?.good) || 0;
                    rowDefect += Number(cell?.defect) || 0;
                  });

                  return (
                    <tr key={colName} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition">
                      <td className="p-3 font-black text-slate-900 dark:text-slate-100 bg-slate-50 dark:bg-slate-800/60 border-e border-slate-200 dark:border-slate-700">
                        🎨 {colName}
                      </td>
                      {sizeList.map((sz) => {
                        const cell = matrixState[makeCellKey(colName, sz)] || {
                          good: 0,
                          defect: 0
                        };
                        return (
                          <td
                            key={sz}
                            className="p-2 border-e border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 align-middle"
                          >
                            <div className="grid grid-cols-2 gap-1.5">
                              <input
                                type="number"
                                min="0"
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
                                title={`سليم (${colName} - ${sz})`}
                                className="w-full px-1.5 py-1.5 rounded-lg border-2 border-emerald-300 dark:border-emerald-700/80 bg-emerald-50/30 dark:bg-emerald-950/30 text-center font-black text-emerald-900 dark:text-emerald-200 placeholder-slate-400 dark:placeholder-slate-500 text-xs focus:ring-2 focus:ring-emerald-500 focus:outline-hidden"
                              />
                              <input
                                type="number"
                                min="0"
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
                                title={`تالف (${colName} - ${sz})`}
                                className="w-full px-1.5 py-1.5 rounded-lg border-2 border-rose-300 dark:border-rose-700/80 bg-rose-50/30 dark:bg-rose-950/30 text-center font-black text-rose-900 dark:text-rose-200 placeholder-slate-400 dark:placeholder-slate-500 text-xs focus:ring-2 focus:ring-rose-500 focus:outline-hidden"
                              />
                            </div>
                          </td>
                        );
                      })}
                      <td className="p-2.5 text-center bg-slate-50 dark:bg-slate-800/60 font-bold">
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
              <tfoot>
                <tr className="bg-slate-100 dark:bg-slate-800/80 border-t-2 border-slate-200 dark:border-slate-700 font-bold">
                  <td className="p-3 text-slate-900 dark:text-slate-100 font-black border-e border-slate-200 dark:border-slate-700">
                    إجمالي المقاس
                  </td>
                  {sizeList.map((sz) => {
                    let colGood = 0;
                    let colDefect = 0;
                    colorList.forEach((colName) => {
                      const cell = matrixState[makeCellKey(colName, sz)];
                      colGood += Number(cell?.good) || 0;
                      colDefect += Number(cell?.defect) || 0;
                    });
                    return (
                      <td
                        key={sz}
                        className="p-2 text-center border-e border-slate-200 dark:border-slate-700"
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
                    <div className="text-xs">سليم: {totalGood}</div>
                    <div className="text-[11px] text-rose-700 dark:text-rose-400">
                      تالف: {totalDefect}
                    </div>
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>

          {/* Optional QC Notes Textarea */}
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-xs font-bold text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
                <FileText className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                <span>ملاحظات الفرز والهالك (اختياري)</span>
              </label>
              {!canWriteNotes && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60 text-[10px] font-bold">
                  <Lock className="w-3 h-3" />
                  يتطلب صلاحية ملاحظات الفرز
                </span>
              )}
            </div>
            <textarea
              rows={2}
              disabled={!canWriteNotes}
              value={defectNotes}
              onChange={(e) => setDefectNotes(e.target.value)}
              placeholder={
                canWriteNotes
                  ? 'مثال: بقعة زيت، خياطة مفكوكة، نسل بالقماش (اختياري)...'
                  : 'ليس لديك صلاحية كتابة ملاحظات الفرز'
              }
              className="w-full px-4 py-2.5 rounded-xl bg-white dark:bg-slate-800/80 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 placeholder-slate-400 dark:placeholder-slate-500 text-xs focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 focus:outline-hidden disabled:bg-slate-100 dark:disabled:bg-slate-800/50 disabled:text-slate-400 dark:disabled:text-slate-500"
            />
          </div>

          {/* Post-stage QC Workshop Evaluation */}
          {workshopSummary && canEdit && (
            <InlineWorkshopEvaluationBox
              workshopName={workshopSummary.workshopName}
              stage={workshopSummary.stage}
              expectedDate={workshopSummary.expectedDate}
              actualDate={workshopSummary.receivedAt}
              title={
                selectedStage === 'after_print'
                  ? `تقييم أداء المطبعة / الورشة (${workshopSummary.workshopName})`
                  : `تقييم أداء ورشة المكن (${workshopSummary.workshopName})`
              }
              isEditing={Boolean(workshopSummary.existingEvaluation)}
              draft={evalDraft}
              onChange={setEvalDraft}
            />
          )}

          {canEdit && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
              <button
                type="submit"
                className="w-full py-3.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-extrabold text-xs transition shadow-sm flex items-center justify-center gap-2 cursor-pointer"
              >
                <Save className="w-4 h-4" />
                <span>💾 حفظ جدول مصفوفة الفرز</span>
              </button>

              <button
                type="button"
                onClick={handleFinishQC}
                disabled={isSelectedPartEnded}
                className={`w-full py-3.5 rounded-xl font-extrabold text-xs transition flex items-center justify-center gap-2 ${
                  isSelectedPartEnded
                    ? 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 border border-slate-200 dark:border-slate-700 cursor-not-allowed'
                    : 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm cursor-pointer'
                }`}
              >
                {isSelectedPartEnded ? (
                  <>
                    <Lock className="w-4 h-4" />
                    <span>🔒 تم الانتهاء وخرجت القطعة بالفعل من هذه المرحلة</span>
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="w-5 h-5" />
                    <span>✔️ اعتماد الفرز النهائي وترحيل الموديل للمرحلة التالية</span>
                  </>
                )}
              </button>
            </div>
          )}
        </form>
      </div>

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