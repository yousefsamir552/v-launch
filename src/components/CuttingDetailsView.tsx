import React, { useEffect, useState } from 'react';
import { useApp } from '../context/AppContext';
import { makeIdempotentRequestId } from '../context/appContextTypes';
import {
  Scissors,
  ArrowRight,
  CheckCircle2,
  User,
  FileSpreadsheet,
  FileText,
  Lock,
  Plus,
  Trash2,
  Layers,
  Palette,
  Calculator,
  Printer,
  Ruler,
  StickyNote,
  RotateCcw,
  Pencil,
  AlertTriangle,
  Sparkles,
  Undo2
} from 'lucide-react';
import {
  CuttingFabricDispositionType,
  CuttingRecord,
  CuttingSpreadLayer,
  GarmentPart,
  ModelRequirement,
  ModelRoutingCuttingUnit,
  PART_EMOJI,
  getPartLabel,
  PART_STAGE_LABELS,
  PartStage
} from '../types';
import { api } from '../api/client';
import { EditSpreadModal } from './EditSpreadModal';
import { printCuttingOrder } from '../utils/printCuttingOrder';
import { EndedModelBadge } from './CompletedModelsToggle';
import { ZoomableImage } from './ZoomableImage';
import { currentStageLabel, stageBeyond } from '../utils/completedModels';
import { toLatinDigits } from '../utils/latinDigits';
import {
  findUnmatchedLegacyCuttingRecords,
  recordMatchesCustomUnit as matchRecordToCustomUnit
} from '../utils/cuttingUnitMatching';

interface CuttingDetailsViewProps {
  modelId: string;
  onBack: () => void;
  onFinishedToQC: () => void;
}

/** قيمة خيار "كتابة لون آخر يدوياً" في قائمة اختيار ألوان الفرشة. */
const CUSTOM_COLOR_OPTION = '__custom_color__';

/**
 * صف ألوان الفرشة + علم محلي يوضح أن العامل اختار كتابة لون يدوياً.
 * العلم محلي فقط ولا يُرسل للباك إند (طبقات الفرشة تُعاد بناؤها صراحةً عند الحفظ).
 */
type SpreadLayerRow = CuttingSpreadLayer & { isCustomColor?: boolean };

type SurplusActionMode = 'return' | 'trims_details' | 'cutting_waste';

const TRIMS_DETAIL_PRESET_CHIPS: string[] = [
  'شرايط أديداس',
  'بييه / كول',
  'جيوب / أساور',
  'شريط جنب / أكمام'
];

/**
 * مسودة إدخال إقفال أو إرجاع فائض بند واحد:
 * - mode: إرجاع للمخزن | تفاصيل وشرايط | هالك وبواقي قص
 * - defect + net: لوضع الإرجاع للمخزن
 * - closeWeight: لوضعي التفاصيل والهالك
 * - notes: ملاحظات اختيارية
 */
type SurplusDraft = {
  mode: SurplusActionMode;
  defect: string;
  net: string;
  closeWeight: string;
  notes: string;
};

