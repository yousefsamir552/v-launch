import React, { useMemo } from 'react';
import { AlertTriangle, CheckCircle2, Image as ImageIcon, Scissors, X } from 'lucide-react';
import type {
  DesignModel,
  Fabric,
  FabricColor,
  GarmentPart,
  ModelRequirement,
  Supplier
} from '../types';
import { PART_EMOJI, getPartLabel } from '../types';
import { toLatinDigits } from '../utils/latinDigits';
import { useModalBackHandler } from '../utils/mobileBackNav';
import {
  getContrastTextForHex,
  getFabricPartMismatchWarning,
  resolveFabricColorSupplierName
} from '../utils/fabricMismatch';
import { getOriginalImageUrl, hasRealImageUrl } from '../utils/mediaUrl';

interface FabricIssueReviewModalProps {
  isOpen: boolean;
  model: DesignModel;
  requirements: ModelRequirement[];
  reqQuantities: Record<string, number>;
  fabricColors: FabricColor[];
  fabrics: Fabric[];
  suppliers: Supplier[];
  normalizePartKey: (value?: string | null) => GarmentPart;
  onClose: () => void;
  onConfirm: () => void;
}

interface ReviewColorItem {
  req: ModelRequirement;
  partKey: GarmentPart;
  color?: FabricColor;
  fabric?: Fabric;
  supplierName: string;
  qty: number;
  unit: string;
  mismatchWarning: string | null;
}

const PART_STRIP_TITLES: Record<GarmentPart, string> = {
  shirt: 'ألوان التيشيرت / القطعة العلوية',
  pants: 'ألوان البنطلون / القطعة السفلية',
  jacket: 'ألوان الجاكيت / السويتشيرت',
  single: 'ألوان القماش المختارة'
};

function formatQtyLatin(qty: number): string {
  const num = Math.round((Number(qty) || 0) * 1000) / 1000;
  return toLatinDigits(num.toLocaleString('en-US', { maximumFractionDigits: 3 }));
}

