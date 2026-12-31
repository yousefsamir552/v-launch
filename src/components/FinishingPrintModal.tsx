import React, { useEffect, useMemo, useState } from 'react';
import { ClipboardList, Crop as CropIcon, Loader2, Printer, RotateCcw, X } from 'lucide-react';
import { api } from '../api/client';
import { useApp } from '../context/AppContext';
import {
  AssemblyStageRecord,
  FinishingDefectsMatrix,
  FinishingRecord,
  GarmentPart,
  getPartLabel,
  ImageCropRegion,
  Model,
  PackagingExpectedBreakdown,
  PackagingVarianceMatrix
} from '../types';
import { formatLatinDate, toLatinDigits } from '../utils/latinDigits';
import {
  FinishingWorkOrderOptions,
  StageWorkOrderKind,
  printFinishingWorkOrders
} from '../utils/printFinishingWorkOrder';
import { printFinishingProductionLogSheet } from '../utils/printFinishingProductionLogSheet';
import { resolveSewingWorkshopsForPrint } from '../utils/printFacilityResolver';
import { isImageLogo } from '../utils/printShared';
import { CroppedImage, ImageCropperModal } from './ImageCropperModal';

export interface FinishingPrintModalProps {
  model: Model;
  stageKind?: StageWorkOrderKind;
  /** Optional pre-selected FinishingRecord to focus on initially. */
  initialRecord?: FinishingRecord | null;
  /** Optional pre-selected AssemblyStageRecord (for ironing or packing). */
  initialAssemblyRecord?: AssemblyStageRecord | null;
  /** Optional pre-selected part key ('shirt' | 'pants' | 'jacket' | 'single' | custom part_type). */
  initialPart?: string | null;
  onClose: () => void;
}

interface FinishingSheetUnit {
  key: string;
  pieceLabel: string;
  garmentPart?: GarmentPart;
  record: FinishingRecord | null;
  assemblyRecord: AssemblyStageRecord | null;
}

interface BuiltFinishingSheet {
  unitKey: string;
  modelCode: string;
  modelType: string;
  pieceLabel: string;
  sizeCategoryName: string;
  piecesCount: number;
  finishingWorkshopName: string;
  entryDate: string;
  expectedExitDate: string;
  sizes: string[];
  sewingWorkshopName: string;
  colors: string[];
  secondaryStatusItems: Array<{ label: string; statusLabel: string }>;
  defectsMatrix: FinishingDefectsMatrix | null;
  packagingExpected: PackagingExpectedBreakdown | null;
  packagingVarianceMatrix: PackagingVarianceMatrix | null;
  imageUrl: string;
  crop: ImageCropRegion | null;
  siteName: string;
  logo: string;
}

const MODAL_STAGE_COPY: Record<
  StageWorkOrderKind,
  {
    title: string;
    deptSubtitle: string;
    entityFieldLabel: string;
    prevEntityFieldLabel: string;
    logSheetTitle: string;
    signatures: [string, string, string];
  }
> = {
  finishing: {
    title: 'أمر تشغيل ورشة تشطيب',
    deptSubtitle: 'قسم التشطيب',
    entityFieldLabel: 'ورشة / جهة التشطيب',
    prevEntityFieldLabel: 'اسم ورشة المكن / الخياطة',
    logSheetTitle: 'استمارة تسجيل إنتاج عمال التشطيب',
    signatures: ['مسؤول ورشة التشطيب', 'مسؤول الفرز والكنترول', 'مدير الإنتاج']
  },
  ironing: {
    title: 'أمر تشغيل قسم المكواة',
    deptSubtitle: 'قسم المكواة',
    entityFieldLabel: 'جهة / ورشة المكواة',
    prevEntityFieldLabel: 'جهة التشطيب / المكن السابقة',
    logSheetTitle: 'استمارة تسجيل إنتاج عمال المكواة',
    signatures: ['مسؤول قسم المكواة', 'مسؤول الفرز والكنترول', 'مدير الإنتاج']
  },
  packing: {
    title: 'أمر تشغيل التعبئة والتغليف',
    deptSubtitle: 'قسم التعبئة والتغليف',
    entityFieldLabel: 'جهة / ورشة التعبئة والتغليف',
    prevEntityFieldLabel: 'جهة المكواة / التشطيب السابقة',
    logSheetTitle: 'استمارة تسجيل إنتاج عمال التعبئة والتغليف',
    signatures: ['مسؤول التعبئة والتغليف', 'مسؤول الفرز والكنترول', 'مدير الإنتاج']
  }
};

const SEC_STATUS_AR: Record<string, string> = {
  not_started: 'لم يبدأ',
  in_progress: 'قيد التنفيذ',
  received: 'مكتمل / مستلم'
};

const normalizeToGarmentPart = (raw?: string | null): GarmentPart | undefined => {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return undefined;
  if (s === 'shirt' || s.includes('تيشرت') || s.includes('تيشيرت') || s.includes('قميص')) {
    return 'shirt';
  }
  if (s === 'pants' || s.includes('بنطلون') || s.includes('بنطال') || s.includes('شورت')) {
    return 'pants';
  }
  if (s === 'jacket' || s.includes('جاكيت') || s.includes('سويت') || s.includes('معطف')) {
    return 'jacket';
  }
  if (s === 'single' || s.includes('قطعة واحدة') || s.includes('كامل')) {
    return 'single';
  }
  return undefined;
};

const fmtInt = (value: number): string =>
  Math.round(Number.isFinite(value) ? value : 0).toLocaleString('en-US');

