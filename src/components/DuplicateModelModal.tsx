import React, { useEffect, useState } from 'react';
import { Copy, X, CheckCircle2, Layers, Sparkles, Ruler, AlertCircle } from 'lucide-react';
import { api } from '../api/client';
import { useApp } from '../context/AppContext';
import { DuplicateModelResponse, DesignModel } from '../types';
import { toLatinDigits } from '../utils/latinDigits';
import { useModalBackHandler } from '../utils/mobileBackNav';

interface DuplicateModelModalProps {
  sourceModel: DesignModel | null;
  onClose: () => void;
  onDuplicated?: (newModel: DuplicateModelResponse) => void;
}

export const DuplicateModelModal: React.FC<DuplicateModelModalProps> = ({
  sourceModel,
  onClose,
  onDuplicated
}) => {
  const { refreshState, addFlashMessage } = useApp();
  const [newCode, setNewCode] = useState('');
  const [copyFabrics, setCopyFabrics] = useState(true);
  const [copyAccessories, setCopyAccessories] = useState(true);
  const [copySizes, setCopySizes] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useModalBackHandler(Boolean(sourceModel), onClose);

  useEffect(() => {
    if (sourceModel) {
      setNewCode(`${toLatinDigits(sourceModel.model_code || '')}-V2`);
      setCopyFabrics(true);
      setCopyAccessories(true);
      setCopySizes(true);
      setError(null);
    }
  }, [sourceModel]);

  if (!sourceModel) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanCode = toLatinDigits(newCode).trim().toUpperCase();
    if (!cleanCode) {
      setError('يرجى إدخال كود الموديل الجديد');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const created = await api.duplicateModel(sourceModel.id, {
        new_model_code: cleanCode,
        copy_fabrics: copyFabrics,
        copy_accessories: copyAccessories,
        copy_sizes: copySizes
      });
      await refreshState();
      addFlashMessage(
        `تم نسخ الموديل (${toLatinDigits(sourceModel.model_code)}) إلى موديل جديد (${toLatinDigits(created.model_code)}) في مرحلة التصميم بنجاح 📋`,
        'success'
      );
      onClose();
      onDuplicated?.(created);
    } catch (err: any) {
      setError(err?.message || 'تعذر نسخ الموديل');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[95] bg-slate-900/60 dark:bg-black/75 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4"
      onClick={onClose}
      dir="rtl"
    >
      <div
        className="w-full max-w-md bg-white dark:bg-[#1e1f20] rounded-3xl shadow-2xl border border-slate-200 dark:border-[#3c4043] overflow-hidden animate-in fade-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 bg-gradient-to-l from-indigo-600 to-violet-700 text-white flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-2xl bg-white/20 flex items-center justify-center shrink-0">
              <Copy className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-black truncate">📋 نسخ كموديل جديد</h3>
              <p className="text-[11px] text-indigo-100 font-semibold truncate">
                النسخ من الموديل: {toLatinDigits(sourceModel.model_code)}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-full bg-white/15 hover:bg-white/25 transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          {error && (
            <div className="p-3 rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-xs font-bold text-rose-700 dark:text-rose-300 flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <div className="space-y-1.5">
            <label className="block text-xs font-black text-slate-700 dark:text-[#e3e3e3]">
              كود الموديل الجديد <span className="text-rose-500">*</span>
            </label>
            <input
              type="text"
              required
              autoFocus
              value={newCode}
              onChange={(e) => setNewCode(toLatinDigits(e.target.value))}
              placeholder="مثال: MOD-502"
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] text-sm font-black font-mono uppercase focus:ring-2 focus:ring-indigo-500 focus:outline-none text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
            />
          </div>

          <div className="space-y-2">
            <div className="text-xs font-black text-slate-700 dark:text-[#e3e3e3]">اختر العناصر المطلوب نسخها:</div>

            <label className="flex items-center justify-between gap-3 p-3 rounded-2xl border border-slate-200 dark:border-[#3c4043] bg-slate-50/70 dark:bg-[#28292c] hover:bg-indigo-50/40 dark:hover:bg-indigo-950/50 transition cursor-pointer">
              <span className="flex items-center gap-2 text-xs font-bold text-slate-800 dark:text-[#e3e3e3]">
                <Layers className="w-4 h-4 text-sky-600 dark:text-sky-400" />
                <span>خطة الأقمشة المخططة (بدون خصم من المخزن)</span>
              </span>
              <input
                type="checkbox"
                checked={copyFabrics}
                onChange={(e) => setCopyFabrics(e.target.checked)}
                className="w-4 h-4 accent-indigo-600 rounded cursor-pointer"
              />
            </label>

            <label className="flex items-center justify-between gap-3 p-3 rounded-2xl border border-slate-200 dark:border-[#3c4043] bg-slate-50/70 dark:bg-[#28292c] hover:bg-indigo-50/40 dark:hover:bg-indigo-950/50 transition cursor-pointer">
              <span className="flex items-center gap-2 text-xs font-bold text-slate-800 dark:text-[#e3e3e3]">
                <Sparkles className="w-4 h-4 text-violet-600 dark:text-violet-400" />
                <span>خطة الإكسسوارات (الكمية المصروفة = 0)</span>
              </span>
              <input
                type="checkbox"
                checked={copyAccessories}
                onChange={(e) => setCopyAccessories(e.target.checked)}
                className="w-4 h-4 accent-indigo-600 rounded cursor-pointer"
              />
            </label>

            <label className="flex items-center justify-between gap-3 p-3 rounded-2xl border border-slate-200 dark:border-[#3c4043] bg-slate-50/70 dark:bg-[#28292c] hover:bg-indigo-50/40 dark:hover:bg-indigo-950/50 transition cursor-pointer">
              <span className="flex items-center gap-2 text-xs font-bold text-slate-800 dark:text-[#e3e3e3]">
                <Ruler className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                <span>فئة المقاسات والمقاسات المعتمدة</span>
              </span>
              <input
                type="checkbox"
                checked={copySizes}
                onChange={(e) => setCopySizes(e.target.checked)}
                className="w-4 h-4 accent-indigo-600 rounded cursor-pointer"
              />
            </label>
          </div>

          <div className="p-3 rounded-2xl bg-emerald-50/80 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 text-[11px] font-bold text-emerald-900 dark:text-emerald-200 leading-relaxed">
            سيُنشأ الموديل الجديد في <strong>مرحلة التصميم</strong> بدون نسخ أي سجلات قص أو فرز أو مطابع أو مكن أو مخزون تام، ودون خصم أي رصيد من المخازن.
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100 dark:border-[#3c4043]">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-full text-xs font-bold bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] cursor-pointer"
            >
              إلغاء
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 px-5 py-2 rounded-full bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black shadow-sm transition disabled:opacity-50 cursor-pointer"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>{saving ? 'جارٍ النسخ...' : 'إنشاء الموديل وفتحه للتعديل'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