const ColorStripSection: React.FC<{
  partKey: GarmentPart;
  items: ReviewColorItem[];
  position: 'top' | 'bottom' | 'extra';
}> = ({ partKey, items, position }) => {
  if (items.length === 0) return null;
  const totalQty = items.reduce((sum, item) => sum + item.qty, 0);
  const unitLabel = items[0]?.unit || 'كيلو';

  return (
    <div
      className={`${
        position === 'top'
          ? 'border-b border-slate-200 dark:border-[#3c4043]'
          : 'border-t border-slate-200 dark:border-[#3c4043]'
      }`}
    >
      {/* Micro-header above the colored strip */}
      <div className="px-3.5 py-2 bg-slate-100/95 dark:bg-[#28292c] flex items-center justify-between gap-2 text-[11px] font-black text-slate-800 dark:text-[#e3e3e3]">
        <span className="flex items-center gap-1.5 min-w-0 truncate">
          <span>{PART_EMOJI[partKey]}</span>
          <span className="truncate">{PART_STRIP_TITLES[partKey]}</span>
          <span className="px-1.5 py-0.5 rounded-full bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] text-[10px] font-mono tabular-nums text-slate-700 dark:text-[#c4c7c5] shrink-0">
            {toLatinDigits(items.length)}
          </span>
        </span>
        <span className="font-mono text-[11px] font-black text-indigo-700 dark:text-[#8ab4f8] tabular-nums shrink-0">
          الإجمالي: {formatQtyLatin(totalQty)} {unitLabel}
        </span>
      </div>

      {/* Equal-width horizontal color cells matching model image width */}
      <div
        className="grid w-full"
        style={{
          gridTemplateColumns: `repeat(${Math.min(items.length, 6)}, minmax(0, 1fr))`
        }}
      >
        {items.map((item, idx) => {
          const hex = item.color?.hex_code || '#64748b';
          const contrast = getContrastTextForHex(hex);
          const colorCode = toLatinDigits(item.color?.color_code || '—');
          const colorName = item.color?.color_name || '';
          const fabricName = item.fabric?.name || 'خامة غير معروفة';

          return (
            <div
              key={item.req.id}
              className="px-2 sm:px-3 py-3 sm:py-3.5 flex flex-col items-center justify-center text-center gap-1 min-w-0 transition"
              style={{
                backgroundColor: hex,
                color: contrast.textColor,
                borderInlineStart: idx > 0 ? `1px solid ${contrast.borderColor}` : undefined
              }}
            >
              <span className="font-mono font-black text-sm sm:text-base leading-tight tracking-tight break-all">
                {colorCode}
              </span>
              <span
                className="text-[10.5px] sm:text-[11px] font-bold leading-snug line-clamp-2 max-w-full"
                style={{ color: contrast.subTextColor }}
              >
                {colorName ? `${colorName} • ${fabricName}` : fabricName}
              </span>
              <span
                className="mt-0.5 px-2 py-0.5 rounded-full font-mono text-[10.5px] sm:text-[11px] font-black tabular-nums leading-tight"
                style={{
                  backgroundColor: contrast.pillBg,
                  color: contrast.textColor,
                  border: `1px solid ${contrast.borderColor}`
                }}
              >
                {formatQtyLatin(item.qty)} {item.unit}
              </span>
              {item.mismatchWarning && (
                <span className="mt-0.5 inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-300 text-amber-950 text-[9.5px] font-black shadow-2xs">
                  <AlertTriangle className="w-3 h-3 shrink-0" />
                  <span>تطعيم؟</span>
                </span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};

/**
 * شاشة المراجعة البصرية للألوان قبل «صرف القماش والتوجيه للقص»:
 * - شريط علوي بنفس عرض صورة الموديل يعرض ألوان التيشيرت/القطعة العلوية.
 * - صورة الموديل كبيرة وواضحة في المنتصف.
 * - شريط سفلي بنفس عرض صورة الموديل يعرض ألوان البنطلون/القطعة السفلية.
 * - شرائط إضافية للجاكيت أو القطع الأخرى إن وُجدت، وتنبيه أصفر واضح عند أي تعارض خامة/قطعة.
 */
export const FabricIssueReviewModal: React.FC<FabricIssueReviewModalProps> = ({
  isOpen,
  model,
  requirements,
  reqQuantities,
  fabricColors,
  fabrics,
  suppliers,
  normalizePartKey,
  onClose,
  onConfirm
}) => {
  useModalBackHandler(isOpen, onClose);

  const reviewData = useMemo(() => {
    const enriched: ReviewColorItem[] = requirements
      .map((req) => {
        const qty = Number(reqQuantities[req.id] ?? req.planned_quantity ?? 0) || 0;
        const partKey = normalizePartKey(req.part_name);
        const color = fabricColors.find((c) => c.id === req.color_id);
        const fabric = fabrics.find((f) => f.id === color?.fabric_id);
        const supplierName = resolveFabricColorSupplierName(color, fabric, suppliers);
        const unit = fabric?.unit || 'كيلو';
        const mismatchWarning = getFabricPartMismatchWarning(fabric, partKey);
        return {
          req,
          partKey,
          color,
          fabric,
          supplierName,
          qty,
          unit,
          mismatchWarning
        };
      })
      .filter((item) => item.qty > 0);

    const shirtItems = enriched.filter((i) => i.partKey === 'shirt');
    const pantsItems = enriched.filter((i) => i.partKey === 'pants');
    const jacketItems = enriched.filter((i) => i.partKey === 'jacket');
    const singleItems = enriched.filter((i) => i.partKey === 'single');
    const mismatchItems = enriched.filter((i) => Boolean(i.mismatchWarning));
    const grandTotalQty = enriched.reduce((sum, i) => sum + i.qty, 0);

    return {
      enriched,
      shirtItems,
      pantsItems,
      jacketItems,
      singleItems,
      mismatchItems,
      grandTotalQty
    };
  }, [requirements, reqQuantities, fabricColors, fabrics, suppliers, normalizePartKey]);

  if (!isOpen) return null;

  const modelImgUrl = hasRealImageUrl(model.image) ? getOriginalImageUrl(model.image) : '';
  const hasTopParts = reviewData.shirtItems.length > 0 || reviewData.jacketItems.length > 0;
  const showSingleOnTop = !hasTopParts && reviewData.singleItems.length > 0;
  const showSingleOnBottom = hasTopParts && reviewData.singleItems.length > 0;

  return (
    <div
      className="no-print fixed inset-0 z-[95] bg-slate-900/70 dark:bg-black/80 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4"
      onClick={onClose}
    >
      <div
        dir="rtl"
        onClick={(e) => e.stopPropagation()}
        className="w-[96vw] sm:w-full max-w-2xl max-h-[93vh] flex flex-col overflow-hidden rounded-3xl bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] shadow-2xl animate-in fade-in zoom-in-95 duration-150"
      >
        {/* Modal Header */}
        <div className="px-4 sm:px-6 py-3.5 sm:py-4 border-b border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-10 h-10 rounded-2xl bg-indigo-600 text-white flex items-center justify-center shadow-xs shrink-0">
              <Scissors className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="font-black text-sm sm:text-base text-slate-900 dark:text-[#e3e3e3] truncate">
                مراجعة ألوان القماش قبل الصرف للقص
              </h3>
              <p className="text-[11px] font-bold text-slate-500 dark:text-[#9aa0a6] truncate">
                موديل{' '}
                <strong className="font-mono text-indigo-700 dark:text-[#8ab4f8]">
                  {toLatinDigits(model.model_code)}
                </strong>{' '}
                • المستهدف: {toLatinDigits(model.target_cut_quantity || 0)} قطعة • إجمالي القماش:{' '}
                <strong className="font-mono text-slate-800 dark:text-[#e3e3e3]">
                  {formatQtyLatin(reviewData.grandTotalQty)}
                </strong>{' '}
                {reviewData.enriched[0]?.unit || 'كيلو'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق نافذة المراجعة"
            className="p-2 rounded-full text-slate-400 hover:text-slate-700 dark:hover:text-[#e3e3e3] hover:bg-slate-200/70 dark:hover:bg-[#333539] transition cursor-pointer shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Visual Body */}
        <div className="flex-1 min-h-0 overflow-y-auto p-3.5 sm:p-5 space-y-4">
          {/* Unified Visual Frame: Top Strip -> Model Image -> Bottom Strip (exact same width) */}
          <div className="rounded-2xl overflow-hidden border-2 border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] shadow-xs">
            {/* TOP STRIP(S): Shirt / Jacket / Single */}
            <ColorStripSection
              partKey="shirt"
              items={reviewData.shirtItems}
              position="top"
            />
            {reviewData.jacketItems.length > 0 && (
              <ColorStripSection
                partKey="jacket"
                items={reviewData.jacketItems}
                position="top"
              />
            )}
            {showSingleOnTop && (
              <ColorStripSection
                partKey="single"
                items={reviewData.singleItems}
                position="top"
              />
            )}

            {/* CENTER: Full-Width Clear Model Image */}
            <div className="w-full bg-slate-50 dark:bg-[#131314] flex items-center justify-center p-2 sm:p-3">
              {modelImgUrl ? (
                <img
                  src={modelImgUrl}
                  alt={`موديل ${model.model_code}`}
                  className="w-full max-h-[280px] sm:max-h-[360px] object-contain rounded-xl bg-white dark:bg-[#1e1f20]"
                />
              ) : (
                <div className="w-full py-12 flex flex-col items-center justify-center gap-2 text-slate-400 dark:text-[#9aa0a6]">
                  <ImageIcon className="w-10 h-10 opacity-60" />
                  <span className="text-xs font-bold">
                    لا توجد صورة مرفقة لموديل {toLatinDigits(model.model_code)}
                  </span>
                </div>
              )}
            </div>

            {/* BOTTOM STRIP: Pants (and Single if combined) */}
            <ColorStripSection
              partKey="pants"
              items={reviewData.pantsItems}
              position="bottom"
            />
            {showSingleOnBottom && (
              <ColorStripSection
                partKey="single"
                items={reviewData.singleItems}
                position="extra"
              />
            )}
          </div>

          {/* Soft Mismatch Warning Box inside Review Modal */}
          {reviewData.mismatchItems.length > 0 && (
            <div className="rounded-2xl border-2 border-amber-300 dark:border-amber-700/80 bg-amber-50 dark:bg-amber-950/35 p-3.5 sm:p-4 space-y-2">
              <div className="flex items-center gap-2 text-amber-900 dark:text-amber-200 font-black text-xs sm:text-sm">
                <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                <span>تنبيه مراجعة — خامات مصنّفة لقطعة مختلفة ({toLatinDigits(reviewData.mismatchItems.length)})</span>
              </div>
              <ul className="space-y-1.5 text-[11.5px] font-bold text-amber-900/90 dark:text-amber-200/90 leading-relaxed">
                {reviewData.mismatchItems.map((item) => (
                  <li key={item.req.id} className="flex items-start gap-2">
                    <span
                      className="w-3.5 h-3.5 rounded-sm border border-amber-400 shrink-0 mt-0.5"
                      style={{ backgroundColor: item.color?.hex_code || '#64748b' }}
                    />
                    <span>
                      <strong className="font-mono">{toLatinDigits(item.color?.color_code || '')}</strong>{' '}
                      ({getPartLabel(item.partKey)}): {item.mismatchWarning}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Inventory Deduction Note */}
          <div className="rounded-xl bg-blue-50/80 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-800/60 px-3.5 py-2.5 text-[11.5px] font-bold text-blue-900 dark:text-blue-200 leading-relaxed">
            عند التأكيد سيتم خصم الكميات الموضحة أعلاه من المخزون الفعلي الكلي للقماش وتوجيه الموديل مباشرة إلى قسم القص.
          </div>
        </div>

        {/* Sticky Footer Actions */}
        <div className="px-4 sm:px-6 py-3.5 border-t border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-end gap-2.5 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-5 py-2.5 rounded-xl bg-white dark:bg-[#1e1f20] hover:bg-slate-100 dark:hover:bg-[#333539] text-slate-700 dark:text-[#e3e3e3] border border-slate-300 dark:border-[#3c4043] text-xs font-extrabold transition cursor-pointer text-center"
          >
            رجوع للتعديل
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="px-6 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-black shadow-md shadow-emerald-600/20 transition flex items-center justify-center gap-2 cursor-pointer"
          >
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>تأكيد وصرف القماش للقص</span>
          </button>
        </div>
      </div>
    </div>
  );
};