export const FinishingPrintModal: React.FC<FinishingPrintModalProps> = ({
  model,
  stageKind = 'finishing',
  initialRecord = null,
  initialAssemblyRecord = null,
  initialPart = null,
  onClose
}) => {
  const {
    finishingRecords,
    assemblyStageRecords,
    sewingDispatches,
    qcRecords,
    sizeDefs,
    globalSettings,
    getModelParts,
    getModelSizeList,
    getModelColorList,
    getModelSecondaryRequirement
  } = useApp();

  const stageCopy = MODAL_STAGE_COPY[stageKind] || MODAL_STAGE_COPY.finishing;

  const modelFinishingRecords = useMemo(
    () => finishingRecords.filter((r) => r.model_id === model.id),
    [finishingRecords, model.id]
  );
  const modelIroningRecords = useMemo(
    () => assemblyStageRecords.filter((r) => r.model_id === model.id && r.stage === 'ironing'),
    [assemblyStageRecords, model.id]
  );
  const modelPackingRecord = useMemo(
    () =>
      assemblyStageRecords.find((r) => r.model_id === model.id && r.stage === 'packaging') || null,
    [assemblyStageRecords, model.id]
  );

  const units: FinishingSheetUnit[] = useMemo(() => {
    if (stageKind === 'packing') {
      const rec = initialAssemblyRecord || modelPackingRecord;
      const parts = getModelParts(model.id);
      const partsSummary =
        parts.length > 1
          ? `طقم كامل (${parts.map((p) => getPartLabel(p)).join(' + ')})`
          : parts.length === 1
            ? getPartLabel(parts[0])
            : 'الموديل بالكامل';
      return [
        {
          key: rec?.id || 'packing-full',
          pieceLabel: rec?.piece_label || partsSummary,
          garmentPart: undefined,
          record: null,
          assemblyRecord: rec
        }
      ];
    }
    if (stageKind === 'ironing') {
      if (modelIroningRecords.length > 0) {
        return modelIroningRecords.map((rec) => ({
          key: rec.id || String(rec.part_type || 'ironing'),
          pieceLabel:
            rec.piece_label ||
            rec.part_label ||
            getPartLabel(normalizeToGarmentPart(rec.part_type) || 'shirt'),
          garmentPart:
            normalizeToGarmentPart(rec.part_type) || normalizeToGarmentPart(rec.piece_label),
          record: null,
          assemblyRecord: rec
        }));
      }
      const parts = getModelParts(model.id);
      const fallbackParts: GarmentPart[] = parts.length > 0 ? parts : ['shirt'];
      return fallbackParts.map((part) => ({
        key: part,
        pieceLabel: getPartLabel(part),
        garmentPart: part,
        record: null,
        assemblyRecord: null
      }));
    }
    if (modelFinishingRecords.length > 0) {
      return modelFinishingRecords.map((rec) => ({
        key: rec.id || rec.part_type,
        pieceLabel: rec.piece_label || getPartLabel(normalizeToGarmentPart(rec.part_type) || 'shirt'),
        garmentPart: normalizeToGarmentPart(rec.part_type) || normalizeToGarmentPart(rec.piece_label),
        record: rec,
        assemblyRecord: null
      }));
    }
    const parts = getModelParts(model.id);
    const fallbackParts: GarmentPart[] = parts.length > 0 ? parts : ['shirt'];
    return fallbackParts.map((part) => ({
      key: part,
      pieceLabel: getPartLabel(part),
      garmentPart: part,
      record: null,
      assemblyRecord: null
    }));
  }, [
    stageKind,
    initialAssemblyRecord,
    modelPackingRecord,
    modelIroningRecords,
    modelFinishingRecords,
    getModelParts,
    model.id
  ]);

  const initialTabKey = useMemo(() => {
    if (initialAssemblyRecord) {
      const match = units.find(
        (u) => u.assemblyRecord?.id === initialAssemblyRecord.id || u.key === initialAssemblyRecord.part_type
      );
      if (match) return match.key;
    }
    if (initialRecord) {
      const match = units.find(
        (u) => u.record?.id === initialRecord.id || u.key === initialRecord.part_type
      );
      if (match) return match.key;
    }
    if (initialPart) {
      const match = units.find(
        (u) =>
          u.key === initialPart ||
          u.record?.part_type === initialPart ||
          u.assemblyRecord?.part_type === initialPart ||
          u.garmentPart === initialPart
      );
      if (match) return match.key;
    }
    return units.length === 1 ? units[0].key : 'all';
  }, [initialAssemblyRecord, initialRecord, initialPart, units]);

  const [tab, setTab] = useState<string>(initialTabKey);
  const [crops, setCrops] = useState<Record<string, ImageCropRegion>>({});
  const [cropTarget, setCropTarget] = useState<FinishingSheetUnit | null>(null);
  const [packingExpected, setPackingExpected] = useState<PackagingExpectedBreakdown | null>(null);
  const [packingVariance, setPackingVariance] = useState<PackagingVarianceMatrix | null>(
    (initialAssemblyRecord || modelPackingRecord)?.packaging_variance_matrix || null
  );
  const [loadingPackingData, setLoadingPackingData] = useState<boolean>(false);

  useEffect(() => {
    setCrops({});
    setCropTarget(null);
    setTab(initialTabKey);
  }, [model.id, initialTabKey]);

  // جلب بيانات المتوقع والفعلي لورقة أمر تشغيل التعبئة والتغليف تلقائياً عند فتح المعاينة
  const activePackingRecordId = (initialAssemblyRecord || modelPackingRecord)?.id || '';
  useEffect(() => {
    if (stageKind !== 'packing') {
      setPackingExpected(null);
      setPackingVariance(null);
      return;
    }
    let cancelled = false;
    setLoadingPackingData(true);
    const req = activePackingRecordId
      ? api.getPackagingVariance(activePackingRecordId)
      : api.getModelPackagingExpected(model.id);
    req
      .then((res) => {
        if (cancelled) return;
        setPackingExpected(res?.expected_breakdown || null);
        setPackingVariance(
          res?.packaging_variance_matrix ||
            (initialAssemblyRecord || modelPackingRecord)?.packaging_variance_matrix ||
            null
        );
      })
      .catch(() => {
        if (cancelled) return;
        setPackingVariance(
          (initialAssemblyRecord || modelPackingRecord)?.packaging_variance_matrix || null
        );
      })
      .finally(() => {
        if (!cancelled) setLoadingPackingData(false);
      });
    return () => {
      cancelled = true;
    };
  }, [stageKind, activePackingRecordId, model.id, initialAssemblyRecord, modelPackingRecord]);

  const subBrand = useMemo(
    () =>
      model.factory_name || model.factory_logo_url
        ? {
            name: model.factory_name,
            logoUrl: model.factory_logo_url,
            subtitle: model.factory_subtitle,
            phone: model.factory_phone,
            address: model.factory_address
          }
        : null,
    [
      model.factory_name,
      model.factory_logo_url,
      model.factory_subtitle,
      model.factory_phone,
      model.factory_address
    ]
  );

  const resolveUnitPiecesCount = (unit: FinishingSheetUnit): number => {
    const safePos = (val: unknown): number => {
      const n = Number(val);
      return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
    };
    const fromRec = safePos(unit.record?.pieces_count) || safePos(unit.assemblyRecord?.pieces_count);
    if (fromRec > 0) return fromRec;

    const part = unit.garmentPart;
    if (part) {
      const afterSewQc = qcRecords.reduce((sum, rec) => {
        if (rec.model_id !== model.id || rec.stage !== 'after_sewing') return sum;
        const recPart = normalizeToGarmentPart(rec.part_type || rec.partType || 'shirt');
        if (recPart !== part) return sum;
        return sum + safePos(rec.good_qty ?? rec.counted_pieces);
      }, 0);
      if (afterSewQc > 0) return afterSewQc;

      const fromSummary = safePos(model.qc_summary?.[part]) || safePos(model.cut_summary?.[part]);
      if (fromSummary > 0) return fromSummary;
    }

    return (
      safePos(model.finished_good_sets) ||
      safePos(model.completed_sets) ||
      safePos(model.count_after_sewing) ||
      safePos(model.total_cut_pieces) ||
      safePos(model.target_cut_quantity)
    );
  };

  const buildSheet = (unit: FinishingSheetUnit): BuiltFinishingSheet => {
    const rec = unit.record;
    const asmRec = unit.assemblyRecord;
    const sizes = getModelSizeList(model.id);
    const colorsByPart = unit.garmentPart ? getModelColorList(model.id, unit.garmentPart) : [];
    const colors = colorsByPart.length > 0 ? colorsByPart : getModelColorList(model.id);

    const prevWorkshopName =
      String(asmRec?.previous_workshop_name || '').trim() ||
      String(rec?.sewing_workshop_name || '').trim() ||
      resolveSewingWorkshopsForPrint({
        model,
        sewingDispatches,
        part: unit.garmentPart,
        routingGroupId: rec?.routing_group_id ?? asmRec?.routing_group_id ?? null,
        routingPieceId: rec?.routing_piece_id ?? asmRec?.routing_piece_id ?? null,
        pieceLabel: unit.pieceLabel
      }) ||
      '—';

    const secReq = stageKind === 'packing' ? getModelSecondaryRequirement(model.id) : null;
    const secondaryStatusItems: Array<{ label: string; statusLabel: string }> =
      stageKind === 'packing'
        ? [
            { label: 'التصوير', statusLabel: SEC_STATUS_AR[secReq?.photo_status || 'not_started'] || 'لم يبدأ' },
            { label: 'الباركود', statusLabel: SEC_STATUS_AR[secReq?.barcode_status || 'not_started'] || 'لم يبدأ' },
            { label: 'الكروت', statusLabel: SEC_STATUS_AR[secReq?.cards_status || 'not_started'] || 'لم يبدأ' }
          ]
        : [];

    const activeRec = rec || asmRec;
    return {
      unitKey: unit.key,
      modelCode: model.model_code,
      modelType: model.model_type || 'غير محدد',
      pieceLabel: unit.pieceLabel,
      sizeCategoryName:
        sizeDefs.find((d) => d.id === model.size_category_id)?.name || '—',
      piecesCount: resolveUnitPiecesCount(unit),
      finishingWorkshopName: String(activeRec?.vendor_name || '').trim() || '—',
      entryDate: activeRec?.entry_date ? toLatinDigits(activeRec.entry_date) : formatLatinDate(new Date()),
      expectedExitDate: activeRec?.expected_exit_date ? toLatinDigits(activeRec.expected_exit_date) : '—',
      sizes,
      sewingWorkshopName: prevWorkshopName,
      colors,
      secondaryStatusItems,
      defectsMatrix: rec?.defects_matrix || null,
      packagingExpected: stageKind === 'packing' ? packingExpected : null,
      packagingVarianceMatrix:
        stageKind === 'packing'
          ? packingVariance || asmRec?.packaging_variance_matrix || null
          : null,
      imageUrl: model.image || '',
      crop: crops[unit.key] || null,
      siteName:
        model.factory_name ||
        globalSettings.company_name ||
        globalSettings.site_name ||
        'Joneer',
      logo:
        model.factory_logo_url ||
        globalSettings.company_logo_light_url ||
        globalSettings.company_logo_url ||
        globalSettings.logo ||
        ''
    };
  };

  const activeUnits = useMemo(
    () => (tab === 'all' ? units : units.filter((u) => u.key === tab)),
    [tab, units]
  );

  const handlePrintWorkOrder = () => {
    const sheets: FinishingWorkOrderOptions[] = activeUnits.map((unit) => {
      const sheet = buildSheet(unit);
      return {
        stageKind,
        siteName: sheet.siteName,
        logo: sheet.logo,
        subBrand,
        modelId: model.id,
        modelCode: sheet.modelCode,
        modelType: sheet.modelType,
        pieceLabel: sheet.pieceLabel,
        sizeCategoryName: sheet.sizeCategoryName,
        piecesCount: sheet.piecesCount,
        finishingWorkshopName: sheet.finishingWorkshopName,
        entryDate: sheet.entryDate,
        expectedExitDate: sheet.expectedExitDate,
        sizes: sheet.sizes,
        sewingWorkshopName: sheet.sewingWorkshopName,
        colors: sheet.colors,
        secondaryStatusItems: sheet.secondaryStatusItems,
        defectsMatrix: sheet.defectsMatrix,
        packagingExpected: sheet.packagingExpected,
        packagingVarianceMatrix: sheet.packagingVarianceMatrix,
        imageUrl: sheet.imageUrl,
        imageCrop: sheet.crop
      };
    });
    printFinishingWorkOrders(sheets);
  };

  const handlePrintProductionLog = () => {
    const firstUnit = activeUnits[0] || units[0];
    if (!firstUnit) return;
    const sheet = buildSheet(firstUnit);
    printFinishingProductionLogSheet({
      stageKind,
      siteName: sheet.siteName,
      logo: sheet.logo,
      subBrand,
      modelId: model.id,
      modelCode: sheet.modelCode,
      pieceLabel: sheet.pieceLabel,
      modelType: sheet.modelType,
      sizes: sheet.sizes,
      piecesCount: sheet.piecesCount,
      finishingWorkshopName: sheet.finishingWorkshopName !== '—' ? sheet.finishingWorkshopName : '',
      imageUrl: sheet.imageUrl
    });
  };

  return (
    <>
      <div className="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4">
        <div className="bg-white dark:bg-[#1e1f20] rounded-2xl w-[95vw] sm:w-full max-w-5xl p-3 sm:p-5 shadow-2xl border border-slate-200 dark:border-[#3c4043] flex flex-col max-h-[92vh] overflow-hidden">
          {/* هيدر النافذة (Google Material Dark Mode Tokens) */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-3 border-b border-slate-200 dark:border-[#3c4043] gap-3">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-slate-100 dark:bg-[#28292c] text-slate-800 dark:text-[#e3e3e3] border border-slate-200 dark:border-[#3c4043] flex items-center justify-center">
                <Printer className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-black text-slate-900 dark:text-[#e3e3e3] text-lg">
                  {stageCopy.title} — موديل {toLatinDigits(model.model_code)}
                </h3>
                <p className="text-xs text-slate-500 dark:text-[#9aa0a6]">
                  معاينة وطباعة {stageCopy.title} على صفحة A4 واحدة بالأبيض والأسود الصريح مع إمكانية قص الصورة.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {units.length > 1 && (
                <div className="flex flex-wrap items-center bg-slate-100 dark:bg-[#28292c] p-1 rounded-xl border border-slate-200 dark:border-[#3c4043]">
                  <button
                    type="button"
                    onClick={() => setTab('all')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                      tab === 'all'
                        ? 'bg-white dark:bg-[#1e1f20] text-slate-900 dark:text-[#e3e3e3] shadow-xs'
                        : 'text-slate-600 dark:text-[#9aa0a6] hover:text-slate-900 dark:hover:text-[#e3e3e3]'
                    }`}
                  >
                    كل القطع
                  </button>
                  {units.map((u) => (
                    <button
                      key={u.key}
                      type="button"
                      onClick={() => setTab(u.key)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                        tab === u.key
                          ? 'bg-blue-600 text-white shadow-xs'
                          : 'text-slate-600 dark:text-[#9aa0a6] hover:text-slate-900 dark:hover:text-[#e3e3e3]'
                      }`}
                    >
                      {u.pieceLabel}
                    </button>
                  ))}
                </div>
              )}

              <button
                type="button"
                onClick={handlePrintProductionLog}
                className="px-3.5 py-2 rounded-xl bg-slate-100 dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-800 dark:text-[#e3e3e3] hover:bg-slate-200 dark:hover:bg-[#333538] font-bold text-xs transition flex items-center gap-1.5 cursor-pointer"
                title={`طباعة ${stageCopy.logSheetTitle} الفارغة (A4)`}
              >
                <ClipboardList className="w-4 h-4" />
                <span>استمارة العمال</span>
              </button>

              <button
                type="button"
                onClick={handlePrintWorkOrder}
                className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs shadow-xs transition flex items-center gap-2 cursor-pointer"
              >
                <Printer className="w-4 h-4" />
                <span>طباعة أمر التشغيل</span>
              </button>

              <button
                type="button"
                onClick={onClose}
                className="w-8 h-8 rounded-full bg-slate-100 dark:bg-[#28292c] text-slate-500 dark:text-[#9aa0a6] hover:bg-slate-200 dark:hover:bg-[#3c4043] flex items-center justify-center cursor-pointer transition"
                aria-label="إغلاق"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* معاينة الورقة (خلفية #ffffff صريحة وحبر #000000 صريح — معزولة تماماً عن الوضع الداكن) */}
          <div className="mt-3 overflow-y-auto flex-grow rounded-xl bg-slate-100 dark:bg-[#131314] p-3 space-y-6">
            {activeUnits.map((unit, idx) => {
              const sheet = buildSheet(unit);
              const cropRatio =
                sheet.crop && sheet.crop.h > 0 ? sheet.crop.w / sheet.crop.h : 1;
              const previewSizes =
                sheet.sizes.length > 0 ? sheet.sizes.map(toLatinDigits) : ['S', 'M', 'L', 'XL'];
              const previewColors =
                sheet.colors.length > 0
                  ? sheet.colors.map(toLatinDigits)
                  : ['', '', '', ''];
              const isFinishingOnly = stageKind === 'finishing';
              const previewRowHeight = isFinishingOnly
                ? previewColors.length <= 3
                  ? 68
                  : previewColors.length <= 5
                    ? 54
                    : previewColors.length <= 7
                      ? 44
                      : 36
                : previewColors.length <= 3
                  ? 36
                  : previewColors.length <= 5
                    ? 30
                    : previewColors.length <= 7
                      ? 24
                      : 20;
              const rawDefCells = sheet.defectsMatrix?.cells || {};
              const rawDefShortages = sheet.defectsMatrix?.shortages || {};
              const readDefVal = (col: string, sz: string, kind: 'repairs' | 'scrap'): number => {
                if (!col) return 0;
                const byCol =
                  rawDefCells[col] ||
                  Object.entries(rawDefCells).find(([k]) => toLatinDigits(k).trim() === col)?.[1];
                if (!byCol) return 0;
                const cell =
                  byCol[sz] ||
                  Object.entries(byCol).find(([k]) => toLatinDigits(k).trim() === sz)?.[1];
                const n = Number(cell?.[kind] || 0);
                return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
              };
              const readShortage = (sz: string): number => {
                const match =
                  sz in rawDefShortages
                    ? rawDefShortages[sz]
                    : Object.entries(rawDefShortages).find(
                        ([k]) => toLatinDigits(k).trim() === sz
                      )?.[1];
                const n = Number(match || 0);
                return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
              };
              const sizeRepairsSum: Record<string, number> = {};
              const sizeScrapSum: Record<string, number> = {};
              const sizeShortageSum: Record<string, number> = {};
              previewSizes.forEach((sz) => {
                sizeRepairsSum[sz] = previewColors.reduce(
                  (s, col) => s + readDefVal(col, sz, 'repairs'),
                  0
                );
                sizeScrapSum[sz] = previewColors.reduce(
                  (s, col) => s + readDefVal(col, sz, 'scrap'),
                  0
                );
                sizeShortageSum[sz] = readShortage(sz);
              });
              const grandRepairsSum = Object.values(sizeRepairsSum).reduce((a, b) => a + b, 0);
              const grandScrapSum = Object.values(sizeScrapSum).reduce((a, b) => a + b, 0);
              const grandShortagesSum = Object.values(sizeShortageSum).reduce((a, b) => a + b, 0);
              const hasPreviewDefects = isFinishingOnly
                ? grandRepairsSum > 0 || grandShortagesSum > 0
                : grandRepairsSum > 0 || grandScrapSum > 0 || grandShortagesSum > 0;

              return (
                <React.Fragment key={unit.key}>
                  <div
                    className="rounded-xl p-4 sm:p-5 shadow-xs"
                    style={{
                      backgroundColor: '#ffffff',
                      color: '#000000',
                      border: '1.5px solid #000000'
                    }}
                  >
                    {/* ترويسة الورقة */}
                    <div
                      className="flex flex-wrap items-center justify-between gap-3 pb-2.5 mb-3"
                      style={{ borderBottom: '2px solid #000000' }}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        {isImageLogo(sheet.logo) ? (
                          <img
                            src={sheet.logo}
                            alt={sheet.siteName}
                            className="h-9 w-auto max-w-[120px] object-contain shrink-0"
                            onError={(e) => {
                              (e.target as HTMLImageElement).style.display = 'none';
                            }}
                          />
                        ) : (
                          <span className="text-2xl leading-none shrink-0">
                            {sheet.logo || '🏭'}
                          </span>
                        )}
                        <div className="min-w-0">
                          <div className="text-sm font-black leading-tight truncate" style={{ color: '#000000' }}>
                            {sheet.siteName}
                          </div>
                          <div className="text-[10px] font-bold" style={{ color: '#000000' }}>
                            {stageCopy.deptSubtitle}
                          </div>
                        </div>
                      </div>

                      <div className="text-center flex-1 min-w-[200px]">
                        <h4 className="text-base sm:text-lg font-black leading-snug" style={{ color: '#000000' }}>
                          {stageCopy.title}
                        </h4>
                        <p className="text-[11px] font-bold" style={{ color: '#000000' }}>
                          ورقة {sheet.pieceLabel}
                        </p>
                      </div>

                      <div className="text-end text-[11px] font-bold shrink-0 tabular-nums" style={{ color: '#000000' }}>
                        <div>
                          الموديل: <strong>{toLatinDigits(sheet.modelCode)}</strong>
                        </div>
                      </div>
                    </div>

                    {/* صورة الموديل + أدوات القص */}
                    <div className="mb-3">
                      <div
                        className="relative w-full h-[220px] sm:h-[250px] rounded-lg p-2 flex items-center justify-center overflow-hidden"
                        style={{
                          containerType: 'size',
                          backgroundColor: '#ffffff',
                          border: '1.5px solid #000000'
                        }}
                      >
                        {sheet.imageUrl ? (
                          sheet.crop ? (
                            <CroppedImage
                              src={sheet.imageUrl}
                              alt={sheet.modelCode}
                              crop={sheet.crop}
                              style={{
                                width: `min(100cqw, calc(100cqh * ${cropRatio}))`,
                                height: `min(100cqh, calc(100cqw / ${cropRatio}))`
                              }}
                            />
                          ) : (
                            <img
                              src={sheet.imageUrl}
                              alt={sheet.modelCode}
                              className="w-full h-full object-contain"
                              style={{ backgroundColor: '#ffffff' }}
                            />
                          )
                        ) : (
                          <span className="text-xs font-bold" style={{ color: '#000000' }}>
                            لا توجد صورة للموديل
                          </span>
                        )}
                      </div>

                      {sheet.imageUrl && (
                        <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
                          <button
                            type="button"
                            onClick={() => setCropTarget(unit)}
                            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer"
                            style={{
                              backgroundColor: '#ffffff',
                              color: '#000000',
                              border: '1.5px solid #000000'
                            }}
                          >
                            <CropIcon className="w-3.5 h-3.5" />
                            <span>تعديل / قص الصورة</span>
                          </button>
                          {Boolean(crops[unit.key]) && (
                            <button
                              type="button"
                              onClick={() =>
                                setCrops((prev) => {
                                  const next = { ...prev };
                                  delete next[unit.key];
                                  return next;
                                })
                              }
                              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer"
                              style={{
                                backgroundColor: '#ffffff',
                                color: '#000000',
                                border: '1.5px dashed #000000'
                              }}
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                              <span>إعادة تعيين الصورة الأصلية</span>
                            </button>
                          )}
                        </div>
                      )}
                    </div>

                    {/* شبكة البيانات الأساسية */}
                    <div
                      className="rounded-lg p-3 mb-3"
                      style={{ backgroundColor: '#ffffff', border: '1.5px solid #000000' }}
                    >
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1 text-[12px]">
                        {[
                          { k: 'كود الموديل', v: toLatinDigits(sheet.modelCode) },
                          { k: 'نوع الموديل', v: toLatinDigits(sheet.modelType) },
                          { k: 'القطعة', v: sheet.pieceLabel },
                          { k: 'فئة المقاسات', v: toLatinDigits(sheet.sizeCategoryName) },
                          { k: 'العدد المسلم', v: `${fmtInt(sheet.piecesCount)} قطعة`, strong: true },
                          { k: stageCopy.entityFieldLabel, v: sheet.finishingWorkshopName },
                          { k: 'تاريخ التسليم', v: sheet.entryDate },
                          { k: 'تاريخ الاستلام المتوقع', v: sheet.expectedExitDate }
                        ].map((row) => (
                          <div
                            key={row.k}
                            className="flex items-baseline justify-between gap-2 px-1 py-1"
                            style={{ borderBottom: '1px dotted #000000' }}
                          >
                            <span className="font-bold whitespace-nowrap" style={{ color: '#000000' }}>
                              {row.k}
                            </span>
                            <span
                              className={`tabular-nums text-start ${row.strong ? 'font-black text-[13px]' : 'font-extrabold'}`}
                              style={{ color: '#000000' }}
                            >
                              {row.v}
                            </span>
                          </div>
                        ))}

                        <div
                          className="sm:col-span-2 flex items-baseline justify-between gap-2 px-1 py-1"
                          style={{ borderBottom: '1px dotted #000000' }}
                        >
                          <span className="font-bold whitespace-nowrap" style={{ color: '#000000' }}>
                            المقاسات
                          </span>
                          <span className="flex flex-wrap gap-1 justify-end tabular-nums">
                            {sheet.sizes.length > 0 ? (
                              sheet.sizes.map((sz) => (
                                <span
                                  key={sz}
                                  className="px-1.5 py-0.5 rounded text-[11px] font-black"
                                  style={{
                                    border: '1.2px solid #000000',
                                    backgroundColor: '#ffffff',
                                    color: '#000000'
                                  }}
                                >
                                  {toLatinDigits(sz)}
                                </span>
                              ))
                            ) : (
                              <span className="font-bold" style={{ color: '#000000' }}>
                                غير محددة
                              </span>
                            )}
                          </span>
                        </div>

                        <div className="sm:col-span-2 flex items-baseline justify-between gap-2 px-1 pt-1.5">
                          <span className="font-black whitespace-nowrap" style={{ color: '#000000' }}>
                            {stageCopy.prevEntityFieldLabel}
                          </span>
                          <span className="font-black text-[13px]" style={{ color: '#000000' }}>
                            {sheet.sewingWorkshopName}
                          </span>
                        </div>
                      </div>
                      {sheet.secondaryStatusItems.length > 0 && (
                        <div
                          className="mt-2 pt-2 flex flex-wrap items-center justify-between gap-2 text-[11px]"
                          style={{ borderTop: '1.2px solid #000000', color: '#000000' }}
                        >
                          {sheet.secondaryStatusItems.map((it) => (
                            <span key={it.label} className="font-bold">
                              {it.label}: <strong>{it.statusLabel}</strong>
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* جدول الفروق والبواقي (للتعبئة والتغليف) أو جدول التصاليح والهوالك (للتشطيب والمكواة) */}
                    {stageKind === 'packing' ? (() => {
                      const exp = sheet.packagingExpected;
                      const varMat = sheet.packagingVarianceMatrix;
                      const isMulti = exp ? Boolean(exp.is_multi_part) : true;
                      const uWord = isMulti ? 'طقم' : 'قطعة';
                      const pLabelMap: Record<string, string> = {};
                      (exp?.parts || []).forEach((p) => {
                        if (p?.key) pLabelMap[p.key] = toLatinDigits(p.label || p.key);
                      });
                      (varMat?.parts || []).forEach((p) => {
                        if (p?.key && !pLabelMap[p.key]) pLabelMap[p.key] = toLatinDigits(p.label || p.key);
                      });
                      const packSizes =
                        exp?.sizes && exp.sizes.length > 0
                          ? exp.sizes.map(toLatinDigits)
                          : previewSizes;
                      const packColors =
                        exp?.colors && exp.colors.length > 0
                          ? exp.colors.map(toLatinDigits)
                          : previewColors;
                      const packWriteH =
                        packColors.length <= 2
                          ? 34
                          : packColors.length <= 3
                            ? 28
                            : packColors.length <= 5
                              ? 24
                              : 20;

                      const readExp = (col: string, sz: string) => {
                        if (!col || !exp?.cells) return null;
                        const byC =
                          exp.cells[col] ||
                          Object.entries(exp.cells).find(
                            ([k]) => toLatinDigits(k).trim().toLowerCase() === col.toLowerCase()
                          )?.[1];
                        if (!byC) return null;
                        return (
                          byC[sz] ||
                          Object.entries(byC).find(
                            ([k]) => toLatinDigits(k).trim().toLowerCase() === sz.toLowerCase()
                          )?.[1] ||
                          null
                        );
                      };
                      const readVar = (col: string, sz: string) => {
                        if (!col || !varMat?.cells) return null;
                        const byC =
                          varMat.cells[col] ||
                          Object.entries(varMat.cells).find(
                            ([k]) => toLatinDigits(k).trim().toLowerCase() === col.toLowerCase()
                          )?.[1];
                        if (!byC) return null;
                        return (
                          byC[sz] ||
                          Object.entries(byC).find(
                            ([k]) => toLatinDigits(k).trim().toLowerCase() === sz.toLowerCase()
                          )?.[1] ||
                          null
                        );
                      };
                      const fmtLeftStr = (
                        leftMap?: Record<string, number>,
                        fallbackLeft = 0
                      ): string => {
                        const out: string[] = [];
                        if (leftMap) {
                          Object.entries(leftMap).forEach(([pk, val]) => {
                            const n = Math.max(0, Math.round(Number(val) || 0));
                            if (n > 0) out.push(`+${fmtInt(n)} ${pLabelMap[pk] || pk}`);
                          });
                        }
                        if (out.length === 0 && fallbackLeft > 0) {
                          out.push(`+${fmtInt(fallbackLeft)} باقي`);
                        }
                        return out.join('، ');
                      };

                      let hasAnyExp = false;
                      let hasAnyAct = false;
                      const sizeExpS: Record<string, number> = {};
                      const sizeExpL: Record<string, number> = {};
                      const sizeActS: Record<string, number> = {};
                      const sizeActL: Record<string, number> = {};
                      const sizeActD: Record<string, number> = {};
                      packSizes.forEach((sz) => {
                        sizeExpS[sz] = 0;
                        sizeExpL[sz] = 0;
                        sizeActS[sz] = 0;
                        sizeActL[sz] = 0;
                        sizeActD[sz] = 0;
                      });

                      const rowCalcs = packColors.map((col) => {
                        let cExpS = 0;
                        const cExpLMap: Record<string, number> = {};
                        let cActS = 0;
                        const cActLMap: Record<string, number> = {};
                        let cActLFallback = 0;
                        let cActD = 0;
                        let cHasAct = false;

                        const cellData = packSizes.map((sz) => {
                          const ec = readExp(col, sz);
                          const vc = readVar(col, sz);
                          const eSets = Math.max(0, Math.round(Number(ec?.expected_sets) || 0));
                          const eLeftMap = ec?.expected_leftovers || {};
                          const eLeftSum = Math.max(
                            0,
                            Math.round(Number(ec?.total_expected_leftover) || 0)
                          );
                          if (eSets > 0 || eLeftSum > 0) hasAnyExp = true;
                          cExpS += eSets;
                          sizeExpS[sz] += eSets;
                          sizeExpL[sz] += eLeftSum;
                          Object.entries(eLeftMap).forEach(([pk, v]) => {
                            const n = Math.max(0, Math.round(Number(v) || 0));
                            if (n > 0) cExpLMap[pk] = (cExpLMap[pk] || 0) + n;
                          });

                          const hasP = vc !== null && vc.packed_sets !== undefined && vc.packed_sets !== null;
                          const aSets = hasP ? Math.max(0, Math.round(Number(vc?.packed_sets) || 0)) : null;
                          const aLeftMap = vc?.leftovers || {};
                          let aLeftSum = Object.values(aLeftMap).reduce(
                            (acc, v) => acc + Math.max(0, Math.round(Number(v) || 0)),
                            0
                          );
                          const aFallback =
                            aLeftSum === 0 ? Math.max(0, Math.round(Number(vc?.actual_leftover) || 0)) : 0;
                          if (aFallback > 0) {
                            aLeftSum = aFallback;
                            cActLFallback += aFallback;
                          }
                          Object.entries(aLeftMap).forEach(([pk, v]) => {
                            const n = Math.max(0, Math.round(Number(v) || 0));
                            if (n > 0) cActLMap[pk] = (cActLMap[pk] || 0) + n;
                          });
                          const diff = aSets !== null ? aSets - eSets : null;
                          if (aSets !== null || aLeftSum > 0) {
                            hasAnyAct = true;
                            cHasAct = true;
                          }
                          if (aSets !== null) {
                            cActS += aSets;
                            sizeActS[sz] += aSets;
                          }
                          if (aLeftSum > 0) sizeActL[sz] += aLeftSum;
                          if (diff !== null) {
                            cActD += diff;
                            sizeActD[sz] += diff;
                          }
                          return { eSets, eLeftMap, aSets, aLeftMap, aFallback, aLeftSum, diff };
                        });

                        return {
                          col,
                          cellData,
                          cExpS,
                          cExpLMap,
                          cActS,
                          cActLMap,
                          cActLFallback,
                          cActD,
                          cHasAct
                        };
                      });

                      const grandExpS = Object.values(sizeExpS).reduce((a, b) => a + b, 0);
                      const grandExpL = Object.values(sizeExpL).reduce((a, b) => a + b, 0);
                      const grandActS = Object.values(sizeActS).reduce((a, b) => a + b, 0);
                      const grandActL = Object.values(sizeActL).reduce((a, b) => a + b, 0);
                      const grandActD = Object.values(sizeActD).reduce((a, b) => a + b, 0);

                      const fmtExpCell = (sets: number, lMap: Record<string, number>) => {
                        const lTxt = fmtLeftStr(lMap);
                        if (!hasAnyExp && sets === 0 && !lTxt) return '';
                        if (sets === 0 && !lTxt) return '—';
                        return lTxt ? `${fmtInt(sets)} ${uWord} | ${lTxt}` : `${fmtInt(sets)} ${uWord}`;
                      };
                      const fmtActLeftDiff = (
                        lMap: Record<string, number>,
                        fb: number,
                        d: number | null
                      ) => {
                        const parts: string[] = [];
                        const lTxt = fmtLeftStr(lMap, fb);
                        if (lTxt) parts.push(lTxt);
                        if (d !== null && d !== 0) {
                          parts.push(`فرق ${d > 0 ? `+${fmtInt(d)}` : `-${fmtInt(Math.abs(d))}`}`);
                        }
                        return parts.join(' | ');
                      };

                      return (
                        <div className="mb-3 overflow-x-auto">
                          <div
                            className="flex items-center justify-between px-2.5 py-1.5 text-xs font-black"
                            style={{
                              border: '1.5px solid #000000',
                              borderBottom: 'none',
                              backgroundColor: '#ffffff',
                              color: '#000000'
                            }}
                          >
                            <span className="inline-flex items-center gap-2">
                              <span>جدول الفروق والبواقي (المتوقع مقابل الفعلي)</span>
                              {loadingPackingData && (
                                <Loader2 className="w-3.5 h-3.5 animate-spin inline" />
                              )}
                            </span>
                            <span className="tabular-nums">
                              {toLatinDigits(packColors.length)} ألوان ×{' '}
                              {toLatinDigits(packSizes.length)} مقاسات
                            </span>
                          </div>
                          <table
                            className="w-full text-[11px] text-center"
                            style={{
                              borderCollapse: 'collapse',
                              backgroundColor: '#ffffff',
                              color: '#000000'
                            }}
                          >
                            <thead>
                              <tr>
                                <th style={{ border: '1.3px solid #000000', padding: '4px', width: '14%' }}>
                                  اللون
                                </th>
                                <th style={{ border: '1.3px solid #000000', padding: '4px', width: '13%' }}>
                                  البيان
                                </th>
                                {packSizes.map((sz) => (
                                  <th
                                    key={sz}
                                    className="tabular-nums"
                                    style={{ border: '1.3px solid #000000', padding: '4px' }}
                                  >
                                    {sz.includes('مقاس') ? sz : `مقاس ${sz}`}
                                  </th>
                                ))}
                                <th style={{ border: '1.3px solid #000000', padding: '4px', width: '16%' }}>
                                  إجمالي اللون
                                </th>
                              </tr>
                            </thead>
                            <tbody>
                              {rowCalcs.map((rc, cIdx) => (
                                <React.Fragment key={`${rc.col}-${cIdx}`}>
                                  <tr>
                                    <td
                                      rowSpan={3}
                                      className="font-black"
                                      style={{
                                        border: '1.3px solid #000000',
                                        borderTop: cIdx > 0 ? '2px solid #000000' : '1.3px solid #000000',
                                        padding: '4px'
                                      }}
                                    >
                                      {rc.col || '\u00A0'}
                                    </td>
                                    <td
                                      className="font-black text-[10px]"
                                      style={{
                                        border: '1.3px solid #000000',
                                        borderTop: cIdx > 0 ? '2px solid #000000' : '1.3px solid #000000',
                                        padding: '3px'
                                      }}
                                    >
                                      المتوقع
                                    </td>
                                    {rc.cellData.map((cd, sIdx) => (
                                      <td
                                        key={`exp-${packSizes[sIdx]}`}
                                        className="font-black tabular-nums text-[10px]"
                                        style={{
                                          border: '1.3px solid #000000',
                                          borderTop: cIdx > 0 ? '2px solid #000000' : '1.3px solid #000000',
                                          padding: '3px',
                                          height: '24px'
                                        }}
                                      >
                                        {rc.col ? fmtExpCell(cd.eSets, cd.eLeftMap) : ''}
                                      </td>
                                    ))}
                                    <td
                                      className="font-black tabular-nums text-[10px]"
                                      style={{
                                        border: '1.3px solid #000000',
                                        borderTop: cIdx > 0 ? '2px solid #000000' : '1.3px solid #000000',
                                        padding: '3px',
                                        height: '24px'
                                      }}
                                    >
                                      {rc.col ? fmtExpCell(rc.cExpS, rc.cExpLMap) : ''}
                                    </td>
                                  </tr>
                                  <tr>
                                    <td
                                      className="font-bold text-[10px]"
                                      style={{ border: '1.3px solid #000000', padding: '3px' }}
                                    >
                                      المعبّأ الفعلي
                                    </td>
                                    {rc.cellData.map((cd, sIdx) => (
                                      <td
                                        key={`act-${packSizes[sIdx]}`}
                                        className="font-bold tabular-nums"
                                        style={{
                                          border: '1.3px solid #000000',
                                          height: `${packWriteH}px`
                                        }}
                                      >
                                        {hasAnyAct && cd.aSets !== null ? fmtInt(cd.aSets) : ''}
                                      </td>
                                    ))}
                                    <td
                                      className="font-black tabular-nums"
                                      style={{
                                        border: '1.3px solid #000000',
                                        height: `${packWriteH}px`
                                      }}
                                    >
                                      {rc.cHasAct ? fmtInt(rc.cActS) : ''}
                                    </td>
                                  </tr>
                                  <tr>
                                    <td
                                      className="font-bold text-[10px]"
                                      style={{ border: '1.3px solid #000000', padding: '3px' }}
                                    >
                                      البواقي / الفروق
                                    </td>
                                    {rc.cellData.map((cd, sIdx) => (
                                      <td
                                        key={`left-${packSizes[sIdx]}`}
                                        className="font-bold tabular-nums text-[10px]"
                                        style={{
                                          border: '1.3px solid #000000',
                                          height: `${packWriteH}px`
                                        }}
                                      >
                                        {hasAnyAct && (cd.aLeftSum > 0 || (cd.diff !== null && cd.diff !== 0))
                                          ? fmtActLeftDiff(cd.aLeftMap, cd.aFallback, cd.diff)
                                          : ''}
                                      </td>
                                    ))}
                                    <td
                                      className="font-black tabular-nums text-[10px]"
                                      style={{
                                        border: '1.3px solid #000000',
                                        height: `${packWriteH}px`
                                      }}
                                    >
                                      {rc.cHasAct
                                        ? fmtActLeftDiff(rc.cActLMap, rc.cActLFallback, rc.cActD)
                                        : ''}
                                    </td>
                                  </tr>
                                </React.Fragment>
                              ))}
                            </tbody>
                            <tfoot>
                              <tr>
                                <td
                                  colSpan={2}
                                  className="font-black text-right px-2"
                                  style={{ border: '1.5px solid #000000', height: '26px' }}
                                >
                                  إجمالي الأطقم المتوقعة
                                </td>
                                {packSizes.map((sz) => (
                                  <td
                                    key={`f-exp-${sz}`}
                                    className="font-black tabular-nums text-[10px]"
                                    style={{ border: '1.5px solid #000000', height: '26px' }}
                                  >
                                    {hasAnyExp
                                      ? `${fmtInt(sizeExpS[sz])}${sizeExpL[sz] > 0 ? ` (+${fmtInt(sizeExpL[sz])})` : ''}`
                                      : ''}
                                  </td>
                                ))}
                                <td
                                  className="font-black tabular-nums text-[10px]"
                                  style={{ border: '1.5px solid #000000', height: '26px' }}
                                >
                                  {hasAnyExp
                                    ? `${fmtInt(grandExpS)} ${uWord}${grandExpL > 0 ? ` | +${fmtInt(grandExpL)} باقي` : ''}`
                                    : ''}
                                </td>
                              </tr>
                              <tr>
                                <td
                                  colSpan={2}
                                  className="font-black text-right px-2"
                                  style={{ border: '1.5px solid #000000', height: '26px' }}
                                >
                                  إجمالي الأطقم المعبأة فعلياً
                                </td>
                                {packSizes.map((sz) => (
                                  <td
                                    key={`f-act-${sz}`}
                                    className="font-black tabular-nums"
                                    style={{ border: '1.5px solid #000000', height: '26px' }}
                                  >
                                    {hasAnyAct ? fmtInt(sizeActS[sz]) : ''}
                                  </td>
                                ))}
                                <td
                                  className="font-black tabular-nums"
                                  style={{ border: '1.5px solid #000000', height: '26px' }}
                                >
                                  {hasAnyAct ? `${fmtInt(grandActS)} ${uWord}` : ''}
                                </td>
                              </tr>
                              <tr>
                                <td
                                  colSpan={2}
                                  className="font-black text-right px-2"
                                  style={{ border: '1.8px solid #000000', height: '26px' }}
                                >
                                  إجمالي البواقي / الفروق
                                </td>
                                {packSizes.map((sz) => {
                                  const parts: string[] = [];
                                  if (sizeActL[sz] > 0) parts.push(`+${fmtInt(sizeActL[sz])}`);
                                  if (sizeActD[sz] !== 0) {
                                    parts.push(
                                      `فرق ${sizeActD[sz] > 0 ? `+${fmtInt(sizeActD[sz])}` : `-${fmtInt(Math.abs(sizeActD[sz]))}`}`
                                    );
                                  }
                                  return (
                                    <td
                                      key={`f-left-${sz}`}
                                      className="font-black tabular-nums text-[10px]"
                                      style={{ border: '1.8px solid #000000', height: '26px' }}
                                    >
                                      {hasAnyAct ? parts.join(' | ') || '0' : ''}
                                    </td>
                                  );
                                })}
                                <td
                                  className="font-black tabular-nums text-[10px]"
                                  style={{ border: '1.8px solid #000000', height: '26px' }}
                                >
                                  {hasAnyAct
                                    ? [
                                        grandActL > 0 ? `+${fmtInt(grandActL)} باقي` : '',
                                        grandActD !== 0
                                          ? `فرق ${grandActD > 0 ? `+${fmtInt(grandActD)}` : `-${fmtInt(Math.abs(grandActD))}`}`
                                          : 'فرق 0'
                                      ]
                                        .filter(Boolean)
                                        .join(' | ')
                                    : ''}
                                </td>
                              </tr>
                            </tfoot>
                          </table>
                        </div>
                      );
                    })() : isFinishingOnly ? (
                    <div className="mb-3 overflow-x-auto">
                      <div
                        className="flex items-center justify-between px-2.5 py-1.5 text-xs font-black"
                        style={{
                          border: '1.5px solid #000000',
                          borderBottom: 'none',
                          backgroundColor: '#ffffff',
                          color: '#000000'
                        }}
                      >
                        <span>جدول التصاليح والعواجز</span>
                        <span className="tabular-nums">
                          {toLatinDigits(previewColors.length)}{' '}
                          {previewColors.length === 1 ? 'لون' : 'ألوان'} ×{' '}
                          {toLatinDigits(previewSizes.length)} مقاسات
                        </span>
                      </div>
                      <table
                        className="w-full text-[11px] text-center"
                        style={{
                          borderCollapse: 'collapse',
                          backgroundColor: '#ffffff',
                          color: '#000000'
                        }}
                      >
                        <thead>
                          <tr>
                            <th style={{ border: '1.3px solid #000000', padding: '4px', width: '18%' }}>
                              اللون
                            </th>
                            {previewSizes.map((sz) => (
                              <th
                                key={sz}
                                className="tabular-nums"
                                style={{ border: '1.3px solid #000000', padding: '4px' }}
                              >
                                {sz.includes('مقاس') ? sz : `مقاس ${sz}`}
                              </th>
                            ))}
                            <th style={{ border: '1.3px solid #000000', padding: '4px', width: '14%' }}>
                              إجمالي اللون
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {previewColors.map((col, cIdx) => {
                            const colRepairsTotal = previewSizes.reduce(
                              (sum, sz) => sum + readDefVal(col, sz, 'repairs'),
                              0
                            );
                            return (
                              <tr key={`${col}-${cIdx}`}>
                                <td
                                  className="font-black"
                                  style={{
                                    border: '1.3px solid #000000',
                                    borderTop: cIdx > 0 ? '1.8px solid #000000' : '1.3px solid #000000',
                                    padding: '4px'
                                  }}
                                >
                                  {col || '\u00A0'}
                                </td>
                                {previewSizes.map((sz) => {
                                  const v = readDefVal(col, sz, 'repairs');
                                  return (
                                    <td
                                      key={`rep-${sz}`}
                                      className="font-bold tabular-nums text-[12px]"
                                      style={{
                                        border: '1.3px solid #000000',
                                        borderTop: cIdx > 0 ? '1.8px solid #000000' : '1.3px solid #000000',
                                        height: `${previewRowHeight}px`
                                      }}
                                    >
                                      {hasPreviewDefects && v > 0 ? fmtInt(v) : ''}
                                    </td>
                                  );
                                })}
                                <td
                                  className="font-black tabular-nums text-[12px]"
                                  style={{
                                    border: '1.3px solid #000000',
                                    borderTop: cIdx > 0 ? '1.8px solid #000000' : '1.3px solid #000000',
                                    height: `${previewRowHeight}px`
                                  }}
                                >
                                  {hasPreviewDefects ? fmtInt(colRepairsTotal) : ''}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                        <tfoot>
                          {[
                            {
                              label: 'إجمالي المقاس — تصاليح',
                              perSize: sizeRepairsSum,
                              grand: grandRepairsSum
                            },
                            {
                              label: 'إجمالي العواجز',
                              perSize: sizeShortageSum,
                              grand: grandShortagesSum
                            }
                          ].map((footRow) => (
                            <tr key={footRow.label}>
                              <td
                                className="font-black text-right px-2"
                                style={{ border: '1.5px solid #000000', height: '26px' }}
                              >
                                {footRow.label}
                              </td>
                              {previewSizes.map((sz) => (
                                <td
                                  key={`${footRow.label}-${sz}`}
                                  className="font-black tabular-nums"
                                  style={{ border: '1.5px solid #000000', height: '26px' }}
                                >
                                  {hasPreviewDefects ? fmtInt(footRow.perSize[sz] || 0) : ''}
                                </td>
                              ))}
                              <td
                                className="font-black tabular-nums"
                                style={{ border: '1.5px solid #000000', height: '26px' }}
                              >
                                {hasPreviewDefects ? fmtInt(footRow.grand) : ''}
                              </td>
                            </tr>
                          ))}
                        </tfoot>
                      </table>
                    </div>
                    ) : (
                    <div className="mb-3 overflow-x-auto">
                      <div
                        className="flex items-center justify-between px-2.5 py-1.5 text-xs font-black"
                        style={{
                          border: '1.5px solid #000000',
                          borderBottom: 'none',
                          backgroundColor: '#ffffff',
                          color: '#000000'
                        }}
                      >
                        <span>جدول التصاليح والهوالك والعواجز</span>
                        <span className="tabular-nums">
                          {previewColors.length} ألوان × {previewSizes.length} مقاسات
                        </span>
                      </div>
                      <table
                        className="w-full text-[11px] text-center"
                        style={{
                          borderCollapse: 'collapse',
                          backgroundColor: '#ffffff',
                          color: '#000000'
                        }}
                      >
                        <thead>
                          <tr>
                            <th style={{ border: '1.3px solid #000000', padding: '4px', width: '16%' }}>
                              اللون
                            </th>
                            <th style={{ border: '1.3px solid #000000', padding: '4px', width: '10%' }}>
                              النوع
                            </th>
                            {previewSizes.map((sz) => (
                              <th
                                key={sz}
                                className="tabular-nums"
                                style={{ border: '1.3px solid #000000', padding: '4px' }}
                              >
                                {sz.includes('مقاس') ? sz : `مقاس ${sz}`}
                              </th>
                            ))}
                            <th style={{ border: '1.3px solid #000000', padding: '4px', width: '13%' }}>
                              إجمالي اللون
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {previewColors.map((col, cIdx) => {
                            const colRepairsTotal = previewSizes.reduce(
                              (sum, sz) => sum + readDefVal(col, sz, 'repairs'),
                              0
                            );
                            const colScrapTotal = previewSizes.reduce(
                              (sum, sz) => sum + readDefVal(col, sz, 'scrap'),
                              0
                            );
                            return (
                              <React.Fragment key={`${col}-${cIdx}`}>
                                <tr>
                                  <td
                                    rowSpan={2}
                                    className="font-black"
                                    style={{ border: '1.3px solid #000000', padding: '4px' }}
                                  >
                                    {col || '\u00A0'}
                                  </td>
                                  <td
                                    className="font-bold"
                                    style={{ border: '1.3px solid #000000', padding: '3px' }}
                                  >
                                    تصاليح
                                  </td>
                                  {previewSizes.map((sz) => {
                                    const v = readDefVal(col, sz, 'repairs');
                                    return (
                                      <td
                                        key={`rep-${sz}`}
                                        className="font-bold tabular-nums"
                                        style={{
                                          border: '1.3px solid #000000',
                                          height: `${previewRowHeight}px`
                                        }}
                                      >
                                        {hasPreviewDefects && v > 0 ? fmtInt(v) : ''}
                                      </td>
                                    );
                                  })}
                                  <td
                                    className="font-black tabular-nums"
                                    style={{
                                      border: '1.3px solid #000000',
                                      height: `${previewRowHeight}px`
                                    }}
                                  >
                                    {hasPreviewDefects ? fmtInt(colRepairsTotal) : ''}
                                  </td>
                                </tr>
                                <tr>
                                  <td
                                    className="font-bold"
                                    style={{ border: '1.3px solid #000000', padding: '3px' }}
                                  >
                                    هالك
                                  </td>
                                  {previewSizes.map((sz) => {
                                    const v = readDefVal(col, sz, 'scrap');
                                    return (
                                      <td
                                        key={`def-${sz}`}
                                        className="font-bold tabular-nums"
                                        style={{
                                          border: '1.3px solid #000000',
                                          height: `${previewRowHeight}px`
                                        }}
                                      >
                                        {hasPreviewDefects && v > 0 ? fmtInt(v) : ''}
                                      </td>
                                    );
                                  })}
                                  <td
                                    className="font-black tabular-nums"
                                    style={{
                                      border: '1.3px solid #000000',
                                      height: `${previewRowHeight}px`
                                    }}
                                  >
                                    {hasPreviewDefects ? fmtInt(colScrapTotal) : ''}
                                  </td>
                                </tr>
                              </React.Fragment>
                            );
                          })}
                        </tbody>
                        <tfoot>
                          {[
                            {
                              label: 'إجمالي المقاس — تصاليح',
                              perSize: sizeRepairsSum,
                              grand: grandRepairsSum
                            },
                            {
                              label: 'إجمالي المقاس — هالك',
                              perSize: sizeScrapSum,
                              grand: grandScrapSum
                            },
                            {
                              label: 'إجمالي العواجز',
                              perSize: sizeShortageSum,
                              grand: grandShortagesSum
                            }
                          ].map((footRow) => (
                            <tr key={footRow.label}>
                              <td
                                colSpan={2}
                                className="font-black text-right px-2"
                                style={{ border: '1.5px solid #000000', height: '26px' }}
                              >
                                {footRow.label}
                              </td>
                              {previewSizes.map((sz) => (
                                <td
                                  key={`${footRow.label}-${sz}`}
                                  className="font-black tabular-nums"
                                  style={{ border: '1.5px solid #000000', height: '26px' }}
                                >
                                  {hasPreviewDefects ? fmtInt(footRow.perSize[sz] || 0) : ''}
                                </td>
                              ))}
                              <td
                                className="font-black tabular-nums"
                                style={{ border: '1.5px solid #000000', height: '26px' }}
                              >
                                {hasPreviewDefects ? fmtInt(footRow.grand) : ''}
                              </td>
                            </tr>
                          ))}
                        </tfoot>
                      </table>
                    </div>
                    )}

                    {/* ملاحظات + توقيعات */}
                    <div
                      className="rounded-lg p-2.5 mb-3"
                      style={{ border: '1.5px solid #000000', backgroundColor: '#ffffff' }}
                    >
                      <div className="text-[11px] font-black mb-1" style={{ color: '#000000' }}>
                        ملاحظات
                      </div>
                      <div style={{ borderBottom: '1px dashed #000000', height: '18px' }} />
                      <div style={{ borderBottom: '1px dashed #000000', height: '18px' }} />
                    </div>

                    <div className="grid grid-cols-3 gap-3 text-center text-[11px] font-black">
                      {stageCopy.signatures.map((sig) => (
                        <div
                          key={sig}
                          className="rounded-lg p-2 flex flex-col justify-between min-h-[58px]"
                          style={{ border: '1.5px solid #000000', backgroundColor: '#ffffff', color: '#000000' }}
                        >
                          <span>{sig}</span>
                          <div style={{ borderTop: '1px dashed #000000', marginTop: '24px' }} />
                        </div>
                      ))}
                    </div>
                  </div>

                  {idx < activeUnits.length - 1 && (
                    <div className="text-center text-[11px] font-black text-slate-400 dark:text-[#9aa0a6]">
                      — فاصل صفحة الطباعة —
                    </div>
                  )}
                </React.Fragment>
              );
            })}
          </div>
        </div>
      </div>

      {cropTarget && (
        <ImageCropperModal
          imageUrl={model.image}
          pieceLabel={cropTarget.pieceLabel}
          initialCrop={crops[cropTarget.key] || null}
          onApply={(region) =>
            setCrops((prev) => ({
              ...prev,
              [cropTarget.key]: region
            }))
          }
          onReset={() =>
            setCrops((prev) => {
              const next = { ...prev };
              delete next[cropTarget.key];
              return next;
            })
          }
          onClose={() => setCropTarget(null)}
        />
      )}
    </>
  );
};
