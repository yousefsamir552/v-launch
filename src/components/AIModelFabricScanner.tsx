import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Loader2,
  Sparkles,
  X,
  XCircle
} from 'lucide-react';
import { api } from '../api/client';
import type {
  AiFabricScanPartType,
  AiScannedFabricItem,
  AiStatusResponse,
  FabricIntendedPart,
  GarmentPart
} from '../types';
import { toLatinDigits } from '../utils/latinDigits';

export interface AiMatchedFabricSelection {
  fabric_id: string;
  fabric_name: string;
  fabric_unit: string;
  fabric_color_id: string;
  fabric_color_code: string;
  fabric_color_name: string;
  fabric_color_hex: string;
  available_stock: number;
  intended_part: FabricIntendedPart;
  part_type: AiFabricScanPartType;
  color_ar: string;
  outfit_index: number;
}

/**
 * Maps AI `intended_part` / `part_type` to a concrete `GarmentPart` supported by
 * a model's active parts list (e.g. `shirt`, `pants`, `jacket`, or `single`).
 */
export function resolveGarmentPartFromAi(
  intendedPart: FabricIntendedPart,
  partType: AiFabricScanPartType,
  allowedParts?: GarmentPart[]
): GarmentPart {
  let preferred: GarmentPart = 'shirt';
  if (intendedPart === 'pants' || partType === 'bottom') {
    preferred = 'pants';
  } else if (intendedPart === 'jacket') {
    preferred = 'jacket';
  } else if (partType === 'full') {
    preferred = 'single';
  } else if (intendedPart === 'shirt' || partType === 'top') {
    preferred = 'shirt';
  }

  if (!allowedParts || allowedParts.length === 0) {
    return preferred;
  }
  if (allowedParts.includes(preferred)) {
    return preferred;
  }
  if (preferred === 'jacket' && allowedParts.includes('shirt')) {
    return 'shirt';
  }
  if (preferred === 'shirt' && allowedParts.includes('jacket')) {
    return 'jacket';
  }
  if (preferred === 'single' && allowedParts.includes('shirt')) {
    return 'shirt';
  }
  return allowedParts[0];
}

const PART_TYPE_BADGE: Record<
  AiFabricScanPartType,
  { label: string; className: string }
> = {
  top: {
    label: 'علوي / تيشيرت',
    className:
      'bg-blue-50 dark:bg-blue-950/40 text-blue-800 dark:text-blue-300 border-blue-200 dark:border-blue-800/60'
  },
  bottom: {
    label: 'سفلي / بنطلون',
    className:
      'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800/60'
  },
  full: {
    label: 'قطعة كاملة',
    className:
      'bg-violet-50 dark:bg-violet-950/40 text-violet-800 dark:text-violet-300 border-violet-200 dark:border-violet-800/60'
  },
  other: {
    label: 'عام / غير محدد',
    className:
      'bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#c4c7c5] border-slate-200 dark:border-[#3c4043]'
  }
};

function getPartBadgeMeta(item: AiScannedFabricItem): { label: string; className: string } {
  if (item.part_type === 'top' && item.intended_part === 'jacket') {
    return {
      label: 'علوي / جاكيت',
      className:
        'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
    };
  }
  return PART_TYPE_BADGE[item.part_type] || PART_TYPE_BADGE.other;
}

interface AIModelFabricScannerProps {
  /** Newly selected image file (takes priority over modelId if both exist). */
  imageFile?: File | null;
  /** Saved model ID for scanning an existing model image without re-uploading. */
  modelId?: string | null;
  /** Whether a scannable image is currently present. */
  hasImage: boolean;
  /** Disable triggering scan (e.g. while uploading or saving). */
  disabled?: boolean;
  /** Optional custom button label override. */
  buttonLabel?: string;
  /** Called when the user clicks "اعتماد وملء الأقمشة" with checked matched rows. */
  onApplySelection: (selected: AiMatchedFabricSelection[]) => void;
}