export const CuttingDetailsView: React.FC<CuttingDetailsViewProps> = ({
  modelId,
  onBack,
  onFinishedToQC
}) => {
  const {
    models,
    requirements,
    fabricColors,
    fabrics,
    cuttingRecords,
    getModelParts,
    getPartStages,
    getModelColorList,
    getModelSizeList,
    sizeDefs,
    addCuttingRecord,
    updateCuttingRecord,
    deleteCuttingRecord,
    finishCuttingToQC,
    exportCuttingCsv,
    returnFabricFromCutting,
    refreshState,
    addFlashMessage,
    hasPermission,
    hasSpecificPermission,
    canAddCuttingNotes,
    globalSettings,
    normalizePartKey
  } = useApp();

  const canEdit = hasPermission('cutting', true);
  const canWriteNotes = canAddCuttingNotes();
  // إرجاع الفائض أو إقفاله متاح لمن يعدّل القص أو يعدّل مخزن القماش أو الإدارة (ويشمل Sudo تلقائياً).
  const canReturnSurplus =
    canEdit ||
    hasSpecificPermission('fabric_warehouse_edit') ||
    hasSpecificPermission('manage_permissions');
  // التراجع عن إقفال متبقي القص محصور في تعديل القص أو manage_permissions أو Sudo.
  const canUndoDisposition =
    canEdit || hasSpecificPermission('manage_permissions');
  const model = models.find((m) => m.id === modelId);
  const modelReqs = requirements.filter((r) => r.model_id === modelId);
  const modelCuttingRecords = cuttingRecords.filter((r) => r.model_id === modelId);

  // Approved sizes for the model (from its size category) + the category name itself.
  const modelSizes = getModelSizeList(modelId);
  const sizeCategoryName =
    (model && sizeDefs.find((s) => s.id === model.size_category_id)?.name) || '';

  // Dynamic routing units (المجموعات + القطع المنفردة) for custom-routing models
  const isCustomRouting = model?.routing_mode === 'custom';
  const customCuttingUnits: ModelRoutingCuttingUnit[] = React.useMemo(() => {
    if (!isCustomRouting || !model) return [];
    if (Array.isArray(model.routing_cutting_units) && model.routing_cutting_units.length > 0) {
      return model.routing_cutting_units;
    }
    const groups = model.routing_groups || [];
    const pieces = model.routing_pieces || model.routing_pieces_summary || [];
    const units: ModelRoutingCuttingUnit[] = groups.map((g) => {
      const grpPieces = pieces.filter((p) => Number(p.group_id) === Number(g.id));
      return {
        unit_type: 'group',
        unit_key: `group:${g.id}`,
        id: Number(g.id),
        routing_group_id: Number(g.id),
        routing_piece_id: null,
        name: g.name,
        garment_type: g.garment_type || 'custom',
        sort_order: Number(g.sort_order || 0),
        piece_ids: grpPieces.map((p) => p.id),
        piece_names: g.piece_names || grpPieces.map((p) => p.name),
        cut_pieces: Number(g.cut_pieces || 0),
        spreads_count: Number(g.spreads_count || 0),
        is_cutting_completed: Boolean(g.is_cutting_completed)
      };
    });
    pieces
      .filter((p) => !p.group_id)
      .forEach((p) => {
        const curStage = p.current_stage_key || 'design';
        units.push({
          unit_type: 'piece',
          unit_key: `piece:${p.id}`,
          id: p.id,
          routing_group_id: null,
          routing_piece_id: p.id,
          name: p.name,
          garment_type: 'custom',
          sort_order: Number(p.sort_order || 0),
          piece_ids: [p.id],
          piece_names: [p.name],
          cut_pieces: 0,
          spreads_count: 0,
          is_cutting_completed: curStage !== 'design' && curStage !== 'cutting'
        });
      });
    return units;
  }, [isCustomRouting, model]);

  const [selectedUnitKey, setSelectedUnitKey] = useState<string>(
    () => customCuttingUnits[0]?.unit_key || ''
  );
  const selectedCuttingUnit =
    isCustomRouting
      ? customCuttingUnits.find((u) => u.unit_key === selectedUnitKey) || customCuttingUnits[0] || null
      : null;

  const recordMatchesCustomUnit = (
    rec: (typeof modelCuttingRecords)[number],
    unit: ModelRoutingCuttingUnit
  ): boolean => matchRecordToCustomUnit(rec, unit, customCuttingUnits);

  // حماية إضافية (Safety Fallback): أي فرشة قديمة للموديل لم تتطابق مع أي وحدة في خط السير الجديد
  const unmatchedLegacyRecords = React.useMemo(() => {
    if (!isCustomRouting || customCuttingUnits.length === 0) return [];
    return findUnmatchedLegacyCuttingRecords(modelCuttingRecords, customCuttingUnits);
  }, [isCustomRouting, modelCuttingRecords, customCuttingUnits]);

  // Garment parts for this model — each part is cut & counted independently.
  const modelParts = getModelParts(modelId);
  // Per-part stages: a part that already left cutting can never be finished again.
  const partStages = getPartStages(modelId);
  const isPartCuttingCompleted = (part: GarmentPart) => stageBeyond(partStages[part], 'cutting');
  const isAllCuttingCompleted = isCustomRouting
    ? customCuttingUnits.length > 0 && customCuttingUnits.every((u) => u.is_cutting_completed)
    : modelParts.every((part) => isPartCuttingCompleted(part));
  const [selectedPart, setSelectedPart] = useState<GarmentPart>(
    () => modelParts[0] || 'shirt'
  );
  const activeSelectionLabel =
    isCustomRouting && selectedCuttingUnit
      ? selectedCuttingUnit.name
      : getPartLabel(selectedPart);

  const partRecords = isCustomRouting && selectedCuttingUnit
    ? modelCuttingRecords.filter((r) => recordMatchesCustomUnit(r, selectedCuttingUnit))
    : modelCuttingRecords.filter(
        (r) => normalizePartKey(r.part_type || r.partType || 'shirt') === selectedPart
      );
  const isSubCutRecord = (rec: (typeof modelCuttingRecords)[number]) =>
    Boolean(rec.is_sub_cut ?? rec.isSubCut ?? false);
  // الفرشات الأساسية وحدها تُجمع على عدد القطع؛ القصّات/الأجزاء الفرعية للقماش فقط.
  const basicPartRecords = partRecords.filter((rec) => !isSubCutRecord(rec));
  const subCutPartRecords = partRecords.filter((rec) => isSubCutRecord(rec));

  // ألوان هذه القطعة وحدها (لا تُخلط مطلقاً مع ألوان قطعة أخرى في نفس الموديل).
  const resolvedPartForColors: GarmentPart =
    isCustomRouting && selectedCuttingUnit
      ? normalizePartKey(selectedCuttingUnit.garment_type !== 'custom' ? selectedCuttingUnit.garment_type : selectedCuttingUnit.name)
      : selectedPart;
  const rawPartColors = getModelColorList(modelId, resolvedPartForColors);
  const partColors =
    rawPartColors.length > 0
      ? rawPartColors
      : isCustomRouting
      ? getModelColorList(modelId)
      : rawPartColors;
  const hasRegisteredColors = partColors.length > 0;
  const availableColors: string[] = hasRegisteredColors
    ? partColors
    : model
      ? [`اللون الأساسي (${model.model_code})`]
      : [];

  const handleSelectCustomUnit = (unit: ModelRoutingCuttingUnit) => {
    setSelectedUnitKey(unit.unit_key);
    setSubCutLabel('');
    const partHint = normalizePartKey(
      unit.garment_type !== 'custom' ? unit.garment_type : unit.name
    );
    const colors = getModelColorList(modelId, partHint);
    const fallbackColors = colors.length > 0 ? colors : getModelColorList(modelId);
    const firstColor = fallbackColors[0] || (model ? `اللون الأساسي (${model.model_code})` : '');
    setSpreadLayers([
      {
        color_name: firstColor,
        layers_count: 50,
        layer_weight: 0,
        shade_degree: '',
        isCustomColor: false
      }
    ]);
  };

  const handleSelectPart = (part: GarmentPart) => {
    setSelectedPart(part);
    setSubCutLabel('');
    const colors = getModelColorList(modelId, part);
    const firstColor = colors[0] || (model ? `اللون الأساسي (${model.model_code})` : '');
    setSpreadLayers([
      {
        color_name: firstColor,
        layers_count: 50,
        layer_weight: 0,
        shade_degree: '',
        isCustomColor: false
      }
    ]);
  };

  // State for "Add Spread" (إضافة فرشة) panel
  const [isAddingSpread, setIsAddingSpread] = useState<boolean>(true);
  const [spreaderName, setSpreaderName] = useState<string>('');
  const [spreadLayers, setSpreadLayers] = useState<SpreadLayerRow[]>([
    {
      color_name: availableColors[0] || '',
      layers_count: 50,
      layer_weight: 0,
      shade_degree: '',
      isCustomColor: false
    }
  ]);
  const [customColorInput, setCustomColorInput] = useState<string>('');
  const [piecesPerLayer, setPiecesPerLayer] = useState<number>(4);
  const [layerWeightInput, setLayerWeightInput] = useState<string>('1.5');
  const parsedLayerWeight = (() => {
    const normalized = toLatinDigits(layerWeightInput).trim();
    if (!normalized) return 0;
    const n = Number(normalized);
    return Number.isFinite(n) && n > 0 ? n : 0;
  })();
  const isSuspiciousLayerWeight = parsedLayerWeight > 50;
  const [cutterName, setCutterName] = useState<string>('');
  const [shadeDegree, setShadeDegree] = useState<string>('');
  const [cuttingNotes, setCuttingNotes] = useState<string>('');
  // نوع الفرشة: قطعة أساسية (تُجمع على العدد) أو قصة / جزء فرعي (قماش ووزن فقط).
  const [isSubCut, setIsSubCut] = useState<boolean>(false);
  const [subCutLabel, setSubCutLabel] = useState<string>('');
  // نافذة تعديل فرشة قائمة (تعديل كامل لكل بياناتها: النوع، الأسماء، الألوان، الأوزان، الملاحظات).
  const [editingRecord, setEditingRecord] = useState<CuttingRecord | null>(null);

  // إبقاء القطعة المختارة ضمن قطع الموديل الفعلية (بعد أي تعديل في التصميم)
  // وإعادة ضبط ألوان الفرشة على ألوان هذه القطعة فقط.
  useEffect(() => {
    if (isCustomRouting && customCuttingUnits.length > 0) {
      if (!customCuttingUnits.some((u) => u.unit_key === selectedUnitKey)) {
        handleSelectCustomUnit(customCuttingUnits[0]);
      }
    } else if (modelParts.length > 0 && !modelParts.includes(selectedPart)) {
      handleSelectPart(modelParts[0]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isCustomRouting, customCuttingUnits.map((u) => u.unit_key).join('|'), selectedUnitKey, modelParts.join('|'), selectedPart]);

  // حالة إرجاع / إقفال متبقي القماش (إدخال مباشر داخل بطاقة كل بند)
  const [surplusDrafts, setSurplusDrafts] = useState<Record<string, SurplusDraft>>({});
  const [returningSurplusReqId, setReturningSurplusReqId] = useState<string | null>(null);
  const [deletingDispositionId, setDeletingDispositionId] = useState<number | null>(null);

  if (!model) {
    return (
      <div className="bg-white dark:bg-[#1e1f20] rounded-2xl p-8 text-center text-slate-500 dark:text-[#9aa0a6] border border-slate-200 dark:border-[#3c4043] shadow-sm">
        <p className="font-bold text-lg text-slate-700 dark:text-[#e3e3e3]">الموديل غير موجود</p>
        <button
          onClick={onBack}
          className="mt-4 px-6 py-2 rounded-full bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs transition cursor-pointer"
        >
          العودة لقائمة القص
        </button>
      </div>
    );
  }

  // البنود المصروفة للقص والتي ما زال لها رصيد مفتوح أو إقفال متبقي قص مسجل.
  const returnableReqs = modelReqs.filter(
    (r) =>
      Number(r.planned_quantity) > 0 ||
      Number(r.returnable_surplus_kg || 0) > 0 ||
      Number(r.closed_disposition_kg || 0) > 0
  );

  const roundQty = (value: number): number => Math.round((Number(value) || 0) * 1000) / 1000;

  /**
   * يحسب كمية القماش المستهلكة فعلياً لهذا البند من سجلات الفرشات:
   * مجموع (عدد راقات اللون × وزن الراق) عبر كل فرشات الموديل لنفس القطعة واللون.
   */
  const consumedInSpreadsForReq = (req: ModelRequirement): number => {
    const part = normalizePartKey(req.part_name);
    const color = fabricColors.find((c) => c.id === req.color_id);
    if (!color) return 0;
    const code = String(color.color_code || '').trim();
    const name = String(color.color_name || '').trim();
    const canonical = name ? `${code} - ${name}` : code;
    // مطابقة دقيقة لاسم لون الطبقة مع لون المتطلب (بدون startsWith/includes حتى لا يتداخل C1 مع C10).
    const codeNorm = code.toLowerCase();
    const nameNorm = name.toLowerCase();
    const canonicalNorm = canonical.toLowerCase();
    const matchesColor = (layerName?: string | null): boolean => {
      const value = String(layerName || '').trim();
      if (!value) return false;
      const valNorm = value.toLowerCase();
      if (canonicalNorm && valNorm === canonicalNorm) return true;
      if (codeNorm && valNorm === codeNorm) return true;
      if (nameNorm && valNorm === nameNorm) return true;
      // صيغة "CODE - NAME" أو "CODE — NAME": نطابق الجزء قبل الشرطة بالضبط مع الكود.
      const dashParts = valNorm.split(/\s*[-–—]\s*/);
      if (dashParts.length >= 2) {
        const partCode = dashParts[0].trim();
        const partName = dashParts.slice(1).join(' - ').trim();
        if (codeNorm && partCode === codeNorm) {
          if (!nameNorm || partName === nameNorm) return true;
        }
      }
      return false;
    };
    let consumed = 0;
    modelCuttingRecords.forEach((record) => {
      const recordPart = record.part_type || record.partType || record.part;
      if (normalizePartKey(recordPart) !== part) return;
      const recordWeight = Number(record.layer_weight ?? record.layerWeight ?? 0) || 0;
      const layers = record.color_layers || record.colorLayers || [];
      if (layers.length === 0) {
        // سجلات قديمة/مبسطة تحمل اللون والوزن على مستوى الفرشة نفسها.
        if (matchesColor(record.color_name || record.colorName)) {
          const count = Number(record.layers_count ?? record.layersCount ?? 0) || 0;
          consumed += count * recordWeight;
        }
        return;
      }
      layers.forEach((layer) => {
        if (!matchesColor(layer.color_name || layer.colorName)) return;
        const count = Number(layer.layers_count ?? layer.layersCount ?? 0) || 0;
        // وزن الراق الأساسي على مستوى الفرشة له الأولوية، ويسقط على وزن الطبقة للسجلات القديمة فقط.
        const weight =
          recordWeight > 0 ? recordWeight : Number(layer.layer_weight ?? layer.layerWeight ?? 0) || 0;
        consumed += count * weight;
      });
    });
    return roundQty(consumed);
  };

  const emptySurplusDraft: SurplusDraft = {
    mode: 'return',
    defect: '0',
    net: '',
    closeWeight: '',
    notes: ''
  };
  const getSurplusDraft = (reqId: string): SurplusDraft => surplusDrafts[reqId] || emptySurplusDraft;

  const setSurplusDraftField = (reqId: string, patch: Partial<SurplusDraft>) =>
    setSurplusDrafts((prev) => ({
      ...prev,
      [reqId]: { ...(prev[reqId] || emptySurplusDraft), ...patch }
    }));

  /**
   * تفصيل الفائض لكل بند (مبني على دفتر الصرف الفعلي من المخزن):
   * الفائض القابل للإرجاع = max(0, المصروف الفعلي - المقصوص في الفرشات - المقفول كتفاصيل/هالك قص)
   * وليس (المخطط بالتصميم - المقصوص) لمنع إرجاع أي فائض وهمي.
   */
  const surplusBreakdownFor = (req: ModelRequirement) => {
    const planned = roundQty(Math.max(0, Number(req.planned_quantity) || 0));
    const hasLedger = req.actual_issued_kg !== undefined && req.actual_issued_kg !== null;
    const actualIssued = hasLedger
      ? roundQty(Math.max(0, Number(req.actual_issued_kg) || 0))
      : planned;
    const consumed =
      hasLedger && req.actual_cut_kg !== undefined && req.actual_cut_kg !== null
        ? roundQty(Math.max(0, Number(req.actual_cut_kg) || 0))
        : consumedInSpreadsForReq(req);
    const trimsDetailsKg = roundQty(Math.max(0, Number(req.trims_details_kg) || 0));
    const cuttingWasteKg = roundQty(Math.max(0, Number(req.cutting_waste_kg) || 0));
    const closedDispositionKg = roundQty(
      Math.max(0, Number(req.closed_disposition_kg ?? trimsDetailsKg + cuttingWasteKg) || 0)
    );
    const dispositions = Array.isArray(req.dispositions) ? req.dispositions : [];
    const maxReturnable =
      hasLedger && req.returnable_surplus_kg !== undefined && req.returnable_surplus_kg !== null
        ? roundQty(Math.max(0, Number(req.returnable_surplus_kg) || 0))
        : roundQty(Math.max(0, actualIssued - consumed - closedDispositionKg));
    const colorPlannedTotal =
      req.color_planned_total_kg !== undefined && req.color_planned_total_kg !== null
        ? roundQty(Math.max(0, Number(req.color_planned_total_kg) || 0))
        : planned;
    const hasHistoricalMismatch =
      hasLedger &&
      Math.abs(colorPlannedTotal - actualIssued) >= 0.01 &&
      actualIssued < colorPlannedTotal;
    const draft = getSurplusDraft(req.id);
    const defect = Math.max(0, roundQty(Number(toLatinDigits(draft.defect)) || 0));
    const defaultNet = roundQty(Math.max(0, maxReturnable - defect));
    const net =
      draft.net.trim() === ''
        ? defaultNet
        : Math.max(0, roundQty(Number(toLatinDigits(draft.net)) || 0));
    const closeWeight =
      draft.closeWeight.trim() === ''
        ? maxReturnable
        : Math.max(0, roundQty(Number(toLatinDigits(draft.closeWeight)) || 0));
    const color = fabricColors.find((c) => c.id === req.color_id);
    const unit = (color ? fabrics.find((f) => f.id === color.fabric_id)?.unit : '') || 'كجم';
    const isValid =
      maxReturnable > 0 &&
      net + defect > 0 &&
      net + defect <= maxReturnable + 0.0005 &&
      net + defect <= planned + 0.0005;
    const isCloseValid =
      maxReturnable > 0 &&
      closeWeight > 0 &&
      closeWeight <= maxReturnable + 0.0005;
    const isFullySettled = maxReturnable <= 0 && !hasHistoricalMismatch;
    return {
      planned,
      colorPlannedTotal,
      issued: actualIssued,
      consumed,
      trimsDetailsKg,
      cuttingWasteKg,
      closedDispositionKg,
      dispositions,
      maxReturnable,
      hasHistoricalMismatch,
      isFullySettled,
      defect,
      defaultNet,
      net,
      closeWeight,
      unit,
      draft,
      isValid,
      isCloseValid
    };
  };

  /** تغيير كمية العيوب يعيد حساب صافي الفائض تلقائياً (الفائض القابل للإرجاع - العيوب). */
  const handleSurplusDefectChange = (req: ModelRequirement, value: string) => {
    const clean = toLatinDigits(value);
    const breakdown = surplusBreakdownFor(req);
    const defect = Math.max(0, roundQty(Number(clean) || 0));
    const nextNet = roundQty(Math.max(0, breakdown.maxReturnable - defect));
    setSurplusDraftField(req.id, { defect: clean, net: String(nextNet) });
  };

  const handleReturnSurplus = async (req: ModelRequirement) => {
    if (returningSurplusReqId) return;
    const breakdown = surplusBreakdownFor(req);
    if (!breakdown.isValid) return;
    setReturningSurplusReqId(req.id);
    const result = await returnFabricFromCutting(
      modelId,
      req.id,
      breakdown.net,
      canWriteNotes ? breakdown.draft.notes.trim() : '',
      breakdown.defect
    );
    setReturningSurplusReqId(null);
    if (result.success) {
      setSurplusDrafts((prev) => {
        const next = { ...prev };
        delete next[req.id];
        return next;
      });
    }
  };

  const handleCloseSurplusDisposition = async (
    req: ModelRequirement,
    dispositionType: CuttingFabricDispositionType
  ) => {
    if (returningSurplusReqId) return;
    const breakdown = surplusBreakdownFor(req);
    if (!breakdown.isCloseValid) return;
    setReturningSurplusReqId(req.id);
    try {
      const res = await api.closeCuttingFabricSurplus(modelId, {
        fabric_color_id: req.color_id,
        disposition_type: dispositionType,
        weight_kg: breakdown.closeWeight,
        note: breakdown.draft.notes.trim()
      });
      await refreshState();
      setSurplusDrafts((prev) => {
        const next = { ...prev };
        delete next[req.id];
        return next;
      });
      addFlashMessage(res?.message || 'تم إقفال متبقي قماش القص بنجاح.');
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر إقفال متبقي القماش.', 'danger');
    } finally {
      setReturningSurplusReqId(null);
    }
  };

  const handleDeleteDisposition = async (dispositionId: number, label: string) => {
    if (deletingDispositionId !== null) return;
    if (!window.confirm(`هل تريد إلغاء إقفال المتبقي (${label}) وإعادة فتح الرصيد؟`)) return;
    setDeletingDispositionId(dispositionId);
    try {
      const res = await api.deleteCuttingFabricDisposition(modelId, dispositionId);
      await refreshState();
      addFlashMessage(res?.message || 'تم إلغاء إقفال المتبقي وإعادة فتح الرصيد.');
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر إلغاء إقفال المتبقي.', 'danger');
    } finally {
      setDeletingDispositionId(null);
    }
  };

  /** حذف فرشة قص نهائياً بعد تأكيد المستخدم (يُعاد حساب القطع وفائض القماش تلقائياً). */
  const handleDeleteRecord = (rec: CuttingRecord) => {
    const spreadNum = rec.spread_number ?? rec.spreadNumber ?? '';
    if (
      !window.confirm(
        `هل أنت متأكد من حذف فرشة القص #${spreadNum} نهائياً؟\nسيتم إعادة حساب أعداد القطع المقصوصة وفائض القماش تلقائياً.`
      )
    ) {
      return;
    }
    deleteCuttingRecord(rec.id);
  };

  const handleAddColorRow = () => {
    // يختار تلقائياً أول لون من ألوان القطعة المختارة لم يُستخدم في الصفوف السابقة.
    const nextColor =
      availableColors.find((c) => !spreadLayers.some((l) => l.color_name === c)) ||
      availableColors[0] ||
      '';
    setSpreadLayers((prev) => [
      ...prev,
      {
        color_name: nextColor,
        layers_count: 40,
        layer_weight: 0,
        shade_degree: '',
        isCustomColor: false
      }
    ]);
  };

  /** اختيار لون من القائمة الصريحة أو تفعيل الكتابة اليدوية للون غير المسجل. */
  const handleColorSelectChange = (index: number, value: string) => {
    if (value === CUSTOM_COLOR_OPTION) {
      setSpreadLayers((prev) =>
        prev.map((row, idx) =>
          idx === index ? { ...row, isCustomColor: true, color_name: '' } : row
        )
      );
      return;
    }
    setSpreadLayers((prev) =>
      prev.map((row, idx) =>
        idx === index ? { ...row, isCustomColor: false, color_name: value } : row
      )
    );
  };

  const handleAddCustomColorRow = () => {
    if (!customColorInput.trim()) return;
    setSpreadLayers((prev) => [
      ...prev,
      {
        color_name: customColorInput.trim(),
        layers_count: 40,
        layer_weight: 0,
        shade_degree: '',
        isCustomColor: true
      }
    ]);
    setCustomColorInput('');
  };

  const handleRemoveColorRow = (index: number) => {
    if (spreadLayers.length <= 1) return;
    setSpreadLayers((prev) => prev.filter((_, idx) => idx !== index));
  };

  const handleLayerChange = (
    index: number,
    field: keyof CuttingSpreadLayer,
    value: string | number
  ) => {
    setSpreadLayers((prev) =>
      prev.map((row, idx) => (idx === index ? { ...row, [field]: value } : row))
    );
  };

  const currentSpreadTotalLayers = spreadLayers.reduce(
    (sum, item) => sum + (Number(item.layers_count) || 0),
    0
  );

  // Automatic calculation: عدد القطع المقصوصة = عدد الراقات × عدد القطع في الراق
  const calculatedPiecesCount =
    currentSpreadTotalLayers * (Number(piecesPerLayer) > 0 ? Number(piecesPerLayer) : 0);

  const submitSpreadLockRef = React.useRef(false);
  const pendingSpreadReqIdRef = React.useRef<string | null>(null);
  const [isSubmittingSpread, setIsSubmittingSpread] = useState(false);

  const handleSubmitSpread = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitSpreadLockRef.current || isSubmittingSpread) return;
    const validLayers = spreadLayers.filter(
      (l) => l.color_name.trim() !== '' && Number(l.layers_count) > 0
    );

    if (!spreaderName.trim()) {
      alert('يرجى إدخال اسم الشخص الذي قام بالفرش (الفَرّاش)!');
      return;
    }
    if (validLayers.length === 0) {
      alert('يرجى إضافة لون واحد وعدد راقات أكبر من صفر داخل الفرشة!');
      return;
    }
    if (!piecesPerLayer || Number(piecesPerLayer) <= 0) {
      alert('يرجى إدخال عدد القطع في الراق (يجب أن يكون أكبر من صفر)!');
      return;
    }
    if (!parsedLayerWeight || parsedLayerWeight <= 0) {
      alert('يرجى إدخال وزن الراق الواحد (مطلوب لحسابات التكلفة والتسعير)!');
      return;
    }
    if (
      parsedLayerWeight > 50 &&
      !window.confirm(
        `تنبيه: وزن الراق المدخل كبير جداً (${toLatinDigits(parsedLayerWeight)} كجم) — تأكد من إدخال الوزن بالكيلو وليس بالجرام (مثلاً 0.45 بدل 450).\n\nهل تريد المتابعة وحفظ هذا الوزن كما هو؟`
      )
    ) {
      return;
    }
    if (!cutterName.trim()) {
      alert('يرجى إدخال اسم المقصدار / القاصص للفرشة بالكامل!');
      return;
    }

    if (!pendingSpreadReqIdRef.current) {
      pendingSpreadReqIdRef.current = makeIdempotentRequestId('cut');
    }
    const reqId = pendingSpreadReqIdRef.current;

    submitSpreadLockRef.current = true;
    setIsSubmittingSpread(true);
    let ok = false;
    try {
      ok = await addCuttingRecord({
        modelId,
        clientId: reqId,
        // يتم توليد رقم الفرشة تلقائياً على الباك إند داخل قفل الموديل لمنع أي تكرار.
        spreadNumber: undefined as unknown as number,
        partType: isCustomRouting && selectedCuttingUnit
          ? normalizePartKey(selectedCuttingUnit.garment_type !== 'custom' ? selectedCuttingUnit.garment_type : selectedCuttingUnit.name)
          : selectedPart,
        ...(isCustomRouting && selectedCuttingUnit
          ? {
              routingGroupId: selectedCuttingUnit.routing_group_id,
              routingPieceId: selectedCuttingUnit.routing_piece_id,
              partLabel: selectedCuttingUnit.name
            }
          : {}),
        isSubCut,
        subCutLabel: subCutLabel.trim(),
        spreaderName: spreaderName.trim(),
        cutterName: cutterName.trim(),
        // لا نحفظ علم isCustomColor (خاص بالواجهة فقط).
        colorLayers: validLayers.map(
          ({ color_name, layers_count, layer_weight, shade_degree }) => ({
            color_name,
            layers_count,
            layer_weight,
            shade_degree
          })
        ),
        layersCount: currentSpreadTotalLayers,
        piecesPerLayer: Number(piecesPerLayer),
        layerWeight: parsedLayerWeight,
        piecesCount: calculatedPiecesCount,
        shadeDegree: shadeDegree.trim(),
        notes: canWriteNotes ? cuttingNotes.trim() : ''
      });
    } finally {
      submitSpreadLockRef.current = false;
      setIsSubmittingSpread(false);
    }

    if (ok) {
      pendingSpreadReqIdRef.current = null;
      // Reset for next spread
      setSpreadLayers([
        {
          color_name: availableColors[0] || '',
          layers_count: 50,
          layer_weight: 0,
          shade_degree: '',
          isCustomColor: false
        }
      ]);
      setShadeDegree('');
      setCuttingNotes('');
    }
  };

  const handleFinishCustomUnit = (unit?: ModelRoutingCuttingUnit) => {
    const targetUnits = unit
      ? [unit].filter((u) => !u.is_cutting_completed)
      : customCuttingUnits.filter((u) => !u.is_cutting_completed);
    if (targetUnits.length === 0) {
      alert('تم إنهاء قص هذه الوحدات وتحويلها للمرحلة التالية مسبقاً ولا يمكن إعادة تحويلها.');
      return;
    }
    const emptyUnits = targetUnits.filter((u) => {
      const unitCut = modelCuttingRecords
        .filter((r) => !isSubCutRecord(r) && recordMatchesCustomUnit(r, u))
        .reduce((sum, r) => sum + (Number(r.pieces_count ?? r.piecesCount ?? 0) || 0), 0);
      return unitCut <= 0;
    });
    if (emptyUnits.length > 0) {
      const emptyNames = emptyUnits.map((u) => u.name).join(' / ');
      alert(
        `لا يمكن إنهاء قص (${emptyNames}) لأن عدد القطع المقصوصة يساوي 0! يرجى تسجيل فرشة قص أساسية لكل وحدة أولاً.`
      );
      return;
    }
    const labelText = targetUnits
      .map((u) =>
        u.piece_names.length > 1 ? `${u.name} (${u.piece_names.join(' + ')})` : u.name
      )
      .join(' + ');
    if (
      !window.confirm(
        `هل أنت متأكد من إنهاء قص [${labelText}] وترحيل القطع تلقائياً إلى خطوتها التالية في خط السير؟`
      )
    ) {
      return;
    }
    finishCuttingToQC(
      modelId,
      canWriteNotes ? cuttingNotes.trim() : '',
      undefined,
      unit
        ? {
            routingGroupId: unit.routing_group_id,
            routingPieceId: unit.routing_piece_id,
            label: unit.name
          }
        : { label: labelText }
    );
    const remainingUnits = customCuttingUnits.filter(
      (u) => !u.is_cutting_completed && !targetUnits.some((t) => t.unit_key === u.unit_key)
    );
    if (remainingUnits.length === 0) {
      onFinishedToQC();
    }
  };

  const handleFinishCutting = (parts?: GarmentPart[]) => {
    if (isCustomRouting) {
      handleFinishCustomUnit(undefined);
      return;
    }
    const requestedParts = parts && parts.length > 0 ? parts : modelParts;
    // فقط القطع التي ما زالت فعلياً في مرحلة القص قابلة للإنهاء.
    const targetParts = requestedParts.filter((part) => !isPartCuttingCompleted(part));
    if (targetParts.length === 0) {
      alert('تم إنهاء قص هذه القطع وتحويلها للمرحلة التالية مسبقاً ولا يمكن إعادة تحويلها.');
      return;
    }

    // التحقق من كل قطعة على حدة: لا يُسمح بإنهاء وترحيل أي قطعة عدد قطعها المقصوصة = 0.
    const emptyParts = targetParts.filter((part) => {
      const partCutPieces = modelCuttingRecords
        .filter(
          (r) =>
            ((r.part_type || r.partType || 'shirt') as GarmentPart) === part &&
            !isSubCutRecord(r)
        )
        .reduce((sum, r) => sum + (Number(r.pieces_count ?? r.piecesCount ?? 0) || 0), 0);
      return partCutPieces <= 0;
    });
    if (emptyParts.length > 0) {
      const emptyLabels = emptyParts.map((part) => getPartLabel(part)).join(' / ');
      alert(
        `لا يمكن إنهاء قص (${emptyLabels}) لأن عدد القطع المقصوصة يساوي 0! يرجى تسجيل فرشة قص أساسية لكل قطعة أولاً.`
      );
      return;
    }

    const partsLabel = targetParts.map((part) => getPartLabel(part)).join(' + ');
    if (
      !window.confirm(
        `هل أنت متأكد من إنهاء قص [${partsLabel}] وتحويلها للفرز والكنترول (العد قبل الطباعة)?`
      )
    ) {
      return;
    }

    finishCuttingToQC(modelId, canWriteNotes ? cuttingNotes.trim() : '', targetParts);

    // Stay on the screen while other parts are still in cutting.
    const remainingParts = modelParts.filter(
      (part) => !targetParts.includes(part) && !isPartCuttingCompleted(part)
    );
    if (remainingParts.length === 0) {
      onFinishedToQC();
    }
  };

  const handlePrintCuttingOrder = () => {
    printCuttingOrder({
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
      modelCode: model.model_code,
      modelType: model.model_type,
      targetQuantity: model.target_cut_quantity,
      sizes: modelSizes,
      sizeCategoryName,
      imageUrl: model.image,
      designNotes: model.design_notes,
      cutterName: cutterName.trim() || undefined
    });
  };

  // Totals are per selected part — parts are never summed into one number.
  // القطع المقصوصة من الفرشات الأساسية فقط؛ القصّات الفرعية تُحسب قماشاً ووزناً.
  const totalPiecesProduced = basicPartRecords.reduce(
    (sum, r) => sum + (r.pieces_count || 0),
    0
  );
  const subCutPieces = subCutPartRecords.reduce(
    (sum, r) => sum + (r.pieces_count || 0),
    0
  );
  const totalLayers = partRecords.reduce(
    (sum, r) => sum + (r.layers_count || 0),
    0
  );

  return (
    <div className="space-y-6 animate-in fade-in duration-200">
      {/* Return link */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <button
          onClick={onBack}
          className="inline-flex items-center gap-2 text-sm font-extrabold text-indigo-600 dark:text-indigo-400 hover:text-indigo-800 dark:hover:text-indigo-300 transition cursor-pointer"
        >
          <ArrowRight className="w-4 h-4" />
          <span>← العودة لقائمة القص</span>
        </button>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={handlePrintCuttingOrder}
            title="طباعة ورقة أوردر القص الرسمية"
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-800 dark:text-[#e3e3e3] hover:bg-slate-50 dark:hover:bg-[#323438] font-extrabold text-xs shadow-xs transition cursor-pointer"
          >
            <Printer className="w-4 h-4" />
            <span>🖨️ طباعة أوردر القص</span>
          </button>

          {canEdit && (
            <button
              type="button"
              onClick={() => setIsAddingSpread((prev) => !prev)}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-indigo-600 hover:bg-indigo-700 text-white font-extrabold text-xs shadow-sm transition cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>+ إضافة فرشة جديدة (Add Spread)</span>
            </button>
          )}
        </div>
      </div>

      {/* Garment part / Routing cutting unit selector */}
      <div className="flex items-center gap-2 flex-wrap bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] px-4 py-3 shadow-sm">
        <span className="text-xs font-extrabold text-slate-500 dark:text-[#9aa0a6]">
          {isCustomRouting ? 'وحدة القص:' : 'القطعة:'}
        </span>
        {isCustomRouting && customCuttingUnits.length > 0
          ? customCuttingUnits.map((unit) => {
              const unitCut = modelCuttingRecords
                .filter((r) => !isSubCutRecord(r) && recordMatchesCustomUnit(r, unit))
                .reduce((sum, r) => sum + (Number(r.pieces_count ?? r.piecesCount ?? 0) || 0), 0);
              const active = selectedCuttingUnit?.unit_key === unit.unit_key;
              return (
                <button
                  key={unit.unit_key}
                  type="button"
                  onClick={() => handleSelectCustomUnit(unit)}
                  className={`px-4 py-1.5 rounded-full text-xs font-bold border transition cursor-pointer inline-flex items-center gap-1.5 ${
                    active
                      ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                      : 'bg-white dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] border-slate-300 dark:border-[#3c4043] hover:border-indigo-400 dark:hover:border-indigo-500'
                  }`}
                >
                  <span>{unit.name}</span>
                  {unit.unit_type === 'group' && unit.piece_names.length > 0 && (
                    <span
                      className={`text-[10px] font-semibold ${
                        active ? 'text-indigo-100' : 'text-slate-500 dark:text-[#9aa0a6]'
                      }`}
                    >
                      • يغذّي: {unit.piece_names.join(' + ')}
                    </span>
                  )}
                  <span className="ms-1 text-[10px] opacity-90">
                    ({unitCut.toLocaleString('en-US')} من {Number(model.target_cut_quantity || 0).toLocaleString('en-US')})
                  </span>
                </button>
              );
            })
          : modelParts.map((part) => (
              <button
                key={part}
                type="button"
                onClick={() => handleSelectPart(part)}
                className={`px-4 py-1.5 rounded-full text-xs font-bold border transition cursor-pointer ${
                  selectedPart === part
                    ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                    : 'bg-white dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] border-slate-300 dark:border-[#3c4043] hover:border-indigo-400 dark:hover:border-indigo-500'
                }`}
              >
                {getPartLabel(part)}
                <span className="ms-1.5 text-[10px] opacity-90">
                  ({Number(model.cut_summary?.[part] ?? 0).toLocaleString('en-US')} من {Number(model.target_cut_quantity || 0).toLocaleString('en-US')})
                </span>
              </button>
            ))}
        <span className="ms-auto text-[11px] font-bold text-indigo-700 dark:text-indigo-300">
          إجمالي {activeSelectionLabel}: {totalPiecesProduced.toLocaleString('en-US')} قطعة
        </span>
      </div>

      {/* TOP INFORMATIONAL CARD */}
      <div className="bg-white dark:bg-[#1e1f20] rounded-2xl p-6 border border-slate-200 dark:border-[#3c4043] shadow-sm flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
        <div className="flex items-center gap-5">
          <div className="w-24 h-24 sm:w-28 sm:h-28 rounded-xl overflow-hidden bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] shrink-0 shadow-xs">
            <ZoomableImage
              src={model.image}
              alt={model.model_code}
              downloadName={`${model.model_code}.jpg`}
              className="w-full h-full object-contain bg-white dark:bg-[#28292c]"
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-2xl font-black text-slate-900 dark:text-[#e3e3e3] tracking-tight">
                موديل: {model.model_code}
              </h1>
              <span className="px-3 py-0.5 rounded-full text-xs font-black bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60">
                {model.status}
              </span>
              {isAllCuttingCompleted && (
                <EndedModelBadge currentStage={currentStageLabel(model)} />
              )}
            </div>

            <p className="text-xs text-slate-600 dark:text-[#9aa0a6] font-semibold">
              النوع والتصنيف:{' '}
              <strong className="text-slate-900 dark:text-[#e3e3e3]">{model.model_type || 'أولادي'}</strong>
            </p>

            {/* Approved sizes for the model (Sizes Badges) */}
            <div className="flex items-center gap-1.5 flex-wrap pt-1">
              <span className="inline-flex items-center gap-1 text-[11px] font-extrabold text-slate-500 dark:text-[#9aa0a6]">
                <Ruler className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                المقاسات المعتمدة:
              </span>
              {sizeCategoryName && (
                <span className="px-2.5 py-0.5 rounded-full bg-indigo-600 text-white text-[11px] font-black border border-indigo-700">
                  {sizeCategoryName}
                </span>
              )}
              {modelSizes.length > 0 ? (
                modelSizes.map((s) => (
                  <span
                    key={s}
                    className="px-2.5 py-0.5 rounded-lg bg-indigo-50 dark:bg-indigo-950/40 text-indigo-800 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60 text-[11px] font-black"
                  >
                    {s}
                  </span>
                ))
              ) : (
                <span className="text-[11px] font-bold text-slate-400 dark:text-[#9aa0a6]">غير محددة</span>
              )}
            </div>

            {/* Design & Marker Details */}
            <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px]">
              {model.main_marker_url && (
                <span className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] font-mono font-bold border border-slate-200 dark:border-[#3c4043]">
                  ماركر القص: {model.main_marker_url}
                </span>
              )}
              {model.print_marker_url && (
                <span className="px-2.5 py-1 rounded-lg bg-teal-50 dark:bg-teal-950/40 text-teal-800 dark:text-teal-300 font-mono font-bold border border-teal-200 dark:border-teal-800/60">
                  ماركر الطباعة: {model.print_marker_url}
                </span>
              )}
              {model.notes_shirt && (
                <span
                  className="px-2.5 py-1 rounded-lg bg-blue-50 dark:bg-blue-950/40 text-blue-800 dark:text-blue-300 font-bold border border-blue-200 dark:border-blue-800/60 line-clamp-1 max-w-[220px]"
                  title={model.notes_shirt}
                >
                  ملاحظات تيشرت: {model.notes_shirt}
                </span>
              )}
              {model.notes_pants && (
                <span
                  className="px-2.5 py-1 rounded-lg bg-indigo-50 dark:bg-indigo-950/40 text-indigo-800 dark:text-indigo-300 font-bold border border-indigo-200 dark:border-indigo-800/60 line-clamp-1 max-w-[220px]"
                  title={model.notes_pants}
                >
                  ملاحظات بنطلون: {model.notes_pants}
                </span>
              )}
              {model.notes_jacket && (
                <span
                  className="px-2.5 py-1 rounded-lg bg-violet-50 dark:bg-violet-950/40 text-violet-800 dark:text-violet-300 font-bold border border-violet-200 dark:border-violet-800/60 line-clamp-1 max-w-[220px]"
                  title={model.notes_jacket}
                >
                  ملاحظات جاكيت: {model.notes_jacket}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Target Cut Quantity & Progress Card */}
        <div className="bg-indigo-50/70 dark:bg-indigo-950/30 p-4 rounded-2xl border border-indigo-200 dark:border-indigo-800/60 min-w-[260px] text-center shrink-0 w-full md:w-auto">
          <div className="flex items-center justify-between text-xs font-bold text-indigo-900 dark:text-indigo-200 mb-1">
            <span>العدد المستهدف للقص:</span>
            <span className="text-lg font-black text-indigo-950 dark:text-indigo-100 font-mono">
              {model.target_cut_quantity || 100} قطعة
            </span>
          </div>

          <div className="w-full bg-indigo-200 dark:bg-indigo-900/60 h-2.5 rounded-full overflow-hidden my-2">
            <div
              className="bg-indigo-600 h-full rounded-full transition-all duration-300"
              style={{
                width: `${Math.min(
                  100,
                  (totalPiecesProduced / (model.target_cut_quantity || 1)) * 100
                )}%`
              }}
            />
          </div>

          <div className="flex items-center justify-between text-[11px] font-extrabold text-slate-600 dark:text-[#c4c7c5]">
            <span>
              المنفذ حتى الآن:{' '}
              <strong className="text-indigo-700 dark:text-indigo-300 font-black">{totalPiecesProduced}</strong>
            </span>
            <span>
              عدد الفرشات:{' '}
              <strong className="text-indigo-800 dark:text-indigo-200">{basicPartRecords.length}</strong>
              {subCutPartRecords.length > 0 && (
                <span className="text-amber-700 dark:text-amber-300 font-black">
                  {' '}
                  (+{subCutPartRecords.length} فرعية)
                </span>
              )}
            </span>
            <span>
              الإنجاز:{' '}
              {Math.round(
                (totalPiecesProduced / (model.target_cut_quantity || 1)) * 100
              )}
              %
            </span>
          </div>
        </div>
      </div>

      {/* Design Notes Card — notes written for the model in the Design section */}
      {model.design_notes && (
        <div className="bg-amber-50/70 dark:bg-amber-950/30 rounded-2xl border border-amber-200 dark:border-amber-800/60 p-4 shadow-xs flex items-start gap-3">
          <span className="w-9 h-9 rounded-xl bg-amber-100 dark:bg-amber-900/50 border border-amber-200 dark:border-amber-800/60 flex items-center justify-center shrink-0">
            <StickyNote className="w-4 h-4 text-amber-700 dark:text-amber-300" />
          </span>
          <div className="min-w-0">
            <p className="text-[11px] font-black text-amber-800 dark:text-amber-300 mb-1">📝 ملاحظات التصميم</p>
            <p className="text-sm font-bold text-slate-800 dark:text-[#e3e3e3] whitespace-pre-wrap break-words leading-relaxed">
              {model.design_notes}
            </p>
          </div>
        </div>
      )}

      {/* 3-Way Surplus Fabric Disposition Card — إقفال وإرجاع متبقي الأقمشة المصروفة للقص */}
      {returnableReqs.length > 0 && (
        <div className="bg-white dark:bg-[#1e1f20] rounded-2xl p-5 border border-emerald-200 dark:border-[#3c4043] shadow-sm">
          <div className="flex items-start justify-between gap-3 flex-wrap mb-3">
            <div className="flex items-center gap-2.5">
              <span className="w-9 h-9 rounded-xl bg-emerald-100 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800/60 flex items-center justify-center shrink-0">
                <RotateCcw className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />
              </span>
              <div>
                <h2 className="text-sm font-black text-emerald-900 dark:text-[#e3e3e3]">
                  ↩️ إرجاع وإقفال متبقي أقمشة القص
                </h2>
                <p className="text-[11px] font-bold text-slate-600 dark:text-[#c4c7c5]">
                  أرجِع القماش السليم للمخزن أو أقفِله كتفاصيل/شرايط للموديل أو هالك قص بدون تعديل رصيد المخزن
                </p>
              </div>
            </div>
            <span className="px-2.5 py-1 rounded-full bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60 text-[10px] font-black tabular-nums">
              {toLatinDigits(returnableReqs.length)} بند قماش
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
            {returnableReqs.map((req) => {
              const col = fabricColors.find((c) => c.id === req.color_id);
              const fab = col ? fabrics.find((f) => f.id === col.fabric_id) : undefined;
              const {
                colorPlannedTotal,
                issued,
                consumed,
                trimsDetailsKg,
                cuttingWasteKg,
                closedDispositionKg,
                dispositions,
                maxReturnable,
                hasHistoricalMismatch,
                isFullySettled,
                defaultNet,
                net,
                closeWeight,
                unit,
                draft,
                isValid,
                isCloseValid
              } = surplusBreakdownFor(req);
              const isBusy = returningSurplusReqId === req.id;
              const isReturnBlocked = maxReturnable <= 0;
              const activeMode: SurplusActionMode = draft.mode || 'return';
              const fmtQty = (value: number) =>
                toLatinDigits(value.toLocaleString('en-US', { maximumFractionDigits: 3 }));
              return (
                <div
                  key={req.id}
                  className={`rounded-xl border p-3 flex flex-col gap-2.5 ${
                    hasHistoricalMismatch
                      ? 'border-amber-300 dark:border-amber-700/70 bg-amber-50/40 dark:bg-[#28292c]'
                      : isFullySettled
                      ? 'border-emerald-300 dark:border-emerald-800/60 bg-emerald-50/50 dark:bg-[#28292c]'
                      : 'border-emerald-200/80 dark:border-[#3c4043] bg-emerald-50/30 dark:bg-[#28292c]'
                  }`}
                >
                  <div className="min-w-0">
                    <p className="text-[11px] font-black text-emerald-950 dark:text-[#e3e3e3] truncate">
                      {fab?.name || 'خامة غير معروفة'}
                      {col ? (
                        <span className="text-emerald-700 dark:text-[#8ab4f8] font-bold">
                          {' '}• {col.color_code}
                          {col.color_name ? ` (${col.color_name})` : ''}
                        </span>
                      ) : null}
                    </p>
                    <p className="text-[10px] font-bold text-slate-500 dark:text-[#c4c7c5]">{req.part_name}</p>
                  </div>

                  {hasHistoricalMismatch && (
                    <div className="rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-700/70 p-2.5 space-y-1 text-[10px]">
                      <div className="flex items-center gap-1.5 font-black text-amber-900 dark:text-amber-300">
                        <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                        <span>تنبيه: فرق تاريخي بين خطة التصميم والمصروف الفعلي</span>
                      </div>
                      <p className="font-bold text-amber-900/90 dark:text-amber-200/90 leading-relaxed tabular-nums">
                        المخطط بالتصميم: {fmtQty(colorPlannedTotal)} {unit} • المصروف الفعلي من المخزن:{' '}
                        {fmtQty(issued)} {unit} • المقصوص بالفرشات: {fmtQty(consumed)} {unit}
                      </p>
                      {isReturnBlocked && (
                        <p className="font-extrabold text-rose-700 dark:text-rose-300 leading-relaxed">
                          لا يوجد فائض فعلي قابل للإرجاع (0 {unit}). يرجى تسوية الفرق التاريخي أولاً من شاشة «رقابة الخامات والانحرافات».
                        </p>
                      )}
                    </div>
                  )}

                  <div className="grid grid-cols-3 gap-1.5 text-center">
                    <div className="rounded-lg bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] px-2 py-1.5">
                      <p className="text-[9px] font-bold text-slate-500 dark:text-[#c4c7c5]">المصروف الفعلي</p>
                      <p className="text-[11px] font-black text-slate-900 dark:text-[#e3e3e3] tabular-nums">
                        {fmtQty(issued)} {unit}
                      </p>
                    </div>
                    <div className="rounded-lg bg-white dark:bg-[#1e1f20] border border-rose-200 dark:border-rose-800/60 px-2 py-1.5">
                      <p className="text-[9px] font-bold text-slate-500 dark:text-[#c4c7c5]">المقصوص بالفرشات</p>
                      <p className="text-[11px] font-black text-rose-700 dark:text-rose-400 tabular-nums">
                        {fmtQty(consumed)} {unit}
                      </p>
                    </div>
                    <div className="rounded-lg bg-white dark:bg-[#1e1f20] border border-emerald-200 dark:border-emerald-800/60 px-2 py-1.5">
                      <p className="text-[9px] font-bold text-slate-500 dark:text-[#c4c7c5]">المتبقي المفتوح</p>
                      <p className="text-[11px] font-black text-emerald-700 dark:text-emerald-400 tabular-nums">
                        {fmtQty(maxReturnable)} {unit}
                      </p>
                    </div>
                  </div>

                  {isFullySettled ? (
                    <div className="flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-100/90 dark:bg-emerald-950/50 border border-emerald-300 dark:border-emerald-800/70 text-emerald-800 dark:text-emerald-300 text-[11px] font-black">
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      <span>✓ تم إقفال رصيد هذا اللون بالكامل (صفر متبقي)</span>
                    </div>
                  ) : canReturnSurplus ? (
                    <>
                      {/* 3-Way Compact Mode Tabs */}
                      <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-slate-100 dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043]">
                        <button
                          type="button"
                          onClick={() => setSurplusDraftField(req.id, { mode: 'return' })}
                          className={`px-1.5 py-1.5 rounded-lg text-[10px] font-black transition cursor-pointer truncate ${
                            activeMode === 'return'
                              ? 'bg-emerald-600 text-white shadow-xs'
                              : 'text-slate-600 dark:text-[#c4c7c5] hover:bg-white dark:hover:bg-[#28292c]'
                          }`}
                        >
                          إرجاع للمخزن
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setSurplusDraftField(req.id, {
                              mode: 'trims_details',
                              closeWeight: draft.closeWeight || String(maxReturnable)
                            })
                          }
                          className={`px-1.5 py-1.5 rounded-lg text-[10px] font-black transition cursor-pointer truncate ${
                            activeMode === 'trims_details'
                              ? 'bg-indigo-600 text-white shadow-xs'
                              : 'text-slate-600 dark:text-[#c4c7c5] hover:bg-white dark:hover:bg-[#28292c]'
                          }`}
                        >
                          تفاصيل / شرايط
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setSurplusDraftField(req.id, {
                              mode: 'cutting_waste',
                              closeWeight: draft.closeWeight || String(maxReturnable)
                            })
                          }
                          className={`px-1.5 py-1.5 rounded-lg text-[10px] font-black transition cursor-pointer truncate ${
                            activeMode === 'cutting_waste'
                              ? 'bg-amber-500 text-white shadow-xs'
                              : 'text-slate-600 dark:text-[#c4c7c5] hover:bg-white dark:hover:bg-[#28292c]'
                          }`}
                        >
                          هالك / بواقي
                        </button>
                      </div>

                      {activeMode === 'return' ? (
                        <>
                          <div className="grid grid-cols-2 gap-1.5">
                            <label className="block">
                              <span className="block text-[10px] font-extrabold text-amber-800 dark:text-amber-300 mb-1">
                                عيوب القماش ({unit || 'وحدة'})
                              </span>
                              <input
                                type="number"
                                min={0}
                                max={maxReturnable}
                                step="0.001"
                                disabled={isReturnBlocked}
                                value={isReturnBlocked ? '0' : draft.defect}
                                onChange={(event) => handleSurplusDefectChange(req, event.target.value)}
                                className="w-full px-2.5 py-1.5 rounded-lg border border-amber-300 dark:border-amber-700 focus:border-amber-500 focus:ring-2 focus:ring-amber-200 dark:focus:ring-amber-900/50 outline-none text-xs font-black text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#1e1f20] disabled:opacity-50 disabled:cursor-not-allowed tabular-nums"
                              />
                            </label>
                            <label className="block">
                              <span className="block text-[10px] font-extrabold text-emerald-800 dark:text-emerald-300 mb-1">
                                صافي الفائض للإرجاع
                              </span>
                              <input
                                type="number"
                                min={0}
                                max={maxReturnable}
                                step="0.001"
                                disabled={isReturnBlocked}
                                value={isReturnBlocked ? '0' : draft.net === '' ? String(defaultNet) : draft.net}
                                onChange={(event) =>
                                  setSurplusDraftField(req.id, { net: toLatinDigits(event.target.value) })
                                }
                                className="w-full px-2.5 py-1.5 rounded-lg border border-emerald-300 dark:border-emerald-700 focus:border-emerald-500 focus:ring-2 focus:ring-emerald-200 dark:focus:ring-emerald-900/50 outline-none text-xs font-black text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#1e1f20] disabled:opacity-50 disabled:cursor-not-allowed tabular-nums"
                              />
                            </label>
                          </div>

                          {canWriteNotes && (
                            <input
                              type="text"
                              disabled={isReturnBlocked}
                              value={draft.notes}
                              onChange={(event) => setSurplusDraftField(req.id, { notes: event.target.value })}
                              placeholder="ملاحظات الإرجاع (اختياري)"
                              className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#3c4043] focus:border-emerald-500 focus:ring-2 focus:ring-emerald-200 dark:focus:ring-emerald-900/50 outline-none text-[11px] font-bold text-slate-800 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] bg-white dark:bg-[#1e1f20] disabled:opacity-50 disabled:cursor-not-allowed"
                            />
                          )}

                          {!isReturnBlocked && !isValid && (
                            <p className="text-[9px] font-bold text-rose-600 dark:text-rose-400">
                              يجب أن يكون (صافي الفائض + العيوب) أكبر من صفر ولا يتجاوز الفائض القابل للإرجاع ({fmtQty(maxReturnable)} {unit}).
                            </p>
                          )}

                          <button
                            type="button"
                            onClick={() => handleReturnSurplus(req)}
                            disabled={isReturnBlocked || !isValid || !!returningSurplusReqId}
                            className="inline-flex items-center justify-center gap-1 px-3 py-1.5 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] font-extrabold transition cursor-pointer shadow-xs disabled:opacity-50 disabled:cursor-not-allowed"
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>
                              {isReturnBlocked
                                ? 'لا يوجد فائض فعلي للإرجاع'
                                : isBusy
                                ? 'جارٍ الإرجاع...'
                                : 'إرجاع الفائض للمخزن'}
                            </span>
                          </button>
                        </>
                      ) : activeMode === 'trims_details' ? (
                        <>
                          {/* Quick preset chips for model details & trims */}
                          <div className="flex flex-wrap gap-1">
                            {TRIMS_DETAIL_PRESET_CHIPS.map((chip) => {
                              const isSelected = draft.notes.trim() === chip;
                              return (
                                <button
                                  key={chip}
                                  type="button"
                                  disabled={isReturnBlocked}
                                  onClick={() => setSurplusDraftField(req.id, { notes: chip })}
                                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold border transition cursor-pointer disabled:opacity-50 ${
                                    isSelected
                                      ? 'bg-indigo-600 text-white border-indigo-600'
                                      : 'bg-white dark:bg-[#1e1f20] text-indigo-700 dark:text-[#8ab4f8] border-indigo-200 dark:border-[#3c4043] hover:border-indigo-400'
                                  }`}
                                >
                                  {chip}
                                </button>
                              );
                            })}
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                            <label className="block">
                              <span className="block text-[10px] font-extrabold text-indigo-800 dark:text-[#8ab4f8] mb-1">
                                الوزن المخصص ({unit || 'كجم'})
                              </span>
                              <input
                                type="number"
                                min={0}
                                max={maxReturnable}
                                step="0.001"
                                disabled={isReturnBlocked}
                                value={isReturnBlocked ? '0' : draft.closeWeight === '' ? String(maxReturnable) : draft.closeWeight}
                                onChange={(event) =>
                                  setSurplusDraftField(req.id, { closeWeight: toLatinDigits(event.target.value) })
                                }
                                className="w-full px-2.5 py-1.5 rounded-lg border border-indigo-300 dark:border-[#3c4043] focus:border-indigo-500 outline-none text-xs font-black text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#1e1f20] disabled:opacity-50 tabular-nums"
                              />
                            </label>
                            <label className="block">
                              <span className="block text-[10px] font-extrabold text-slate-600 dark:text-[#c4c7c5] mb-1">
                                بيان التفاصيل (اختياري)
                              </span>
                              <input
                                type="text"
                                disabled={isReturnBlocked}
                                value={draft.notes}
                                onChange={(event) => setSurplusDraftField(req.id, { notes: event.target.value })}
                                placeholder="شرايط أديداس، بييه، كول..."
                                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#3c4043] focus:border-indigo-500 outline-none text-[11px] font-bold text-slate-800 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] bg-white dark:bg-[#1e1f20] disabled:opacity-50"
                              />
                            </label>
                          </div>

                          <p className="text-[9px] font-bold text-indigo-700 dark:text-[#8ab4f8]">
                            يُستهلك ضمن تفاصيل الموديل (بدون استرداد لرصيد المخزن ولا يُحسب هالك قص).
                          </p>

                          {!isReturnBlocked && !isCloseValid && (
                            <p className="text-[9px] font-bold text-rose-600 dark:text-rose-400">
                              الوزن يجب أن يكون أكبر من 0 ولا يتجاوز المتبقي المفتوح ({fmtQty(maxReturnable)} {unit}).
                            </p>
                          )}

                          <button
                            type="button"
                            onClick={() => handleCloseSurplusDisposition(req, 'trims_details')}
                            disabled={isReturnBlocked || !isCloseValid || !!returningSurplusReqId}
                            className="inline-flex items-center justify-center gap-1 px-3 py-1.5 rounded-full bg-indigo-600 hover:bg-indigo-700 text-white text-[10px] font-extrabold transition cursor-pointer shadow-xs disabled:opacity-50 disabled:cursor-not-allowed"
                          >
                            <Sparkles className="w-3 h-3" />
                            <span>
                              {isBusy
                                ? 'جارٍ الإقفال...'
                                : `إقفال ${fmtQty(closeWeight)} ${unit} كتفاصيل / شرايط`}
                            </span>
                          </button>
                        </>
                      ) : (
                        <>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                            <label className="block">
                              <span className="block text-[10px] font-extrabold text-amber-800 dark:text-amber-300 mb-1">
                                وزن هالك القص ({unit || 'كجم'})
                              </span>
                              <input
                                type="number"
                                min={0}
                                max={maxReturnable}
                                step="0.001"
                                disabled={isReturnBlocked}
                                value={isReturnBlocked ? '0' : draft.closeWeight === '' ? String(maxReturnable) : draft.closeWeight}
                                onChange={(event) =>
                                  setSurplusDraftField(req.id, { closeWeight: toLatinDigits(event.target.value) })
                                }
                                className="w-full px-2.5 py-1.5 rounded-lg border border-amber-300 dark:border-amber-700 focus:border-amber-500 outline-none text-xs font-black text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#1e1f20] disabled:opacity-50 tabular-nums"
                              />
                            </label>
                            <label className="block">
                              <span className="block text-[10px] font-extrabold text-slate-600 dark:text-[#c4c7c5] mb-1">
                                ملاحظة الهالك (اختياري)
                              </span>
                              <input
                                type="text"
                                disabled={isReturnBlocked}
                                value={draft.notes}
                                onChange={(event) => setSurplusDraftField(req.id, { notes: event.target.value })}
                                placeholder="قصاقيص / بواقي فرشة..."
                                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#3c4043] focus:border-amber-500 outline-none text-[11px] font-bold text-slate-800 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] bg-white dark:bg-[#1e1f20] disabled:opacity-50"
                              />
                            </label>
                          </div>

                          <p className="text-[9px] font-bold text-amber-700 dark:text-amber-300">
                            يُقفل كهالك قص / بواقي ويُغلق المتبقي بدون إعادة للمخزن.
                          </p>

                          {!isReturnBlocked && !isCloseValid && (
                            <p className="text-[9px] font-bold text-rose-600 dark:text-rose-400">
                              الوزن يجب أن يكون أكبر من 0 ولا يتجاوز المتبقي المفتوح ({fmtQty(maxReturnable)} {unit}).
                            </p>
                          )}

                          <button
                            type="button"
                            onClick={() => handleCloseSurplusDisposition(req, 'cutting_waste')}
                            disabled={isReturnBlocked || !isCloseValid || !!returningSurplusReqId}
                            className="inline-flex items-center justify-center gap-1 px-3 py-1.5 rounded-full bg-amber-500 hover:bg-amber-600 text-white text-[10px] font-extrabold transition cursor-pointer shadow-xs disabled:opacity-50 disabled:cursor-not-allowed"
                          >
                            <Scissors className="w-3 h-3" />
                            <span>
                              {isBusy
                                ? 'جارٍ الإقفال...'
                                : `إقفال ${fmtQty(closeWeight)} ${unit} كهالك / بواقي`}
                            </span>
                          </button>
                        </>
                      )}
                    </>
                  ) : (
                    <p className="text-[10px] font-bold text-slate-400 dark:text-[#8e918f]">
                      🔒 إرجاع أو إقفال المتبقي يتطلب صلاحية تعديل القص أو تعديل مخزن القماش.
                    </p>
                  )}

                  {/* Mini breakdown & undo list whenever closed_disposition_kg > 0 */}
                  {closedDispositionKg > 0 && (
                    <div className="pt-2 border-t border-slate-200/80 dark:border-[#3c4043] space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2 text-[10px] font-extrabold text-slate-700 dark:text-[#c4c7c5] tabular-nums">
                        <span className="text-indigo-700 dark:text-[#8ab4f8]">
                          تفاصيل/شرايط: {fmtQty(trimsDetailsKg)} {unit}
                        </span>
                        <span className="opacity-50">•</span>
                        <span className="text-amber-700 dark:text-amber-300">
                          هالك قص: {fmtQty(cuttingWasteKg)} {unit}
                        </span>
                      </div>

                      {dispositions.length > 0 && (
                        <div className="space-y-1">
                          {dispositions.map((disp) => {
                            const isTrim = disp.disposition_type === 'trims_details';
                            const label = `${isTrim ? 'تفاصيل/شرايط' : 'هالك قص'} — ${fmtQty(disp.weight_kg)} ${unit}`;
                            return (
                              <div
                                key={disp.id}
                                className="flex items-center justify-between gap-2 px-2 py-1 rounded-lg bg-white/90 dark:bg-[#1e1f20] border border-slate-200/80 dark:border-[#3c4043] text-[10px]"
                              >
                                <div className="min-w-0 truncate">
                                  <span
                                    className={`font-black ${
                                      isTrim
                                        ? 'text-indigo-700 dark:text-[#8ab4f8]'
                                        : 'text-amber-700 dark:text-amber-300'
                                    }`}
                                  >
                                    {isTrim ? 'تفاصيل/شرايط' : 'هالك قص'}
                                  </span>
                                  <span className="mx-1 font-black text-slate-900 dark:text-[#e3e3e3] tabular-nums">
                                    {fmtQty(disp.weight_kg)} {unit}
                                  </span>
                                  {disp.note && (
                                    <span className="text-slate-500 dark:text-[#8e918f]">
                                      • {disp.note}
                                    </span>
                                  )}
                                </div>
                                {canUndoDisposition && (
                                  <button
                                    type="button"
                                    disabled={deletingDispositionId === disp.id}
                                    onClick={() => handleDeleteDisposition(disp.id, label)}
                                    title="إلغاء هذا الإقفال وإعادة فتح الرصيد"
                                    className="p-1 rounded-md text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition cursor-pointer shrink-0 disabled:opacity-40"
                                  >
                                    <Undo2 className="w-3 h-3" />
                                  </button>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Col 5: Spread (الفرشة) Input Form */}
        <div className="lg:col-span-5 bg-white dark:bg-[#1e1f20] rounded-2xl p-6 border border-slate-200 dark:border-[#3c4043] shadow-sm border-t-4 border-t-indigo-600 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-base font-extrabold text-indigo-700 dark:text-indigo-400 flex items-center gap-2">
                <Layers className="w-5 h-5" />
                <span>
                  📝 تسجيل فرشة قص جديدة — {activeSelectionLabel} (فرشة #{partRecords.length + 1})
                </span>
              </h2>
              <span className="px-2.5 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60 text-[11px] font-black">
                نظام الفرشات
              </span>
            </div>

            {canEdit ? (
              isAddingSpread ? (
                <form onSubmit={handleSubmitSpread} className="space-y-4">
                  {/* Step 0: Which garment part / routing cutting unit this spread belongs to */}
                  {isCustomRouting && customCuttingUnits.length > 0 ? (
                    <div className="p-3.5 rounded-xl bg-indigo-50/50 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800/60 space-y-2">
                      <label className="block text-xs font-extrabold text-indigo-900 dark:text-indigo-200">
                        0️⃣ هذه الفرشة خاصة بـ (مجموعة أو قطعة خط السير)
                      </label>
                      <div className="flex flex-wrap gap-2">
                        {customCuttingUnits.map((unit) => {
                          const active = selectedCuttingUnit?.unit_key === unit.unit_key;
                          return (
                            <button
                              key={unit.unit_key}
                              type="button"
                              onClick={() => handleSelectCustomUnit(unit)}
                              className={`px-3.5 py-2 rounded-xl text-xs font-bold border transition cursor-pointer text-right ${
                                active
                                  ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                                  : 'bg-white dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] border-slate-300 dark:border-[#3c4043] hover:border-indigo-400 dark:hover:border-indigo-500'
                              }`}
                            >
                              <div className="font-extrabold">{unit.name}</div>
                              {unit.unit_type === 'group' && unit.piece_names.length > 0 && (
                                <div
                                  className={`text-[10px] font-semibold mt-0.5 ${
                                    active ? 'text-indigo-100' : 'text-slate-500 dark:text-[#9aa0a6]'
                                  }`}
                                >
                                  يغذّي: {unit.piece_names.join(' + ')}
                                </div>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ) : modelParts.length > 1 ? (
                    <div className="p-3.5 rounded-xl bg-indigo-50/50 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800/60 space-y-2">
                      <label className="block text-xs font-extrabold text-indigo-900 dark:text-indigo-200">
                        0️⃣ هذه الفرشة خاصة بـ
                      </label>
                      <div className="flex flex-wrap gap-2">
                        {modelParts.map((part) => (
                          <button
                            key={part}
                            type="button"
                            onClick={() => handleSelectPart(part)}
                            className={`px-4 py-1.5 rounded-full text-xs font-bold border transition cursor-pointer ${
                              selectedPart === part
                                ? 'bg-indigo-600 text-white border-indigo-600'
                                : 'bg-white dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] border-slate-300 dark:border-[#3c4043] hover:border-indigo-400 dark:hover:border-indigo-500'
                            }`}
                          >
                            {getPartLabel(part)}
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : null}

                  {/* Step 0.5: نوع الفرشة — قطعة أساسية أم قصة / جزء فرعي */}
                  <div className="p-3.5 rounded-xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 space-y-2">
                    <label className="block text-xs font-extrabold text-amber-950 dark:text-amber-200">
                      نوع هذه الفرشة
                    </label>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => setIsSubCut(false)}
                        className={`px-3 py-2 rounded-xl text-xs font-extrabold border transition cursor-pointer ${
                          !isSubCut
                            ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                            : 'bg-white dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] border-slate-300 dark:border-[#3c4043] hover:border-emerald-400 dark:hover:border-emerald-500'
                        }`}
                      >
                        🧵 قطعة أساسية (تُجمع على العدد)
                      </button>
                      <button
                        type="button"
                        onClick={() => setIsSubCut(true)}
                        className={`px-3 py-2 rounded-xl text-xs font-extrabold border transition cursor-pointer ${
                          isSubCut
                            ? 'bg-amber-500 text-white border-amber-500 shadow-xs'
                            : 'bg-white dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] border-slate-300 dark:border-[#3c4043] hover:border-amber-400 dark:hover:border-amber-500'
                        }`}
                      >
                        🧩 قصة / جزء فرعي (قماش فقط)
                      </button>
                    </div>
                    {isSubCut && (
                      <>
                        <input
                          type="text"
                          value={subCutLabel}
                          onChange={(e) => setSubCutLabel(e.target.value)}
                          placeholder={`اسم القصة الفرعية (مثال: قصة ${getPartLabel(selectedPart)})`}
                          className="w-full px-3 py-2 rounded-xl bg-white dark:bg-[#28292c] border border-amber-300 dark:border-amber-700 text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] text-xs font-bold focus:ring-2 focus:ring-amber-500 focus:outline-hidden"
                        />
                        <p className="text-[10px] font-bold text-amber-800 dark:text-amber-300 leading-relaxed">
                          ⚠️ قماش ووزن هذه الفرشة يُحسبان في مخزون القماش والتكلفة، لكن قطعها
                          لا تُضاف إلى العدد المقصوص ولا إلى تقارير الإنتاج ولا خانات العد التلقائي.
                        </p>
                      </>
                    )}
                  </div>

                  {/* Step 1: Spreader Name (اسم الشخص الذي قام بالفرش) */}
                  <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-[#28292c]/70 border border-slate-200 dark:border-[#3c4043] space-y-2">
                    <label className="block text-xs font-extrabold text-slate-800 dark:text-[#e3e3e3]">
                      1️⃣ اسم الشخص الذي قام بالفرش (الفَرّاش - Spreader) *
                    </label>
                    <div className="relative">
                      <input
                        type="text"
                        required
                        value={spreaderName}
                        onChange={(e) => setSpreaderName(e.target.value)}
                        placeholder="اكتب اسم عامل الفرش المسؤول عن هذه الفرشة..."
                        className="w-full px-4 py-2.5 rounded-xl bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] text-xs font-bold focus:ring-2 focus:ring-indigo-500 focus:outline-hidden"
                      />
                      <User className="w-4 h-4 text-slate-400 dark:text-[#9aa0a6] absolute end-3 top-1/2 -translate-y-1/2" />
                    </div>
                  </div>

                  {/* Step 2: Colors and Layers inside this Spread (الألوان وعدد الراقات داخل الفرشة) */}
                  <div className="p-4 rounded-xl bg-slate-50 dark:bg-[#28292c]/70 border border-slate-200 dark:border-[#3c4043] space-y-3">
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-extrabold text-slate-900 dark:text-[#e3e3e3] flex items-center gap-1.5">
                        <Palette className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                        <span>2️⃣ الألوان وعدد الراقات في هذه الفرشة *</span>
                      </label>
                      <button
                        type="button"
                        onClick={handleAddColorRow}
                        className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-bold transition cursor-pointer shadow-2xs"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>إضافة لون بالفرشة</span>
                      </button>
                    </div>

                    <div className="space-y-2.5">
                      {spreadLayers.map((layerRow, idx) => (
                        <div
                          key={idx}
                          className="p-3 rounded-xl bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] shadow-2xs flex flex-col gap-2"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] font-black text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/40 px-2 py-0.5 rounded-md border border-indigo-200 dark:border-indigo-800/60">
                              اللون #{idx + 1}
                            </span>
                            {spreadLayers.length > 1 && (
                              <button
                                type="button"
                                onClick={() => handleRemoveColorRow(idx)}
                                className="text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 transition p-1 cursor-pointer"
                                title="حذف هذا اللون من الفرشة"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                            <div className="sm:col-span-7">
                              <label className="block text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6] mb-1">
                                اللون / القطعة ({getPartLabel(selectedPart)})
                              </label>
                              {(layerRow.isCustomColor ||
                                (!!layerRow.color_name &&
                                  !availableColors.includes(layerRow.color_name))) ? (
                                <div className="flex items-center gap-1.5">
                                  <input
                                    type="text"
                                    autoFocus
                                    required
                                    value={layerRow.color_name}
                                    onChange={(e) =>
                                      handleLayerChange(idx, 'color_name', e.target.value)
                                    }
                                    placeholder="اكتب اللون يدوياً (مثال: كحلي غامق)..."
                                    className="w-full px-3 py-2 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50/40 dark:bg-amber-950/30 text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] text-xs font-bold focus:ring-2 focus:ring-amber-500 focus:outline-hidden"
                                  />
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setSpreadLayers((prev) =>
                                        prev.map((row, i) =>
                                          i === idx
                                            ? {
                                                ...row,
                                                isCustomColor: false,
                                                color_name: availableColors[0] || ''
                                              }
                                            : row
                                        )
                                      )
                                    }
                                    title="الرجوع لألوان هذه القطعة"
                                    className="shrink-0 px-2 py-2 rounded-lg bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-500 dark:text-[#c4c7c5] hover:text-rose-600 dark:hover:text-rose-400 text-[10px] font-bold cursor-pointer"
                                  >
                                    ✕
                                  </button>
                                </div>
                              ) : (
                                <select
                                  required
                                  value={layerRow.color_name}
                                  onChange={(e) => handleColorSelectChange(idx, e.target.value)}
                                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-[#3c4043] text-xs font-bold focus:ring-2 focus:ring-indigo-500 focus:outline-hidden bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3]"
                                >
                                  <option value="">-- اختر لون من ألوان هذه القطعة --</option>
                                  {availableColors.map((colOption) => (
                                    <option key={colOption} value={colOption}>
                                      {colOption}
                                    </option>
                                  ))}
                                  <option value={CUSTOM_COLOR_OPTION}>
                                    ✏️ كتابة لون آخر يدوياً...
                                  </option>
                                </select>
                              )}
                              {!hasRegisteredColors && (
                                <span className="block mt-1 text-[10px] font-bold text-amber-700 dark:text-amber-300">
                                  ⚠️ لا توجد ألوان مسجلة لهذه القطعة في التصميم — أضفها من شاشة
                                  الموديل أو اكتب اللون يدوياً.
                                </span>
                              )}
                            </div>

                            <div className="sm:col-span-5">
                              <label className="block text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6] mb-1">
                                عدد الراقات (مثال: 50 راق)
                              </label>
                              <input
                                type="number"
                                min="1"
                                required
                                value={layerRow.layers_count || ''}
                                onChange={(e) =>
                                  handleLayerChange(
                                    idx,
                                    'layers_count',
                                    parseInt(e.target.value) || 0
                                  )
                                }
                                placeholder="عدد الراقات"
                                className="w-full px-3 py-2 rounded-lg border border-indigo-300 dark:border-indigo-700 bg-indigo-50/30 dark:bg-indigo-950/30 text-xs text-center font-black text-indigo-900 dark:text-indigo-200 placeholder-slate-400 dark:placeholder-[#8e918f] focus:ring-2 focus:ring-indigo-500 focus:outline-hidden"
                              />
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>

                    {/* Quick Add Custom Color bar */}
                    <div className="flex items-center gap-2 pt-1">
                      <input
                        type="text"
                        value={customColorInput}
                        onChange={(e) => setCustomColorInput(e.target.value)}
                        placeholder="إضافة لون آخر سريع (مثال: كحلي، أسود)..."
                        className="flex-grow px-3 py-1.5 rounded-lg bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] text-[11px] focus:outline-hidden focus:border-indigo-500"
                      />
                      <button
                        type="button"
                        onClick={handleAddCustomColorRow}
                        className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-bold cursor-pointer shrink-0 transition"
                      >
                        + أضف للفرشة
                      </button>
                    </div>

                    <div className="pt-2 border-t border-slate-200 dark:border-[#3c4043] flex items-center justify-between text-xs font-extrabold text-slate-900 dark:text-[#e3e3e3]">
                      <span>إجمالي راقات هذه الفرشة:</span>
                      <span className="px-3 py-0.5 rounded-full bg-indigo-600 text-white font-black">
                        {currentSpreadTotalLayers} راق
                      </span>
                    </div>
                  </div>

                  {/* Step 3: Pieces per Layer & Total Layer Weight (Both Required!) + Auto-Calculated Cut Pieces */}
                  <div className="space-y-3">
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-bold text-slate-700 dark:text-[#c4c7c5] mb-1">
                          عدد القطع في الراق *
                        </label>
                        <input
                          type="number"
                          min="1"
                          required
                          value={piecesPerLayer || ''}
                          onChange={(e) =>
                            setPiecesPerLayer(parseInt(e.target.value) || 0)
                          }
                          placeholder="مثال: 4 قطع بالراق"
                          className="w-full px-4 py-2.5 rounded-xl border-2 border-indigo-300 dark:border-indigo-700 bg-indigo-50/30 dark:bg-indigo-950/30 text-sm text-center font-black text-indigo-900 dark:text-indigo-200 placeholder-slate-400 dark:placeholder-[#8e918f] focus:ring-2 focus:ring-indigo-500 focus:outline-hidden"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-slate-700 dark:text-[#c4c7c5] mb-1">
                          وزن الراق الواحد (كجم) *
                        </label>
                        <input
                          type="number"
                          step="0.001"
                          min="0.001"
                          required
                          value={layerWeightInput}
                          onChange={(e) =>
                            setLayerWeightInput(toLatinDigits(e.target.value))
                          }
                          placeholder="مثال: 0.45 أو 1.5"
                          className={`w-full px-4 py-2.5 rounded-xl border-2 text-sm text-center font-black font-mono tabular-nums placeholder-slate-400 dark:placeholder-[#8e918f] focus:ring-2 focus:outline-hidden ${
                            isSuspiciousLayerWeight
                              ? 'border-amber-500 dark:border-amber-600 bg-amber-50/50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200 focus:ring-amber-500'
                              : 'border-blue-300 dark:border-blue-700 bg-blue-50/30 dark:bg-blue-950/30 text-blue-900 dark:text-blue-200 focus:ring-blue-500'
                          }`}
                        />
                      </div>
                    </div>

                    {isSuspiciousLayerWeight && (
                      <div className="flex items-start gap-2 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-700/70 px-3 py-2.5 text-[11px] font-extrabold text-amber-900 dark:text-amber-200 leading-relaxed">
                        <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                        <span>
                          تنبيه: وزن الراق المدخل كبير جداً ({toLatinDigits(parsedLayerWeight)} كجم) —
                          تأكد من إدخال الوزن بالكيلو وليس بالجرام (مثلاً 0.45 بدل 450).
                        </span>
                      </div>
                    )}

                    {/* Automatic Cut Pieces Calculation Box */}
                    <div className="p-3 rounded-xl bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800/60 text-indigo-950 dark:text-indigo-100 flex items-center justify-between text-xs shadow-xs">
                      <div className="flex items-center gap-2 font-bold">
                        <Calculator className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                        <span>
                          {isSubCut
                            ? `قطع القصة الفرعية (قماش فقط = ${currentSpreadTotalLayers} راق × ${piecesPerLayer || 0}):`
                            : `عدد القطع المقصوصة (تلقائي = ${currentSpreadTotalLayers} راق × ${piecesPerLayer || 0} قطع بالراق):`}
                        </span>
                      </div>
                      <span className="px-3 py-1 rounded-full bg-indigo-600 text-white font-black text-sm shrink-0">
                        {calculatedPiecesCount} قطعة
                      </span>
                    </div>
                  </div>

                  {/* Step 4: Cutter Name at the end of the Spread details (اسم المقصدار للفرشة كلها مرة واحدة) */}
                  <div className="p-3.5 rounded-xl bg-emerald-50/60 dark:bg-emerald-950/30 border border-emerald-300 dark:border-emerald-800/60 space-y-2">
                    <label className="block text-xs font-extrabold text-emerald-950 dark:text-emerald-200 flex items-center gap-1.5">
                      <Scissors className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />
                      <span>
                        3️⃣ اسم المقصدار / القاصص (للفرشة بالكامل مرة واحدة) *
                      </span>
                    </label>
                    <div className="relative">
                      <input
                        type="text"
                        required
                        value={cutterName}
                        onChange={(e) => setCutterName(e.target.value)}
                        placeholder="اسم المقصدار الذي قام بقص هذه الفرشة بالكامل..."
                        className="w-full px-4 py-2.5 rounded-xl bg-white dark:bg-[#28292c] border border-emerald-400 dark:border-emerald-700 text-xs font-black text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] focus:ring-2 focus:ring-emerald-500 focus:outline-hidden"
                      />
                      <User className="w-4 h-4 text-emerald-600 dark:text-emerald-400 absolute end-3 top-1/2 -translate-y-1/2" />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">
                      درجة الصبغة / اللوت للفرشة (اختياري)
                    </label>
                    <input
                      type="text"
                      value={shadeDegree}
                      onChange={(e) => setShadeDegree(e.target.value)}
                      placeholder="مثال: لوت 4 - صبغة متجانسة"
                      className="w-full px-4 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-hidden"
                    />
                  </div>

                  {/* Optional Cutting Notes Textarea gated by canAddCuttingNotes() */}
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-xs font-bold text-slate-700 dark:text-[#e3e3e3] flex items-center gap-1.5">
                        <FileText className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                        <span>ملاحظات الفرشة والقص (اختياري)</span>
                      </label>
                      {!canWriteNotes && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60 text-[10px] font-bold">
                          <Lock className="w-3 h-3" />
                          يتطلب صلاحية ملاحظات القص
                        </span>
                      )}
                    </div>
                    <textarea
                      rows={2}
                      disabled={!canWriteNotes}
                      value={cuttingNotes}
                      onChange={(e) => setCuttingNotes(e.target.value)}
                      placeholder={
                        canWriteNotes
                          ? 'أدخل أي ملاحظات حول الفرشة، عيوب القماش، أو تفاصيل القص (اختياري)...'
                          : 'ليس لديك صلاحية تسجيل ملاحظات القص'
                      }
                      className="w-full px-4 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-hidden disabled:bg-slate-100 dark:disabled:bg-[#28292c]/50 disabled:text-slate-400 dark:disabled:text-[#8e918f]"
                    />
                  </div>

                  <div className="pt-2">
                    <button
                      type="submit"
                      disabled={isSubmittingSpread}
                      className="w-full py-3.5 rounded-full bg-indigo-600 hover:bg-indigo-700 text-white font-extrabold text-xs transition shadow-sm cursor-pointer flex items-center justify-center gap-2 disabled:opacity-60 disabled:cursor-not-allowed"
                    >
                      <Plus className="w-4 h-4" />
                      <span>
                        {isSubmittingSpread
                          ? 'جاري الحفظ...'
                          : isSubCut
                          ? 'حفظ القصة الفرعية وإضافتها للسجل'
                          : 'حفظ الفرشة بالكامل وإضافتها للسجل'}
                      </span>
                    </button>
                  </div>
                </form>
              ) : (
                <div className="text-center py-8">
                  <button
                    type="button"
                    onClick={() => setIsAddingSpread(true)}
                    className="px-6 py-3 rounded-full bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs shadow-sm cursor-pointer transition"
                  >
                    + فتح نموذج إضافة فرشة جديدة
                  </button>
                </div>
              )
            ) : (
              <p className="text-xs text-slate-400 dark:text-[#9aa0a6]">
                عرض فقط - الصلاحية غير متوفرة للتعديل
              </p>
            )}
          </div>

          <div className="mt-6 pt-4 border-t border-slate-200 dark:border-[#3c4043] flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-[#9aa0a6]">
            <span>
              إجمالي فرشات {activeSelectionLabel}:{' '}
              <strong className="text-slate-900 dark:text-[#e3e3e3]">{partRecords.length}</strong>
              {subCutPartRecords.length > 0 && (
                <span className="text-amber-700 dark:text-amber-300 font-bold">
                  {' '}
                  (أساسية {basicPartRecords.length} + قصص فرعية {subCutPartRecords.length})
                </span>
              )}
            </span>
            <span>
              مجموع الراقات:{' '}
              <strong className="text-slate-800 dark:text-[#e3e3e3]">{totalLayers}</strong>
            </span>
            <span>
              إجمالي القطع:{' '}
              <strong className="text-indigo-600 dark:text-indigo-400 font-bold">{totalPiecesProduced}</strong>
            </span>
            {subCutPartRecords.length > 0 && (
              <span className="text-amber-700 dark:text-amber-300">
                قطع القصص الفرعية:{' '}
                <strong className="font-black">{subCutPieces}</strong> (قماش فقط)
              </span>
            )}
          </div>
        </div>

        {/* Col 7: Cutting Spreads Ledger Table */}
        <div className="lg:col-span-7 bg-white dark:bg-[#1e1f20] rounded-2xl p-6 border border-slate-200 dark:border-[#3c4043] shadow-sm flex flex-col justify-between">
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
              <div>
                <h2 className="text-base font-extrabold text-slate-900 dark:text-[#e3e3e3]">
                  سجل الفرشات المقصوصة للموديل:{' '}
                  <span className="text-indigo-600 dark:text-indigo-400">{model.model_code}</span>
                </h2>
                <span className="text-xs text-slate-500 dark:text-[#9aa0a6] font-semibold">
                  إجمالي فرشات {activeSelectionLabel} المسجلة: {partRecords.length} فرشة
                  {subCutPartRecords.length > 0 && (
                    <span className="text-amber-700 dark:text-amber-300 font-black">
                      {' '}
                      (أساسية {basicPartRecords.length} + قصص فرعية {subCutPartRecords.length})
                    </span>
                  )}
                </span>
              </div>

              {partRecords.length > 0 && (
                <button
                  type="button"
                  onClick={() => exportCuttingCsv(modelId)}
                  className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shadow-xs transition cursor-pointer"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                  <span>📥 تصدير سجل الفرشات Excel</span>
                </button>
              )}
            </div>

            <div className="space-y-4">
              {partRecords.length > 0 ? (
                partRecords.map((rec, idx) => {
                  const spreadNum =
                    rec.spread_number ||
                    rec.spreadNumber ||
                    partRecords.length - idx;
                  const layersList = rec.color_layers || rec.colorLayers || [];
                  const spreader =
                    rec.spreader_name || rec.spreaderName || 'غير محدد';
                  const cutter =
                    rec.cutter_name || rec.cutterName || 'غير محدد';
                  const pcsPerLay =
                    rec.pieces_per_layer ?? rec.piecesPerLayer ?? 0;

                  return (
                    <div
                      key={rec.id}
                      className="rounded-2xl border border-slate-200 dark:border-[#3c4043] bg-slate-50/50 dark:bg-[#28292c]/50 overflow-hidden shadow-2xs"
                    >
                      {/* Spread Card Header */}
                      <div className="bg-slate-100/90 dark:bg-[#28292c] px-4 py-3 border-b border-slate-200 dark:border-[#3c4043] flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="px-3 py-1 rounded-full bg-indigo-600 text-white text-xs font-black">
                            فرشة #{spreadNum}
                          </span>
                          <span className="text-xs font-bold text-slate-700 dark:text-[#c4c7c5]">
                            الفَرّاش (Spreader):{' '}
                            <strong className="text-slate-950 dark:text-[#e3e3e3] underline decoration-indigo-400">
                              {spreader}
                            </strong>
                          </span>
                          {isSubCutRecord(rec) && (
                            <span className="px-3 py-1 rounded-full bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60 text-[11px] font-black">
                              🧩 قصة فرعية
                              {(rec.sub_cut_label || rec.subCutLabel)
                                ? `: ${rec.sub_cut_label || rec.subCutLabel}`
                                : ''}
                            </span>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="px-2.5 py-1 rounded-lg bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] font-bold text-slate-700 dark:text-[#c4c7c5]">
                            إجمالي الراقات:{' '}
                            <strong className="text-indigo-700 dark:text-indigo-300">
                              {rec.layers_count}
                            </strong>
                          </span>
                          {pcsPerLay > 0 && (
                            <span className="px-2.5 py-1 rounded-lg bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] font-bold text-slate-700 dark:text-[#c4c7c5]">
                              عدد القطع في الراق:{' '}
                              <strong className="text-slate-900 dark:text-[#e3e3e3]">
                                {pcsPerLay}
                              </strong>
                            </span>
                          )}
                          <span className="px-2.5 py-1 rounded-lg bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800/60 font-bold text-blue-900 dark:text-blue-300">
                            وزن الراق الواحد:{' '}
                            <strong>{rec.layer_weight} كجم</strong>
                          </span>
                          <span
                            className={`px-3 py-1 rounded-lg font-black border ${
                              isSubCutRecord(rec)
                                ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-300 border-amber-200 dark:border-amber-800/60'
                                : 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-900 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                            }`}
                          >
                            {isSubCutRecord(rec) ? 'قطع القصة (قماش فقط): ' : 'القطع المقصوصة: '}
                            {rec.pieces_count} قطعة
                          </span>
                        </div>
                      </div>

                      {/* Colors & Layers Breakdown inside the Spread */}
                      <div className="p-4 space-y-3">
                        <div className="text-[11px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                          الألوان وعدد الراقات داخل هذه الفرشة:
                        </div>

                        {layersList.length > 0 ? (
                          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2">
                            {layersList.map((lay, lIdx) => (
                              <div
                                key={lay.id || lIdx}
                                className="px-3 py-2 rounded-xl bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] flex items-center justify-between text-xs shadow-2xs"
                              >
                                <span className="font-bold text-slate-800 dark:text-[#e3e3e3] truncate">
                                  🎨 {lay.color_name || lay.colorName}
                                </span>
                                <span className="px-2.5 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-950/40 text-indigo-800 dark:text-indigo-300 font-black border border-indigo-200 dark:border-indigo-800/60 shrink-0">
                                  {lay.layers_count ?? lay.layersCount} راق
                                </span>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <div className="px-3 py-2 rounded-xl bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] text-xs font-bold text-slate-800 dark:text-[#e3e3e3]">
                            {rec.color_name || 'لون أساسي'} ({rec.layers_count}{' '}
                            راق)
                          </div>
                        )}

                        {/* Spread Footer: Cutter Name & Metadata */}
                        <div className="pt-3 border-t border-slate-200/80 dark:border-[#3c4043] flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-emerald-50 dark:bg-emerald-950/40 text-emerald-900 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60 font-black">
                              <Scissors className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />
                              <span>المقصدار (القاصص): {cutter}</span>
                            </span>
                            {canEdit && (
                              <button
                                type="button"
                                onClick={() =>
                                  updateCuttingRecord(rec.id, {
                                    isSubCut: !isSubCutRecord(rec)
                                  })
                                }
                                title={
                                  isSubCutRecord(rec)
                                    ? 'إرجاع هذه الفرشة إلى قطعة أساسية وجمع قطعها على العدد'
                                    : 'تحويل هذه الفرشة إلى قصة / جزء فرعي (قماش فقط دون جمع قطعها)'
                                }
                                className={`inline-flex items-center gap-1 px-3 py-1 rounded-full border font-black text-[11px] transition cursor-pointer ${
                                  isSubCutRecord(rec)
                                    ? 'bg-white dark:bg-[#28292c] text-emerald-800 dark:text-emerald-300 border-emerald-300 dark:border-emerald-700 hover:bg-emerald-50 dark:hover:bg-emerald-950/40'
                                    : 'bg-white dark:bg-[#28292c] text-amber-800 dark:text-amber-300 border-amber-300 dark:border-amber-700 hover:bg-amber-50 dark:hover:bg-amber-950/40'
                                }`}
                              >
                                {isSubCutRecord(rec)
                                  ? '↩️ إرجاع لقطعة أساسية'
                                  : '🧩 تحويل إلى قصة فرعية'}
                              </button>
                            )}
                            {canEdit && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => setEditingRecord(rec)}
                                  title="تعديل كل بيانات الفرشة (الألوان، الراقات، الأوزان، الأسماء، الملاحظات)"
                                  className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] border border-slate-200 dark:border-[#3c4043] hover:bg-slate-200 dark:hover:bg-[#323438] font-black text-[11px] transition cursor-pointer"
                                >
                                  <Pencil className="w-3.5 h-3.5" />
                                  <span>تعديل الفرشة</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleDeleteRecord(rec)}
                                  title="حذف الفرشة نهائياً مع إعادة حساب أعداد القطع"
                                  className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-white dark:bg-[#1e1f20] text-rose-600 dark:text-rose-400 border border-rose-300 dark:border-rose-800/60 hover:bg-rose-50 dark:hover:bg-rose-950/40 font-black text-[11px] transition cursor-pointer"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                  <span>حذف</span>
                                </button>
                              </>
                            )}
                            <span className="px-2.5 py-0.5 rounded-lg bg-blue-50 dark:bg-blue-950/40 text-blue-800 dark:text-blue-300 border border-blue-200 dark:border-blue-800/60 font-bold text-[11px] tabular-nums">
                              وزن الراق الواحد: {toLatinDigits(Number(rec.layer_weight || 0).toLocaleString('en-US', { maximumFractionDigits: 3 }))} كجم
                            </span>
                          </div>

                          <div className="text-[11px] text-slate-500 dark:text-[#9aa0a6]">
                            {(rec.notes || rec.shade_degree) && (
                              <span className="font-semibold text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 px-2.5 py-0.5 rounded-lg border border-amber-200 dark:border-amber-800/60">
                                {[rec.shade_degree, rec.notes]
                                  .filter(Boolean)
                                  .join(' | ')}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })
              ) : (
                <div className="text-center py-12 rounded-2xl border border-dashed border-slate-200 dark:border-[#3c4043] text-slate-400">
                  <Layers className="w-10 h-10 mx-auto mb-2 text-slate-300 dark:text-[#8e918f]" />
                  <p className="font-bold text-slate-600 dark:text-[#c4c7c5] text-sm">
                    لم يتم تسجيل أي فرشة قص بعد لهذه القطعة.
                  </p>
                  <p className="text-xs text-slate-400 dark:text-[#9aa0a6] mt-1">
                    استخدم النموذج الجانبي لإضافة الفرشة وتحديد الفَرّاش والألوان
                    والراقات وعدد القطع في الراق وإجمالي وزن الراق ثم اسم المقصدار.
                  </p>
                </div>
              )}

              {/* Safety Fallback: فرشات سابقة قبل التحويل لم تتطابق مع أي وحدة في خط السير الجديد */}
              {isCustomRouting && unmatchedLegacyRecords.length > 0 && (
                <div className="mt-6 rounded-2xl border-2 border-amber-300 dark:border-amber-700/70 bg-amber-50/70 dark:bg-amber-950/25 p-4 space-y-3">
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <h3 className="text-sm font-black text-amber-950 dark:text-amber-200">
                        فرشات سابقة قبل التحويل ({unmatchedLegacyRecords.length} فرشة)
                      </h3>
                      <p className="text-[11px] font-bold text-amber-800/90 dark:text-amber-300/90 mt-0.5 leading-relaxed">
                        تم الاحتفاظ بهذه الفرشات القديمة المسجلة قبل تحويل الموديل لخط السير الديناميكي ولم يتطابق نوعها تلقائياً مع إحدى الوحدات الجديدة. يمكنك مراجعتها أو تعديلها هنا بدون فقدان أي بيانات.
                      </p>
                    </div>
                  </div>

                  <div className="space-y-3">
                    {unmatchedLegacyRecords.map((rec, idx) => {
                      const spreadNum =
                        rec.spread_number ||
                        rec.spreadNumber ||
                        unmatchedLegacyRecords.length - idx;
                      const layersList = rec.color_layers || rec.colorLayers || [];
                      const spreader =
                        rec.spreader_name || rec.spreaderName || 'غير محدد';
                      const cutter =
                        rec.cutter_name || rec.cutterName || 'غير محدد';
                      const rawPartLabel = rec.part_type || rec.partType || 'غير محدد';

                      return (
                        <div
                          key={rec.id}
                          className="rounded-xl border border-amber-200 dark:border-amber-800/60 bg-white dark:bg-[#1e1f20] p-3.5 space-y-2.5 shadow-2xs"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="px-2.5 py-0.5 rounded-full bg-amber-600 text-white text-[11px] font-black">
                                فرشة #{spreadNum}
                              </span>
                              <span className="px-2.5 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60 text-[11px] font-black">
                                النوع السابق: {getPartLabel(normalizePartKey(rawPartLabel))} ({rawPartLabel})
                              </span>
                              {isSubCutRecord(rec) && (
                                <span className="px-2.5 py-0.5 rounded-full bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60 text-[10px] font-black">
                                  🧩 قصة فرعية
                                </span>
                              )}
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                              <span className="px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-[#28292c] font-bold text-slate-700 dark:text-[#c4c7c5]">
                                الراقات: <strong>{rec.layers_count}</strong>
                              </span>
                              <span className="px-2 py-0.5 rounded-lg bg-blue-50 dark:bg-blue-950/40 font-bold text-blue-800 dark:text-blue-300">
                                وزن الراق: <strong>{rec.layer_weight} كجم</strong>
                              </span>
                              <span className="px-2.5 py-0.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 text-emerald-900 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60 font-black">
                                {rec.pieces_count} قطعة
                              </span>
                            </div>
                          </div>

                          {layersList.length > 0 && (
                            <div className="flex flex-wrap gap-1.5">
                              {layersList.map((lay, lIdx) => (
                                <span
                                  key={lay.id || lIdx}
                                  className="px-2.5 py-1 rounded-lg bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] text-[11px] font-bold text-slate-700 dark:text-[#e3e3e3]"
                                >
                                  🎨 {lay.color_name || lay.colorName}: {lay.layers_count ?? lay.layersCount} راق
                                </span>
                              ))}
                            </div>
                          )}

                          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-[#3c4043] text-[11px]">
                            <div className="flex flex-wrap items-center gap-2 text-slate-600 dark:text-[#c4c7c5] font-bold">
                              <span>الفَرّاش: <strong className="text-slate-900 dark:text-[#e3e3e3]">{spreader}</strong></span>
                              <span>•</span>
                              <span>المقصدار: <strong className="text-slate-900 dark:text-[#e3e3e3]">{cutter}</strong></span>
                            </div>
                            {canEdit && (
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => setEditingRecord(rec)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] border border-slate-200 dark:border-[#3c4043] hover:bg-slate-200 dark:hover:bg-[#323438] font-black text-[11px] transition cursor-pointer"
                                >
                                  <Pencil className="w-3 h-3" />
                                  <span>تعديل</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleDeleteRecord(rec)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white dark:bg-[#1e1f20] text-rose-600 dark:text-rose-400 border border-rose-300 dark:border-rose-800/60 hover:bg-rose-50 dark:hover:bg-rose-950/40 font-black text-[11px] transition cursor-pointer"
                                >
                                  <Trash2 className="w-3 h-3" />
                                  <span>حذف</span>
                                </button>
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="pt-6 mt-6 border-t border-slate-200 dark:border-[#3c4043] space-y-3">
            {canEdit && (
              <>
                <div className="flex items-center gap-2 text-xs font-bold text-slate-500 dark:text-[#9aa0a6]">
                  <Scissors className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                  <span>
                    {isCustomRouting
                      ? 'إنهاء قص كل وحدة بشكل مستقل (تنتقل القطع تلقائياً لخطوتها التالية في خط السير):'
                      : 'إنهاء قص القطع بشكل مستقل (كل قطعة تنتقل للفرز على حدة):'}
                  </span>
                </div>
                <div className="flex flex-wrap gap-2">
                  {isCustomRouting && customCuttingUnits.length > 0
                    ? customCuttingUnits.map((unit) => {
                        const unitSpreadCount = modelCuttingRecords.filter(
                          (r) => !isSubCutRecord(r) && recordMatchesCustomUnit(r, unit)
                        ).length;
                        const isCompleted = unit.is_cutting_completed;
                        return (
                          <button
                            key={unit.unit_key}
                            type="button"
                            onClick={() => handleFinishCustomUnit(unit)}
                            disabled={unitSpreadCount === 0 || isCompleted}
                            className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-full font-extrabold text-xs border transition ${
                              isCompleted
                                ? 'bg-slate-200 dark:bg-[#28292c] text-slate-600 dark:text-[#9aa0a6] border-slate-300 dark:border-[#3c4043] cursor-not-allowed'
                                : unitSpreadCount === 0
                                ? 'bg-slate-100 dark:bg-[#28292c]/70 text-slate-400 dark:text-[#9aa0a6] border-slate-200 dark:border-[#3c4043] cursor-not-allowed'
                                : 'bg-white dark:bg-[#28292c] text-emerald-800 dark:text-emerald-300 border-emerald-300 dark:border-emerald-700 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 cursor-pointer'
                            }`}
                          >
                            {isCompleted ? (
                              <>
                                <Lock className="w-3.5 h-3.5" />
                                <span>تم إنهاء قص {unit.name}</span>
                              </>
                            ) : (
                              <>
                                <span>✂️</span>
                                <span>إنهاء قص {unit.name}</span>
                                {unit.unit_type === 'group' && unit.piece_names.length > 0 && (
                                  <span className="text-[10px] font-bold text-indigo-600 dark:text-indigo-400">
                                    (يغذّي: {unit.piece_names.join(' + ')})
                                  </span>
                                )}
                                <span className="text-[10px] font-bold text-slate-400 dark:text-[#9aa0a6]">
                                  ({unitSpreadCount} فرشة)
                                </span>
                              </>
                            )}
                          </button>
                        );
                      })
                    : modelParts.map((part) => {
                        const partSpreadCount = modelCuttingRecords.filter(
                          (r) =>
                            !isSubCutRecord(r) &&
                            normalizePartKey(r.part_type || r.partType || 'shirt') === part
                        ).length;
                        const isCompleted = isPartCuttingCompleted(part);
                        return (
                          <button
                            key={part}
                            type="button"
                            onClick={() => handleFinishCutting([part])}
                            disabled={partSpreadCount === 0 || isCompleted}
                            className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-full font-extrabold text-xs border transition ${
                              isCompleted
                                ? 'bg-slate-200 dark:bg-[#28292c] text-slate-600 dark:text-[#9aa0a6] border-slate-300 dark:border-[#3c4043] cursor-not-allowed'
                                : partSpreadCount === 0
                                ? 'bg-slate-100 dark:bg-[#28292c]/70 text-slate-400 dark:text-[#9aa0a6] border-slate-200 dark:border-[#3c4043] cursor-not-allowed'
                                : 'bg-white dark:bg-[#28292c] text-emerald-800 dark:text-emerald-300 border-emerald-300 dark:border-emerald-700 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 cursor-pointer'
                            }`}
                          >
                            {isCompleted ? (
                              <>
                                <Lock className="w-3.5 h-3.5" />
                                <span>
                                  تم إنهاء قص {getPartLabel(part)} — خرجت إلى (
                                  {PART_STAGE_LABELS[(partStages[part] || 'cutting') as PartStage]})
                                </span>
                              </>
                            ) : (
                              <>
                                <span>{PART_EMOJI[part]}</span>
                                <span>إنهاء قص {getPartLabel(part)}</span>
                                <span className="text-[10px] font-bold text-slate-400 dark:text-[#9aa0a6]">
                                  ({partSpreadCount} فرشة)
                                </span>
                              </>
                            )}
                          </button>
                        );
                      })}
                </div>
                {isAllCuttingCompleted ? (
                  <button
                    type="button"
                    disabled
                    className="w-full py-3.5 rounded-full bg-slate-200 dark:bg-[#28292c] text-slate-600 dark:text-[#9aa0a6] border border-slate-300 dark:border-[#3c4043] font-extrabold text-xs flex items-center justify-center gap-2 cursor-not-allowed"
                  >
                    <Lock className="w-4 h-4" />
                    <span>
                      🔒 تم الانتهاء وخرج الموديل بالفعل من مرحلة القص ({currentStageLabel(model)})
                    </span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => handleFinishCutting()}
                    className="w-full py-3.5 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-xs transition shadow-sm flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <CheckCircle2 className="w-5 h-5" />
                    <span>
                      ✔️ إنهاء قص كل القطع والتحويل للفرز والكنترول (جدول العد قبل الطباعة)
                    </span>
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      </div>

      {editingRecord && (
        <EditSpreadModal record={editingRecord} onClose={() => setEditingRecord(null)} />
      )}
    </div>
  );
};