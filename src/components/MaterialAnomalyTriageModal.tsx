import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Clock,
  Edit3,
  ExternalLink,
  FileText,
  Layers,
  Loader2,
  Package,
  RotateCcw,
  Sparkles,
  User as UserIcon,
  Wrench,
  X,
  Zap
} from 'lucide-react';
import { MaterialAnomalyEventItem } from '../types';
import { toLatinDigits } from '../utils/latinDigits';
import { useModalBackHandler } from '../utils/mobileBackNav';

interface MaterialAnomalyTriageModalProps {
  initialQueue: MaterialAnomalyEventItem[];
  onClose: () => void;
  onApproveOne: (ev: MaterialAnomalyEventItem, note: string) => Promise<boolean>;
  onPromoteConsumable: (
    ev: MaterialAnomalyEventItem,
    note: string
  ) => Promise<{ ok: boolean; approvedIds: number[] }>;
  onRevertOne: (ev: MaterialAnomalyEventItem, note: string) => Promise<boolean>;
  onCorrectOne: (
    ev: MaterialAnomalyEventItem,
    correctedValue: string,
    note: string
  ) => Promise<boolean>;
  onOpenModelDetails?: (modelId: string) => void;
}

const formatTimestamp = (iso?: string | null): string => {
  if (!iso) return '—';
  try {
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return toLatinDigits(iso);
    const yyyy = dt.getFullYear();
    const mm = String(dt.getMonth() + 1).padStart(2, '0');
    const dd = String(dt.getDate()).padStart(2, '0');
    const hh = String(dt.getHours()).padStart(2, '0');
    const min = String(dt.getMinutes()).padStart(2, '0');
    return toLatinDigits(`${yyyy}-${mm}-${dd} ${hh}:${min}`);
  } catch {
    return toLatinDigits(iso);
  }
};

const formatNum = (val: any): string => {
  if (val === null || val === undefined || val === '') return '—';
  const n = Number(val);
  if (!Number.isFinite(n)) return toLatinDigits(String(val));
  const rounded = Math.round(n * 1000) / 1000;
  return toLatinDigits(String(rounded));
};

const getBeforeAfterValues = (ev: MaterialAnomalyEventItem) => {
  const before = ev.before_payload || {};
  const after = ev.after_payload || {};
  const unit = String(
    after.unit || before.unit || (ev.material_type === 'fabric' ? 'كجم' : 'قطعة')
  );
  const pickVal = (p: Record<string, any>) => {
    if (p.target_kind === 'model_requirement') return formatNum(p.weight_kg);
    if (p.target_kind === 'model_accessory') {
      return formatNum(p.is_issued ? p.issued_qty : p.planned_quantity);
    }
    if (p.target_kind === 'fabric_color' || p.target_kind === 'accessory') {
      return formatNum(p.warehouse_stock);
    }
    if (p.target_kind === 'cutting_record') return formatNum(p.layer_weight);
    if (p.target_kind === 'routing') {
      return p.routing_mode === 'custom' ? 'ديناميكي مخصص' : 'تقليدي';
    }
    return formatNum(p.weight_kg ?? p.warehouse_stock ?? p.issued_qty ?? '—');
  };
  const suggestedCorrection = String(
    before.weight_kg ??
      before.issued_qty ??
      before.planned_quantity ??
      before.warehouse_stock ??
      before.layer_weight ??
      ''
  );
  return {
    unit,
    beforeVal: pickVal(before),
    afterVal: pickVal(after),
    suggestedCorrection
  };
};