export const AIModelFabricScanner: React.FC<AIModelFabricScannerProps> = ({
  imageFile,
  modelId,
  hasImage,
  disabled = false,
  buttonLabel = 'قراءة أكواد الأقمشة بالـ AI ✨',
  onApplySelection
}) => {
  const [aiStatus, setAiStatus] = useState<AiStatusResponse | null>(null);
  const [statusLoading, setStatusLoading] = useState<boolean>(true);
  const [scanning, setScanning] = useState<boolean>(false);
  const [scanError, setScanError] = useState<string>('');
  const [scanItems, setScanItems] = useState<AiScannedFabricItem[] | null>(null);
  const [checkedKeys, setCheckedKeys] = useState<Record<string, boolean>>({});

  useEffect(() => {
    let active = true;
    setStatusLoading(true);
    api
      .getAiStatus()
      .then((res) => {
        if (active) setAiStatus(res);
      })
      .catch(() => {
        if (active) setAiStatus(null);
      })
      .finally(() => {
        if (active) setStatusLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  // Reset stale review box whenever image source changes.
  useEffect(() => {
    setScanItems(null);
    setScanError('');
    setCheckedKeys({});
  }, [imageFile, modelId]);

  const itemKey = (item: AiScannedFabricItem, idx: number) =>
    `${item.fabric_color_id || item.normalized_code}-${idx}`;

  const handleScan = async () => {
    if (scanning || disabled || !hasImage || !aiStatus?.ready) return;
    if (!imageFile && !modelId) {
      setScanError('يرجى رفع صورة الموديل أولاً قبل المسح.');
      return;
    }

    setScanning(true);
    setScanError('');
    setScanItems(null);
    try {
      const res = await api.scanModelFabrics(
        imageFile ? { imageFile } : { modelId: modelId || '' }
      );
      const list = Array.isArray(res.items) ? res.items : [];
      setScanItems(list);
      const initialChecked: Record<string, boolean> = {};
      list.forEach((item, idx) => {
        initialChecked[itemKey(item, idx)] = Boolean(item.matched && item.fabric_color_id);
      });
      setCheckedKeys(initialChecked);
    } catch (err: any) {
      setScanError(err?.message || 'تعذر قراءة أكواد الأقمشة من الصورة.');
    } finally {
      setScanning(false);
    }
  };

  const selectedMatchedItems = useMemo<AiMatchedFabricSelection[]>(() => {
    if (!scanItems) return [];
    const out: AiMatchedFabricSelection[] = [];
    scanItems.forEach((item, idx) => {
      const key = itemKey(item, idx);
      if (
        checkedKeys[key] &&
        item.matched &&
        item.fabric_id &&
        item.fabric_color_id
      ) {
        out.push({
          fabric_id: item.fabric_id,
          fabric_name: item.fabric_name || '',
          fabric_unit: item.fabric_unit || 'كيلو',
          fabric_color_id: item.fabric_color_id,
          fabric_color_code: toLatinDigits(item.fabric_color_code || item.normalized_code),
          fabric_color_name: item.fabric_color_name || '',
          fabric_color_hex: item.fabric_color_hex || '#64748b',
          available_stock: Number(item.available_stock || 0),
          intended_part: item.intended_part || 'all',
          part_type: item.part_type || 'other',
          color_ar: item.color_ar || '',
          outfit_index: item.outfit_index || idx + 1
        });
      }
    });
    return out;
  }, [scanItems, checkedKeys]);

  const matchedCount = useMemo(
    () => (scanItems ? scanItems.filter((i) => i.matched).length : 0),
    [scanItems]
  );
  const unmatchedCount = useMemo(
    () => (scanItems ? scanItems.filter((i) => !i.matched).length : 0),
    [scanItems]
  );

  const isReady = Boolean(aiStatus?.ready);
  const unavailableHint = !aiStatus
    ? 'خدمة الذكاء الاصطناعي غير متاحة حالياً'
    : !aiStatus.configured
      ? 'مفتاح Gemini AI غير مضاف في السيرفر'
      : 'ميزات الذكاء الاصطناعي معطّلة من الإعدادات';

  const handleApply = () => {
    if (selectedMatchedItems.length === 0) return;
    onApplySelection(selectedMatchedItems);
    setScanItems(null);
    setCheckedKeys({});
  };

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={handleScan}
          disabled={statusLoading || !isReady || !hasImage || scanning || disabled}
          title={!isReady ? unavailableHint : !hasImage ? 'ارفع صورة الموديل أولاً' : buttonLabel}
          className={`inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-xl text-xs font-black transition shadow-2xs border ${
            isReady && hasImage && !disabled
              ? 'bg-gradient-to-l from-violet-600 to-indigo-600 hover:from-violet-700 hover:to-indigo-700 text-white border-violet-500/40 cursor-pointer'
              : 'bg-slate-100 dark:bg-[#28292c] text-slate-400 dark:text-[#8e918f] border-slate-200 dark:border-[#3c4043] cursor-not-allowed'
          }`}
        >
          {scanning ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
          ) : (
            <Sparkles className="w-3.5 h-3.5 shrink-0" />
          )}
          <span>
            {scanning ? 'جارٍ قراءة أكواد الأقمشة من الصورة...' : buttonLabel}
          </span>
        </button>

        {!statusLoading && !isReady && (
          <span className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6]">
            {unavailableHint}
          </span>
        )}
      </div>

      {scanError && (
        <div
          role="alert"
          className="rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 px-3 py-2 flex items-start justify-between gap-2 text-xs font-bold text-rose-700 dark:text-rose-300"
        >
          <div className="flex items-start gap-2">
            <XCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{scanError}</span>
          </div>
          <button
            type="button"
            onClick={() => setScanError('')}
            className="p-0.5 rounded hover:bg-rose-200/50 dark:hover:bg-rose-900/50 cursor-pointer"
            aria-label="إغلاق رسالة الخطأ"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* AI Review Box */}
      {scanItems !== null && (
        <div className="rounded-2xl bg-violet-50/60 dark:bg-[#222328] border border-violet-200 dark:border-violet-800/60 p-3.5 space-y-3 animate-in fade-in duration-150">
          <div className="flex items-start justify-between gap-2 border-b border-violet-200/70 dark:border-[#3c4043] pb-2.5">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-xs font-black text-violet-950 dark:text-violet-200">
                <Sparkles className="w-3.5 h-3.5 text-violet-600 dark:text-violet-400 shrink-0" />
                <span>نتائج قراءة أكواد الأقمشة (مراجعة قبل التعبئة)</span>
              </div>
              <p className="text-[11px] font-bold text-slate-600 dark:text-[#c4c7c5] mt-0.5">
                إجمالي المكتشف:{' '}
                <span className="font-mono font-black text-slate-900 dark:text-[#e3e3e3]">
                  {toLatinDigits(scanItems.length)}
                </span>{' '}
                • مطابق بالمخزن:{' '}
                <span className="font-mono font-black text-emerald-700 dark:text-emerald-400">
                  {toLatinDigits(matchedCount)}
                </span>
                {unmatchedCount > 0 && (
                  <>
                    {' '}
                    • غير مسجل:{' '}
                    <span className="font-mono font-black text-amber-700 dark:text-amber-400">
                      {toLatinDigits(unmatchedCount)}
                    </span>
                  </>
                )}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setScanItems(null)}
              className="p-1 rounded-full text-slate-400 hover:text-slate-600 dark:hover:text-[#e3e3e3] hover:bg-white/70 dark:hover:bg-[#28292c] cursor-pointer shrink-0"
              aria-label="إغلاق معاينة الذكاء الاصطناعي"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {scanItems.length === 0 ? (
            <div className="py-3 text-center text-xs font-bold text-slate-500 dark:text-[#c4c7c5]">
              لم يتم اكتشاف أي أكواد أقمشة مكتوبة بجانب القطع في هذه الصورة.
            </div>
          ) : (
            <div className="space-y-2 max-h-64 overflow-y-auto pe-0.5">
              {scanItems.map((item, idx) => {
                const key = itemKey(item, idx);
                const isChecked = Boolean(checkedKeys[key]);
                const partMeta = getPartBadgeMeta(item);
                const codeLabel = toLatinDigits(item.normalized_code || item.detected_code);

                return (
                  <label
                    key={key}
                    className={`flex items-start gap-2.5 rounded-xl border p-2.5 transition ${
                      item.matched
                        ? isChecked
                          ? 'bg-white dark:bg-[#1e1f20] border-emerald-300 dark:border-emerald-700/70 cursor-pointer'
                          : 'bg-white/70 dark:bg-[#1e1f20]/60 border-slate-200 dark:border-[#3c4043] opacity-75 cursor-pointer'
                        : 'bg-amber-50/70 dark:bg-amber-950/25 border-amber-200 dark:border-amber-800/50 cursor-not-allowed'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={isChecked}
                      disabled={!item.matched}
                      onChange={(e) =>
                        setCheckedKeys((prev) => ({ ...prev, [key]: e.target.checked }))
                      }
                      className="mt-1 w-4 h-4 accent-emerald-600 rounded shrink-0 cursor-pointer disabled:cursor-not-allowed"
                    />

                    <div className="flex-1 min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {item.matched && item.fabric_color_hex && (
                          <span
                            className="w-3.5 h-3.5 rounded border border-slate-300 dark:border-[#5f6368] shrink-0"
                            style={{ backgroundColor: item.fabric_color_hex }}
                          />
                        )}
                        <span
                          dir="ltr"
                          className="px-2 py-0.5 rounded-md bg-slate-900 dark:bg-[#28292c] text-white dark:text-[#e3e3e3] font-mono text-[11px] font-black tracking-wide"
                        >
                          {codeLabel}
                        </span>
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded-full border text-[10px] font-black ${partMeta.className}`}
                        >
                          {partMeta.label}
                        </span>
                        {item.color_ar && (
                          <span className="text-[11px] font-bold text-slate-600 dark:text-[#c4c7c5]">
                            ({item.color_ar})
                          </span>
                        )}
                        <span className="ms-auto">
                          {item.matched ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60 text-[10px] font-black">
                              <CheckCircle2 className="w-3 h-3 shrink-0" />
                              <span>مطابق بالمخزن</span>
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-800/60 text-[10px] font-black">
                              <AlertTriangle className="w-3 h-3 shrink-0" />
                              <span>غير مسجل بالمخزن</span>
                            </span>
                          )}
                        </span>
                      </div>

                      {item.matched ? (
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-bold text-slate-700 dark:text-[#c4c7c5]">
                          <span className="truncate">
                            {item.fabric_name}
                            {item.fabric_color_name ? ` — ${item.fabric_color_name}` : ''}
                          </span>
                          <span className="text-[10px] font-black text-emerald-700 dark:text-emerald-400 tabular-nums shrink-0">
                            المتاح:{' '}
                            <span dir="ltr" className="font-mono">
                              {toLatinDigits(item.available_stock ?? 0)}
                            </span>{' '}
                            {item.fabric_unit || 'كيلو'}
                          </span>
                        </div>
                      ) : (
                        <p className="text-[10.5px] font-bold text-amber-800 dark:text-amber-300">
                          {item.warning || 'الكود غير مسجل في مخزن الأقمشة'}
                        </p>
                      )}
                    </div>
                  </label>
                );
              })}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-violet-200/70 dark:border-[#3c4043]">
            <button
              type="button"
              onClick={handleApply}
              disabled={selectedMatchedItems.length === 0}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-full bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 disabled:cursor-not-allowed text-white text-xs font-black shadow-xs transition cursor-pointer"
            >
              <Check className="w-3.5 h-3.5" />
              <span>
                اعتماد وملء الأقمشة ({toLatinDigits(selectedMatchedItems.length)})
              </span>
            </button>
            <button
              type="button"
              onClick={() => setScanItems(null)}
              className="px-3.5 py-1.5 rounded-full bg-white dark:bg-[#28292c] hover:bg-slate-100 dark:hover:bg-[#323438] border border-slate-200 dark:border-[#3c4043] text-slate-600 dark:text-[#c4c7c5] text-xs font-bold transition cursor-pointer"
            >
              إلغاء المعاينة
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
