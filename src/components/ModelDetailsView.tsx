import React, { useState, useEffect } from 'react';
import { useApp } from '../context/AppContext';
import {
  ArrowRight,
  Scissors,
  Trash2,
  Palette,
  Save,
  Plus,
  Shirt,
  Sparkles,
  Layers,
  FileText,
  Lock,
  Star,
  Printer,
  Ruler,
  AlertTriangle,
  CheckCircle2,
  X
} from 'lucide-react';
import { toLatinDigits } from '../utils/latinDigits';
import { ZoomableImage } from './ZoomableImage';
import { AccessoriesReadinessBanner } from './AccessoriesReadinessBanner';
import { EditModelModal } from './EditModelModal';
import { DuplicateModelModal } from './DuplicateModelModal';
import { ModelRoutingBuilderModal } from './ModelRoutingBuilderModal';
import { ModelChatterPanel } from './ModelChatterPanel';
import { ROUTING_STAGE_MAP } from '../utils/routingCompiler';
import { useModalBackHandler } from '../utils/mobileBackNav';
import {
  AccessoryGroup,
  AccessoryItem,
  GarmentComposition,
  GarmentPart,
  GARMENT_COMPOSITION_ORDER,
  GARMENT_COMPOSITION_LABELS,
  DEFAULT_GARMENT_COMPOSITION,
  PART_EMOJI,
  partsForComposition,
  getPartLabel
} from '../types';
import { FabricColorPicker } from './FabricColorPicker';
import { FabricIssueReviewModal } from './FabricIssueReviewModal';
import {
  AIModelFabricScanner,
  AiMatchedFabricSelection,
  resolveGarmentPartFromAi
} from './AIModelFabricScanner';
import { getOriginalImageUrl } from '../utils/mediaUrl';
import { getFabricPartMismatchWarning } from '../utils/fabricMismatch';
import { AccessoryPicker } from './AccessoryPicker';
import { EndedModelBadge } from './CompletedModelsToggle';
import { currentStageLabel } from '../utils/completedModels';
import { printAccessoryIssueOrder } from '../utils/printAccessoryIssueOrder';
import { AccessoryGroupsManager } from './AccessoryGroupsManager';

/** ألوان شارات القطع في جدول الأقمشة المخصصة للموديل. */
const PART_BADGE_STYLES: Record<GarmentPart, string> = {
  shirt: 'bg-blue-50 dark:bg-blue-950/40 text-blue-900 dark:text-blue-300 border-blue-200 dark:border-blue-800/60',
  pants: 'bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-300 border-amber-200 dark:border-amber-800/60',
  jacket: 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-900 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60',
  single: 'bg-violet-50 dark:bg-violet-950/40 text-violet-900 dark:text-violet-300 border-violet-200 dark:border-violet-800/60'
};

/** أسماء القطع الأساسية كما قد تُكتب في بند قديم بدون قصة فرعية. */
const PART_NAME_SYNONYMS: Record<GarmentPart, string[]> = {
  shirt: ['تيشرت', 'تيشيرت', 'قميص', 'shirt', 't-shirt', 'tshirt'],
  pants: ['بنطلون', 'بنطال', 'pants', 'trouser', 'trousers'],
  jacket: ['جاكيت', 'jacket'],
  single: ['قطعة واحدة', 'single', 'كامل']
};

/**
 * يفصل اسم بند القماش إلى القطعة الأساسية والقصة الفرعية:
 * "تيشرت - الصدر" → { part: 'shirt', subPart: 'الصدر' }
 * "الصدر" (بند قديم حر) → { part: 'shirt', subPart: 'الصدر' }
 */
const splitRequirementPartName = (
  rawName: string | undefined | null,
  normalize: (value?: string | null) => GarmentPart
): { part: GarmentPart; subPart: string } => {
  const raw = (rawName || '').trim();
  const part = normalize(raw);
  const label = getPartLabel(part);
  if (!raw) return { part, subPart: '' };

  const separatorMatch = raw.match(/^(.+?)\s*[-–—:|]\s*(.+)$/);
  if (separatorMatch && normalize(separatorMatch[1]) === part) {
    return { part, subPart: separatorMatch[2].trim() };
  }

  if (raw.startsWith(label)) {
    const subPart = raw.slice(label.length).replace(/^[\s\-–—:|]+/, '').trim();
    return { part, subPart: subPart === label ? '' : subPart };
  }

  // اسم القطعة الأساسية فقط (بصيغة أخرى) لا يُعد قصة فرعية.
  if (PART_NAME_SYNONYMS[part].includes(raw.toLowerCase())) {
    return { part, subPart: '' };
  }

  return { part, subPart: raw };
};

interface ModelDetailsViewProps {
  modelId: string;
  onBack: () => void;
  onGoToCutting: (modelId: string) => void;
  onOpenModelDetails?: (modelId: string) => void;
}

