import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Clock, PackageX, ShieldAlert, X } from 'lucide-react';
import { toLatinDigits } from '../utils/latinDigits';

export interface AccessoriesGateSummaryItem {
  name: string;
  code?: string;
  unit?: string;
  target_type?: string;
  required: number;
  issued: number;
  is_issued: boolean;
}

export interface AccessoriesGateModalData {
  modelId: string;
  modelCode: string;
  detail?: string;
  accessoriesSummary: AccessoriesGateSummaryItem[];
}

interface AccessoriesReadinessGateModalProps {
  data: AccessoriesGateModalData | null;
  submitting?: boolean;
  onCancel: () => void;
  onConfirmOverride: (params: { confirmModelCode: string; overrideReason: string }) => void;
}

export const AccessoriesReadinessGateModal: React.FC<AccessoriesReadinessGateModalProps> = ({
  data,
  submitting = false,
  onCancel,
  onConfirmOverride
}) => {
  const [typedCode, setTypedCode] = useState('');
  const [reason, setReason] = useState('');

  useEffect(() => {
    setTypedCode('');
    setReason('');
  }, [data?.modelId, data?.modelCode]);

  if (!data) return null;

  const expectedNorm = toLatinDigits(data.modelCode || '').trim().toLowerCase();
  const typedNorm = toLatinDigits(typedCode).trim().toLowerCase();
  const codeMatches = Boolean(expectedNorm) && typedNorm === expectedNorm;

  const issuedCount = data.accessoriesSummary.filter((a) => a.is_issued).length;
  const totalCount = data.accessoriesSummary.length;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!codeMatches || submitting) return;
    onConfirmOverride({
      confirmModelCode: toLatinDigits(typedCode).trim(),
      overrideReason: reason.trim()
    });
  };

  return (
    <div
      className="fixed inset-0 z-[70] bg-black/70 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4"
      dir="rtl"
      onClick={onCancel}
    >
      <div
        className="w-full max-w-lg rounded-2xl bg-white dark:bg-[#1e1f20] border border-amber-300 dark:border-amber-500/50 shadow-2xl overflow-hidden flex flex-col max-h-[90vh] animate-in fade-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 bg-amber-50 dark:bg-[#28292c] border-b border-amber-200 dark:border-[#3c4043] flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-amber-100 dark:bg-amber-950/60 border border-amber-300 dark:border-amber-600/50 text-amber-700 dark:text-amber-300 flex items-center justify-center shrink-0">
              <ShieldAlert className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm sm:text-base font-black text-slate-900 dark:text-[#e3e3e3]">
                تنبيه جاهزية الإكسسوارات قبل المكن
              </h3>
              <p className="text-xs font-bold text-amber-800 dark:text-amber-300 truncate">
                إكسسوارات الموديل <span dir="ltr" className="font-mono">{toLatinDigits(data.modelCode)}</span> لم يتم تأكيد جاهزيتها للمكن بعد.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="w-8 h-8 rounded-full bg-white/80 dark:bg-[#1e1f20] hover:bg-slate-200 dark:hover:bg-[#3c4043] text-slate-700 dark:text-[#e3e3e3] flex items-center justify-center shrink-0 cursor-pointer transition"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <form onSubmit={handleSubmit} className="p-5 overflow-y-auto space-y-4">
          {/* Accessories Summary List */}
          <div className="rounded-xl bg-slate-50 dark:bg-[#131314] border border-slate-200 dark:border-[#3c4043] p-3 space-y-2.5">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-black text-slate-800 dark:text-[#e3e3e3]">
                ملخص إكسسوارات الموديل
              </span>
              <span className="px-2 py-0.5 rounded-full bg-white dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] text-[11px] font-black text-slate-700 dark:text-[#e3e3e3] tabular-nums">
                {totalCount > 0
                  ? `تم صرف ${toLatinDigits(issuedCount)} من ${toLatinDigits(totalCount)}`
                  : 'لا توجد إكسسوارات مسجلة'}
              </span>
            </div>

            {totalCount === 0 ? (
              <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-[#9aa0a6] py-2">
                <PackageX className="w-4 h-4 shrink-0" />
                <span>لا توجد إكسسوارات مسجلة لهذا الموديل في الخطة بعد، ولم يتم تأكيد الجاهزية يدوياً.</span>
              </div>
            ) : (
              <div className="max-h-44 overflow-y-auto divide-y divide-slate-200/70 dark:divide-[#3c4043]/70">
                {data.accessoriesSummary.map((acc, idx) => (
                  <div
                    key={`${acc.name}-${idx}`}
                    className="py-1.5 flex items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="font-bold text-slate-800 dark:text-[#e3e3e3] truncate">
                        {acc.name}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-[#9aa0a6] tabular-nums">
                        المطلوب: {toLatinDigits(Number(acc.required || 0).toLocaleString('en-US'))}
                        {' • '}
                        المصروف: {toLatinDigits(Number(acc.issued || 0).toLocaleString('en-US'))}
                        {acc.unit ? ` ${acc.unit}` : ''}
                      </p>
                    </div>
                    {acc.is_issued ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-700/60 text-[10px] font-black shrink-0">
                        <CheckCircle2 className="w-3 h-3" />
                        <span>مصروف</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-700/60 text-[10px] font-black shrink-0">
                        <Clock className="w-3 h-3" />
                        <span>غير مصروف</span>
                      </span>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Explicit Confirmation Code Input */}
          <div className="space-y-1.5">
            <label className="block text-xs font-black text-slate-800 dark:text-[#e3e3e3]">
              للدخول للمكن رغم ذلك، اكتب رقم الموديل (
              <span dir="ltr" className="font-mono text-amber-700 dark:text-amber-300">
                {toLatinDigits(data.modelCode)}
              </span>
              )
            </label>
            <input
              type="text"
              value={typedCode}
              onChange={(e) => setTypedCode(e.target.value)}
              placeholder={`اكتب ${toLatinDigits(data.modelCode)} للتأكيد...`}
              autoFocus
              dir="ltr"
              className={`w-full px-3.5 py-2.5 rounded-xl bg-white dark:bg-[#28292c] border text-sm font-mono font-black text-slate-900 dark:text-[#e3e3e3] outline-none transition ${
                typedCode.trim()
                  ? codeMatches
                    ? 'border-emerald-500 ring-2 ring-emerald-500/20'
                    : 'border-rose-400 ring-2 ring-rose-500/15'
                  : 'border-slate-300 dark:border-[#3c4043] focus:border-amber-500 dark:focus:border-[#8ab4f8]'
              }`}
            />
          </div>

          {/* Optional Reason */}
          <div className="space-y-1.5">
            <label className="block text-xs font-bold text-slate-600 dark:text-[#9aa0a6]">
              سبب الدخول بدون تأكيد - اختياري
            </label>
            <input
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={300}
              placeholder="مثال: الإكسسوارات في الطريق وتمت الموافقة الشفهية..."
              className="w-full px-3.5 py-2 rounded-xl bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-xs font-bold text-slate-800 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#9aa0a6] outline-none focus:border-amber-500 dark:focus:border-[#8ab4f8]"
            />
          </div>

          <div className="rounded-xl bg-amber-50/80 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-700/50 px-3 py-2 flex items-start gap-2 text-[11px] font-bold text-amber-900 dark:text-amber-200">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
            <span>
              سيتم تسجيل هذا التجاوز في سجل المراقبة (AuditLog) وإرسال تنبيه فوري للمسؤولين، وستظهر شارة تحذير على التشغيلة في قسم المكن حتى يتم تأكيد جاهزية الإكسسوارات.
            </span>
          </div>

          {/* Actions */}
          <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-200 dark:border-[#3c4043]">
            <button
              type="button"
              onClick={onCancel}
              disabled={submitting}
              className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#3c4043] text-slate-700 dark:text-[#e3e3e3] text-xs font-extrabold transition cursor-pointer"
            >
              إلغاء
            </button>
            <button
              type="submit"
              disabled={!codeMatches || submitting}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 disabled:bg-slate-300 dark:disabled:bg-[#28292c] disabled:text-slate-500 dark:disabled:text-[#9aa0a6] text-white text-xs font-black shadow-sm transition cursor-pointer disabled:cursor-not-allowed"
            >
              <AlertTriangle className="w-4 h-4" />
              <span>
                {submitting
                  ? 'جاري التنفيذ...'
                  : 'دخول المكن رغم عدم تأكيد الإكسسوارات'}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
