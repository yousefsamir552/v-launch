import React, { useEffect, useMemo, useState } from 'react';
import { ClipboardList, Crop as CropIcon, Printer, RotateCcw, X } from 'lucide-react';
import { useApp } from '../context/AppContext';
import {
  FinishingRecord,
  GarmentPart,
  getPartLabel,
  ImageCropRegion,
  Model
} from '../types';
import { formatLatinDate, toLatinDigits } from '../utils/latinDigits';
import {
  FinishingWorkOrderOptions,
  printFinishingWorkOrders
} from '../utils/printFinishingWorkOrder';
import { printFinishingProductionLogSheet } from '../utils/printFinishingProductionLogSheet';
import { resolveSewingWorkshopsForPrint } from '../utils/printFacilityResolver';
import { isImageLogo } from '../utils/printShared';
import { CroppedImage, ImageCropperModal } from './ImageCropperModal';

export interface FinishingPrintModalProps {
  model: Model;
  /** Optional pre-selected FinishingRecord to focus on initially. */
  initialRecord?: FinishingRecord | null;
  /** Optional pre-selected part key ('shirt' | 'pants' | 'jacket' | 'single' | custom part_type). */
  initialPart?: string | null;
  onClose: () => void;
}

interface FinishingSheetUnit {
  key: string;
  pieceLabel: string;
  garmentPart?: GarmentPart;
  record: FinishingRecord | null;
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
  imageUrl: string;
  crop: ImageCropRegion | null;
  siteName: string;
  logo: string;
}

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
  initialRecord = null,
  initialPart = null,
  onClose
}) => {
  const {
    finishingRecords,
    sewingDispatches,
    qcRecords,
    sizeDefs,
    globalSettings,
    getModelParts,
    getModelSizeList,
    getModelColorList
  } = useApp();

  const modelFinishingRecords = useMemo(
    () => finishingRecords.filter((r) => r.model_id === model.id),
    [finishingRecords, model.id]
  );

  const units: FinishingSheetUnit[] = useMemo(() => {
    if (modelFinishingRecords.length > 0) {
      return modelFinishingRecords.map((rec) => ({
        key: rec.id || rec.part_type,
        pieceLabel: rec.piece_label || getPartLabel(normalizeToGarmentPart(rec.part_type) || 'shirt'),
        garmentPart: normalizeToGarmentPart(rec.part_type) || normalizeToGarmentPart(rec.piece_label),
        record: rec
      }));
    }
    const parts = getModelParts(model.id);
    const fallbackParts: GarmentPart[] = parts.length > 0 ? parts : ['shirt'];
    return fallbackParts.map((part) => ({
      key: part,
      pieceLabel: getPartLabel(part),
      garmentPart: part,
      record: null
    }));
  }, [modelFinishingRecords, getModelParts, model.id]);

  const initialTabKey = useMemo(() => {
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
          u.garmentPart === initialPart
      );
      if (match) return match.key;
    }
    return units.length === 1 ? units[0].key : 'all';
  }, [initialRecord, initialPart, units]);

  const [tab, setTab] = useState<string>(initialTabKey);
  const [crops, setCrops] = useState<Record<string, ImageCropRegion>>({});
  const [cropTarget, setCropTarget] = useState<FinishingSheetUnit | null>(null);

  useEffect(() => {
    setCrops({});
    setCropTarget(null);
    setTab(initialTabKey);
  }, [model.id, initialTabKey]);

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
    const fromRec = safePos(unit.record?.pieces_count);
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
      safePos(model.count_after_sewing) ||
      safePos(model.total_cut_pieces) ||
      safePos(model.target_cut_quantity)
    );
  };

  const buildSheet = (unit: FinishingSheetUnit): BuiltFinishingSheet => {
    const rec = unit.record;
    const sizes = getModelSizeList(model.id);
    const colorsByPart = getModelColorList(model.id, unit.garmentPart);
    const colors = colorsByPart.length > 0 ? colorsByPart : getModelColorList(model.id);

    const sewingWorkshopName =
      String(rec?.sewing_workshop_name || '').trim() ||
      resolveSewingWorkshopsForPrint({
        model,
        sewingDispatches,
        part: unit.garmentPart,
        routingGroupId: rec?.routing_group_id ?? null,
        routingPieceId: rec?.routing_piece_id ?? null,
        pieceLabel: unit.pieceLabel
      }) ||
      '—';

    return {
      unitKey: unit.key,
      modelCode: model.model_code,
      modelType: model.model_type || 'غير محدد',
      pieceLabel: unit.pieceLabel,
      sizeCategoryName:
        sizeDefs.find((d) => d.id === model.size_category_id)?.name || '—',
      piecesCount: resolveUnitPiecesCount(unit),
      finishingWorkshopName: String(rec?.vendor_name || '').trim() || '—',
      entryDate: rec?.entry_date ? toLatinDigits(rec.entry_date) : formatLatinDate(new Date()),
      expectedExitDate: rec?.expected_exit_date ? toLatinDigits(rec.expected_exit_date) : '—',
      sizes,
      sewingWorkshopName,
      colors,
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
                  أمر تشغيل ورشة تشطيب — موديل {toLatinDigits(model.model_code)}
                </h3>
                <p className="text-xs text-slate-500 dark:text-[#9aa0a6]">
                  معاينة وطباعة أمر تشغيل التشطيب على صفحة A4 واحدة بالأبيض والأسود الصريح مع إمكانية قص الصورة.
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
                title="طباعة استمارة تسجيل إنتاج عمال التشطيب الفارغة (A4)"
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
                            قسم التشطيب
                          </div>
                        </div>
                      </div>

                      <div className="text-center flex-1 min-w-[200px]">
                        <h4 className="text-base sm:text-lg font-black leading-snug" style={{ color: '#000000' }}>
                          أمر تشغيل ورشة تشطيب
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

                    {/* صورة الموديل الكبيرة + أدوات القص */}
                    <div className="mb-3">
                      <div
                        className="relative w-full h-[320px] sm:h-[380px] rounded-lg p-2 flex items-center justify-center overflow-hidden"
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
                          { k: 'العدد المسلم للورشة', v: `${fmtInt(sheet.piecesCount)} قطعة`, strong: true },
                          { k: 'ورشة / جهة التشطيب', v: sheet.finishingWorkshopName },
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
                            اسم ورشة المكن / الخياطة
                          </span>
                          <span className="font-black text-[13px]" style={{ color: '#000000' }}>
                            {sheet.sewingWorkshopName}
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* جدول التصاليح والهوالك والعواجز */}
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
                          {previewColors.map((col, cIdx) => (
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
                                {previewSizes.map((sz) => (
                                  <td
                                    key={`rep-${sz}`}
                                    style={{ border: '1.3px solid #000000', height: '22px' }}
                                  />
                                ))}
                                <td style={{ border: '1.3px solid #000000', height: '22px' }} />
                              </tr>
                              <tr>
                                <td
                                  className="font-bold"
                                  style={{ border: '1.3px solid #000000', padding: '3px' }}
                                >
                                  هالك
                                </td>
                                {previewSizes.map((sz) => (
                                  <td
                                    key={`def-${sz}`}
                                    style={{ border: '1.3px solid #000000', height: '22px' }}
                                  />
                                ))}
                                <td style={{ border: '1.3px solid #000000', height: '22px' }} />
                              </tr>
                            </React.Fragment>
                          ))}
                        </tbody>
                        <tfoot>
                          {[
                            'إجمالي المقاس — تصاليح',
                            'إجمالي المقاس — هالك',
                            'إجمالي العواجز'
                          ].map((footLabel) => (
                            <tr key={footLabel}>
                              <td
                                colSpan={2}
                                className="font-black text-right px-2"
                                style={{ border: '1.5px solid #000000', height: '24px' }}
                              >
                                {footLabel}
                              </td>
                              {previewSizes.map((sz) => (
                                <td
                                  key={`${footLabel}-${sz}`}
                                  style={{ border: '1.5px solid #000000', height: '24px' }}
                                />
                              ))}
                              <td style={{ border: '1.5px solid #000000', height: '24px' }} />
                            </tr>
                          ))}
                        </tfoot>
                      </table>
                    </div>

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
                      {['مسؤول ورشة التشطيب', 'مسؤول الفرز والكنترول', 'مدير الإنتاج'].map((sig) => (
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
