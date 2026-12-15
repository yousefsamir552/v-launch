import React, { useEffect, useState } from 'react';
import { Crop as CropIcon, ImageOff, Printer, RotateCcw, X } from 'lucide-react';
import { GarmentPart, ImageCropRegion, getPartLabel } from '../types';
import { CroppedImage, ImageCropperModal } from './ImageCropperModal';
import {
  ManualCountSheetPart,
  QCWorkerMatrixPart,
  normalizeQcBannerStageLabel,
  printManualCountSheet,
  printQCWorkerMatrixSheet
} from '../utils/printManualCountSheet';

import type { SubBrandPrintIdentity } from '../utils/printShared';

export type QCPrintPreviewConfig =
  | {
      mode: 'manual';
      siteName?: string;
      logo?: string;
      subBrand?: SubBrandPrintIdentity | null;
      imageUrl?: string;
      modelId?: string | number;
      modelCode: string;
      modelType?: string;
      stageLabel: string;
      sizes: string[];
      parts: ManualCountSheetPart[];
      inspectorName?: string;
      notes?: string;
      printshopName?: string;
      sewingWorkshopName?: string;
      facilityLabel?: string;
      facilityName?: string;
    }
  | {
      mode: 'worker_matrix';
      siteName?: string;
      logo?: string;
      subBrand?: SubBrandPrintIdentity | null;
      imageUrl?: string;
      modelId?: string | number;
      modelCode: string;
      modelType?: string;
      stageLabel: string;
      sizes: string[];
      parts: QCWorkerMatrixPart[];
      notes?: string;
      printshopName?: string;
      sewingWorkshopName?: string;
      facilityLabel?: string;
      facilityName?: string;
    };

interface QCPrintPreviewModalProps {
  config: QCPrintPreviewConfig;
  onClose: () => void;
}