export const MaterialAnomalyTriageModal: React.FC<MaterialAnomalyTriageModalProps> = ({
  initialQueue,
  onClose,
  onApproveOne,
  onPromoteConsumable,
  onRevertOne,
  onCorrectOne,
  onOpenModelDetails
}) => {
  const [queue, setQueue] = useState<MaterialAnomalyEventItem[]>(() => [...initialQueue]);
  const [initialTotal] = useState<number>(initialQueue.length);
  const [currentIndex, setCurrentIndex] = useState<number>(0);
  const [busy, setBusy] = useState<boolean>(false);
  const [noteDraft, setNoteDraft] = useState<string>('');
  const [correctMode, setCorrectMode] = useState<boolean>(false);
  const [correctValueDraft, setCorrectValueDraft] = useState<string>('');
  const [sessionStats, setSessionStats] = useState({
    approved: 0,
    promoted: 0,
    reverted: 0,
    corrected: 0,
    skipped: 0
  });

  useModalBackHandler(true, () => {
    if (!busy) onClose();
  });

  const safeIndex = queue.length > 0 ? Math.min(currentIndex, queue.length - 1) : 0;
  const currentEvent = queue[safeIndex] || null;
  const resolvedCountInSession =
    sessionStats.approved +
    sessionStats.promoted +
    sessionStats.reverted +
    sessionStats.corrected;

  const progressPct = useMemo(() => {
    if (initialTotal <= 0) return 100;
    const done = Math.min(initialTotal, initialTotal - queue.length);
    return Math.round((done / initialTotal) * 100);
  }, [initialTotal, queue.length]);

  const resetPerCardDrafts = useCallback(() => {
    setNoteDraft('');
    setCorrectMode(false);
    setCorrectValueDraft('');
  }, []);

  const removeIdsFromQueue = useCallback(
    (idsToRemove: number[]) => {
      const removeSet = new Set(idsToRemove);
      setQueue((prev) => {
        const next = prev.filter((item) => !removeSet.has(item.id));
        setCurrentIndex((idx) => (next.length === 0 ? 0 : Math.min(idx, next.length - 1)));
        return next;
      });
      resetPerCardDrafts();
    },
    [resetPerCardDrafts]
  );

  const handleSkipNext = useCallback(() => {
    if (busy || queue.length <= 1) return;
    setSessionStats((s) => ({ ...s, skipped: s.skipped + 1 }));
    setCurrentIndex((idx) => (idx + 1) % queue.length);
    resetPerCardDrafts();
  }, [busy, queue.length, resetPerCardDrafts]);

  const handlePrev = useCallback(() => {
    if (busy || queue.length <= 1) return;
    setCurrentIndex((idx) => (idx - 1 + queue.length) % queue.length);
    resetPerCardDrafts();
  }, [busy, queue.length, resetPerCardDrafts]);

  const handleApproveAndNext = useCallback(async () => {
    if (!currentEvent || busy) return;
    setBusy(true);
    try {
      const ok = await onApproveOne(currentEvent, noteDraft.trim());
      if (ok) {
        setSessionStats((s) => ({ ...s, approved: s.approved + 1 }));
        removeIdsFromQueue([currentEvent.id]);
      }
    } finally {
      setBusy(false);
    }
  }, [currentEvent, busy, onApproveOne, noteDraft, removeIdsFromQueue]);

  const handlePromoteAndNext = useCallback(async () => {
    if (!currentEvent || busy) return;
    setBusy(true);
    try {
      const res = await onPromoteConsumable(currentEvent, noteDraft.trim());
      if (res.ok) {
        const removed = res.approvedIds.length > 0 ? res.approvedIds : [currentEvent.id];
        setSessionStats((s) => ({ ...s, promoted: s.promoted + removed.length }));
        removeIdsFromQueue(removed);
      }
    } finally {
      setBusy(false);
    }
  }, [currentEvent, busy, onPromoteConsumable, noteDraft, removeIdsFromQueue]);

  const handleRevertAndNext = useCallback(async () => {
    if (!currentEvent || busy) return;
    const confirmed = window.confirm(
      `هل أنت متأكد من التراجع عن هذا التعديل (${currentEvent.anomaly_type_label})؟\nسيتم استعادة القيمة السابقة وتسوية رصيد المخزن ذرياً.`
    );
    if (!confirmed) return;
    setBusy(true);
    try {
      const ok = await onRevertOne(currentEvent, noteDraft.trim());
      if (ok) {
        setSessionStats((s) => ({ ...s, reverted: s.reverted + 1 }));
        removeIdsFromQueue([currentEvent.id]);
      }
    } finally {
      setBusy(false);
    }
  }, [currentEvent, busy, onRevertOne, noteDraft, removeIdsFromQueue]);

  const handleCorrectSubmit = useCallback(async () => {
    if (!currentEvent || busy) return;
    const normalized = toLatinDigits(correctValueDraft).trim();
    if (!normalized || Number.isNaN(Number(normalized)) || Number(normalized) < 0) {
      return;
    }
    setBusy(true);
    try {
      const ok = await onCorrectOne(currentEvent, normalized, noteDraft.trim());
      if (ok) {
        setSessionStats((s) => ({ ...s, corrected: s.corrected + 1 }));
        removeIdsFromQueue([currentEvent.id]);
      }
    } finally {
      setBusy(false);
    }
  }, [currentEvent, busy, correctValueDraft, noteDraft, onCorrectOne, removeIdsFromQueue]);

  // Keyboard shortcuts when focus is NOT in an input / textarea
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (busy) return;
      const tag = (document.activeElement?.tagName || '').toLowerCase();
      const inField = tag === 'input' || tag === 'textarea';
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (inField || !currentEvent || correctMode) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        void handleApproveAndNext();
      } else if (e.key === 's' || e.key === 'S' || e.key === 'س') {
        e.preventDefault();
        handleSkipNext();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        handleSkipNext();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        handlePrev();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busy, currentEvent, correctMode, onClose, handleApproveAndNext, handleSkipNext, handlePrev]);

  const metrics = currentEvent ? getBeforeAfterValues(currentEvent) : null;
  const deltaNum = currentEvent ? Number(currentEvent.stock_delta || 0) : 0;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="triage-modal-title"
      className="fixed inset-0 z-[95] bg-black/70 backdrop-blur-xs flex items-center justify-center p-2.5 sm:p-4 overflow-y-auto"
    >
      <div className="bg-white dark:bg-[#1e1f20] rounded-3xl w-full max-w-3xl max-h-[92vh] flex flex-col shadow-2xl border border-slate-200 dark:border-[#3c4043] overflow-hidden animate-in fade-in zoom-in-95 duration-150">
        {/* Header + Progress Bar */}
        <div className="px-4 sm:px-6 py-4 bg-slate-50 dark:bg-[#28292c] border-b border-slate-200 dark:border-[#3c4043] space-y-3 shrink-0">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="p-2 rounded-xl bg-indigo-600 dark:bg-[#8ab4f8] text-white dark:text-[#131314] shadow-xs shrink-0">
                <Zap className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <h3
                  id="triage-modal-title"
                  className="text-sm sm:text-base font-black text-slate-900 dark:text-[#e3e3e3]"
                >
                  {currentEvent
                    ? `مراجعة سريعة للانحرافات — بند ${toLatinDigits(safeIndex + 1)} من ${toLatinDigits(queue.length)}`
                    : 'مراجعة سريعة للانحرافات — مكتمل'}
                </h3>
                <p className="text-[11px] font-semibold text-slate-500 dark:text-[#9aa0a6]">
                  تمت معالجة {toLatinDigits(resolvedCountInSession)} من أصل{' '}
                  {toLatinDigits(initialTotal)} بند في هذه الجلسة
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {currentEvent && queue.length > 1 && (
                <>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handlePrev}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-white dark:bg-[#1e1f20] hover:bg-slate-100 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] border border-slate-200 dark:border-[#3c4043] text-[11px] font-bold transition cursor-pointer disabled:opacity-50"
                  >
                    <ArrowRight className="w-3.5 h-3.5" />
                    <span>السابق</span>
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleSkipNext}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-white dark:bg-[#1e1f20] hover:bg-slate-100 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] border border-slate-200 dark:border-[#3c4043] text-[11px] font-bold transition cursor-pointer disabled:opacity-50"
                  >
                    <span>التالي (تخطي)</span>
                    <ArrowLeft className="w-3.5 h-3.5" />
                  </button>
                </>
              )}
              <button
                type="button"
                disabled={busy}
                onClick={onClose}
                aria-label="إغلاق"
                className="p-2 rounded-xl text-slate-400 hover:text-slate-700 dark:hover:text-[#e3e3e3] hover:bg-slate-200/70 dark:hover:bg-[#323438] transition cursor-pointer disabled:opacity-40"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Smooth Progress Bar */}
          <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-[#323438] overflow-hidden">
            <div
              className="h-full rounded-full bg-emerald-500 dark:bg-[#8ab4f8] transition-all duration-300"
              style={{ width: `${progressPct}%` }}
            />
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6">
          {!currentEvent ? (
            <div className="py-10 text-center space-y-4">
              <div className="w-16 h-16 mx-auto rounded-3xl bg-emerald-50 dark:bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-500/30 flex items-center justify-center">
                <Sparkles className="w-8 h-8" />
              </div>
              <div className="space-y-1">
                <h4 className="text-lg font-black text-slate-900 dark:text-[#e3e3e3]">
                  🎉 تم الانتهاء من مراجعة جميع البنود المفتوحة!
                </h4>
                <p className="text-xs font-semibold text-slate-500 dark:text-[#c4c7c5]">
                  تم اعتماد {toLatinDigits(sessionStats.approved)} بند
                  {sessionStats.promoted > 0
                    ? ` • ترقية واعتماد استهلاكي عام: ${toLatinDigits(sessionStats.promoted)}`
                    : ''}
                  {sessionStats.reverted > 0
                    ? ` • تراجع: ${toLatinDigits(sessionStats.reverted)}`
                    : ''}
                  {sessionStats.corrected > 0
                    ? ` • تصحيح يدوي: ${toLatinDigits(sessionStats.corrected)}`
                    : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="px-6 py-2.5 rounded-full bg-indigo-600 hover:bg-indigo-700 dark:bg-[#8ab4f8] dark:hover:bg-[#aecbfa] text-white dark:text-[#131314] text-xs font-black shadow-sm transition cursor-pointer"
              >
                إغلاق والعودة للشاشة
              </button>
            </div>
          ) : (
            <div className="space-y-4">
              {/* Top Meta Badges & Actor */}
              <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-slate-100 dark:border-[#3c4043]">
                <div className="space-y-2 min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-black ${
                        currentEvent.severity === 'critical'
                          ? 'bg-rose-600 text-white'
                          : currentEvent.severity === 'high'
                          ? 'bg-amber-500 text-white'
                          : 'bg-sky-600 text-white'
                      }`}
                    >
                      <AlertTriangle className="w-3 h-3" />
                      <span>{currentEvent.severity_label}</span>
                    </span>
                    <span className="px-2.5 py-0.5 rounded-full bg-slate-100 dark:bg-[#28292c] text-slate-800 dark:text-[#e3e3e3] border border-slate-200 dark:border-[#3c4043] text-[11px] font-black">
                      {currentEvent.anomaly_type_label}
                    </span>
                    <span className="px-2 py-0.5 rounded-full bg-indigo-50 dark:bg-[#8ab4f8]/15 text-indigo-700 dark:text-[#8ab4f8] text-[10px] font-black">
                      {currentEvent.material_type === 'accessory'
                        ? 'إكسسوار'
                        : currentEvent.material_type === 'fabric'
                        ? 'قماش'
                        : 'خط سير'}
                    </span>
                    <span className="text-[10px] font-mono text-slate-400 dark:text-[#9aa0a6]">
                      #{toLatinDigits(currentEvent.id)}
                    </span>
                  </div>

                  <h4 className="text-base font-black text-slate-900 dark:text-[#e3e3e3] break-words">
                    {currentEvent.material_name_snapshot || '—'}
                  </h4>
                  {currentEvent.supplier_name && (
                    <p className="text-[11px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                      المورد: {currentEvent.supplier_name}
                    </p>
                  )}
                </div>

                <div className="flex flex-col items-start sm:items-end gap-1 text-[11px] shrink-0">
                  <span className="inline-flex items-center gap-1.5 font-extrabold text-slate-800 dark:text-[#e3e3e3]">
                    <UserIcon className="w-3.5 h-3.5 text-slate-400 dark:text-[#9aa0a6]" />
                    <span>{currentEvent.actor_name || 'مستخدم النظام'}</span>
                    {currentEvent.actor_role_title && (
                      <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] text-[10px] font-bold border border-slate-200 dark:border-[#3c4043]">
                        {currentEvent.actor_role_title}
                      </span>
                    )}
                  </span>
                  <span className="inline-flex items-center gap-1 font-mono tabular-nums text-[10px] text-slate-500 dark:text-[#9aa0a6]">
                    <Clock className="w-3 h-3" />
                    <span>{formatTimestamp(currentEvent.occurred_at)}</span>
                  </span>
                </div>
              </div>

              {/* Forensic Context Grid: HOW, MODEL LINKAGE, WHY */}
              <div className="grid grid-cols-1 gap-2.5">
                {/* 1. How it happened */}
                <div className="rounded-2xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] p-3 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-start gap-2 min-w-0">
                    <Wrench className="w-4 h-4 text-indigo-600 dark:text-[#8ab4f8] shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <span className="block text-[10px] font-black text-slate-500 dark:text-[#9aa0a6]">
                        كيف تم التعديل؟
                      </span>
                      <span className="block text-xs font-extrabold text-slate-900 dark:text-[#e3e3e3]">
                        {currentEvent.source_method_label || currentEvent.anomaly_type_label}
                      </span>
                    </div>
                  </div>
                  {currentEvent.source_screen_label && (
                    <span className="px-2.5 py-1 rounded-lg bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] text-[10px] font-black text-slate-700 dark:text-[#c4c7c5]">
                      {currentEvent.source_screen_label}
                    </span>
                  )}
                </div>

                {/* 2. Model Linkage */}
                <div className="rounded-2xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] p-3 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-start gap-2 min-w-0">
                    <Layers className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <span className="block text-[10px] font-black text-slate-500 dark:text-[#9aa0a6]">
                        ارتباط الحركة بموديل
                      </span>
                      {currentEvent.is_linked_to_model ? (
                        <div className="flex flex-wrap items-center gap-1.5 mt-0.5">
                          {currentEvent.linked_model_ext_id && onOpenModelDetails ? (
                            <button
                              type="button"
                              onClick={() => {
                                onOpenModelDetails(currentEvent.linked_model_ext_id!);
                                onClose();
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg bg-indigo-50 dark:bg-[#8ab4f8]/15 text-indigo-700 dark:text-[#8ab4f8] border border-indigo-200 dark:border-[#8ab4f8]/30 text-xs font-black hover:underline cursor-pointer"
                            >
                              <span>{toLatinDigits(currentEvent.linked_model_badge || '')}</span>
                              <ExternalLink className="w-3 h-3" />
                            </button>
                          ) : (
                            <span className="px-2.5 py-0.5 rounded-lg bg-indigo-50 dark:bg-[#8ab4f8]/15 text-indigo-700 dark:text-[#8ab4f8] text-xs font-black">
                              {toLatinDigits(currentEvent.linked_model_badge || '')}
                            </span>
                          )}
                          {(currentEvent.linked_model_type || currentEvent.linked_model_stage) && (
                            <span className="text-[11px] font-bold text-slate-600 dark:text-[#c4c7c5]">
                              {[currentEvent.linked_model_type, currentEvent.linked_model_stage]
                                .filter(Boolean)
                                .join(' • ')}
                            </span>
                          )}
                        </div>
                      ) : (
                        <span className="inline-flex items-center gap-1 mt-0.5 px-2.5 py-0.5 rounded-lg bg-amber-50 dark:bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-500/30 text-xs font-black">
                          <Package className="w-3.5 h-3.5" />
                          <span>غير مرتبط بموديل (صرف / تعديل حر بالمخزن)</span>
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {/* 3. Recorded Reason / Notes */}
                <div className="rounded-2xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] p-3 flex items-start gap-2">
                  <FileText className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                  <div className="min-w-0 flex-1">
                    <span className="block text-[10px] font-black text-slate-500 dark:text-[#9aa0a6]">
                      السبب / الملاحظة المسجلة بواسطة الموظف
                    </span>
                    <p
                      className={`text-xs mt-0.5 ${
                        currentEvent.recorded_reason
                          ? 'font-extrabold text-slate-900 dark:text-[#e3e3e3]'
                          : 'font-semibold italic text-slate-500 dark:text-[#9aa0a6]'
                      }`}
                    >
                      {currentEvent.recorded_reason
                        ? `«${currentEvent.recorded_reason}»`
                        : 'لم يكتب الموظف سبباً أو ملاحظة'}
                    </p>
                  </div>
                </div>
              </div>

              {/* Before -> After -> Net Delta */}
              {metrics && (
                <div className="grid grid-cols-3 gap-2.5 text-center">
                  <div className="rounded-2xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] p-3">
                    <span className="block text-[10px] font-black text-slate-500 dark:text-[#9aa0a6]">
                      قبل التعديل
                    </span>
                    <span className="block text-base sm:text-lg font-black font-mono tabular-nums text-slate-900 dark:text-[#e3e3e3] mt-0.5">
                      {metrics.beforeVal}{' '}
                      <span className="text-[11px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                        {metrics.unit}
                      </span>
                    </span>
                  </div>

                  <div className="rounded-2xl bg-rose-50/60 dark:bg-[#28292c] border border-rose-200 dark:border-rose-500/40 p-3">
                    <span className="block text-[10px] font-black text-rose-700 dark:text-rose-400">
                      بعد التعديل
                    </span>
                    <span className="block text-base sm:text-lg font-black font-mono tabular-nums text-rose-900 dark:text-[#e3e3e3] mt-0.5">
                      {metrics.afterVal}{' '}
                      <span className="text-[11px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                        {metrics.unit}
                      </span>
                    </span>
                  </div>

                  <div className="rounded-2xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] p-3">
                    <span className="block text-[10px] font-black text-slate-500 dark:text-[#9aa0a6]">
                      صافي الأثر بالمخزن
                    </span>
                    <span
                      className={`block text-base sm:text-lg font-black font-mono tabular-nums mt-0.5 ${
                        deltaNum > 0
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : deltaNum < 0
                          ? 'text-rose-700 dark:text-rose-400'
                          : 'text-slate-700 dark:text-[#e3e3e3]'
                      }`}
                    >
                      {deltaNum > 0 ? '+' : ''}
                      {formatNum(deltaNum)}{' '}
                      <span className="text-[11px] font-bold">{metrics.unit}</span>
                    </span>
                    {currentEvent.estimated_financial_impact !== null &&
                      currentEvent.estimated_financial_impact !== undefined && (
                        <span className="block text-[10px] font-mono tabular-nums text-slate-500 dark:text-[#9aa0a6] mt-0.5">
                          ≈ {currentEvent.estimated_financial_impact > 0 ? '+' : ''}
                          {formatNum(currentEvent.estimated_financial_impact)} ج.م
                        </span>
                      )}
                  </div>
                </div>
              )}

              {/* Optional Manager Note */}
              <div>
                <label className="block text-[11px] font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">
                  ملاحظة المراجع (اختياري):
                </label>
                <input
                  type="text"
                  disabled={busy}
                  value={noteDraft}
                  onChange={(e) => setNoteDraft(e.target.value)}
                  placeholder="أضف ملاحظة توثيقية للاعتماد أو التراجع..."
                  className="w-full px-3.5 py-2 rounded-xl text-xs font-semibold bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#9aa0a6] focus:outline-hidden focus:ring-2 focus:ring-indigo-500 dark:focus:ring-[#8ab4f8]"
                />
              </div>

              {/* Inline Manual Correction Panel inside Triage */}
              {correctMode && metrics && (
                <div className="rounded-2xl bg-indigo-50/60 dark:bg-[#28292c] border border-indigo-200 dark:border-[#8ab4f8]/40 p-3.5 flex flex-wrap items-center gap-2">
                  <label className="text-xs font-black text-slate-800 dark:text-[#e3e3e3]">
                    القيمة الصحيحة ({metrics.unit}):
                  </label>
                  <input
                    type="number"
                    step="any"
                    min="0"
                    value={correctValueDraft}
                    onChange={(e) => setCorrectValueDraft(toLatinDigits(e.target.value))}
                    className="w-32 px-3 py-1.5 rounded-xl text-xs font-mono font-bold bg-white dark:bg-[#1e1f20] border border-slate-300 dark:border-[#3c4043] text-slate-900 dark:text-[#e3e3e3] focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
                  />
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleCorrectSubmit}
                    className="px-4 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black cursor-pointer disabled:opacity-50"
                  >
                    {busy ? 'جارٍ التطبيق...' : 'تطبيق التصحيح والتالي'}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setCorrectMode(false)}
                    className="px-3 py-1.5 rounded-xl bg-slate-200 dark:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] text-xs font-bold cursor-pointer"
                  >
                    إلغاء
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer Action Bar */}
        {currentEvent && (
          <div className="px-4 sm:px-6 py-3.5 bg-slate-50 dark:bg-[#28292c] border-t border-slate-200 dark:border-[#3c4043] flex flex-wrap items-center justify-between gap-2 shrink-0">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={handleApproveAndNext}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black shadow-xs transition cursor-pointer disabled:opacity-50"
              >
                {busy ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <CheckCircle2 className="w-3.5 h-3.5" />
                )}
                <span>✓ اعتماد والتالي</span>
                <kbd className="hidden sm:inline-block ms-1 px-1.5 py-0.5 rounded bg-white/20 text-[9px] font-mono">
                  Enter
                </kbd>
              </button>

              {currentEvent.can_promote_to_consumable && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={handlePromoteAndNext}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-xs font-black shadow-xs transition cursor-pointer disabled:opacity-50"
                >
                  <span>🧰 استهلاكي عام + اعتماد</span>
                </button>
              )}

              {currentEvent.is_revertible && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleRevertAndNext}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold shadow-xs transition cursor-pointer disabled:opacity-50"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>↩ تراجع عن التعديل والتالي</span>
                </button>
              )}

              {currentEvent.is_correctable && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    if (!correctMode && metrics) {
                      setCorrectValueDraft(metrics.suggestedCorrection);
                    }
                    setCorrectMode((v) => !v);
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shadow-xs transition cursor-pointer disabled:opacity-50"
                >
                  <Edit3 className="w-3.5 h-3.5" />
                  <span>✎ تصحيح يدوي</span>
                </button>
              )}
            </div>

            {queue.length > 1 && (
              <button
                type="button"
                disabled={busy}
                onClick={handleSkipNext}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white dark:bg-[#1e1f20] hover:bg-slate-100 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] border border-slate-200 dark:border-[#3c4043] text-xs font-bold transition cursor-pointer disabled:opacity-50"
              >
                <span>تخطي للتالي</span>
                <kbd className="hidden sm:inline-block px-1.5 py-0.5 rounded bg-slate-100 dark:bg-[#323438] text-[9px] font-mono text-slate-500 dark:text-[#9aa0a6]">
                  S
                </kbd>
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
