import React from 'react';
import { RotateCcw, X, Loader2 } from 'lucide-react';
import { useModalBackHandler } from '../utils/mobileBackNav';

interface ResetNavLayoutModalProps {
  isOpen: boolean;
  isBusy?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export const ResetNavLayoutModal: React.FC<ResetNavLayoutModalProps> = ({
  isOpen,
  isBusy = false,
  onCancel,
  onConfirm
}) => {
  useModalBackHandler(isOpen, () => {
    if (!isBusy) onCancel();
  });

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[110] bg-slate-900/60 dark:bg-black/75 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={() => {
        if (!isBusy) onCancel();
      }}
      dir="rtl"
    >
      <div
        className="w-full max-w-md bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-slate-200/80 dark:border-[#3c4043] bg-slate-50/70 dark:bg-[#28292c] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-amber-100 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800/60 text-amber-700 dark:text-amber-300 flex items-center justify-center shrink-0">
              <RotateCcw className="w-4 h-4" />
            </div>
            <h3 className="text-sm font-black text-slate-900 dark:text-[#e3e3e3] truncate">
              إعادة إلى الشكل الأصلي
            </h3>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={isBusy}
            aria-label="إغلاق"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:text-[#9aa0a6] dark:hover:text-[#e3e3e3] hover:bg-slate-200/60 dark:hover:bg-[#323438] transition cursor-pointer disabled:opacity-50"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <p className="text-xs sm:text-sm font-semibold text-slate-700 dark:text-[#c4c7c5] leading-relaxed">
            هل تريد إعادة ترتيب ومجموعات كروت التنقل والقائمة إلى التوزيع الافتراضي الأصلي للمصنع؟
          </p>
          <p className="text-[11px] text-slate-500 dark:text-[#9aa0a6] bg-slate-50 dark:bg-[#28292c] border border-slate-200/80 dark:border-[#3c4043] rounded-xl px-3.5 py-2.5 leading-relaxed">
            سيتم مسح جميع التخصيصات اليدوية لمجموعات وترتيب كروت التنقل واستعادة التوزيع الرسمي لجميع أقسام المصنع فوراً.
          </p>

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onCancel}
              disabled={isBusy}
              className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] text-xs font-bold transition cursor-pointer disabled:opacity-50"
            >
              إلغاء
            </button>
            <button
              type="button"
              onClick={onConfirm}
              disabled={isBusy}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-black shadow-xs transition cursor-pointer disabled:opacity-60"
            >
              {isBusy ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <RotateCcw className="w-3.5 h-3.5" />
              )}
              <span>نعم، إعادة للأصل</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