export const ModelDetailsView: React.FC<ModelDetailsViewProps> = ({
  modelId,
  onBack,
  onGoToCutting,
  onOpenModelDetails
}) => {
  const {
    models,
    sizeDefs,
    fabrics,
    fabricColors,
    suppliers,
    requirements,
    accessories,
    accessoryTypes,
    accessoryItems,
    globalSettings,
    currentUser,
    getModelSizeList,
    addModelRequirement,
    deleteModelRequirement,
    addModelAccessory,
    deleteModelAccessory,
    updateModelPlan,
    updateModelNotesAndTarget,
    issueFabricToCutting,
    deleteDesignModel,
    normalizePartKey,
    hasPermission,
    canAddDesignNotes,
    canViewGlobalSettings,
    canConfirmAccessoriesReady,
    toggleModelAccessoriesReady,
    addFlashMessage
  } = useApp();

  const canEdit = hasPermission('design', true);
  const canWriteNotes = canAddDesignNotes();
  const model = models.find((m) => m.id === modelId && !m.is_deleted);
  const [editModalOpen, setEditModalOpen] = useState(false);
  const [duplicateModalOpen, setDuplicateModalOpen] = useState(false);
  const [routingModalOpen, setRoutingModalOpen] = useState(false);
  const [accessoryManagerOpen, setAccessoryManagerOpen] = useState(false);

  useModalBackHandler(accessoryManagerOpen, () => setAccessoryManagerOpen(false));

  const modelReqs = requirements.filter((r) => r.model_id === modelId);
  const modelAccs = accessories.filter((a) => a.model_id === modelId);

  const handlePrintAccessoryPermit = () => {
    if (!model) return;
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
      targetTab: 'unified_cards',
      modelCode: model.model_code,
      modelType: model.model_type,
      targetQuantity: model.target_cut_quantity,
      issuedTo: modelAccs.find((a) => a.issued_to)?.issued_to || '',
      printedBy: currentUser?.real_name || currentUser?.username || '',
      date: firstIssued?.issued_at || undefined,
      lines: modelAccs.map((acc) => {
        const matchedItem = accessoryItems.find(
          (it) =>
            (acc.accessory_id && it.id === acc.accessory_id) ||
            (acc.accessory_code && it.code === acc.accessory_code) ||
            it.name === acc.accessory_name
        );
        return {
          accessory_name: acc.accessory_name,
          accessory_code: acc.accessory_code,
          image: acc.image || matchedItem?.image || '',
          target_type: acc.target_type,
          quantity: acc.is_issued
            ? Number(acc.issued_quantity ?? acc.planned_quantity ?? 0)
            : Number(acc.planned_quantity || 0),
          unit: acc.unit,
          is_issued: acc.is_issued
        };
      })
    });
  };

  const [targetCutQuantity, setTargetCutQuantity] = useState<number>(
    model?.target_cut_quantity || 500
  );

  // Local Form state for Section 1 (Add Color & Add Accessory)
  const [selectedColorId, setSelectedColorId] = useState('');
  const [partName, setPartName] = useState('');
  const [partPlannedQty, setPartPlannedQty] = useState<string>('10');

  // Accessory addition form with target_type & piece_consumption
  const [selectedAccessoryId, setSelectedAccessoryId] = useState('');
  const [accTargetType, setAccTargetType] = useState<'shirt' | 'pants' | 'jacket' | 'single'>('shirt');
  const [accPieceConsumption, setAccPieceConsumption] = useState<number>(1);

  // القطعة التي يُضاف لها القماش/اللون (تتزامن مع تكوين قطع الموديل مثل accTargetType).
  const [reqTargetPart, setReqTargetPart] = useState<GarmentPart>('shirt');

  // Local Form state for Section 2 (Planning quantities, markers, notes)
  const [reqQuantities, setReqQuantities] = useState<Record<string, number>>({});
  const [accQuantities, setAccQuantities] = useState<Record<string, number>>({});
  const [mainMarkerUrl, setMainMarkerUrl] = useState('');
  const [printMarkerUrl, setPrintMarkerUrl] = useState('');
  const [designNotes, setDesignNotes] = useState('');
  const [notesShirt, setNotesShirt] = useState('');
  const [notesPants, setNotesPants] = useState('');
  const [notesJacket, setNotesJacket] = useState('');

  useEffect(() => {
    if (model) {
      setTargetCutQuantity(model.target_cut_quantity || 500);
      setMainMarkerUrl(model.main_marker_url || '');
      setPrintMarkerUrl(model.print_marker_url || '');
      setDesignNotes(model.design_notes || '');
      setNotesShirt(model.notes_shirt || '');
      setNotesPants(model.notes_pants || '');
      setNotesJacket(model.notes_jacket || '');
    }
  }, [model]);

  useEffect(() => {
    const rMap: Record<string, number> = {};
    modelReqs.forEach((r) => {
      rMap[r.id] = r.planned_quantity;
    });
    setReqQuantities(rMap);

    const aMap: Record<string, number> = {};
    modelAccs.forEach((a) => {
      aMap[a.id] = a.planned_quantity ?? 0;
    });
    setAccQuantities(aMap);
  }, [modelId, requirements, accessories]);

  // ---- Garment composition drives which accessory sections are available ----
  // A shirt-only model must never show a pants accessory section and vice versa.
  const compositionParts = (() => {
    const parts = [...partsForComposition(model?.garment_composition)];
    // بعض الموديلات (المستوردة أو القديمة) تحمل قطعاً إضافية مثل "قطعة واحدة"
    // في garment_parts دون تغيير التكوين الأساسي، لذا ندمجها لعرض قسم الإكسسوار.
    (model?.garment_parts || []).forEach((part) => {
      if (part && !parts.includes(part)) parts.push(part);
    });
    return parts;
  })();
  const canAddShirt = compositionParts.includes('shirt');
  const canAddPants = compositionParts.includes('pants');
  const canAddJacket = compositionParts.includes('jacket');
  const canAddSingle = compositionParts.includes('single');

  // Arabic label for the currently selected accessory section (تيشرت / بنطلون / جاكيت / قطعة واحدة).
  const accTargetLabel = getPartLabel(accTargetType);

  // عدد بنود الأقمشة المسجلة لكل قطعة — يُعرض على أزرار اختيار القطعة.
  const reqCountByPart: Partial<Record<GarmentPart, number>> = {};
  modelReqs.forEach((r) => {
    const key = normalizePartKey(r.part_name);
    reqCountByPart[key] = (reqCountByPart[key] || 0) + 1;
  });

  /**
   * يبني اسم بند القماش النهائي: "القطعة" أو "القطعة - القصة الفرعية".
   * القصة الفرعية اختيارية، وتُحذف بادئة القطعة منها لو كتبها المستخدم بنفسه
   * حتى لا يتكرر الاسم مثل "تيشرت - تيشرت - الصدر".
   */
  const buildRequirementPartName = (part: GarmentPart, subPartRaw: string): string => {
    const label = getPartLabel(part);
    const sub = subPartRaw.trim();
    const cleanSub = sub.startsWith(label)
      ? sub.slice(label.length).replace(/^[\s\-–—:|]+/, '').trim()
      : sub;
    return cleanSub && cleanSub !== label ? `${label} - ${cleanSub}` : label;
  };

  useEffect(() => {
    const availableTargets: Array<'shirt' | 'pants' | 'jacket' | 'single'> = [
      ...(canAddShirt ? (['shirt'] as const) : []),
      ...(canAddPants ? (['pants'] as const) : []),
      ...(canAddJacket ? (['jacket'] as const) : []),
      ...(canAddSingle ? (['single'] as const) : [])
    ];
    if (availableTargets.length > 0 && !availableTargets.includes(accTargetType)) {
      setAccTargetType(availableTargets[0]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accTargetType, canAddShirt, canAddPants, canAddJacket, canAddSingle]);

  // مزامنة قطعة نموذج إضافة القماش مع قطع الموديل المتاحة.
  useEffect(() => {
    const availableTargets: GarmentPart[] = [
      ...(canAddShirt ? (['shirt'] as const) : []),
      ...(canAddPants ? (['pants'] as const) : []),
      ...(canAddJacket ? (['jacket'] as const) : []),
      ...(canAddSingle ? (['single'] as const) : [])
    ];
    if (availableTargets.length > 0 && !availableTargets.includes(reqTargetPart)) {
      setReqTargetPart(availableTargets[0]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reqTargetPart, canAddShirt, canAddPants, canAddJacket, canAddSingle]);

  if (!model) {
    return (
      <div className="bg-white dark:bg-[#1e1f20] rounded-2xl p-8 text-center text-slate-500 dark:text-[#9aa0a6] border border-slate-200 dark:border-[#3c4043] shadow-sm">
        <p className="font-bold text-lg text-slate-700 dark:text-[#e3e3e3]">الموديل غير موجود أو تم حذفه</p>
        <button
          onClick={onBack}
          className="mt-4 px-6 py-2 rounded-full bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs transition cursor-pointer"
        >
          العودة لقائمة الموديلات
        </button>
      </div>
    );
  }

  // A model that already left the design stage must never be issued again.
  const isDesignCompleted =
    model.status !== 'مرحلة التصميم' && model.status !== 'تصميم';

  // General Tools / Favorite Accessories saved in Settings (Task 2.1)
  const favoriteIds = globalSettings?.favorite_accessory_ids || [];
  const generalToolItems = accessoryItems.filter((item) => favoriteIds.includes(item.id));

  // مجموعات الإكسسوارات الجاهزة المحفوظة من الإعدادات (إضافة دفعة واحدة).
  const accessoryGroups = Array.isArray(globalSettings?.accessory_groups)
    ? globalSettings.accessory_groups
    : [];

  // Quick-add only: tools already added to the current target section are hidden from the quick box
  // so they never duplicate. Removal happens from the accessories table itself.
  const remainingGeneralTools = generalToolItems.filter(
    (tool) =>
      !modelAccs.some(
        (a) =>
          (a.accessory_id === tool.id || a.accessory_code === tool.code) &&
          a.target_type === accTargetType
      )
  );

  const handleAddGeneralTool = (
    toolItem: AccessoryItem,
    targetType: 'shirt' | 'pants' | 'jacket' | 'single' = accTargetType
  ) => {
    if (!canEdit) return;
    // Guard against duplicates for the same target section
    const existingEntry = modelAccs.find(
      (a) =>
        (a.accessory_id === toolItem.id || a.accessory_code === toolItem.code) &&
        a.target_type === targetType
    );
    if (existingEntry) return;

    const consumption = Number(accPieceConsumption) || 1;
    const plannedTotal = Number((consumption * (Number(targetCutQuantity) || 100)).toFixed(3));
    addModelAccessory(modelId, {
      id: toolItem.id,
      code: toolItem.code,
      name: toolItem.name,
      unit: toolItem.unit,
      image: toolItem.image,
      target_type: targetType,
      piece_consumption: consumption,
      planned_quantity: plannedTotal
    });
  };

  /**
   * إضافة كل عناصر مجموعة إكسسوارات جاهزة دفعة واحدة.
   * يتم تخطي العناصر المضافة بالفعل لنفس القسم، وحساب الكمية تلقائياً:
   * استهلاك العنصر × العدد المستهدف للقص.
   */
  const handleAddAccessoryGroup = (group: AccessoryGroup) => {
    if (!canEdit) return;
    const basis = Number(targetCutQuantity) || 100;
    let addedCount = 0;
    let skippedCount = 0;
    let missingCount = 0;

    group.items.forEach((entry) => {
      const item = accessoryItems.find((candidate) => candidate.id === entry.accessory_id);
      if (!item) {
        missingCount += 1;
        return;
      }
      const alreadyAdded = modelAccs.some(
        (a) =>
          (a.accessory_id === item.id || a.accessory_code === item.code) &&
          a.target_type === accTargetType
      );
      if (alreadyAdded) {
        skippedCount += 1;
        return;
      }
      const consumption =
        Number(entry.piece_consumption) || Number(accPieceConsumption) || 1;
      addModelAccessory(modelId, {
        id: item.id,
        code: item.code,
        name: item.name,
        unit: item.unit,
        image: item.image,
        target_type: accTargetType,
        piece_consumption: consumption,
        planned_quantity: Math.round(consumption * basis),
        source_group_id: group.id,
        source_group_name: group.name,
        silent: true
      });
      addedCount += 1;
    });

    if (addedCount > 0) {
      addFlashMessage(
        `تمت إضافة ${addedCount} إكسسوار من مجموعة "${group.name}" إلى ${accTargetLabel}` +
          (skippedCount > 0 ? ` • تم تجاهل ${skippedCount} عنصر مكرر` : '') +
          (missingCount > 0 ? ` • ${missingCount} عنصر غير موجود بالمخزن` : '')
      );
    } else if (skippedCount > 0) {
      addFlashMessage(
        `كل عناصر مجموعة "${group.name}" مضافة بالفعل إلى ${accTargetLabel}`,
        'warning'
      );
    } else {
      addFlashMessage(
        `تعذّر العثور على عناصر مجموعة "${group.name}" في مخزن الإكسسوارات`,
        'danger'
      );
    }
  };

  /**
   * إعادة حساب كميات الإكسسوارات تلقائياً = استهلاك القطعة × أساس العدّ
   * (العدد المستهدف للقص أو العدد المقصوص فعلياً).
   */
  const recalcAccQuantities = (basis: number) => {
    const safeBasis = Math.max(0, Number(basis) || 0);
    const next: Record<string, number> = {};
    modelAccs.forEach((acc) => {
      next[acc.id] = Math.round((Number(acc.piece_consumption) || 1) * safeBasis);
    });
    setAccQuantities(next);
    return next;
  };

  const handleUpdateTargetCut = (newQty: number) => {
    const safeQty = Math.max(0, Number(newQty) || 0);
    setTargetCutQuantity(safeQty);
    // مزامنة تلقائية لكميات الإكسسوارات مع العدد المستهدف للقص.
    recalcAccQuantities(safeQty);
  };

  /**
   * حفظ العدد المستهدف وكميات الإكسسوارات المزامنة معه عند مغادرة حقل العدد
   * (تجنب إرسال طلب للباك إند مع كل رقم يُكتب).
   */
  const handlePersistTargetCut = () => {
    if (!canEdit) return;
    if (targetCutQuantity === Number(model?.target_cut_quantity ?? 500)) return;
    const nextQuantities = recalcAccQuantities(targetCutQuantity);
    updateModelPlan({
      modelId,
      reqQuantities,
      accQuantities: nextQuantities,
      mainMarkerUrl,
      printMarkerUrl,
      designNotes,
      notesShirt,
      notesPants,
      notesJacket,
      targetCutQuantity
    });
  };

  /** مطابقة كميات كل الإكسسوارات مع العدد المقصوص فعلياً للموديل. */
  const handleMatchActualCut = () => {
    if (!canEdit) return;
    const actualCut = Number(model.total_cut_pieces || model.actual_cut_count || 0);
    if (actualCut <= 0) {
      alert('لا يوجد عدد مقصوص فعلي مسجّل لهذا الموديل بعد. سجّل القص أولاً ثم أعد المحاولة.');
      return;
    }
    const nextQuantities = recalcAccQuantities(actualCut);
    updateModelPlan({
      modelId,
      reqQuantities,
      accQuantities: nextQuantities,
      mainMarkerUrl,
      printMarkerUrl,
      designNotes,
      notesShirt,
      notesPants,
      notesJacket,
      targetCutQuantity
    });
  };

  /** أقسام الموديل الأخرى التي تحتوي على نفس الأداة العامة (تيشرت / بنطلون / جاكيت). */
  const otherTargetsLabel = (tool: AccessoryItem): string =>
    Array.from(
      new Set(
        modelAccs
          .filter(
            (a) =>
              (a.accessory_id === tool.id || a.accessory_code === tool.code) &&
              a.target_type !== accTargetType
          )
          .map((a) => getPartLabel(a.target_type))
      )
    ).join(' / ');

  const currentComposition: GarmentComposition =
    (model.garment_composition as GarmentComposition) || DEFAULT_GARMENT_COMPOSITION;

  const handleChangeComposition = (comp: GarmentComposition) => {
    if (!canEdit || comp === currentComposition) return;
    updateModelNotesAndTarget(modelId, { garment_composition: comp });
  };

  const isPostCuttingModel =
    model.status !== 'مرحلة التصميم' && model.status !== 'تصميم';

  const [postIssueConfirm, setPostIssueConfirm] = useState<{
    title: string;
    rows: Array<{
      label: string;
      partName?: string;
      oldQty: number;
      newQty: number;
      delta: number;
      unit: string;
      kind: 'update' | 'add' | 'delete';
    }>;
    onConfirm: () => void;
  } | null>(null);
  useModalBackHandler(Boolean(postIssueConfirm), () => setPostIssueConfirm(null));

  const formatFabricNum = (val: number): string =>
    toLatinDigits(String(Math.round((Number(val) || 0) * 1000) / 1000));

  const [aiDraftFabrics, setAiDraftFabrics] = useState<
    Array<{
      fabric_color_id: string;
      fabric_color_code: string;
      fabric_color_name: string;
      fabric_color_hex: string;
      fabric_name: string;
      fabric_unit: string;
      part: GarmentPart;
      planned_quantity: string;
    }>
  >([]);

  const cleanModelImageUrl = getOriginalImageUrl(model?.image);

  const handleApplyAiScannedFabrics = (items: AiMatchedFabricSelection[]) => {
    setAiDraftFabrics((prev) => {
      const next = [...prev];
      items.forEach((item) => {
        const mappedPart = resolveGarmentPartFromAi(
          item.intended_part,
          item.part_type,
          compositionParts
        );
        const alreadyInDraft = next.some(
          (row) => row.fabric_color_id === item.fabric_color_id && row.part === mappedPart
        );
        if (!alreadyInDraft) {
          next.push({
            fabric_color_id: item.fabric_color_id,
            fabric_color_code: item.fabric_color_code,
            fabric_color_name: item.fabric_color_name,
            fabric_color_hex: item.fabric_color_hex,
            fabric_name: item.fabric_name,
            fabric_unit: item.fabric_unit,
            part: mappedPart,
            planned_quantity: '0'
          });
        }
      });
      return next;
    });
    if (items.length === 1) {
      const single = items[0];
      setReqTargetPart(
        resolveGarmentPartFromAi(single.intended_part, single.part_type, compositionParts)
      );
      setSelectedColorId(single.fabric_color_id);
    }
    addFlashMessage(
      `تمت تعبئة ${toLatinDigits(items.length)} قماش للمراجعة قبل الحفظ في خطة الموديل`,
      'success'
    );
  };

  const handleCommitAiDraftFabrics = () => {
    if (aiDraftFabrics.length === 0) return;
    const executeCommit = () => {
      let addedCount = 0;
      aiDraftFabrics.forEach((row) => {
        const qtyNum = Math.max(0, parseFloat(toLatinDigits(row.planned_quantity)) || 0);
        const finalPartName = buildRequirementPartName(row.part, '');
        const res = addModelRequirement(modelId, row.fabric_color_id, finalPartName, qtyNum);
        if (res.success) {
          addedCount += 1;
        }
      });
      setAiDraftFabrics([]);
      if (addedCount > 0) {
        addFlashMessage(`تمت إضافة ${toLatinDigits(addedCount)} قماش لخطة الموديل بنجاح`, 'success');
      }
    };

    const positiveRows = aiDraftFabrics.filter(
      (r) => Math.max(0, parseFloat(toLatinDigits(r.planned_quantity)) || 0) > 0
    );
    if (isPostCuttingModel && positiveRows.length > 0) {
      setPostIssueConfirm({
        title: 'تأكيد إضافة أقمشة لموديل تم صرف قماشه للقص',
        rows: positiveRows.map((row) => {
          const qtyNum = Math.max(0, parseFloat(toLatinDigits(row.planned_quantity)) || 0);
          return {
            label: `${row.fabric_color_code}${row.fabric_color_name ? ` (${row.fabric_color_name})` : ''} — ${row.fabric_name}`,
            partName: buildRequirementPartName(row.part, ''),
            oldQty: 0,
            newQty: qtyNum,
            delta: qtyNum,
            unit: row.fabric_unit || 'كجم',
            kind: 'add'
          };
        }),
        onConfirm: () => {
          setPostIssueConfirm(null);
          executeCommit();
        }
      });
      return;
    }
    executeCommit();
  };

  const handleAddColorSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedColorId) return;
    const qtyNum = Math.max(0, parseFloat(partPlannedQty) || 0);
    const finalPartName = buildRequirementPartName(reqTargetPart, partName);
    const executeAdd = () => {
      const res = addModelRequirement(modelId, selectedColorId, finalPartName, qtyNum);
      if (res.success) {
        setPartName('');
        setSelectedColorId('');
        setPartPlannedQty('10');
      }
    };
    if (isPostCuttingModel && qtyNum > 0) {
      const col = fabricColors.find((c) => c.id === selectedColorId);
      const fab = col ? fabrics.find((f) => f.id === col.fabric_id) : undefined;
      const colorLabel = col
        ? `${col.color_code}${col.color_name ? ` (${col.color_name})` : ''}${fab ? ` — ${fab.name}` : ''}`
        : 'لون قماش جديد';
      setPostIssueConfirm({
        title: 'تأكيد إضافة قماش لموديل تم صرف قماشه للقص',
        rows: [
          {
            label: colorLabel,
            partName: finalPartName,
            oldQty: 0,
            newQty: qtyNum,
            delta: qtyNum,
            unit: fab?.unit || 'كجم',
            kind: 'add'
          }
        ],
        onConfirm: () => {
          setPostIssueConfirm(null);
          executeAdd();
        }
      });
      return;
    }
    executeAdd();
  };

  const handleAddAccessorySubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedAccessoryId) return;
    const targetItem = accessoryItems.find((a) => a.id === selectedAccessoryId);
    if (!targetItem) return;

    const plannedTotal = Number(
      (Number(accPieceConsumption) * (Number(targetCutQuantity) || 100)).toFixed(3)
    );

    addModelAccessory(modelId, {
      id: targetItem.id,
      code: targetItem.code,
      name: targetItem.name,
      unit: targetItem.unit,
      image: targetItem.image,
      target_type: accTargetType,
      piece_consumption: Number(accPieceConsumption) || 1,
      planned_quantity: plannedTotal
    });
    setSelectedAccessoryId('');
  };

  const handleSavePlan = (e: React.FormEvent) => {
    e.preventDefault();
    const executeSave = () => {
      updateModelPlan({
        modelId,
        reqQuantities,
        accQuantities,
        mainMarkerUrl,
        printMarkerUrl,
        designNotes,
        notesShirt,
        notesPants,
        notesJacket,
        targetCutQuantity
      });
    };
    const changedFabricRows = modelReqs
      .map((r) => {
        const nextQ = Math.max(0, Number(reqQuantities[r.id] ?? r.planned_quantity) || 0);
        const prevQ = Math.max(0, Number(r.planned_quantity) || 0);
        const delta = Math.round((nextQ - prevQ) * 1000) / 1000;
        if (Math.abs(delta) <= 1e-6) return null;
        const col = fabricColors.find((c) => c.id === r.color_id);
        const fab = col ? fabrics.find((f) => f.id === col.fabric_id) : undefined;
        const label = col
          ? `${col.color_code}${col.color_name ? ` (${col.color_name})` : ''}${fab ? ` — ${fab.name}` : ''}`
          : r.part_name || 'قماش';
        return {
          label,
          partName: r.part_name,
          oldQty: prevQ,
          newQty: nextQ,
          delta,
          unit: fab?.unit || 'كجم',
          kind: 'update' as const
        };
      })
      .filter((row): row is NonNullable<typeof row> => row !== null);

    if (isPostCuttingModel && changedFabricRows.length > 0) {
      setPostIssueConfirm({
        title: 'تأكيد تعديل أوزان القماش بعد الصرف للقص',
        rows: changedFabricRows,
        onConfirm: () => {
          setPostIssueConfirm(null);
          executeSave();
        }
      });
      return;
    }
    executeSave();
  };

  const [showIssueReviewModal, setShowIssueReviewModal] = useState(false);

  const handleIssueFabric = () => {
    if (isDesignCompleted) {
      alert(
        `تم الانتهاء وخرج الموديل بالفعل من مرحلة التصميم (${currentStageLabel(model)}) ولا يمكن إعادة صرف القماش أو نقله مرة أخرى.`
      );
      return;
    }
    const totalPlanned = modelReqs.reduce(
      (sum, r) => sum + (reqQuantities[r.id] ?? r.planned_quantity),
      0
    );
    if (totalPlanned <= 0) {
      alert('يجب تخطيط وحجز كميات للأقمشة أولاً قبل صرف القماش والتوجيه للقص!');
      return;
    }
    setShowIssueReviewModal(true);
  };

  const handleConfirmIssueFabric = () => {
    setShowIssueReviewModal(false);
    const res = issueFabricToCutting(modelId, {
      reqQuantities,
      accQuantities
    });
    if (res.success) {
      onGoToCutting(modelId);
    }
  };

  const handleDelete = () => {
    const isPostCutting =
      model.status !== 'مرحلة التصميم' && model.status !== 'تصميم';
    if (isPostCutting) {
      const firstConfirm = window.confirm(
        `⚠️ تحذير خطير: الموديل (${model.model_code}) دخل أو تجاوز مرحلة القص بالفعل (الحالة الحالية: ${model.status}).\n\nالأصل أن تُحذف الموديلات قبل القص فقط. هل تريد بالتأكيد حذف هذا الموديل واسترداد خاماته السليمة المتبقية؟`
      );
      if (!firstConfirm) return;
      const typed = window.prompt(
        `لتأكيد حذف موديل بعد القص نهائياً، اكتب كود الموديل (${model.model_code}):`
      );
      if (!typed || typed.trim().toUpperCase() !== model.model_code.trim().toUpperCase()) {
        addFlashMessage('تم إلغاء الحذف — كود التأكيد غير مطابق.', 'warning');
        return;
      }
      deleteDesignModel(modelId, true);
      onBack();
      return;
    }

    if (
      window.confirm(
        'هل أنت متأكد من حذف هذا الموديل؟ سيتم إخفاؤه من النظام وتحرير الأقمشة المحجوزة وإعادتها إلى المتاح للتصميم.'
      )
    ) {
      deleteDesignModel(modelId, false);
      onBack();
    }
  };

  const shirtAccessories = modelAccs.filter((a) => a.target_type === 'shirt');
  const pantsAccessories = modelAccs.filter((a) => a.target_type === 'pants');
  const jacketAccessories = modelAccs.filter((a) => a.target_type === 'jacket');
  const singleAccessories = modelAccs.filter((a) => a.target_type === 'single');

  const selectedColorObj = fabricColors.find((c) => c.id === selectedColorId);
  const selectedColorFab = fabrics.find((f) => f.id === selectedColorObj?.fabric_id);
  const selectedFabricMismatchWarning = getFabricPartMismatchWarning(
    selectedColorFab,
    reqTargetPart
  );
  const selectedColorAvailableForDesign = selectedColorObj
    ? Number((selectedColorObj.quantity - selectedColorObj.reserved_quantity).toFixed(3))
    : 0;

  const selectedAccessoryObj = accessoryItems.find((a) => a.id === selectedAccessoryId);
  const selectedAccessoryAvailable = selectedAccessoryObj
    ? Number(
        (selectedAccessoryObj.quantity - selectedAccessoryObj.reserved_quantity).toFixed(2)
      )
    : 0;

  return (
    <div className="space-y-6 animate-in fade-in duration-200">
      {/* Return Link */}
      <div>
        <button
          onClick={onBack}
          className="inline-flex items-center gap-2 text-sm font-extrabold text-indigo-600 dark:text-indigo-400 hover:text-indigo-800 dark:hover:text-indigo-300 transition cursor-pointer"
        >
          <ArrowRight className="w-4 h-4" />
          <span>← العودة لقسم التصميم</span>
        </button>
      </div>

      {/* TOP HEADER CARD */}
      <div className="bg-white dark:bg-[#1e1f20] rounded-2xl p-6 border border-slate-200 dark:border-[#3c4043] shadow-sm flex flex-col md:flex-row items-start gap-6">
        <div className="w-40 h-40 rounded-xl overflow-hidden bg-slate-50 dark:bg-[#28292c] shrink-0 border border-slate-200 dark:border-[#3c4043] shadow-xs">
          <ZoomableImage
            src={model.image}
            alt={model.model_code}
            downloadName={`${model.model_code}.jpg`}
            className="w-full h-full object-contain bg-white dark:bg-[#28292c]"
          />
        </div>

        <div className="flex-grow space-y-4 w-full">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-3 flex-wrap">
                <h1 className="text-2xl sm:text-3xl font-black text-slate-900 dark:text-[#e3e3e3] tracking-tight">
                  موديل: {model.model_code}
                </h1>
                <span className="inline-block px-3 py-1 rounded-full text-xs font-black bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60">
                  {model.status}
                </span>
                {model.factory_name && (
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-black bg-indigo-50 dark:bg-indigo-950/40 text-indigo-800 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60">
                    {model.factory_logo_url ? (
                      <img
                        src={model.factory_logo_url}
                        alt={model.factory_name}
                        loading="lazy"
                        decoding="async"
                        className="w-4 h-4 rounded object-contain bg-white"
                      />
                    ) : (
                      <span>🏭</span>
                    )}
                    <span>المصنع: {model.factory_name}</span>
                  </span>
                )}
                {isDesignCompleted && <EndedModelBadge currentStage={currentStageLabel(model)} />}
              </div>
              <p className="text-slate-600 dark:text-[#9aa0a6] text-xs sm:text-sm mt-1">
                النوع: <strong className="text-slate-900 dark:text-[#e3e3e3]">{model.model_type || 'أولادي'}</strong> | التكوين:{' '}
                <strong className="text-slate-900 dark:text-[#e3e3e3]">
                  {GARMENT_COMPOSITION_LABELS[model.garment_composition || DEFAULT_GARMENT_COMPOSITION]}
                </strong>{' '}
                | تاريخ الإنشاء: {new Date(model.created_at).toLocaleDateString('ar-EG-u-nu-latn')}
              </p>
              {(() => {
                const sizes = getModelSizeList(model.id);
                const sizeDef = sizeDefs.find((s) => s.id === model.size_category_id);
                const distinctColors = new Set(modelReqs.map((r) => r.color_id).filter(Boolean)).size;
                return (
                  <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-indigo-50 dark:bg-indigo-950/40 text-indigo-800 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60 text-[11px] font-extrabold">
                      <Ruler className="w-3.5 h-3.5" />
                      <span>المقاسات{sizeDef?.name ? ` (${sizeDef.name})` : ''}:</span>
                    </span>
                    {sizes.map((sz) => (
                      <span
                        key={sz}
                        className="px-2.5 py-0.5 rounded-lg bg-slate-100 dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] border border-slate-200 dark:border-[#3c4043] text-xs font-black"
                      >
                        {sz}
                      </span>
                    ))}
                    <span className="px-2.5 py-0.5 rounded-full bg-purple-50 dark:bg-purple-950/40 text-purple-800 dark:text-purple-300 border border-purple-200 dark:border-purple-800/60 text-[11px] font-bold">
                      {distinctColors} {distinctColors === 1 ? 'لون مخصص' : 'ألوان مخصصة'}
                    </span>
                  </div>
                );
              })()}
            </div>

            {/* TARGET CUTTING QUANTITY */}
            <div className="p-3.5 bg-indigo-50/70 dark:bg-indigo-950/30 border-2 border-indigo-200 dark:border-indigo-800/60 rounded-2xl flex items-center gap-3 shadow-xs">
              <div className="p-2 bg-indigo-600 text-white rounded-xl shadow-xs">
                <Scissors className="w-5 h-5" />
              </div>
              <div>
                <span className="text-[11px] font-bold text-indigo-900 dark:text-indigo-200 block">العدد المستهدف للقص:</span>
                <div className="flex items-center gap-2 mt-0.5">
                  <input
                    type="number"
                    min="1"
                    disabled={!canEdit}
                    value={targetCutQuantity}
                    onChange={(e) => handleUpdateTargetCut(parseInt(e.target.value) || 0)}
                    onBlur={handlePersistTargetCut}
                    className="w-24 px-2 py-1 text-base font-black text-indigo-950 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c] border border-indigo-300 dark:border-indigo-700 rounded-lg text-center focus:ring-2 focus:ring-indigo-500"
                  />
                  <span className="text-xs font-black text-indigo-800 dark:text-indigo-300">قطعة</span>
                </div>
                <span className="text-[10px] text-indigo-700/80 dark:text-indigo-300/80 block mt-1">
                  تتم مزامنة كميات الإكسسوارات تلقائياً مع هذا العدد، وتُحفظ عند مغادرة
                  الحقل أو حفظ خطة الموديل.
                </span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-slate-200 dark:border-[#3c4043]">
            {canEdit && (
              isDesignCompleted ? (
                <button
                  type="button"
                  disabled
                  className="flex items-center gap-2 px-6 py-2.5 rounded-full bg-slate-100 dark:bg-[#28292c] text-slate-500 dark:text-[#9aa0a6] border border-slate-200 dark:border-[#3c4043] font-bold text-xs cursor-not-allowed"
                >
                  <Lock className="w-4 h-4" />
                  <span>
                    🔒 تم الانتهاء وخرج الموديل بالفعل من مرحلة التصميم ({currentStageLabel(model)})
                  </span>
                </button>
              ) : (
                <button
                  onClick={handleIssueFabric}
                  className="flex items-center gap-2 px-6 py-2.5 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shadow-sm transition cursor-pointer"
                >
                  <Scissors className="w-4 h-4" />
                  <span>✂️ صرف القماش والتوجيه للقص</span>
                </button>
              )
            )}

            {canEdit && (
              <button
                type="button"
                onClick={() => setEditModalOpen(true)}
                className="flex items-center gap-2 px-4 py-2.5 rounded-full bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] border border-slate-200 dark:border-[#3c4043] font-bold text-xs shadow-xs transition cursor-pointer"
              >
                ✏️ <span>تعديل بيانات الموديل</span>
              </button>
            )}

            {canEdit && (
              <button
                type="button"
                onClick={() => setDuplicateModalOpen(true)}
                className="flex items-center gap-2 px-4 py-2.5 rounded-full border border-indigo-200 dark:border-indigo-800/60 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-600 hover:text-white dark:hover:bg-indigo-600 dark:hover:text-white font-bold text-xs shadow-xs transition cursor-pointer"
              >
                📋 <span>نسخ كموديل جديد</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setRoutingModalOpen(true)}
              className="flex items-center gap-2 px-4 py-2.5 rounded-full bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs shadow-sm transition cursor-pointer"
              title="فتح لوحة خط سير الموديل الديناميكي"
            >
              <span>🔀 خط سير الموديل</span>
              {model.routing_mode === 'custom' && (
                <span className="px-1.5 py-0.5 rounded-full bg-white/20 text-[10px] font-black tabular-nums">
                  {(model.routing_pieces_summary || []).length}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={handlePrintAccessoryPermit}
              disabled={modelAccs.length === 0}
              className="flex items-center gap-2 px-4 py-2.5 rounded-full bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-800 dark:text-[#e3e3e3] hover:bg-slate-50 dark:hover:bg-[#323438] disabled:opacity-50 font-bold text-xs shadow-xs transition cursor-pointer"
              title="طباعة إذن صرف إكسسوارات الموديل A4"
            >
              <Printer className="w-4 h-4" />
              <span>🖨️ طباعة إذن الإكسسوارات</span>
            </button>

            {canEdit && (
              <button
                onClick={handleDelete}
                className="flex items-center gap-1.5 px-4 py-2.5 rounded-full border border-rose-300 dark:border-rose-800/60 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 font-bold text-xs shadow-xs transition cursor-pointer ms-auto"
              >
                <Trash2 className="w-4 h-4" />
                <span>حذف الموديل</span>
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left Column: Color & Accessory Pickers */}
        <div className="lg:col-span-5 space-y-6">
          {/* Card 1: Add Fabric Color to Model */}
          <div className="bg-white dark:bg-[#1e1f20] rounded-2xl p-6 border border-slate-200 dark:border-[#3c4043] shadow-sm space-y-4">
            <div>
              <h3 className="font-extrabold text-sm text-slate-900 dark:text-[#e3e3e3] flex items-center gap-2">
                <Palette className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                <span>تخصيص ألوان وخامات الموديل:</span>
              </h3>
              <p className="text-[11px] text-slate-600 dark:text-[#9aa0a6] mt-1">
                عند تحديد القماش للموديل، يتم خصم الكمية من <strong className="text-emerald-700 dark:text-emerald-400">(المتاح للتصميم)</strong> فقط، ولا يتم الخصم من <strong className="text-blue-700 dark:text-blue-400">(المخزون الفعلي الكلي)</strong> إلا عند الضغط على زر "صرف القماش والتوجيه للقص".
              </p>
            </div>

            {canEdit && Boolean(cleanModelImageUrl) && (
              <div className="space-y-2.5">
                <AIModelFabricScanner
                  modelId={model.id}
                  hasImage={Boolean(cleanModelImageUrl)}
                  onApplySelection={handleApplyAiScannedFabrics}
                />

                {aiDraftFabrics.length > 0 && (
                  <div className="rounded-xl bg-emerald-50/75 dark:bg-emerald-950/25 border border-emerald-200 dark:border-emerald-800/60 p-3 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-black text-emerald-900 dark:text-emerald-200">
                        الأقمشة المعبّأة من الـ AI ({toLatinDigits(aiDraftFabrics.length)}) — راجعها ثم احفظها
                      </span>
                      <button
                        type="button"
                        onClick={() => setAiDraftFabrics([])}
                        className="text-[10px] font-bold text-rose-600 dark:text-rose-400 hover:underline cursor-pointer"
                      >
                        إلغاء
                      </button>
                    </div>
                    <div className="space-y-1.5 max-h-56 overflow-y-auto">
                      {aiDraftFabrics.map((row, idx) => (
                        <div
                          key={`${row.fabric_color_id}-${row.part}-${idx}`}
                          className="flex flex-wrap items-center gap-2 rounded-lg bg-white dark:bg-[#1e1f20] border border-emerald-200/80 dark:border-[#3c4043] p-2"
                        >
                          <span
                            className="w-3.5 h-3.5 rounded border border-slate-300 dark:border-[#5f6368] shrink-0"
                            style={{ backgroundColor: row.fabric_color_hex }}
                          />
                          <span dir="ltr" className="font-mono text-[11px] font-black text-slate-900 dark:text-[#e3e3e3]">
                            {toLatinDigits(row.fabric_color_code)}
                          </span>
                          <span className="text-[11px] font-bold text-slate-600 dark:text-[#c4c7c5] truncate flex-1 min-w-[85px]">
                            {row.fabric_name}
                          </span>
                          <select
                            value={row.part}
                            onChange={(e) => {
                              const nextPart = e.target.value as GarmentPart;
                              setAiDraftFabrics((prev) =>
                                prev.map((item, i) => (i === idx ? { ...item, part: nextPart } : item))
                              );
                            }}
                            className="px-2 py-1 rounded-lg border border-slate-300 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] text-[11px] font-bold text-slate-800 dark:text-[#e3e3e3]"
                          >
                            {compositionParts.map((part) => (
                              <option key={part} value={part}>
                                {getPartLabel(part)}
                              </option>
                            ))}
                          </select>
                          <input
                            type="number"
                            min="0"
                            step="0.1"
                            dir="ltr"
                            value={row.planned_quantity}
                            onChange={(e) => {
                              const val = toLatinDigits(e.target.value);
                              setAiDraftFabrics((prev) =>
                                prev.map((item, i) =>
                                  i === idx ? { ...item, planned_quantity: val } : item
                                )
                              );
                            }}
                            title={`الكمية المخططة (${row.fabric_unit})`}
                            placeholder="0"
                            className="w-16 px-2 py-1 text-center font-mono text-[11px] font-bold rounded-lg border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3]"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              setAiDraftFabrics((prev) => prev.filter((_, i) => i !== idx))
                            }
                            className="p-1 text-rose-500 hover:text-rose-700 cursor-pointer"
                            aria-label="حذف القماش من القائمة"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                    <button
                      type="button"
                      onClick={handleCommitAiDraftFabrics}
                      className="w-full py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-black text-xs transition flex items-center justify-center gap-1.5 cursor-pointer shadow-xs"
                    >
                      <Save className="w-3.5 h-3.5" />
                      <span>حفظ الأقمشة المختارة في خطة الموديل ({toLatinDigits(aiDraftFabrics.length)})</span>
                    </button>
                  </div>
                )}
              </div>
            )}

            <form onSubmit={handleAddColorSubmit} className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">
                  لأي قطعة من الموديل تضيف هذا القماش؟ *
                </label>
                <div
                  className={`grid gap-2 ${
                    [canAddShirt, canAddPants, canAddJacket, canAddSingle].filter(Boolean).length >= 3
                      ? 'grid-cols-3'
                      : canAddShirt && canAddPants
                        ? 'grid-cols-2'
                        : 'grid-cols-1'
                  }`}
                >
                  {canAddShirt && (
                    <button
                      type="button"
                      onClick={() => setReqTargetPart('shirt')}
                      className={`py-2 px-3 text-xs font-bold rounded-xl border transition flex items-center justify-center gap-1.5 cursor-pointer ${
                        reqTargetPart === 'shirt'
                          ? 'bg-blue-50 dark:bg-blue-950/50 border-blue-400 dark:border-blue-600 text-blue-900 dark:text-blue-200 shadow-2xs'
                          : 'bg-white dark:bg-[#28292c] border-slate-200 dark:border-[#3c4043] text-slate-600 dark:text-[#c4c7c5] hover:border-slate-400 dark:hover:border-[#5f6368]'
                      }`}
                    >
                      <span>👕 قماش تيشرت</span>
                      <span className="text-[10px] font-black opacity-70">
                        ({reqCountByPart.shirt || 0})
                      </span>
                    </button>
                  )}
                  {canAddPants && (
                    <button
                      type="button"
                      onClick={() => setReqTargetPart('pants')}
                      className={`py-2 px-3 text-xs font-bold rounded-xl border transition flex items-center justify-center gap-1.5 cursor-pointer ${
                        reqTargetPart === 'pants'
                          ? 'bg-amber-50 dark:bg-amber-950/50 border-amber-400 dark:border-amber-600 text-amber-900 dark:text-amber-200 shadow-2xs'
                          : 'bg-white dark:bg-[#28292c] border-slate-200 dark:border-[#3c4043] text-slate-600 dark:text-[#c4c7c5] hover:border-slate-400 dark:hover:border-[#5f6368]'
                      }`}
                    >
                      <span>👖 قماش بنطلون</span>
                      <span className="text-[10px] font-black opacity-70">
                        ({reqCountByPart.pants || 0})
                      </span>
                    </button>
                  )}
                  {canAddJacket && (
                    <button
                      type="button"
                      onClick={() => setReqTargetPart('jacket')}
                      className={`py-2 px-3 text-xs font-bold rounded-xl border transition flex items-center justify-center gap-1.5 cursor-pointer ${
                        reqTargetPart === 'jacket'
                          ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-400 dark:border-emerald-600 text-emerald-900 dark:text-emerald-200 shadow-2xs'
                          : 'bg-white dark:bg-[#28292c] border-slate-200 dark:border-[#3c4043] text-slate-600 dark:text-[#c4c7c5] hover:border-slate-400 dark:hover:border-[#5f6368]'
                      }`}
                    >
                      <span>🧥 قماش جاكيت</span>
                      <span className="text-[10px] font-black opacity-70">
                        ({reqCountByPart.jacket || 0})
                      </span>
                    </button>
                  )}
                  {canAddSingle && (
                    <button
                      type="button"
                      onClick={() => setReqTargetPart('single')}
                      className={`py-2 px-3 text-xs font-bold rounded-xl border transition flex items-center justify-center gap-1.5 cursor-pointer ${
                        reqTargetPart === 'single'
                          ? 'bg-violet-50 dark:bg-violet-950/50 border-violet-400 dark:border-violet-600 text-violet-900 dark:text-violet-200 shadow-2xs'
                          : 'bg-white dark:bg-[#28292c] border-slate-200 dark:border-[#3c4043] text-slate-600 dark:text-[#c4c7c5] hover:border-slate-400 dark:hover:border-[#5f6368]'
                      }`}
                    >
                      <span>🧵 قماش قطعة واحدة</span>
                      <span className="text-[10px] font-black opacity-70">
                        ({reqCountByPart.single || 0})
                      </span>
                    </button>
                  )}
                </div>
                <span className="text-[10px] text-slate-400 dark:text-[#9aa0a6] block mt-1">
                  يُضاف القماش لقطعة <strong className="text-slate-700 dark:text-[#e3e3e3]">{getPartLabel(reqTargetPart)}</strong>{' '}
                  فقط، وتظهر ألوانها وحدها في القص والفرز والعد.
                </span>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">
                  اللون والخامة من المخزن *
                </label>
                <FabricColorPicker
                  colors={fabricColors}
                  fabrics={fabrics}
                  suppliers={suppliers}
                  value={selectedColorId}
                  onChange={setSelectedColorId}
                  targetPart={reqTargetPart}
                  disabled={!canEdit}
                />
                {selectedFabricMismatchWarning && (
                  <div className="mt-2 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-700/80 px-3 py-2 flex items-start gap-2 text-[11.5px] font-bold text-amber-900 dark:text-amber-200 leading-relaxed">
                    <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                    <span>{selectedFabricMismatchWarning}</span>
                  </div>
                )}
                {selectedColorObj && (
                  <div className="mt-1.5 px-3 py-1.5 rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] flex items-center justify-between text-[11px] tabular-nums">
                    <span className="text-slate-600 dark:text-[#c4c7c5]">
                      المخزون الفعلي الكلي:{' '}
                      <strong className="text-blue-700 dark:text-blue-400 font-black font-mono">
                        {toLatinDigits(selectedColorObj.quantity)} {selectedColorFab?.unit}
                      </strong>
                    </span>
                    <span className="text-emerald-800 dark:text-emerald-400 font-bold">
                      المتاح للتصميم:{' '}
                      <strong className="font-black font-mono">
                        {toLatinDigits(selectedColorAvailableForDesign)} {selectedColorFab?.unit}
                      </strong>
                    </span>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">
                    اسم الجزء / القصة (اختياري)
                  </label>
                  <input
                    type="text"
                    disabled={!canEdit}
                    placeholder="اختياري: الصدر، الكم، الكابيشو... (اتركه فارغاً للقطعة كاملة)"
                    value={partName}
                    onChange={(e) => setPartName(e.target.value)}
                    className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] focus:ring-2 focus:ring-indigo-500 focus:outline-hidden"
                  />
                  <span className="text-[10px] text-slate-400 dark:text-[#9aa0a6] block mt-1">
                    سيُحفظ البند باسم: {buildRequirementPartName(reqTargetPart, partName)}
                  </span>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">
                    الكمية المطلوبة ({selectedColorFab?.unit || 'كجم'}) *
                  </label>
                  <input
                    type="number"
                    step="0.001"
                    min="0.001"
                    required
                    disabled={!canEdit}
                    placeholder="مثال: 15.250"
                    value={partPlannedQty}
                    onChange={(e) => setPartPlannedQty(toLatinDigits(e.target.value))}
                    className="w-full px-3 py-2 text-xs font-bold rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] focus:ring-2 focus:ring-indigo-500 focus:outline-hidden"
                  />
                </div>
              </div>

              {canEdit && (
                <button
                  type="submit"
                  disabled={!selectedColorId}
                  className="w-full py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-300 dark:disabled:bg-[#323438] disabled:text-slate-500 dark:disabled:text-[#8e918f] disabled:cursor-not-allowed text-white font-bold text-xs transition flex items-center justify-center gap-1.5 cursor-pointer shadow-xs"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>
                    {selectedColorId
                      ? `تحديد قماش ${getPartLabel(reqTargetPart)} للموديل (حجز من المتاح للتصميم)`
                      : 'اختر اللون أولاً لتحديد القماش للموديل'}
                  </span>
                </button>
              )}
            </form>
          </div>

          {/* Card 2: Add Accessory to Model + General Tools Below Accessories (Task 2.1) */}
          <div className="bg-white dark:bg-[#1e1f20] rounded-2xl p-6 border border-slate-200 dark:border-[#3c4043] shadow-sm space-y-5">
            <h3 className="font-extrabold text-sm text-slate-900 dark:text-[#e3e3e3] flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
              <span>
                تخصيص الإكسسوارات (
                {compositionParts.map((part) => getPartLabel(part)).join(' / ')}):
              </span>
            </h3>

            <form onSubmit={handleAddAccessorySubmit} className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">
                  قسم الإكسسوار حسب قطع الموديل *
                </label>
                <div
                  className={`grid gap-2 ${
                    [canAddShirt, canAddPants, canAddJacket, canAddSingle].filter(Boolean).length >= 3
                      ? 'grid-cols-3'
                      : canAddShirt && canAddPants
                        ? 'grid-cols-2'
                        : 'grid-cols-1'
                  }`}
                >
                  {canAddShirt && (
                    <button
                      type="button"
                      onClick={() => setAccTargetType('shirt')}
                      className={`py-2 px-3 text-xs font-bold rounded-xl border transition flex items-center justify-center gap-1.5 cursor-pointer ${
                        accTargetType === 'shirt'
                          ? 'bg-blue-50 dark:bg-blue-950/50 border-blue-400 dark:border-blue-600 text-blue-900 dark:text-blue-200 shadow-2xs'
                          : 'bg-white dark:bg-[#28292c] border-slate-200 dark:border-[#3c4043] text-slate-600 dark:text-[#c4c7c5] hover:border-slate-400 dark:hover:border-[#5f6368]'
                      }`}
                    >
                      <Shirt className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                      <span>إكسسوار تيشرت</span>
                    </button>
                  )}
                  {canAddPants && (
                    <button
                      type="button"
                      onClick={() => setAccTargetType('pants')}
                      className={`py-2 px-3 text-xs font-bold rounded-xl border transition flex items-center justify-center gap-1.5 cursor-pointer ${
                        accTargetType === 'pants'
                          ? 'bg-amber-50 dark:bg-amber-950/50 border-amber-400 dark:border-amber-600 text-amber-900 dark:text-amber-200 shadow-2xs'
                          : 'bg-white dark:bg-[#28292c] border-slate-200 dark:border-[#3c4043] text-slate-600 dark:text-[#c4c7c5] hover:border-slate-400 dark:hover:border-[#5f6368]'
                      }`}
                    >
                      <span>👖 إكسسوار بنطلون</span>
                    </button>
                  )}
                  {canAddJacket && (
                    <button
                      type="button"
                      onClick={() => setAccTargetType('jacket')}
                      className={`py-2 px-3 text-xs font-bold rounded-xl border transition flex items-center justify-center gap-1.5 cursor-pointer ${
                        accTargetType === 'jacket'
                          ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-400 dark:border-emerald-600 text-emerald-900 dark:text-emerald-200 shadow-2xs'
                          : 'bg-white dark:bg-[#28292c] border-slate-200 dark:border-[#3c4043] text-slate-600 dark:text-[#c4c7c5] hover:border-slate-400 dark:hover:border-[#5f6368]'
                      }`}
                    >
                      <span>🧥 إكسسوار جاكيت</span>
                    </button>
                  )}
                  {canAddSingle && (
                    <button
                      type="button"
                      onClick={() => setAccTargetType('single')}
                      className={`py-2 px-3 text-xs font-bold rounded-xl border transition flex items-center justify-center gap-1.5 cursor-pointer ${
                        accTargetType === 'single'
                          ? 'bg-violet-50 dark:bg-violet-950/50 border-violet-400 dark:border-violet-600 text-violet-900 dark:text-violet-200 shadow-2xs'
                          : 'bg-white dark:bg-[#28292c] border-slate-200 dark:border-[#3c4043] text-slate-600 dark:text-[#c4c7c5] hover:border-slate-400 dark:hover:border-[#5f6368]'
                      }`}
                    >
                      <span>👕 إكسسوار قطعة واحدة</span>
                    </button>
                  )}
                </div>
                <span className="text-[10px] text-slate-400 dark:text-[#9aa0a6] block mt-1">
                  {compositionParts.length > 1
                    ? `الموديل يحتوي على ${compositionParts
                        .map((part) => getPartLabel(part))
                        .join(' و')}: يمكنك إضافة إكسسوارات لكل قطعة على حدة.`
                    : `الموديل ${getPartLabel(compositionParts[0])} فقط: تُضاف الإكسسوارات لقسم ${getPartLabel(
                        compositionParts[0]
                      )}.`}
                </span>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">
                  اختر الصنف من مخزن الإكسسوارات *
                </label>
                <AccessoryPicker
                  items={accessoryItems}
                  types={accessoryTypes}
                  value={selectedAccessoryId}
                  onChange={setSelectedAccessoryId}
                  disabled={!canEdit}
                />
                {selectedAccessoryObj && (
                  <div className="mt-1.5 px-3 py-1.5 rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] flex items-center justify-between text-[11px]">
                    <span className="text-slate-600 dark:text-[#c4c7c5]">
                      الرصيد الفعلي:{' '}
                      <strong className="text-blue-700 dark:text-blue-400 font-black">
                        {selectedAccessoryObj.quantity} {selectedAccessoryObj.unit}
                      </strong>
                    </span>
                    <span className="text-emerald-800 dark:text-emerald-400 font-bold">
                      المتاح للتصميم:{' '}
                      <strong className="font-black">
                        {selectedAccessoryAvailable} {selectedAccessoryObj.unit}
                      </strong>
                    </span>
                  </div>
                )}
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">
                  استهلاك القطعة الواحدة (Piece Consumption) *
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    step="0.001"
                    min="0.001"
                    disabled={!canEdit}
                    value={accPieceConsumption}
                    onChange={(e) => setAccPieceConsumption(parseFloat(e.target.value) || 0.001)}
                    className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] font-bold focus:ring-2 focus:ring-indigo-500 focus:outline-hidden"
                  />
                  <span className="text-[11px] text-slate-500 dark:text-[#9aa0a6] shrink-0">لكل قطعة</span>
                </div>
                <p className="text-[10px] text-slate-400 dark:text-[#9aa0a6] mt-1">
                  المطلوب التلقائي = {accPieceConsumption} × {targetCutQuantity} (الهدف) ={' '}
                  <strong className="text-slate-700 dark:text-[#e3e3e3] font-mono">
                    {Number((accPieceConsumption * targetCutQuantity).toFixed(3)).toLocaleString('en-US', { maximumFractionDigits: 3 })}
                  </strong>
                </p>
              </div>

              {canEdit && (
                <button
                  type="submit"
                  className="w-full py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs transition flex items-center justify-center gap-1.5 cursor-pointer shadow-xs"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>إضافة الإكسسوار لـ {accTargetLabel}</span>
                </button>
              )}
            </form>

            {/* BELOW ACCESSORIES: GENERAL TOOLS (الأدوات العامة المحفوظة من شاشة الإعدادات - Task 2.1) */}
            <div className="pt-4 border-t border-slate-200 dark:border-[#3c4043] space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <Star className="w-4 h-4 text-amber-500 fill-amber-500 shrink-0" />
                  <h4 className="font-extrabold text-xs text-slate-900 dark:text-[#e3e3e3]">
                    🛠️ الأدوات العامة (اختيار سريع لـ {accTargetLabel}):
                  </h4>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <span className="px-2 py-0.5 rounded-full bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60 text-[10px] font-black">
                    {generalToolItems.length} أداة محفوظة
                  </span>
                  {canViewGlobalSettings() && (
                    <button
                      type="button"
                      onClick={() => setAccessoryManagerOpen(true)}
                      className="px-2.5 py-1 rounded-full bg-white dark:bg-[#28292c] border border-amber-300 dark:border-amber-700 text-amber-800 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/40 text-[10px] font-black flex items-center gap-1 cursor-pointer transition"
                      title="إدارة مجموعات الإكسسوارات والأدوات المفضلة"
                    >
                      <Sparkles className="w-3 h-3" /> إدارة
                    </button>
                  )}
                </div>
              </div>

              {/* مجموعات الإكسسوارات الجاهزة: إضافة كل عناصر المجموعة دفعة واحدة */}
              {accessoryGroups.length > 0 && (
                <div className="rounded-xl border border-indigo-200 dark:border-indigo-800/60 bg-indigo-50/40 dark:bg-indigo-950/30 p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <h5 className="font-extrabold text-xs text-indigo-950 dark:text-indigo-200 flex items-center gap-1.5">
                      <Layers className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                      📦 مجموعات جاهزة (إضافة دفعة واحدة لـ {accTargetLabel})
                    </h5>
                    <span className="px-2 py-0.5 rounded-full bg-indigo-100 dark:bg-indigo-900/60 text-indigo-900 dark:text-indigo-200 border border-indigo-300 dark:border-indigo-700 text-[10px] font-black">
                      {accessoryGroups.length} مجموعة
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {accessoryGroups.map((group) => {
                      const groupItems = group.items
                        .map((entry) => {
                          const item = accessoryItems.find(
                            (candidate) => candidate.id === entry.accessory_id
                          );
                          return item ? { item, consumption: entry.piece_consumption } : null;
                        })
                        .filter(
                          (value): value is { item: AccessoryItem; consumption: number } =>
                            value !== null
                        );
                      const pendingCount = groupItems.filter(
                        ({ item }) =>
                          !modelAccs.some(
                            (a) =>
                              (a.accessory_id === item.id || a.accessory_code === item.code) &&
                              a.target_type === accTargetType
                          )
                      ).length;
                      const allAdded = groupItems.length > 0 && pendingCount === 0;

                      return (
                        <button
                          key={group.id}
                          type="button"
                          disabled={!canEdit || groupItems.length === 0 || allAdded}
                          onClick={() => handleAddAccessoryGroup(group)}
                          className={`flex items-center justify-between gap-2 p-2.5 rounded-xl border text-start transition ${
                            allAdded
                              ? 'bg-emerald-50/70 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-800/60 text-emerald-900 dark:text-emerald-200'
                              : 'bg-white dark:bg-[#1e1f20] border-indigo-200 dark:border-indigo-800/60 text-slate-700 dark:text-[#e3e3e3] hover:bg-indigo-50 dark:hover:bg-indigo-950/50 cursor-pointer'
                          } disabled:opacity-70 disabled:cursor-not-allowed`}
                          title={
                            allAdded
                              ? 'كل عناصر المجموعة مضافة بالفعل لهذا القسم'
                              : 'إضافة كل عناصر المجموعة دفعة واحدة'
                          }
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <Layers className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                            <div className="min-w-0">
                              <span className="font-extrabold text-xs text-slate-900 dark:text-[#e3e3e3] block truncate">
                                {group.name}
                              </span>
                              <span className="text-[10px] text-slate-500 dark:text-[#9aa0a6] block">
                                {groupItems.length} عنصر بالمخزن •{' '}
                                {group.description || `${group.items.length} عنصر بالمجموعة`}
                              </span>
                            </div>
                          </div>
                          <span
                            className={`text-[10px] font-black px-2 py-0.5 rounded-full shrink-0 border ${
                              allAdded
                                ? 'bg-emerald-100 dark:bg-emerald-950/50 border-emerald-300 dark:border-emerald-800/60 text-emerald-800 dark:text-emerald-300'
                                : 'bg-indigo-100 dark:bg-indigo-950/50 border-indigo-300 dark:border-indigo-800/60 text-indigo-800 dark:text-indigo-300'
                            }`}
                          >
                            {allAdded ? '✓ مضافة' : `+ إضافة ${pendingCount}/${groupItems.length}`}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <p className="text-[11px] text-slate-500 dark:text-[#9aa0a6]">
                اضغط على أي أداة عامة لإضافتها فوراً كصف عادي في قائمة إكسسوارات الموديل ضمن قسم{' '}
                <strong className="text-slate-800 dark:text-[#e3e3e3]">
                  {accTargetLabel}
                </strong>
                . الأداة المضافة تختفي من هنا، ويمكن حذفها من جدول الإكسسوارات.
              </p>

              {generalToolItems.length > 0 ? (
                remainingGeneralTools.length > 0 ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {remainingGeneralTools.map((tool) => {
                    const isAddedToOtherTarget = modelAccs.some(
                      (a) =>
                        (a.accessory_id === tool.id || a.accessory_code === tool.code) &&
                        a.target_type !== accTargetType
                    );
                    const avail = Number((tool.quantity - tool.reserved_quantity).toFixed(2));

                    return (
                      <button
                        key={tool.id}
                        type="button"
                        disabled={!canEdit}
                        onClick={() => handleAddGeneralTool(tool, accTargetType)}
                        className="flex items-center justify-between gap-2 p-2.5 rounded-xl border border-slate-200 dark:border-[#3c4043] bg-slate-50/70 dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] text-start transition cursor-pointer hover:bg-emerald-50 dark:hover:bg-emerald-950/40 hover:border-emerald-300 dark:hover:border-emerald-700 disabled:opacity-60 disabled:cursor-not-allowed"
                        title="إضافة الأداة كصف إكسسوار للموديل"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <Plus className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                          <div className="min-w-0">
                            <div className="flex items-center gap-1 flex-wrap">
                              <span className="font-extrabold text-xs text-slate-900 dark:text-[#e3e3e3] truncate">
                                {tool.name}
                              </span>
                              <span className="font-mono text-[10px] px-1.5 py-0.2 rounded bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] text-slate-600 dark:text-[#c4c7c5]">
                                {tool.code}
                              </span>
                            </div>
                            <span className="text-[10px] text-slate-500 dark:text-[#9aa0a6] block">
                              متاح: {avail} {tool.unit}
                              {isAddedToOtherTarget && (
                                <strong className="text-indigo-600 dark:text-indigo-400 ms-1">
                                  • (مضاف أيضاً بـ {otherTargetsLabel(tool) || accTargetLabel})
                                </strong>
                              )}
                            </span>
                          </div>
                        </div>

                        <span className="text-[10px] font-black px-2 py-0.5 rounded-full shrink-0 bg-emerald-100 dark:bg-emerald-950/50 border border-emerald-300 dark:border-emerald-800/60 text-emerald-800 dark:text-emerald-300">
                          + إضافة
                        </span>
                      </button>
                    );
                  })}
                </div>
                ) : (
                  <div className="p-3.5 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/60 text-center text-xs text-emerald-900 dark:text-emerald-300 font-bold">
                    ✓ تمت إضافة كل الأدوات العامة إلى قسم {accTargetLabel}.
                  </div>
                )
              ) : (
                <div className="p-3.5 rounded-xl bg-amber-50/60 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 text-center text-xs text-amber-900 dark:text-amber-300">
                  لم يتم تحديد أدوات عامة مفضلة من شاشة الإعدادات بعد. يمكنك تحديدها من قسم{' '}
                  <strong>الإعدادات &larr; الإعدادات والأدوات العامة</strong> لتظهر هنا كأزرار سريعة.
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Right Column: Requirements, Separated Accessories, Markers & Notes */}
        <div className="lg:col-span-7 space-y-6">
          <form onSubmit={handleSavePlan} className="space-y-6">
            {/* Model Garment Composition (only shown for legacy models; custom models derive composition from routing) */}
            {model.routing_mode !== 'custom' && (
              <div className="bg-white dark:bg-[#1e1f20] rounded-2xl p-6 border border-slate-200 dark:border-[#3c4043] shadow-sm space-y-3">
                <div>
                  <h3 className="font-extrabold text-sm text-slate-900 dark:text-[#e3e3e3] flex items-center gap-2">
                    <Layers className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                    <span>تكوين قطع الموديل (النظام التقليدي):</span>
                  </h3>
                  <p className="text-[11px] text-slate-600 dark:text-[#9aa0a6] mt-0.5">
                    يحدد القطع التي تظهر في أقسام القص والفرز (تيشيرت / بنطلون / جاكيت). الموديلات القديمة تُعامل كقطعتين افتراضياً.
                  </p>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {GARMENT_COMPOSITION_ORDER.map((comp) => {
                    const active = currentComposition === comp;
                    return (
                      <button
                        key={comp}
                        type="button"
                        disabled={!canEdit}
                        onClick={() => handleChangeComposition(comp)}
                        className={`px-3 py-2.5 rounded-xl border text-xs font-bold transition text-center ${
                          active
                            ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm'
                            : 'bg-white dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] border-slate-300 dark:border-[#3c4043] hover:border-indigo-400 dark:hover:border-indigo-500'
                        } ${!canEdit ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer'}`}
                      >
                        {GARMENT_COMPOSITION_LABELS[comp]}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* ملخص خط سير الموديل الديناميكي */}
            <div className="bg-white dark:bg-[#1e1f20] rounded-2xl p-5 border border-slate-200 dark:border-[#3c4043] shadow-sm space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="font-extrabold text-sm text-slate-900 dark:text-[#e3e3e3] flex items-center gap-2">
                    <span>🔀 خط سير الموديل الديناميكي</span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-black border ${
                        model.routing_mode === 'custom'
                          ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                          : 'bg-slate-100 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] border-slate-200 dark:border-[#3c4043]'
                      }`}
                    >
                      {model.routing_mode === 'custom' ? 'مسار مخصص' : 'النظام التقليدي (Legacy)'}
                    </span>
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-[#9aa0a6] mt-0.5">
                    {model.routing_mode === 'custom'
                      ? `${(model.routing_pieces_summary || []).length} قطعة مرسومة • ${(model.routing_groups || []).length} مجموعة قص وتجميع`
                      : 'هذا الموديل يعمل بالنظام التقليدي الافتراضي دون تغيير. يمكنك تخصيص خط السير في أي وقت.'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setRoutingModalOpen(true)}
                  className="px-3.5 py-2 rounded-full bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shadow-xs transition cursor-pointer"
                >
                  {canEdit
                    ? model.routing_mode === 'custom'
                      ? '✏️ تعديل خط السير'
                      : '🔀 رسم خط سير مخصص'
                    : '👁️ معاينة خط السير'}
                </button>
              </div>

              {model.routing_mode === 'custom' && (model.routing_pieces_summary || []).length > 0 && (
                <div className="space-y-2.5 pt-1">
                  {(model.routing_groups || []).length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                        المجموعات:
                      </span>
                      {(model.routing_groups || []).map((grp) => {
                        const members = (model.routing_pieces_summary || []).filter(
                          (p) => p.group_id === grp.id
                        );
                        return (
                          <span
                            key={grp.id}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800/60 text-[11px] font-extrabold text-indigo-800 dark:text-indigo-200"
                          >
                            <span>📁 {grp.name}</span>
                            {members.length > 0 && (
                              <span className="text-[10px] font-bold opacity-80">
                                ({members.map((m) => m.name).join(' + ')})
                              </span>
                            )}
                          </span>
                        );
                      })}
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {(model.routing_pieces_summary || []).map((pc) => (
                      <div
                        key={pc.id}
                        className="rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] p-2.5 space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-black text-slate-900 dark:text-[#e3e3e3]">
                            {pc.name}
                            {pc.group_name && (
                              <span className="ms-1.5 text-[10px] font-bold text-indigo-600 dark:text-indigo-400">
                                ({pc.group_name})
                              </span>
                            )}
                          </span>
                          <span className="px-2 py-0.5 rounded-full bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] text-[10px] font-black text-slate-700 dark:text-[#e3e3e3] tabular-nums">
                            {pc.steps_count} خطوة
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-1">
                          {pc.stage_keys.map((sk, idx) => (
                            <span
                              key={`${pc.id}-${idx}-${sk}`}
                              className="px-1.5 py-0.5 rounded-md bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] text-[10px] font-bold text-slate-700 dark:text-[#c4c7c5]"
                            >
                              {idx + 1}. {ROUTING_STAGE_MAP[sk]?.shortLabel || sk}
                            </span>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Fabric Requirements Table */}
            <div className="bg-white dark:bg-[#1e1f20] rounded-2xl p-6 border border-slate-200 dark:border-[#3c4043] shadow-sm space-y-3">
              <div className="flex items-center justify-between border-b border-slate-200 dark:border-[#3c4043] pb-2 flex-wrap gap-2">
                <div>
                  <h3 className="font-extrabold text-sm text-slate-900 dark:text-[#e3e3e3] flex items-center gap-2">
                    <Layers className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                    <span>خطة أوزان الأقمشة المطلوبة للتشغيلة:</span>
                  </h3>
                  <p className="text-[11px] text-slate-600 dark:text-[#9aa0a6] mt-0.5">
                    {isPostCuttingModel ? (
                      <>
                        تم صرف أقمشة هذا الموديل للقص — أي تعديل أو إضافة أو حذف هنا يُطبَّق فوراً على{' '}
                        <strong className="text-slate-800 dark:text-[#e3e3e3]">(رصيد مخزن القماش)</strong> ويُسجَّل تلقائياً في{' '}
                        <strong className="text-slate-800 dark:text-[#e3e3e3]">رقابة الخامات</strong>.
                      </>
                    ) : (
                      <>
                        الكميات المخططة هنا تُخصم من <strong className="text-slate-800 dark:text-[#e3e3e3]">(المتاح للتصميم)</strong> فقط، ويبقى <strong className="text-slate-800 dark:text-[#e3e3e3]">(المخزون الفعلي الكلي)</strong> ثابتاً حتى الضغط على صرف القماش للقص.
                      </>
                    )}
                  </p>
                </div>
                <span className="text-xs font-bold text-slate-600 dark:text-[#9aa0a6]">
                  إجمالي الأجزاء: {toLatinDigits(modelReqs.length)}
                </span>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-xs text-start">
                  <thead className="bg-slate-50 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] border-b border-slate-200 dark:border-[#3c4043] font-bold">
                    <tr>
                      <th className="p-2">القطعة / القصة</th>
                      <th className="p-2">الخامة واللون</th>
                      <th className="p-2 text-center">المخزون الفعلي الكلي</th>
                      <th className="p-2 text-center">المتاح للتصميم</th>
                      <th className="p-2 text-center">
                        {isPostCuttingModel ? 'المخطط بالتصميم' : 'الكمية المحجوزة للموديل'}
                      </th>
                      {isPostCuttingModel && (
                        <th className="p-2 text-center">المصروف الفعلي من المخزن</th>
                      )}
                      <th className="p-2 text-center">حذف</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-[#3c4043]">
                    {modelReqs.length > 0 ? (
                      modelReqs.map((req) => {
                        const color = fabricColors.find((c) => c.id === req.color_id);
                        const fab = fabrics.find((f) => f.id === color?.fabric_id);
                        const unitLabel = fab?.unit || 'كجم';
                        const planned = reqQuantities[req.id] ?? req.planned_quantity;
                        const savedPlanned = req.planned_quantity || 0;
                        // Dynamically reflect any unsaved edits in the input field on the displayed Available stock
                        const baseAvail = color
                          ? Number((color.quantity - color.reserved_quantity).toFixed(3))
                          : 0;
                        const liveAvail = isPostCuttingModel
                          ? Number(
                              Math.max(0, (color?.quantity || 0) - ((Number(planned) || 0) - savedPlanned)).toFixed(3)
                            )
                          : Number(
                              Math.max(0, baseAvail + savedPlanned - (Number(planned) || 0)).toFixed(3)
                            );
                        // شارة القطعة التابع لها البند + القصة الفرعية إن وجدت.
                        const partInfo = splitRequirementPartName(req.part_name, normalizePartKey);
                        const actualIssuedKg =
                          req.actual_issued_kg !== undefined && req.actual_issued_kg !== null
                            ? Number(req.actual_issued_kg) || 0
                            : savedPlanned;
                        const colorPlannedTotal =
                          req.color_planned_total_kg !== undefined && req.color_planned_total_kg !== null
                            ? Number(req.color_planned_total_kg) || 0
                            : savedPlanned;
                        const ledgerDiff = Math.round((colorPlannedTotal - actualIssuedKg) * 1000) / 1000;
                        const hasLedgerMismatch = Math.abs(ledgerDiff) >= 0.01;

                        return (
                          <tr key={req.id} className="hover:bg-slate-50/80 dark:hover:bg-[#28292c]/60">
                            <td className="p-2">
                              <div className="flex flex-col items-start gap-1">
                                <span
                                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-black ${PART_BADGE_STYLES[partInfo.part]}`}
                                >
                                  <span>{PART_EMOJI[partInfo.part]}</span>
                                  <span>{getPartLabel(partInfo.part)}</span>
                                </span>
                                {partInfo.subPart && (
                                  <span className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                                    القصة: {partInfo.subPart}
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="p-2 text-slate-700 dark:text-[#e3e3e3]">
                              <div className="flex items-center gap-1.5">
                                {color && (
                                  <span
                                    className="w-4 h-4 rounded-md border border-slate-300 dark:border-[#3c4043] shrink-0"
                                    style={{ backgroundColor: color.hex_code }}
                                  />
                                )}
                                <span className="font-bold">
                                  {fab?.name} (<span className="font-mono">{toLatinDigits(color?.color_code || '')}</span>)
                                </span>
                              </div>
                              {(() => {
                                const rowMismatch = getFabricPartMismatchWarning(fab, partInfo.part);
                                if (!rowMismatch) return null;
                                return (
                                  <span
                                    title={rowMismatch}
                                    className="mt-1 inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border border-amber-300/80 dark:border-amber-800/60 text-[10px] font-bold"
                                  >
                                    <AlertTriangle className="w-3 h-3 shrink-0" />
                                    <span>خامة مصنّفة لقطعة أخرى (تأكد أنها تطعيم)</span>
                                  </span>
                                );
                              })()}
                            </td>
                            <td className="p-2 text-center text-blue-700 dark:text-[#8ab4f8] font-black tabular-nums">
                              {toLatinDigits(color ? color.quantity : 0)} {unitLabel}
                            </td>
                            <td className="p-2 text-center text-emerald-700 dark:text-emerald-400 font-extrabold tabular-nums">
                              {toLatinDigits(liveAvail)} {unitLabel}
                            </td>
                            <td className="p-2 text-center">
                              <input
                                type="number"
                                min="0"
                                step="0.001"
                                disabled={!canEdit}
                                value={planned}
                                onChange={(e) =>
                                  setReqQuantities({
                                    ...reqQuantities,
                                    [req.id]: parseFloat(toLatinDigits(e.target.value)) || 0
                                  })
                                }
                                className="w-24 px-2 py-1 text-center font-black text-xs border border-amber-300 dark:border-amber-700 bg-amber-50/40 dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] rounded-lg focus:ring-2 focus:ring-amber-500 focus:outline-hidden tabular-nums"
                              />
                            </td>
                            {isPostCuttingModel && (
                              <td className="p-2 text-center">
                                {!hasLedgerMismatch ? (
                                  <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60 text-[10px] font-black tabular-nums whitespace-nowrap">
                                    <CheckCircle2 className="w-3 h-3 shrink-0" />
                                    <span>
                                      مصروف فعلي: {formatFabricNum(actualIssuedKg)} {unitLabel}
                                    </span>
                                  </span>
                                ) : (
                                  <span
                                    title={`المخطط بالتصميم للون: ${formatFabricNum(colorPlannedTotal)} ${unitLabel} | المصروف الفعلي من المخزن: ${formatFabricNum(actualIssuedKg)} ${unitLabel}`}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-amber-50 dark:bg-rose-950/40 text-amber-900 dark:text-amber-300 border border-amber-300 dark:border-rose-700/70 text-[10px] font-black tabular-nums whitespace-nowrap"
                                  >
                                    <AlertTriangle className="w-3 h-3 text-rose-600 dark:text-rose-400 shrink-0" />
                                    <span>
                                      مصروف فعلي: {formatFabricNum(actualIssuedKg)} {unitLabel} • فرق:{' '}
                                      {formatFabricNum(Math.abs(ledgerDiff))} {unitLabel}
                                    </span>
                                  </span>
                                )}
                              </td>
                            )}
                            <td className="p-2 text-center">
                              {canEdit && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (isPostCuttingModel) {
                                      const colorLabel = color
                                        ? `${color.color_code}${color.color_name ? ` (${color.color_name})` : ''}${fab ? ` — ${fab.name}` : ''}`
                                        : req.part_name || 'قماش';
                                      const prevQty = Math.max(0, Number(req.planned_quantity) || 0);
                                      setPostIssueConfirm({
                                        title: 'تأكيد حذف بند قماش بعد الصرف للقص',
                                        rows: [
                                          {
                                            label: colorLabel,
                                            partName: req.part_name,
                                            oldQty: prevQty,
                                            newQty: 0,
                                            delta: -prevQty,
                                            unit: unitLabel,
                                            kind: 'delete'
                                          }
                                        ],
                                        onConfirm: () => {
                                          setPostIssueConfirm(null);
                                          deleteModelRequirement(req.id);
                                        }
                                      });
                                      return;
                                    }
                                    deleteModelRequirement(req.id);
                                  }}
                                  className="text-rose-600 dark:text-rose-400 hover:text-rose-700 dark:hover:text-rose-300 cursor-pointer"
                                  title={
                                    isPostCuttingModel
                                      ? 'حذف البند وإرجاع الكمية لرصيد مخزن القماش'
                                      : 'حذف وإعادة الكمية للمتاح للتصميم'
                                  }
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })
                    ) : (
                      <tr>
                        <td colSpan={isPostCuttingModel ? 7 : 6} className="text-center py-4 text-slate-400 dark:text-[#9aa0a6]">
                          لم يتم تخصيص خامات بعد لهذا الموديل.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* SEPARATED ACCESSORIES SECTION: Shirt / Pants / Jacket */}
            <div className="bg-white dark:bg-[#1e1f20] rounded-2xl p-6 border border-slate-200 dark:border-[#3c4043] shadow-sm space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-[#3c4043] pb-2">
                <h3 className="font-extrabold text-sm text-slate-900 dark:text-[#e3e3e3] flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-pink-600 dark:text-pink-400" />
                  <span>
                    قائمة إكسسوارات التشغيل (
                    {compositionParts.map((part) => getPartLabel(part)).join(' / ')}):
                  </span>
                </h3>
                {canEdit && (
                  <button
                    type="button"
                    onClick={handleMatchActualCut}
                    className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-[11px] shadow-xs transition cursor-pointer"
                    title="إعادة حساب كمية كل إكسسوار = استهلاك القطعة × العدد المقصوص فعلياً"
                  >
                    <span>🔄 مطابقة الكميات مع المقصوص الفعلي</span>
                    <span className="px-1.5 py-0.2 rounded-full bg-white/20 text-[10px] font-black">
                      {Number(model.total_cut_pieces || model.actual_cut_count || 0)}
                    </span>
                  </button>
                )}
              </div>
              <p className="text-[10px] text-slate-500 dark:text-[#9aa0a6] -mt-2">
                زر المطابقة يعيد حساب الكمية الإجمالية المطلوبة لكل إكسسوار حسب العدد المقصوص فعلياً ويحفظ الخطة، بينما تغيير العدد المستهدف في الأعلى يزامن الكميات تلقائياً قبل الحفظ.
              </p>

              <AccessoriesReadinessBanner
                model={model}
                accessories={modelAccs}
                canConfirm={canConfirmAccessoriesReady()}
                onToggle={toggleModelAccessoriesReady}
              />

              {/* Subsection 1: T-Shirt Accessories (only for models that include a shirt part) */}
              {canAddShirt && (
              <div className="space-y-2">
                <div className="flex items-center gap-2 text-xs font-black text-blue-900 dark:text-blue-200 bg-blue-50/70 dark:bg-blue-950/40 p-2 rounded-xl border border-blue-200 dark:border-blue-800/60">
                  <Shirt className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                  <span>إكسسوارات ومستلزمات التيشرت ({shirtAccessories.length}):</span>
                </div>

                <div className="overflow-x-auto border border-slate-200 dark:border-[#3c4043] rounded-2xl">
                  <table className="w-full text-xs text-start">
                    <thead className="bg-slate-50 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] border-b border-slate-200 dark:border-[#3c4043] font-bold">
                      <tr>
                        <th className="p-2">الإكسسوار</th>
                        <th className="p-2 text-center">استهلاك القطعة</th>
                        <th className="p-2 text-center">الكمية الإجمالية المطلوبة</th>
                        <th className="p-2 text-center">الوحدة</th>
                        <th className="p-2 text-center">إجراء</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-[#3c4043]/70">
                      {shirtAccessories.length > 0 ? (
                        shirtAccessories.map((acc) => (
                          <tr key={acc.id} className="hover:bg-slate-50/80 dark:hover:bg-[#28292c]/70">
                            <td className="p-2 font-bold text-slate-900 dark:text-[#e3e3e3]">{acc.accessory_name}</td>
                            <td className="p-2 text-center font-bold text-blue-700 dark:text-blue-400">
                              {acc.piece_consumption || 1}
                            </td>
                            <td className="p-2 text-center">
                              <input
                                type="number"
                                min="0"
                                step="0.001"
                                disabled={!canEdit}
                                value={accQuantities[acc.id] ?? acc.planned_quantity}
                                onChange={(e) =>
                                  setAccQuantities({
                                    ...accQuantities,
                                    [acc.id]: parseFloat(e.target.value) || 0
                                  })
                                }
                                title={
                                  acc.is_issued
                                    ? 'تم صرف الإكسسوار مسبقاً — أي زيادة أو نقصان سيُسوى تلقائياً في مخزن الإكسسوارات عند الحفظ'
                                    : undefined
                                }
                                className="w-24 px-2 py-1 text-center font-black font-mono text-xs border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] rounded-lg focus:ring-2 focus:ring-indigo-500 focus:outline-hidden disabled:bg-slate-100 dark:disabled:bg-[#28292c]/50 disabled:text-slate-500 dark:disabled:text-[#8e918f]"
                              />
                            </td>
                            <td className="p-2 text-center text-slate-500 dark:text-[#9aa0a6]">{acc.unit || 'قطعة'}</td>
                            <td className="p-2 text-center">
                              <div className="inline-flex items-center justify-center gap-1.5">
                                {acc.is_issued && (
                                  <span
                                    className="inline-block px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800/60 text-emerald-800 dark:text-emerald-300 text-[10px] font-black"
                                    title="تم صرف الإكسسوار فعلياً — تعديله أو حذفه يعيد الفرق/الكمية تلقائياً للمخزن"
                                  >
                                    تم الصرف
                                  </span>
                                )}
                                {canEdit && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      if (acc.is_issued) {
                                        const issuedAmt = Number(acc.issued_quantity ?? acc.planned_quantity ?? 0);
                                        const ok = window.confirm(
                                          `تم صرف الإكسسوار (${acc.accessory_name}) فعلياً بكمية ${issuedAmt.toLocaleString('en-US', { maximumFractionDigits: 3 })} ${acc.unit || ''}.\nعند الحذف سيتم إرجاع الكمية المصروفة تلقائياً إلى رصيد مخزن الإكسسوارات وتسجيل المرتجع في سجل المراقبة.\nهل تريد تأكيد الحذف؟`
                                        );
                                        if (!ok) return;
                                      }
                                      deleteModelAccessory(acc.id);
                                    }}
                                    className="text-rose-600 dark:text-rose-400 hover:text-rose-700 dark:hover:text-rose-300 cursor-pointer"
                                    title={
                                      acc.is_issued
                                        ? 'حذف الإكسسوار وإرجاع الكمية المصروفة للمخزن'
                                        : 'حذف الإكسسوار'
                                    }
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        ))
                      ) : (
                        <tr>
                          <td colSpan={5} className="text-center py-3 text-slate-400 dark:text-[#9aa0a6]">
                            لا توجد إكسسوارات محددة للتيشرت بعد.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
              )}

              {/* Subsection 2: Pants Accessories (only for models that include a pants part) */}
              {canAddPants && (
              <div className="space-y-2">
                <div className="flex items-center gap-2 text-xs font-black text-amber-950 dark:text-amber-200 bg-amber-50/70 dark:bg-amber-950/40 p-2 rounded-xl border border-amber-200 dark:border-amber-800/60">
                  <span>👖 إكسسوارات ومستلزمات البنطلون ({pantsAccessories.length}):</span>
                </div>

                <div className="overflow-x-auto border border-slate-200 dark:border-[#3c4043] rounded-2xl">
                  <table className="w-full text-xs text-start">
                    <thead className="bg-slate-50 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] border-b border-slate-200 dark:border-[#3c4043] font-bold">
                      <tr>
                        <th className="p-2">الإكسسوار</th>
                        <th className="p-2 text-center">استهلاك القطعة</th>
                        <th className="p-2 text-center">الكمية الإجمالية المطلوبة</th>
                        <th className="p-2 text-center">الوحدة</th>
                        <th className="p-2 text-center">إجراء</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-[#3c4043]/70">
                      {pantsAccessories.length > 0 ? (
                        pantsAccessories.map((acc) => (
                          <tr key={acc.id} className="hover:bg-slate-50/80 dark:hover:bg-[#28292c]/70">
                            <td className="p-2 font-bold text-slate-900 dark:text-[#e3e3e3]">{acc.accessory_name}</td>
                            <td className="p-2 text-center font-bold text-amber-700 dark:text-amber-400">
                              {acc.piece_consumption || 1}
                            </td>
                            <td className="p-2 text-center">
                              <input
                                type="number"
                                min="0"
                                step="0.001"
                                disabled={!canEdit}
                                value={accQuantities[acc.id] ?? acc.planned_quantity}
                                onChange={(e) =>
                                  setAccQuantities({
                                    ...accQuantities,
                                    [acc.id]: parseFloat(e.target.value) || 0
                                  })
                                }
                                title={
                                  acc.is_issued
                                    ? 'تم صرف الإكسسوار مسبقاً — أي زيادة أو نقصان سيُسوى تلقائياً في مخزن الإكسسوارات عند الحفظ'
                                    : undefined
                                }
                                className="w-24 px-2 py-1 text-center font-black font-mono text-xs border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] rounded-lg focus:ring-2 focus:ring-indigo-500 focus:outline-hidden disabled:bg-slate-100 dark:disabled:bg-[#28292c]/50 disabled:text-slate-500 dark:disabled:text-[#8e918f]"
                              />
                            </td>
                            <td className="p-2 text-center text-slate-500 dark:text-[#9aa0a6]">{acc.unit || 'قطعة'}</td>
                            <td className="p-2 text-center">
                              <div className="inline-flex items-center justify-center gap-1.5">
                                {acc.is_issued && (
                                  <span
                                    className="inline-block px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800/60 text-emerald-800 dark:text-emerald-300 text-[10px] font-black"
                                    title="تم صرف الإكسسوار فعلياً — تعديله أو حذفه يعيد الفرق/الكمية تلقائياً للمخزن"
                                  >
                                    تم الصرف
                                  </span>
                                )}
                                {canEdit && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      if (acc.is_issued) {
                                        const issuedAmt = Number(acc.issued_quantity ?? acc.planned_quantity ?? 0);
                                        const ok = window.confirm(
                                          `تم صرف الإكسسوار (${acc.accessory_name}) فعلياً بكمية ${issuedAmt.toLocaleString('en-US', { maximumFractionDigits: 3 })} ${acc.unit || ''}.\nعند الحذف سيتم إرجاع الكمية المصروفة تلقائياً إلى رصيد مخزن الإكسسوارات وتسجيل المرتجع في سجل المراقبة.\nهل تريد تأكيد الحذف؟`
                                        );
                                        if (!ok) return;
                                      }
                                      deleteModelAccessory(acc.id);
                                    }}
                                    className="text-rose-600 dark:text-rose-400 hover:text-rose-700 dark:hover:text-rose-300 cursor-pointer"
                                    title={
                                      acc.is_issued
                                        ? 'حذف الإكسسوار وإرجاع الكمية المصروفة للمخزن'
                                        : 'حذف الإكسسوار'
                                    }
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        ))
                      ) : (
                        <tr>
                          <td colSpan={5} className="text-center py-3 text-slate-400 dark:text-[#9aa0a6]">
                            لا توجد إكسسوارات محددة للبنطلون بعد.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
              )}

              {/* Subsection 3: Jacket Accessories (only for three-piece models) */}
              {canAddJacket && (
              <div className="space-y-2">
                <div className="flex items-center gap-2 text-xs font-black text-emerald-950 dark:text-emerald-200 bg-emerald-50/70 dark:bg-emerald-950/40 p-2 rounded-xl border border-emerald-200 dark:border-emerald-800/60">
                  <span>🧥 إكسسوارات ومستلزمات الجاكيت ({jacketAccessories.length}):</span>
                </div>

                <div className="overflow-x-auto border border-slate-200 dark:border-[#3c4043] rounded-2xl">
                  <table className="w-full text-xs text-start">
                    <thead className="bg-slate-50 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] border-b border-slate-200 dark:border-[#3c4043] font-bold">
                      <tr>
                        <th className="p-2">الإكسسوار</th>
                        <th className="p-2 text-center">استهلاك القطعة</th>
                        <th className="p-2 text-center">الكمية الإجمالية المطلوبة</th>
                        <th className="p-2 text-center">الوحدة</th>
                        <th className="p-2 text-center">إجراء</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-[#3c4043]/70">
                      {jacketAccessories.length > 0 ? (
                        jacketAccessories.map((acc) => (
                          <tr key={acc.id} className="hover:bg-slate-50/80 dark:hover:bg-[#28292c]/70">
                            <td className="p-2 font-bold text-slate-900 dark:text-[#e3e3e3]">{acc.accessory_name}</td>
                            <td className="p-2 text-center font-bold text-emerald-700 dark:text-emerald-400">
                              {acc.piece_consumption || 1}
                            </td>
                            <td className="p-2 text-center">
                              <input
                                type="number"
                                min="0"
                                step="0.001"
                                disabled={!canEdit}
                                value={accQuantities[acc.id] ?? acc.planned_quantity}
                                onChange={(e) =>
                                  setAccQuantities({
                                    ...accQuantities,
                                    [acc.id]: parseFloat(e.target.value) || 0
                                  })
                                }
                                title={
                                  acc.is_issued
                                    ? 'تم صرف الإكسسوار مسبقاً — أي زيادة أو نقصان سيُسوى تلقائياً في مخزن الإكسسوارات عند الحفظ'
                                    : undefined
                                }
                                className="w-24 px-2 py-1 text-center font-black font-mono text-xs border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] rounded-lg focus:ring-2 focus:ring-indigo-500 focus:outline-hidden disabled:bg-slate-100 dark:disabled:bg-[#28292c]/50 disabled:text-slate-500 dark:disabled:text-[#8e918f]"
                              />
                            </td>
                            <td className="p-2 text-center text-slate-500 dark:text-[#9aa0a6]">{acc.unit || 'قطعة'}</td>
                            <td className="p-2 text-center">
                              <div className="inline-flex items-center justify-center gap-1.5">
                                {acc.is_issued && (
                                  <span
                                    className="inline-block px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800/60 text-emerald-800 dark:text-emerald-300 text-[10px] font-black"
                                    title="تم صرف الإكسسوار فعلياً — تعديله أو حذفه يعيد الفرق/الكمية تلقائياً للمخزن"
                                  >
                                    تم الصرف
                                  </span>
                                )}
                                {canEdit && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      if (acc.is_issued) {
                                        const issuedAmt = Number(acc.issued_quantity ?? acc.planned_quantity ?? 0);
                                        const ok = window.confirm(
                                          `تم صرف الإكسسوار (${acc.accessory_name}) فعلياً بكمية ${issuedAmt.toLocaleString('en-US', { maximumFractionDigits: 3 })} ${acc.unit || ''}.\nعند الحذف سيتم إرجاع الكمية المصروفة تلقائياً إلى رصيد مخزن الإكسسوارات وتسجيل المرتجع في سجل المراقبة.\nهل تريد تأكيد الحذف؟`
                                        );
                                        if (!ok) return;
                                      }
                                      deleteModelAccessory(acc.id);
                                    }}
                                    className="text-rose-600 dark:text-rose-400 hover:text-rose-700 dark:hover:text-rose-300 cursor-pointer"
                                    title={
                                      acc.is_issued
                                        ? 'حذف الإكسسوار وإرجاع الكمية المصروفة للمخزن'
                                        : 'حذف الإكسسوار'
                                    }
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        ))
                      ) : (
                        <tr>
                          <td colSpan={5} className="text-center py-3 text-slate-400 dark:text-[#9aa0a6]">
                            لا توجد إكسسوارات محددة للجاكيت بعد.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
              )}

              {/* Subsection 4: Single-piece Accessories (for models whose unit is a single piece) */}
              {(canAddSingle || singleAccessories.length > 0) && (
              <div className="space-y-2">
                <div className="flex items-center gap-2 text-xs font-black text-violet-950 dark:text-violet-200 bg-violet-50/70 dark:bg-violet-950/40 p-2 rounded-xl border border-violet-200 dark:border-violet-800/60">
                  <span>👕 إكسسوارات ومستلزمات القطعة الواحدة ({singleAccessories.length}):</span>
                </div>

                <div className="overflow-x-auto border border-slate-200 dark:border-[#3c4043] rounded-2xl">
                  <table className="w-full text-xs text-start">
                    <thead className="bg-slate-50 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] border-b border-slate-200 dark:border-[#3c4043] font-bold">
                      <tr>
                        <th className="p-2">الإكسسوار</th>
                        <th className="p-2 text-center">استهلاك القطعة</th>
                        <th className="p-2 text-center">الكمية الإجمالية المطلوبة</th>
                        <th className="p-2 text-center">الوحدة</th>
                        <th className="p-2 text-center">إجراء</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-[#3c4043]/70">
                      {singleAccessories.length > 0 ? (
                        singleAccessories.map((acc) => (
                          <tr key={acc.id} className="hover:bg-slate-50/80 dark:hover:bg-[#28292c]/70">
                            <td className="p-2 font-bold text-slate-900 dark:text-[#e3e3e3]">{acc.accessory_name}</td>
                            <td className="p-2 text-center font-bold text-violet-700 dark:text-violet-400">
                              {acc.piece_consumption || 1}
                            </td>
                            <td className="p-2 text-center">
                              <input
                                type="number"
                                min="0"
                                step="0.001"
                                disabled={!canEdit}
                                value={accQuantities[acc.id] ?? acc.planned_quantity}
                                onChange={(e) =>
                                  setAccQuantities({
                                    ...accQuantities,
                                    [acc.id]: parseFloat(e.target.value) || 0
                                  })
                                }
                                title={
                                  acc.is_issued
                                    ? 'تم صرف الإكسسوار مسبقاً — أي زيادة أو نقصان سيُسوى تلقائياً في مخزن الإكسسوارات عند الحفظ'
                                    : undefined
                                }
                                className="w-24 px-2 py-1 text-center font-black font-mono text-xs border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] rounded-lg focus:ring-2 focus:ring-indigo-500 focus:outline-hidden disabled:bg-slate-100 dark:disabled:bg-[#28292c]/50 disabled:text-slate-500 dark:disabled:text-[#8e918f]"
                              />
                            </td>
                            <td className="p-2 text-center text-slate-500 dark:text-[#9aa0a6]">{acc.unit || 'قطعة'}</td>
                            <td className="p-2 text-center">
                              <div className="inline-flex items-center justify-center gap-1.5">
                                {acc.is_issued && (
                                  <span
                                    className="inline-block px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800/60 text-emerald-800 dark:text-emerald-300 text-[10px] font-black"
                                    title="تم صرف الإكسسوار فعلياً — تعديله أو حذفه يعيد الفرق/الكمية تلقائياً للمخزن"
                                  >
                                    تم الصرف
                                  </span>
                                )}
                                {canEdit && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      if (acc.is_issued) {
                                        const issuedAmt = Number(acc.issued_quantity ?? acc.planned_quantity ?? 0);
                                        const ok = window.confirm(
                                          `تم صرف الإكسسوار (${acc.accessory_name}) فعلياً بكمية ${issuedAmt.toLocaleString('en-US', { maximumFractionDigits: 3 })} ${acc.unit || ''}.\nعند الحذف سيتم إرجاع الكمية المصروفة تلقائياً إلى رصيد مخزن الإكسسوارات وتسجيل المرتجع في سجل المراقبة.\nهل تريد تأكيد الحذف؟`
                                        );
                                        if (!ok) return;
                                      }
                                      deleteModelAccessory(acc.id);
                                    }}
                                    className="text-rose-600 dark:text-rose-400 hover:text-rose-700 dark:hover:text-rose-300 cursor-pointer"
                                    title={
                                      acc.is_issued
                                        ? 'حذف الإكسسوار وإرجاع الكمية المصروفة للمخزن'
                                        : 'حذف الإكسسوار'
                                    }
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        ))
                      ) : (
                        <tr>
                          <td colSpan={5} className="text-center py-3 text-slate-400 dark:text-[#9aa0a6]">
                            لا توجد إكسسوارات محددة للقطعة الواحدة بعد.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
              )}
            </div>

            {/* DESIGN & OPERATING NOTES (Gated by canAddDesignNotes permission - Task 4) */}
            <div className="bg-white dark:bg-[#1e1f20] rounded-2xl p-6 border border-slate-200 dark:border-[#3c4043] shadow-sm space-y-4">
              <div className="flex items-center justify-between border-b border-slate-200 dark:border-[#3c4043] pb-2">
                <h3 className="font-extrabold text-sm text-slate-900 dark:text-[#e3e3e3] flex items-center gap-2">
                  <FileText className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                  <span>📝 ملاحظات التصميم والتشغيل والقص (اختياري):</span>
                </h3>
                {!canWriteNotes && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60 text-[10px] font-bold">
                    <Lock className="w-3 h-3" />
                    يتطلب صلاحية تسجيل ملاحظات التصميم
                  </span>
                )}
              </div>

              {/* General Design Notes */}
              <div className="space-y-1.5">
                <label className="block text-xs font-bold text-slate-800 dark:text-[#e3e3e3]">
                  ملاحظات التصميم العامة (اختياري):
                </label>
                <textarea
                  rows={2}
                  disabled={!canWriteNotes}
                  value={designNotes}
                  onChange={(e) => setDesignNotes(e.target.value)}
                  placeholder={
                    canWriteNotes
                      ? 'أي ملاحظات عامة خاصة بتصميم الموديل أو الباترون...'
                      : 'ليس لديك صلاحية كتابة ملاحظات التصميم'
                  }
                  className="w-full p-3 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] text-xs focus:ring-2 focus:ring-amber-500 focus:outline-hidden disabled:bg-slate-100 dark:disabled:bg-[#28292c]/50 disabled:text-slate-400 dark:disabled:text-[#8e918f]"
                />
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {/* Shirt Notes */}
                <div className="space-y-1.5">
                  <label className="block text-xs font-bold text-blue-900 dark:text-blue-300 flex items-center gap-1.5">
                    <Shirt className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                    <span>ملاحظات تشغيل وقص التيشرت (اختياري):</span>
                  </label>
                  <textarea
                    rows={3}
                    disabled={!canWriteNotes}
                    value={notesShirt}
                    onChange={(e) => setNotesShirt(e.target.value)}
                    placeholder="تعليمات خاصة بياقة التيشرت، التيكت، تركيب البادج، السوستة، أو التطريز..."
                    className="w-full p-3 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] text-xs focus:ring-2 focus:ring-blue-500 focus:outline-hidden disabled:bg-slate-100 dark:disabled:bg-[#28292c]/50 disabled:text-slate-400 dark:disabled:text-[#8e918f]"
                  />
                </div>

                {/* Pants Notes */}
                <div className="space-y-1.5">
                  <label className="block text-xs font-bold text-amber-950 dark:text-amber-300 flex items-center gap-1.5">
                    <span>👖 ملاحظات تشغيل وقص البنطلون (اختياري):</span>
                  </label>
                  <textarea
                    rows={3}
                    disabled={!canWriteNotes}
                    value={notesPants}
                    onChange={(e) => setNotesPants(e.target.value)}
                    placeholder="تعليمات خاصة بكمر البنطلون، الجيوب، الأساور المطاطية، الاستيك، أو الحليات..."
                    className="w-full p-3 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] text-xs focus:ring-2 focus:ring-amber-500 focus:outline-hidden disabled:bg-slate-100 dark:disabled:bg-[#28292c]/50 disabled:text-slate-400 dark:disabled:text-[#8e918f]"
                  />
                </div>

                {/* Jacket Notes (only for models that include a jacket part) */}
                {canAddJacket && (
                  <div className="space-y-1.5">
                    <label className="block text-xs font-bold text-emerald-950 dark:text-emerald-300 flex items-center gap-1.5">
                      <span>🧥 ملاحظات تشغيل وقص الجاكيت (اختياري):</span>
                    </label>
                    <textarea
                      rows={3}
                      disabled={!canWriteNotes}
                      value={notesJacket}
                      onChange={(e) => setNotesJacket(e.target.value)}
                      placeholder="تعليمات خاصة بسوستة الجاكيت، البطانة، الكاب، الجيوب، أو التطريز..."
                      className="w-full p-3 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] text-xs focus:ring-2 focus:ring-emerald-500 focus:outline-hidden disabled:bg-slate-100 dark:disabled:bg-[#28292c]/50 disabled:text-slate-400 dark:disabled:text-[#8e918f]"
                    />
                  </div>
                )}
              </div>

              {/* Marker Codes */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">
                    الماركر الأساسي للقص
                  </label>
                  <input
                    type="text"
                    disabled={!canEdit}
                    value={mainMarkerUrl}
                    onChange={(e) => setMainMarkerUrl(e.target.value)}
                    placeholder="كود أو رابط الماركر الأساسي"
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-hidden disabled:bg-slate-100 dark:disabled:bg-[#28292c]/50 disabled:text-slate-400 dark:disabled:text-[#8e918f]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">
                    ماركر الطباعة والتطريز
                  </label>
                  <input
                    type="text"
                    disabled={!canEdit}
                    value={printMarkerUrl}
                    onChange={(e) => setPrintMarkerUrl(e.target.value)}
                    placeholder="كود أو ملف ماركر الطباعة"
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-hidden disabled:bg-slate-100 dark:disabled:bg-[#28292c]/50 disabled:text-slate-400 dark:disabled:text-[#8e918f]"
                  />
                </div>
              </div>
            </div>

            {(canEdit || canWriteNotes) && (
              <button
                type="submit"
                className="w-full py-3.5 rounded-full bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs transition shadow-sm flex items-center justify-center gap-2 cursor-pointer"
              >
                <Save className="w-4 h-4" />
                <span>حفظ التعديلات وخطة التشغيل (تحديث المحجوز من المتاح للتصميم)</span>
              </button>
            )}
          </form>
        </div>
      </div>

      {/* ملاحظات وتايم لاين الموديل (Odoo Chatter) */}
      <ModelChatterPanel modelId={model.id} modelCode={model.model_code} />

      {editModalOpen && model && (
        <EditModelModal
          key={model.id}
          model={model}
          onClose={() => setEditModalOpen(false)}
        />
      )}

      {routingModalOpen && model && (
        <ModelRoutingBuilderModal
          modelId={model.id}
          modelCode={model.model_code}
          readOnly={!canEdit}
          onClose={() => setRoutingModalOpen(false)}
        />
      )}

      <DuplicateModelModal
        sourceModel={duplicateModalOpen ? model : null}
        onClose={() => setDuplicateModalOpen(false)}
        onDuplicated={(created) => {
          if (created?.id && onOpenModelDetails) {
            onOpenModelDetails(created.id);
          }
        }}
      />

      {/* إدارة مجموعات الإكسسوارات والأدوات المفضلة (تُطبق فوراً على شاشة التصميم) */}
      <AccessoryGroupsManager
        open={accessoryManagerOpen}
        onClose={() => setAccessoryManagerOpen(false)}
      />

      {/* نافذة تأكيد تعديل/إضافة/حذف قماش بعد الصرف للقص */}
      {postIssueConfirm && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="post-issue-fabric-confirm-title"
          className="fixed inset-0 z-50 bg-slate-900/60 dark:bg-black/75 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto"
        >
          <div className="bg-white dark:bg-[#1e1f20] rounded-2xl w-full max-w-lg max-h-[90vh] overflow-y-auto p-5 sm:p-6 shadow-2xl border border-slate-200 dark:border-[#3c4043] space-y-4 my-auto animate-in fade-in zoom-in-95 duration-150">
            <div className="flex items-start justify-between gap-3 border-b border-slate-200 dark:border-[#3c4043] pb-3">
              <div className="flex items-start gap-2.5 min-w-0">
                <span className="p-2 rounded-xl bg-amber-50 dark:bg-amber-950/40 text-amber-600 dark:text-amber-400 border border-amber-200 dark:border-amber-800/60 shrink-0">
                  <AlertTriangle className="w-5 h-5" />
                </span>
                <div className="min-w-0">
                  <h3
                    id="post-issue-fabric-confirm-title"
                    className="text-sm sm:text-base font-black text-slate-900 dark:text-[#e3e3e3]"
                  >
                    {postIssueConfirm.title}
                  </h3>
                  <p className="text-[11px] font-bold text-slate-500 dark:text-[#c4c7c5] mt-0.5">
                    موديل {toLatinDigits(model.model_code)} • الحالة الحالية: {model.status}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPostIssueConfirm(null)}
                aria-label="إغلاق"
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-[#e3e3e3] hover:bg-slate-100 dark:hover:bg-[#28292c] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-xl bg-amber-50/80 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 p-3 text-xs font-bold text-amber-900 dark:text-amber-200 leading-relaxed">
              هذا الموديل تم صرف قماشه للقص بالفعل — سيتم تعديل رصيد مخزن القماش بالفرق فوراً وتسجيل الحركة في رقابة الخامات.
            </div>

            <div className="space-y-2">
              {postIssueConfirm.rows.map((row, idx) => {
                const isDeduct = row.delta > 0;
                const absDelta = Math.abs(row.delta);
                return (
                  <div
                    key={`${row.label}-${idx}`}
                    className="rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] p-3 flex flex-wrap items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-black text-slate-900 dark:text-[#e3e3e3] truncate">
                        {row.kind === 'add' ? 'إضافة: ' : row.kind === 'delete' ? 'حذف: ' : ''}
                        {row.label}
                      </p>
                      {row.partName && (
                        <p className="text-[10px] font-bold text-slate-500 dark:text-[#c4c7c5]">
                          {row.partName}
                        </p>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs tabular-nums">
                      <span className="font-mono font-black text-slate-700 dark:text-[#e3e3e3]">
                        {formatFabricNum(row.oldQty)} ← {formatFabricNum(row.newQty)} {row.unit}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-black border ${
                          isDeduct
                            ? 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800/60'
                            : 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                        }`}
                      >
                        {isDeduct
                          ? `+${formatFabricNum(absDelta)} ${row.unit} خصم فوري من المخزن`
                          : `-${formatFabricNum(absDelta)} ${row.unit} إرجاع للمخزن`}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-200 dark:border-[#3c4043]">
              <button
                type="button"
                onClick={() => setPostIssueConfirm(null)}
                className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#333539] text-slate-700 dark:text-[#e3e3e3] border border-slate-200 dark:border-[#3c4043] text-xs font-bold transition cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="button"
                onClick={postIssueConfirm.onConfirm}
                className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black shadow-xs transition cursor-pointer"
              >
                تأكيد وتنفيذ التعديل الفوري
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Visual Pre-Issue Fabric Review Modal (شاشة المراجعة البصرية للألوان قبل الصرف للقص) */}
      <FabricIssueReviewModal
        isOpen={showIssueReviewModal}
        model={model}
        requirements={modelReqs}
        reqQuantities={reqQuantities}
        fabricColors={fabricColors}
        fabrics={fabrics}
        suppliers={suppliers}
        normalizePartKey={normalizePartKey}
        onClose={() => setShowIssueReviewModal(false)}
        onConfirm={handleConfirmIssueFabric}
      />
    </div>
  );
};