export const QCPrintPreviewModal: React.FC<QCPrintPreviewModalProps> = ({ config, onClose }) => {
  const [crop, setCrop] = useState<ImageCropRegion | null>(null);
  const [cropOpen, setCropOpen] = useState(false);

  useEffect(() => {
    setCrop(null);
    setCropOpen(false);
  }, [config.modelCode, config.stageLabel, config.mode]);

  const bannerLabel = normalizeQcBannerStageLabel(config.stageLabel);
  const partsSummary = config.parts.map((p) => getPartLabel(p.key as GarmentPart)).join(' + ');
  const hasImage = Boolean(config.imageUrl && String(config.imageUrl).trim());
  const isManual = config.mode === 'manual';

  const handleConfirmPrint = () => {
    if (config.mode === 'manual') {
      printManualCountSheet({
        ...config,
        imageCrop: crop
      });
    } else {
      printQCWorkerMatrixSheet({
        ...config,
        imageCrop: crop
      });
    }
    onClose();
  };

  return (
    <>
      <div
        className="fixed inset-0 z-[60] bg-slate-900/60 dark:bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4"
        onClick={onClose}
      >
        <div
          className="bg-white dark:bg-slate-900 rounded-2xl w-[95vw] sm:w-full max-w-2xl shadow-2xl border border-slate-200 dark:border-slate-800 flex flex-col max-h-[90vh] overflow-hidden animate-in fade-in zoom-in-95 duration-150"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Header (Modal Chrome) */}
          <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/80 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 rounded-xl bg-indigo-600 text-white flex items-center justify-center shrink-0">
                <Printer className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <h3 className="font-black text-slate-900 dark:text-slate-100 text-base truncate">
                  {isManual ? 'معاينة ورقة الجرد اليدوي (فارغة)' : 'معاينة ورقة مصفوفة الفرز للعامل'}
                </h3>
                <p className="text-[11px] text-slate-600 dark:text-slate-400">
                  يمكنك قص جزء محدد من صورة الموديل (مثلاً التيشرت أو البنطلون فقط) قبل الطباعة في صفحة A4 واحدة.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="w-8 h-8 rounded-full bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 flex items-center justify-center cursor-pointer shrink-0 transition"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Body (Modal Chrome backdrop wrapping pure-white Print-Protected Paper Sheet) */}
          <div className="p-5 overflow-y-auto bg-slate-100/80 dark:bg-slate-950/70">
            {/* Print-Protected White Paper Sheet — strictly #ffffff with black ink, zero dark: overrides */}
            <div className="rounded-2xl bg-white text-black border border-slate-200 shadow-sm p-4 space-y-4">
              {/* Clean Ink-Saving Stage Banner Preview */}
              <div className="rounded-xl bg-white text-black border-2 border-black px-4 py-3 flex items-center justify-center gap-3">
                <span className="px-2.5 py-0.5 rounded-full bg-white text-black border border-black text-[11px] font-black">
                  مرحلة الفرز والعد
                </span>
                <span className="text-xl font-black tracking-tight text-black">{bannerLabel}</span>
              </div>

              {/* Image + Cropper Controls + Model Summary */}
              <div className="grid grid-cols-1 sm:grid-cols-[180px_1fr] gap-4 items-start bg-white text-black rounded-xl border border-slate-200 p-4">
                <div className="flex flex-col items-center gap-2">
                  <div className="w-40 h-40 rounded-xl bg-white border border-slate-300 overflow-hidden flex items-center justify-center p-1.5">
                    {hasImage ? (
                      <CroppedImage
                        src={config.imageUrl!}
                        alt={config.modelCode}
                        crop={crop}
                        className="w-full h-full object-contain"
                      />
                    ) : (
                      <div className="flex flex-col items-center gap-1 text-slate-400 text-xs font-bold">
                        <ImageOff className="w-6 h-6 text-slate-300" />
                        <span>بدون صورة</span>
                      </div>
                    )}
                  </div>

                  {hasImage && (
                    <div className="flex flex-wrap items-center justify-center gap-1.5 w-full">
                      <button
                        type="button"
                        onClick={() => setCropOpen(true)}
                        className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-black transition cursor-pointer"
                      >
                        <CropIcon className="w-3.5 h-3.5" />
                        <span>{crop ? 'تعديل القص' : 'قص الصورة'}</span>
                      </button>
                      {crop && (
                        <button
                          type="button"
                          onClick={() => setCrop(null)}
                          className="inline-flex items-center justify-center p-1.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white transition cursor-pointer"
                          title="إعادة تعيين الصورة الأصلية"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  )}
                </div>

                <div className="space-y-2.5 text-xs text-black">
                  <div className="grid grid-cols-2 gap-2">
                    <div className="rounded-xl bg-white border border-slate-200 p-2.5">
                      <span className="text-[10px] font-bold text-slate-500 block">كود الموديل</span>
                      <strong className="text-sm font-black text-black">{config.modelCode}</strong>
                    </div>
                    <div className="rounded-xl bg-white border border-slate-200 p-2.5">
                      <span className="text-[10px] font-bold text-slate-500 block">نوع الموديل</span>
                      <strong className="text-sm font-black text-black">
                        {config.modelType || '—'}
                      </strong>
                    </div>
                  </div>

                  <div className="rounded-xl bg-white border border-slate-200 p-2.5 space-y-1">
                    <span className="text-[10px] font-bold text-slate-500 block">القطع المشمولة بالورقة</span>
                    <strong className="text-xs font-black text-black">{partsSummary || '—'}</strong>
                  </div>

                  {(config.facilityName || config.printshopName || config.sewingWorkshopName) && (
                    <div className="rounded-xl bg-white border border-black p-2.5 space-y-0.5">
                      <span className="text-[10px] font-bold text-slate-600 block">
                        {config.facilityLabel || (config.printshopName ? 'المطبعة' : 'ورشة المكن')}
                      </span>
                      <strong className="text-xs font-black text-black">
                        {config.facilityName || config.printshopName || config.sewingWorkshopName}
                      </strong>
                    </div>
                  )}

                  <div className="rounded-xl bg-white border border-slate-200 p-2.5 space-y-1.5">
                    <span className="text-[10px] font-bold text-slate-500 block">
                      المقاسات ({config.sizes.length})
                    </span>
                    <div className="flex flex-wrap gap-1">
                      {(config.sizes.length > 0 ? config.sizes : ['S', 'M', 'L', 'XL']).map((sz) => (
                        <span
                          key={sz}
                          className="px-2 py-0.5 rounded-md bg-white text-black border border-slate-400 font-mono font-bold text-[11px]"
                        >
                          {sz}
                        </span>
                      ))}
                    </div>
                  </div>

                  {crop && (
                    <p className="text-[11px] font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl px-3 py-1.5">
                      ✂️ تم تطبيق قص مؤقت للصورة — سيظهر الجزء المقصوص بوضوح على الورقة المطبوعة (دون تغيير صورة الموديل الأصلية).
                    </p>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Footer (Modal Chrome) */}
          <div className="px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/80 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold transition cursor-pointer"
            >
              إلغاء
            </button>
            <button
              type="button"
              onClick={handleConfirmPrint}
              className="inline-flex items-center gap-2 px-5 py-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-700 text-xs font-black shadow-sm transition cursor-pointer"
            >
              <Printer className="w-4 h-4" />
              <span>طباعة / حفظ PDF (صفحة A4 واحدة)</span>
            </button>
          </div>
        </div>
      </div>

      {cropOpen && hasImage && (
        <ImageCropperModal
          imageUrl={config.imageUrl!}
          pieceLabel={`${config.modelCode} — ${partsSummary || bannerLabel}`}
          initialCrop={crop}
          onApply={(region) => {
            setCrop(region);
            setCropOpen(false);
          }}
          onReset={() => setCrop(null)}
          onClose={() => setCropOpen(false)}
        />
      )}
    </>
  );
};
