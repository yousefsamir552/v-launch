import React, { useState } from 'react';
import { AlertTriangle, CheckCircle2, Clock, PackageCheck, RotateCcw } from 'lucide-react';
import { Model, ModelAccessory } from '../types';
import { toLatinDigits } from '../utils/latinDigits';

interface AccessoriesReadinessBannerProps {
  model: Model;
  accessories: ModelAccessory[];
  canConfirm: boolean;
  onToggle: (modelId: string, ready: boolean) => Promise<unknown>;
  compact?: boolean;
}

const formatIsoShort = (iso?: string | null): string => {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return toLatinDigits(String(iso).slice(0, 16));
    return toLatinDigits(
      d.toLocaleString('ar-EG-u-nu-latn', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
      })
    );
  } catch {
    return toLatinDigits(String(iso).slice(0, 16));
  }
};

export const AccessoriesReadinessBanner: React.FC<AccessoriesReadinessBannerProps> = ({
  model,
  accessories,
  canConfirm,
  onToggle,
  compact = false
}) => {
  const [busy, setBusy] = useState(false);

  const isReady = Boolean(model.accessories_ready_for_sewing);
  const wasOverridden =
    Boolean(model.entered_sewing_without_accessories_confirmation) && !isReady;
  const totalCount = accessories.length;
  const issuedCount = accessories.filter((a) => Boolean(a.is_issued)).length;

  const summaryText =
    totalCount > 0
      ? `تم صرف ${toLatinDigits(issuedCount)} من ${toLatinDigits(totalCount)} إكسسوار`
      : 'لا توجد إكسسوارات مسجلة لهذا الموديل';

  const handleToggle = async (nextReady: boolean) => {
    if (busy || !canConfirm) return;
    setBusy(true);
    try {
      await onToggle(model.id, nextReady);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className={`rounded-xl border p-3.5 transition ${
        isReady
          ? 'bg-emerald-50/80 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-700/60'
          : wasOverridden
          ? 'bg-amber-50/90 dark:bg-amber-950/35 border-amber-300 dark:border-amber-600/70'
          : 'bg-amber-50/60 dark:bg-[#28292c] border-amber-200 dark:border-[#3c4043]'
      }`}
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            {isReady ? (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-600 text-white text-xs font-black">
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>✓ تم تأكيد جاهزية الإكسسوارات للمكن</span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-600/60 text-xs font-black">
                <Clock className="w-3.5 h-3.5" />
                <span>بانتظار تأكيد جاهزية الإكسسوارات</span>
              </span>
            )}
            <span className="text-xs font-extrabold text-slate-600 dark:text-[#9aa0a6]">
              {summaryText}
            </span>
          </div>

          {isReady && (model.accessories_ready_confirmed_by || model.accessories_ready_confirmed_at) && (
            <p className="text-[11px] font-bold text-emerald-800 dark:text-emerald-300">
              بواسطة {model.accessories_ready_confirmed_by || 'مستخدم النظام'}
              {model.accessories_ready_confirmed_at
                ? ` — ${formatIsoShort(model.accessories_ready_confirmed_at)}`
                : ''}
            </p>
          )}

          {wasOverridden && (
            <p className="text-[11px] font-bold text-amber-900 dark:text-amber-300 flex items-center gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
              <span>
                دخل المكن بدون تأكيد الإكسسوارات بواسطة{' '}
                <strong>{model.sewing_accessories_override_by || 'مستخدم'}</strong>
                {model.sewing_accessories_override_reason
                  ? ` — السبب: ${model.sewing_accessories_override_reason}`
                  : ''}
              </span>
            </p>
          )}
        </div>

        {canConfirm && (
          <div className="shrink-0">
            {isReady ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => handleToggle(false)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white dark:bg-[#1e1f20] hover:bg-rose-50 dark:hover:bg-rose-950/40 text-slate-700 dark:text-[#e3e3e3] hover:text-rose-700 dark:hover:text-rose-300 border border-slate-300 dark:border-[#3c4043] text-xs font-bold transition cursor-pointer disabled:opacity-60"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>{busy ? 'جاري التحديث...' : 'إلغاء التأكيد'}</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={() => handleToggle(true)}
                className={`inline-flex items-center gap-1.5 px-3.5 ${
                  compact ? 'py-1.5' : 'py-2'
                } rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black shadow-sm transition cursor-pointer disabled:opacity-60`}
              >
                <PackageCheck className="w-4 h-4" />
                <span>{busy ? 'جاري التأكيد...' : 'تأكيد جاهزية الإكسسوارات للمكن'}</span>
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
