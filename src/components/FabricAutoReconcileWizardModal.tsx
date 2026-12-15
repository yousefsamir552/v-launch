import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ListChecks,
  Loader2,
  Scale,
  Scissors,
  SkipForward,
  Sparkles,
  X,
  Zap
} from 'lucide-react';
import { api } from '../api/client';
import {
  FabricAuditBatchReconcileResult,
  FabricAuditBatchReconciledEntry,
  FabricAuditBatchSkippedEntry,
  FabricAuditDiscrepancyRow,
  FabricReconcileMode
} from '../types';
import { toLatinDigits } from '../utils/latinDigits';
import { useModalBackHandler } from '../utils/mobileBackNav';

type WizardStep = 'choose_mode' | 'choose_style' | 'review' | 'auto_running' | 'summary';

interface FabricAutoReconcileWizardModalProps {
  rows: FabricAuditDiscrepancyRow[];
  initialFilterMode?: 'design' | 'cutting' | 'all';
  onClose: (didMutate: boolean, summary?: FabricAuditBatchReconcileResult) => void;
}

const formatNum = (val: unknown): string => {
  if (val === null || val === undefined || val === '') return '0';
  const n = Number(val);
  if (!Number.isFinite(n)) return toLatinDigits(String(val));
  const rounded = Math.round(n * 1000) / 1000;
  return toLatinDigits(String(rounded));
};

const round3 = (n: number): number => Math.round(n * 1000) / 1000;

const formatFabricLabel = (row: FabricAuditDiscrepancyRow): string => {
  const base =
    row.fabric_name && row.color_code
      ? `${row.fabric_name} - ${row.color_code}`
      : row.fabric_name || row.color_code || '';
  return row.color_name ? `${base} (${row.color_name})` : base;
};

interface RowEvaluation {
  delta: number;
  targetKg: number;
  guardReason: string | null;
  actionDescription: string;
}

const evaluateRowForMode = (
  row: FabricAuditDiscrepancyRow,
  mode: FabricReconcileMode
): RowEvaluation => {
  const unit = row.unit || 'كجم';
  const remaining = Number(row.fabric_remaining_kg || 0);
  const planned = Number(row.planned_kg || 0);
  const actualCut = Number(row.actual_cut_kg || 0);

  if (mode === 'sync_to_planned') {
    const delta = round3(Number(row.sync_to_planned_delta_kg ?? planned - Number(row.actual_issued_kg || 0)));
    const targetKg = planned;

    if (Math.abs(delta) < 0.001) {
      return {
        delta: 0,
        targetKg,
        guardReason: 'لا يوجد فرق بين وزن التصميم والمصروف الفعلي لهذا البند.',
        actionDescription: 'لا يوجد فرق يتطلب حركة مخزن.'
      };
    }

    if (delta < 0 && planned + 0.0005 < actualCut) {
      return {
        delta,
        targetKg,
        guardReason: `لا يمكن التسوية على رقم التصميم (${formatNum(planned)} ${unit}) لأنه أقل من المقصوص فعلياً بالفرشات (${formatNum(actualCut)} ${unit}).`,
        actionDescription: ''
      };
    }

    if (delta > 0 && remaining + 0.0005 < delta) {
      return {
        delta,
        targetKg,
        guardReason: `رصيد المخزن الحالي (${formatNum(remaining)} ${unit}) غير كافٍ لخصم فرق ${formatNum(delta)} ${unit}.`,
        actionDescription: ''
      };
    }

    if (delta > 0) {
      return {
        delta,
        targetKg,
        guardReason: null,
        actionDescription: `سيتم خصم ${formatNum(delta)} ${unit} من مخزن القماش ليصبح المصروف الفعلي ${formatNum(targetKg)} ${unit} (مع الإبقاء على وزن التصميم كما هو).`
      };
    }

    return {
      delta,
      targetKg,
      guardReason: null,
      actionDescription: `سيتم إرجاع ${formatNum(Math.abs(delta))} ${unit} إلى مخزن القماش ليصبح المصروف الفعلي ${formatNum(targetKg)} ${unit} (مع الإبقاء على وزن التصميم كما هو).`
    };
  }

  // mode === 'sync_to_actual_cut'
  const delta = round3(Number(row.sync_to_actual_cut_delta_kg ?? actualCut - Number(row.actual_issued_kg || 0)));
  const targetKg = actualCut;

  if (actualCut <= 0) {
    return {
      delta: 0,
      targetKg: 0,
      guardReason: 'لا يمكن التسوية على المقصوص الفعلي لعدم وجود فرشات قص مسجلة لهذا اللون.',
      actionDescription: ''
    };
  }

  if (delta > 0 && remaining + 0.0005 < delta) {
    return {
      delta,
      targetKg,
      guardReason: `رصيد المخزن الحالي (${formatNum(remaining)} ${unit}) غير كافٍ لخصم فرق ${formatNum(delta)} ${unit}.`,
      actionDescription: ''
    };
  }

  if (delta > 0) {
    return {
      delta,
      targetKg,
      guardReason: null,
      actionDescription: `سيتم خصم ${formatNum(delta)} ${unit} من مخزن القماش وتحديث وزن التصميم ليصبح المصروف والمخطط مطابقين للمقصوص الفعلي (${formatNum(targetKg)} ${unit}).`
    };
  }

  if (delta < 0) {
    return {
      delta,
      targetKg,
      guardReason: null,
      actionDescription: `سيتم إرجاع ${formatNum(Math.abs(delta))} ${unit} إلى مخزن القماش وتحديث وزن التصميم ليصبح المصروف والمخطط مطابقين للمقصوص الفعلي (${formatNum(targetKg)} ${unit}).`
    };
  }

  return {
    delta: 0,
    targetKg,
    guardReason: null,
    actionDescription: `سيتم مزامنة وزن التصميم ليطابق المصروف والمقصوص الفعلي (${formatNum(targetKg)} ${unit}) بدون حركة مخزن إضافية.`
  };
};

export const FabricAutoReconcileWizardModal: React.FC<FabricAutoReconcileWizardModalProps> = ({
  rows,
  initialFilterMode = 'design',
  onClose
}) => {
  // Snapshot rows on mount so background state refreshes never shift queue indices mid-wizard
  const [snapshotRows] = useState<FabricAuditDiscrepancyRow[]>(() => [...rows]);

  const plannedEligibleRows = useMemo(
    () =>
      snapshotRows.filter(
        (r) => Math.abs(Number(r.sync_to_planned_delta_kg ?? r.planned_kg - r.actual_issued_kg)) >= 0.001
      ),
    [snapshotRows]
  );

  const cutEligibleRows = useMemo(
    () => snapshotRows.filter((r) => Boolean(r.can_sync_to_actual_cut) || Number(r.actual_cut_kg || 0) > 0),
    [snapshotRows]
  );

  const defaultMode: FabricReconcileMode = useMemo(() => {
    if (initialFilterMode === 'cutting' && cutEligibleRows.length > 0) return 'sync_to_actual_cut';
    if (plannedEligibleRows.length > 0) return 'sync_to_planned';
    if (cutEligibleRows.length > 0) return 'sync_to_actual_cut';
    return 'sync_to_planned';
  }, [initialFilterMode, plannedEligibleRows.length, cutEligibleRows.length]);

  const [step, setStep] = useState<WizardStep>('choose_mode');
  const [selectedMode, setSelectedMode] = useState<FabricReconcileMode>(defaultMode);
  const [note, setNote] = useState('');

  // Step 3A: Step-by-step review state
  const [reviewQueue, setReviewQueue] = useState<FabricAuditDiscrepancyRow[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [reviewBusy, setReviewBusy] = useState(false);
  const [reviewItemError, setReviewItemError] = useState<string | null>(null);
  const [reviewReconciled, setReviewReconciled] = useState<FabricAuditBatchReconciledEntry[]>([]);
  const [reviewSkipped, setReviewSkipped] = useState<FabricAuditBatchSkippedEntry[]>([]);
  const [reviewDeductedKg, setReviewDeductedKg] = useState(0);
  const [reviewRefundedKg, setReviewRefundedKg] = useState(0);

  // Step 3B: Batch auto-reconcile error state
  const [batchError, setBatchError] = useState<string | null>(null);

  // Step 4: Completion summary state
  const [summaryResult, setSummaryResult] = useState<FabricAuditBatchReconcileResult | null>(null);
  const [skippedListExpanded, setSkippedListExpanded] = useState(true);

  const activeModeRows = useMemo(
    () => (selectedMode === 'sync_to_planned' ? plannedEligibleRows : cutEligibleRows),
    [selectedMode, plannedEligibleRows, cutEligibleRows]
  );

  const previewStats = useMemo(() => {
    let deductKg = 0;
    let refundKg = 0;
    let guardedCount = 0;
    for (const row of activeModeRows) {
      const ev = evaluateRowForMode(row, selectedMode);
      if (ev.guardReason) {
        guardedCount += 1;
        continue;
      }
      if (ev.delta > 0) deductKg += ev.delta;
      else if (ev.delta < 0) refundKg += Math.abs(ev.delta);
    }
    return {
      count: activeModeRows.length,
      deductKg: round3(deductKg),
      refundKg: round3(refundKg),
      guardedCount
    };
  }, [activeModeRows, selectedMode]);

  const isBusy = reviewBusy || (step === 'auto_running' && !batchError);

  const handleRequestClose = useCallback(() => {
    if (isBusy) return;
    if (summaryResult) {
      onClose(summaryResult.reconciled_count > 0, summaryResult);
      return;
    }
    onClose(reviewReconciled.length > 0);
  }, [isBusy, summaryResult, reviewReconciled.length, onClose]);

  useModalBackHandler(true, handleRequestClose);

  const startReviewMode = () => {
    if (activeModeRows.length === 0) return;
    setReviewQueue(activeModeRows.map((r) => ({ ...r })));
    setCurrentIndex(0);
    setReviewBusy(false);
    setReviewItemError(null);
    setReviewReconciled([]);
    setReviewSkipped([]);
    setReviewDeductedKg(0);
    setReviewRefundedKg(0);
    setStep('review');
  };

  const runBatchAutoReconcile = useCallback(async () => {
    if (activeModeRows.length === 0) return;
    setBatchError(null);
    setStep('auto_running');
    try {
      const CHUNK_SIZE = 500;
      const allReconciled: FabricAuditBatchReconciledEntry[] = [];
      const allSkipped: FabricAuditBatchSkippedEntry[] = [];
      let totalDeducted = 0;
      let totalRefunded = 0;

      for (let offset = 0; offset < activeModeRows.length; offset += CHUNK_SIZE) {
        const slice = activeModeRows.slice(offset, offset + CHUNK_SIZE);
        const res = await api.reconcileFabricAuditBatch({
          items: slice.map((r) => ({
            model_id: r.model_id,
            fabric_color_id: r.fabric_color_id
          })),
          mode: selectedMode,
          note: note.trim()
        });
        if (Array.isArray(res?.reconciled)) allReconciled.push(...res.reconciled);
        if (Array.isArray(res?.skipped)) allSkipped.push(...res.skipped);
        totalDeducted += Number(res?.total_deducted_kg || 0);
        totalRefunded += Number(res?.total_refunded_kg || 0);
      }

      setSummaryResult({
        mode: selectedMode,
        reconciled_count: allReconciled.length,
        skipped_count: allSkipped.length,
        total_deducted_kg: round3(totalDeducted),
        total_refunded_kg: round3(totalRefunded),
        reconciled: allReconciled,
        skipped: allSkipped
      });
      setSkippedListExpanded(true);
      setStep('summary');
    } catch (err: any) {
      setBatchError(err?.message || 'تعذر تنفيذ التسوية التلقائية الجماعية. يرجى المحاولة مرة أخرى.');
    }
  }, [activeModeRows, selectedMode, note]);

  const currentItem = step === 'review' ? reviewQueue[currentIndex] || null : null;
  const currentEval = useMemo(
    () => (currentItem ? evaluateRowForMode(currentItem, selectedMode) : null),
    [currentItem, selectedMode]
  );

  const finishReviewToSummary = useCallback(
    (
      finalReconciled: FabricAuditBatchReconciledEntry[],
      finalSkipped: FabricAuditBatchSkippedEntry[],
      finalDeducted: number,
      finalRefunded: number
    ) => {
      setSummaryResult({
        mode: selectedMode,
        reconciled_count: finalReconciled.length,
        skipped_count: finalSkipped.length,
        total_deducted_kg: round3(finalDeducted),
        total_refunded_kg: round3(finalRefunded),
        reconciled: finalReconciled,
        skipped: finalSkipped
      });
      setSkippedListExpanded(true);
      setStep('summary');
    },
    [selectedMode]
  );

  const handleReviewApprove = useCallback(async () => {
    if (!currentItem || reviewBusy) return;
    setReviewBusy(true);
    setReviewItemError(null);
    try {
      const res = await api.reconcileFabricAudit({
        model_id: currentItem.model_id,
        fabric_color_id: currentItem.fabric_color_id,
        mode: selectedMode,
        note: note.trim()
      });

      const deltaVal = round3(
        res?.delta_kg !== undefined
          ? Number(res.delta_kg)
          : currentEval?.delta ?? 0
      );
      const nextDeducted = deltaVal > 0 ? round3(reviewDeductedKg + deltaVal) : reviewDeductedKg;
      const nextRefunded = deltaVal < 0 ? round3(reviewRefundedKg + Math.abs(deltaVal)) : reviewRefundedKg;

      const entry: FabricAuditBatchReconciledEntry = {
        model_id: String(res?.model_id ?? currentItem.model_id),
        model_code: String(res?.model_code ?? currentItem.model_code),
        fabric_color_id: String(res?.fabric_color_id ?? currentItem.fabric_color_id),
        fabric_label: String(res?.fabric_label ?? formatFabricLabel(currentItem)),
        delta_kg: deltaVal,
        new_issued_kg: Number(res?.actual_issued_kg ?? currentItem.actual_issued_kg)
      };

      const nextReconciled = [...reviewReconciled, entry];
      setReviewReconciled(nextReconciled);
      setReviewDeductedKg(nextDeducted);
      setReviewRefundedKg(nextRefunded);

      // Live-sync remaining warehouse stock for subsequent queued rows sharing this fabric color
      if (typeof res?.warehouse_stock_after_kg === 'number') {
        const updatedStock = res.warehouse_stock_after_kg;
        const colorId = currentItem.fabric_color_id;
        setReviewQueue((prev) =>
          prev.map((row, idx) =>
            idx > currentIndex && row.fabric_color_id === colorId
              ? { ...row, fabric_remaining_kg: updatedStock }
              : row
          )
        );
      }

      if (currentIndex + 1 >= reviewQueue.length) {
        finishReviewToSummary(nextReconciled, reviewSkipped, nextDeducted, nextRefunded);
      } else {
        setCurrentIndex((i) => i + 1);
      }
    } catch (err: any) {
      setReviewItemError(err?.message || 'تعذر تنفيذ التسوية لهذا البند.');
    } finally {
      setReviewBusy(false);
    }
  }, [
    currentItem,
    currentEval,
    currentIndex,
    reviewBusy,
    selectedMode,
    note,
    reviewDeductedKg,
    reviewRefundedKg,
    reviewReconciled,
    reviewSkipped,
    reviewQueue.length,
    finishReviewToSummary
  ]);

  const handleReviewSkip = useCallback(() => {
    if (!currentItem || reviewBusy) return;
    const reason =
      reviewItemError ||
      currentEval?.guardReason ||
      'تم التخطي يدوياً أثناء المراجعة';

    const skipEntry: FabricAuditBatchSkippedEntry = {
      model_id: currentItem.model_id,
      model_code: currentItem.model_code,
      fabric_color_id: currentItem.fabric_color_id,
      fabric_label: formatFabricLabel(currentItem),
      reason
    };

    const nextSkipped = [...reviewSkipped, skipEntry];
    setReviewSkipped(nextSkipped);
    setReviewItemError(null);

    if (currentIndex + 1 >= reviewQueue.length) {
      finishReviewToSummary(reviewReconciled, nextSkipped, reviewDeductedKg, reviewRefundedKg);
    } else {
      setCurrentIndex((i) => i + 1);
    }
  }, [
    currentItem,
    currentEval,
    currentIndex,
    reviewBusy,
    reviewItemError,
    reviewSkipped,
    reviewReconciled,
    reviewDeductedKg,
    reviewRefundedKg,
    reviewQueue.length,
    finishReviewToSummary
  ]);

  // Keyboard support in Step 3A: Enter approves when not focused on a form control/button
  useEffect(() => {
    if (step !== 'review' || reviewBusy || !currentItem) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'BUTTON' ||
          target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT')
      ) {
        return;
      }
      if (e.key === 'Enter' && !reviewItemError) {
        e.preventDefault();
        handleReviewApprove();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [step, reviewBusy, currentItem, reviewItemError, handleReviewApprove]);

  const modeTitleLabel =
    selectedMode === 'sync_to_planned'
      ? 'التسوية على رقم التصميم'
      : 'التسوية على المقصوص الفعلي بالقص';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="auto-reconcile-wizard-title"
      className="fixed inset-0 z-50 bg-slate-900/60 dark:bg-black/75 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto"
    >
      <div className="bg-white dark:bg-[#1e1f20] rounded-2xl w-full max-w-xl max-h-[92vh] overflow-y-auto p-4 sm:p-6 shadow-2xl border border-slate-200 dark:border-[#3c4043] space-y-4 my-auto animate-in fade-in zoom-in-95 duration-150">
        {/* Modal Header */}
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 dark:border-[#3c4043] pb-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <div className="p-2 rounded-xl bg-indigo-50 dark:bg-[#8ab4f8]/15 text-indigo-600 dark:text-[#8ab4f8] shrink-0">
              <Sparkles className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3
                id="auto-reconcile-wizard-title"
                className="text-sm sm:text-base font-black text-slate-900 dark:text-[#e3e3e3]"
              >
                معالج التسوية التلقائية لفروقات القماش
              </h3>
              <p className="text-[11px] font-bold text-slate-500 dark:text-[#c4c7c5] mt-0.5">
                {step === 'choose_mode' && 'الخطوة 1 من 2 — على ماذا تريد التسوية؟'}
                {step === 'choose_style' && 'الخطوة 2 من 2 — كيف تريد التنفيذ؟'}
                {step === 'review' && `مراجعة بند ببند • ${modeTitleLabel}`}
                {step === 'auto_running' && `تنفيذ تلقائي • ${modeTitleLabel}`}
                {step === 'summary' && 'ملخص إتمام التسوية'}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isBusy}
            onClick={handleRequestClose}
            aria-label="إغلاق"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-[#e3e3e3] hover:bg-slate-100 dark:hover:bg-[#28292c] cursor-pointer disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* ============================================================ */}
        {/* STATE 1 — Choose Target Mode ("على ماذا تريد التسوية؟")       */}
        {/* ============================================================ */}
        {step === 'choose_mode' && (
          <div className="space-y-4">
            <div className="rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] px-3.5 py-2.5">
              <p className="text-xs sm:text-sm font-black text-slate-900 dark:text-[#e3e3e3]">
                عايز تساوي على فرق التصميم ولا فرق القص؟
              </p>
              <p className="text-[11px] font-semibold text-slate-500 dark:text-[#c4c7c5] mt-0.5">
                سيتم تطبيق التسوية على البنود المعروضة حالياً ({toLatinDigits(snapshotRows.length)} بند).
              </p>
            </div>

            <div className="grid grid-cols-1 gap-3">
              {/* Option 1: sync_to_planned */}
              {(() => {
                const count = plannedEligibleRows.length;
                const disabled = count === 0;
                const active = selectedMode === 'sync_to_planned' && !disabled;
                return (
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => setSelectedMode('sync_to_planned')}
                    className={`w-full text-start rounded-2xl border p-4 transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                      active
                        ? 'border-indigo-500 bg-indigo-50/60 dark:bg-[#8ab4f8]/12 ring-2 ring-indigo-500/20 dark:ring-[#8ab4f8]/25'
                        : 'border-slate-200 dark:border-[#3c4043] bg-slate-50/60 dark:bg-[#28292c] hover:border-indigo-300 dark:hover:border-[#8ab4f8]/50'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-start gap-3 min-w-0">
                        <div
                          className={`p-2 rounded-xl shrink-0 ${
                            active
                              ? 'bg-indigo-600 text-white'
                              : 'bg-white dark:bg-[#1e1f20] text-indigo-600 dark:text-[#8ab4f8] border border-slate-200 dark:border-[#3c4043]'
                          }`}
                        >
                          <Scale className="w-4 h-4" />
                        </div>
                        <div className="min-w-0 space-y-1">
                          <p className="text-xs sm:text-sm font-black text-slate-900 dark:text-[#e3e3e3]">
                            التسوية على رقم التصميم
                          </p>
                          <p className="text-[11px] font-semibold text-slate-600 dark:text-[#c4c7c5] leading-relaxed">
                            تعديل رصيد المخزن ليطابق الوزن المخطط في التصميم
                          </p>
                        </div>
                      </div>
                      <span
                        className={`px-2.5 py-1 rounded-full text-[11px] font-black font-mono tabular-nums shrink-0 ${
                          active
                            ? 'bg-indigo-600 text-white'
                            : 'bg-slate-200/80 dark:bg-[#3c4043] text-slate-800 dark:text-[#e3e3e3]'
                        }`}
                      >
                        {toLatinDigits(count)} بند
                      </span>
                    </div>
                  </button>
                );
              })()}

              {/* Option 2: sync_to_actual_cut */}
              {(() => {
                const count = cutEligibleRows.length;
                const disabled = count === 0;
                const active = selectedMode === 'sync_to_actual_cut' && !disabled;
                return (
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => setSelectedMode('sync_to_actual_cut')}
                    className={`w-full text-start rounded-2xl border p-4 transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                      active
                        ? 'border-emerald-500 bg-emerald-50/60 dark:bg-emerald-950/35 ring-2 ring-emerald-500/20'
                        : 'border-slate-200 dark:border-[#3c4043] bg-slate-50/60 dark:bg-[#28292c] hover:border-emerald-400 dark:hover:border-emerald-600/60'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-start gap-3 min-w-0">
                        <div
                          className={`p-2 rounded-xl shrink-0 ${
                            active
                              ? 'bg-emerald-600 text-white'
                              : 'bg-white dark:bg-[#1e1f20] text-emerald-600 dark:text-emerald-400 border border-slate-200 dark:border-[#3c4043]'
                          }`}
                        >
                          <Scissors className="w-4 h-4" />
                        </div>
                        <div className="min-w-0 space-y-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <p className="text-xs sm:text-sm font-black text-slate-900 dark:text-[#e3e3e3]">
                              التسوية على المقصوص الفعلي بالقص
                            </p>
                            <span className="px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 text-[9px] font-black">
                              صفر فائض وهمي
                            </span>
                          </div>
                          <p className="text-[11px] font-semibold text-slate-600 dark:text-[#c4c7c5] leading-relaxed">
                            تعديل رصيد المخزن والتصميم ليطابق المقصوص الفعلي في الفرشات (صفر فائض وهمي)
                          </p>
                        </div>
                      </div>
                      <span
                        className={`px-2.5 py-1 rounded-full text-[11px] font-black font-mono tabular-nums shrink-0 ${
                          active
                            ? 'bg-emerald-600 text-white'
                            : 'bg-slate-200/80 dark:bg-[#3c4043] text-slate-800 dark:text-[#e3e3e3]'
                        }`}
                      >
                        {toLatinDigits(count)} بند
                      </span>
                    </div>
                  </button>
                );
              })()}
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-200 dark:border-[#3c4043]">
              <button
                type="button"
                onClick={handleRequestClose}
                className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#333539] text-slate-700 dark:text-[#e3e3e3] border border-slate-200 dark:border-[#3c4043] text-xs font-bold transition cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="button"
                disabled={activeModeRows.length === 0}
                onClick={() => setStep('choose_style')}
                className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black shadow-xs transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <span>التالي</span>
              </button>
            </div>
          </div>
        )}

        {/* ============================================================ */}
        {/* STATE 2 — Choose Execution Style ("كيف تريد التنفيذ؟")        */}
        {/* ============================================================ */}
        {step === 'choose_style' && (
          <div className="space-y-4">
            <div className="rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] px-3.5 py-2.5">
              <p className="text-xs sm:text-sm font-black text-slate-900 dark:text-[#e3e3e3]">
                عايز تراجع عليهم الأول ولا تساويهم أوتوماتيك؟
              </p>
            </div>

            {/* Target Mode & Estimated Totals Preview Banner */}
            <div className="rounded-2xl bg-indigo-50/70 dark:bg-[#28292c] border border-indigo-200 dark:border-[#3c4043] p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-black text-indigo-800 dark:text-[#8ab4f8]">
                  {selectedMode === 'sync_to_planned' ? (
                    <Scale className="w-3.5 h-3.5" />
                  ) : (
                    <Scissors className="w-3.5 h-3.5" />
                  )}
                  <span>{modeTitleLabel}</span>
                </span>
                <span className="px-2.5 py-0.5 rounded-full bg-indigo-600 text-white text-[11px] font-black font-mono tabular-nums">
                  {toLatinDigits(previewStats.count)} بند في القائمة
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2 text-center">
                <div className="rounded-xl bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] px-3 py-2">
                  <p className="text-[10px] font-bold text-slate-500 dark:text-[#c4c7c5]">
                    تقدير الخصم من المخزن
                  </p>
                  <p className="text-sm font-black text-rose-700 dark:text-rose-400 font-mono tabular-nums">
                    {formatNum(previewStats.deductKg)} كجم
                  </p>
                </div>
                <div className="rounded-xl bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] px-3 py-2">
                  <p className="text-[10px] font-bold text-slate-500 dark:text-[#c4c7c5]">
                    تقدير الإرجاع للمخزن
                  </p>
                  <p className="text-sm font-black text-emerald-700 dark:text-emerald-400 font-mono tabular-nums">
                    {formatNum(previewStats.refundKg)} كجم
                  </p>
                </div>
              </div>

              {previewStats.guardedCount > 0 && (
                <div className="flex items-center gap-2 text-[11px] font-bold text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-800/60 rounded-xl px-3 py-2">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    يوجد {toLatinDigits(previewStats.guardedCount)} بند عليه مانع مخزني مبدئي — سيتم تخطيه بأمان مع عرض السبب.
                  </span>
                </div>
              )}
            </div>

            {/* Optional Note Input */}
            <div>
              <label className="block text-[11px] font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">
                ملاحظة التسوية (اختياري)
              </label>
              <input
                type="text"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="سبب أو مرجع التسوية (يُحفظ في سجل الحركات والتدقيق)..."
                className="w-full px-3.5 py-2 rounded-xl text-xs font-semibold bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#8e918f] focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            {/* Execution Style Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {/* Review One-by-One */}
              <button
                type="button"
                onClick={startReviewMode}
                className="group text-start rounded-2xl border border-slate-200 dark:border-[#3c4043] bg-slate-50/70 dark:bg-[#28292c] hover:border-indigo-500 dark:hover:border-[#8ab4f8] hover:bg-indigo-50/50 dark:hover:bg-[#8ab4f8]/10 p-4 transition cursor-pointer space-y-2"
              >
                <div className="flex items-center gap-2.5">
                  <div className="p-2 rounded-xl bg-indigo-600 text-white shrink-0">
                    <ListChecks className="w-4 h-4" />
                  </div>
                  <span className="text-xs sm:text-sm font-black text-slate-900 dark:text-[#e3e3e3]">
                    مراجعة بند ببند
                  </span>
                </div>
                <p className="text-[11px] font-semibold text-slate-600 dark:text-[#c4c7c5] leading-relaxed">
                  اعرضلي كل بند وأنا أدوس موافق وينقل على اللي بعده فوراً
                </p>
              </button>

              {/* Auto Batch All */}
              <button
                type="button"
                onClick={runBatchAutoReconcile}
                className="group text-start rounded-2xl border border-emerald-200 dark:border-emerald-800/60 bg-emerald-50/50 dark:bg-emerald-950/25 hover:border-emerald-500 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 p-4 transition cursor-pointer space-y-2"
              >
                <div className="flex items-center gap-2.5">
                  <div className="p-2 rounded-xl bg-emerald-600 text-white shrink-0">
                    <Zap className="w-4 h-4" />
                  </div>
                  <span className="text-xs sm:text-sm font-black text-emerald-900 dark:text-emerald-200">
                    تسوية الكل أوتوماتيك
                  </span>
                </div>
                <p className="text-[11px] font-semibold text-emerald-800/90 dark:text-emerald-300/90 leading-relaxed">
                  نفّذ التسوية على كل البنود المؤهلة دفعة واحدة (مع تخطي أي بند عليه مانع مخزني تلقائياً)
                </p>
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200 dark:border-[#3c4043]">
              <button
                type="button"
                onClick={() => setStep('choose_mode')}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#333539] text-slate-700 dark:text-[#e3e3e3] border border-slate-200 dark:border-[#3c4043] text-xs font-bold transition cursor-pointer"
              >
                <ArrowRight className="w-3.5 h-3.5" />
                <span>رجوع</span>
              </button>
              <button
                type="button"
                onClick={handleRequestClose}
                className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#333539] text-slate-700 dark:text-[#e3e3e3] border border-slate-200 dark:border-[#3c4043] text-xs font-bold transition cursor-pointer"
              >
                إغلاق
              </button>
            </div>
          </div>
        )}

        {/* ============================================================ */}
        {/* STATE 3A — Fast Step-by-Step Review Mode (review)             */}
        {/* ============================================================ */}
        {step === 'review' && currentItem && currentEval && (
          <div className="space-y-4">
            {/* Progress Header + Smooth Bar + Live Mini Counters */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-black text-slate-900 dark:text-[#e3e3e3] font-mono tabular-nums">
                  بند {toLatinDigits(currentIndex + 1)} من {toLatinDigits(reviewQueue.length)}
                </span>
                <div className="flex items-center gap-2 text-[11px] font-bold">
                  <span className="px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60 tabular-nums">
                    تمت تسويته: {toLatinDigits(reviewReconciled.length)}
                  </span>
                  <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#c4c7c5] border border-slate-200 dark:border-[#3c4043] tabular-nums">
                    تم تخطيه: {toLatinDigits(reviewSkipped.length)}
                  </span>
                </div>
              </div>
              <div className="h-2 w-full rounded-full bg-slate-200 dark:bg-[#28292c] overflow-hidden">
                <div
                  className="h-full rounded-full bg-indigo-600 dark:bg-[#8ab4f8] transition-all duration-300"
                  style={{
                    width: `${Math.min(
                      100,
                      Math.round(((currentIndex + 1) / Math.max(1, reviewQueue.length)) * 100)
                    )}%`
                  }}
                />
              </div>
            </div>

            {/* Single-Item Focused Card */}
            <div className="rounded-2xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] p-4 space-y-3.5">
              {/* Model & Fabric Identity */}
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="space-y-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm sm:text-base font-black text-indigo-700 dark:text-[#8ab4f8] font-mono">
                      موديل {toLatinDigits(currentItem.model_code)}
                    </span>
                    <span className="px-2 py-0.5 rounded-full bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] text-[10px] font-bold text-slate-600 dark:text-[#c4c7c5]">
                      {currentItem.model_status}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span
                      className="w-3.5 h-3.5 rounded-full border border-slate-300 dark:border-[#3c4043] shrink-0"
                      style={{ backgroundColor: currentItem.hex_code || '#64748b' }}
                    />
                    <p className="text-xs sm:text-sm font-black text-slate-900 dark:text-[#e3e3e3]">
                      {currentItem.fabric_name} — {currentItem.color_code}
                      {currentItem.color_name ? ` (${currentItem.color_name})` : ''}
                    </p>
                  </div>
                </div>
                <div className="text-end shrink-0">
                  <p className="text-[10px] font-bold text-slate-500 dark:text-[#c4c7c5]">
                    رصيد المخزن الحالي
                  </p>
                  <p className="text-xs font-black text-emerald-700 dark:text-emerald-400 font-mono tabular-nums">
                    {formatNum(currentItem.fabric_remaining_kg)} {currentItem.unit}
                  </p>
                </div>
              </div>

              {/* Compact 4-Stat Grid */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
                <div className="rounded-xl bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] p-2.5">
                  <p className="text-[10px] font-bold text-slate-500 dark:text-[#c4c7c5]">
                    المخطط بالتصميم
                  </p>
                  <p className="text-sm font-black text-slate-900 dark:text-[#e3e3e3] font-mono tabular-nums">
                    {formatNum(currentItem.planned_kg)}
                  </p>
                </div>
                <div className="rounded-xl bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] p-2.5">
                  <p className="text-[10px] font-bold text-slate-500 dark:text-[#c4c7c5]">
                    المصروف الفعلي
                  </p>
                  <p className="text-sm font-black text-blue-700 dark:text-[#8ab4f8] font-mono tabular-nums">
                    {formatNum(currentItem.actual_issued_kg)}
                  </p>
                </div>
                <div className="rounded-xl bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] p-2.5">
                  <p className="text-[10px] font-bold text-slate-500 dark:text-[#c4c7c5]">
                    المقصوص بالفرشات
                  </p>
                  <p className="text-sm font-black text-rose-700 dark:text-rose-400 font-mono tabular-nums">
                    {formatNum(currentItem.actual_cut_kg)}
                  </p>
                </div>
                <div className="rounded-xl bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] p-2.5">
                  <p className="text-[10px] font-bold text-slate-500 dark:text-[#c4c7c5]">
                    المتاح بالمخزن
                  </p>
                  <p className="text-sm font-black text-emerald-700 dark:text-emerald-400 font-mono tabular-nums">
                    {formatNum(currentItem.fabric_remaining_kg)}
                  </p>
                </div>
              </div>

              {/* Action Preview Banner OR Safety Guard Warning Banner */}
              {currentEval.guardReason ? (
                <div className="rounded-xl bg-amber-50 dark:bg-amber-950/35 border border-amber-300 dark:border-amber-700/70 p-3 flex items-start gap-2.5 text-amber-900 dark:text-amber-200">
                  <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                  <div className="space-y-0.5 text-xs">
                    <p className="font-black">تنبيه مانع سلامة مخزني</p>
                    <p className="font-semibold leading-relaxed">{currentEval.guardReason}</p>
                  </div>
                </div>
              ) : (
                <div
                  className={`rounded-xl border p-3 flex items-start gap-2.5 text-xs ${
                    currentEval.delta > 0
                      ? 'bg-indigo-50/70 dark:bg-[#8ab4f8]/10 border-indigo-200 dark:border-[#8ab4f8]/30 text-indigo-900 dark:text-[#e3e3e3]'
                      : 'bg-emerald-50/70 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800/60 text-emerald-900 dark:text-emerald-200'
                  }`}
                >
                  <CheckCircle2
                    className={`w-4 h-4 shrink-0 mt-0.5 ${
                      currentEval.delta > 0
                        ? 'text-indigo-600 dark:text-[#8ab4f8]'
                        : 'text-emerald-600 dark:text-emerald-400'
                    }`}
                  />
                  <div className="space-y-0.5">
                    <p className="font-black">معاينة الإجراء عند الضغط على موافق:</p>
                    <p className="font-semibold leading-relaxed">{currentEval.actionDescription}</p>
                  </div>
                </div>
              )}

              {/* Inline Backend Error (if approve returned 400) */}
              {reviewItemError && (
                <div className="rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-300 dark:border-rose-800/70 p-3 flex items-start gap-2 text-rose-800 dark:text-rose-200 text-xs">
                  <AlertTriangle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <p className="font-black">تعذر تسوية هذا البند:</p>
                    <p className="font-semibold leading-relaxed">{reviewItemError}</p>
                  </div>
                </div>
              )}
            </div>

            {/* Action Footer */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200 dark:border-[#3c4043]">
              <button
                type="button"
                disabled={reviewBusy}
                onClick={handleRequestClose}
                className="px-3.5 py-2 rounded-xl text-xs font-bold text-slate-500 dark:text-[#c4c7c5] hover:text-slate-800 dark:hover:text-[#e3e3e3] hover:bg-slate-100 dark:hover:bg-[#28292c] transition cursor-pointer disabled:opacity-40"
              >
                إغلاق
              </button>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={reviewBusy}
                  onClick={handleReviewSkip}
                  className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#333539] text-slate-700 dark:text-[#e3e3e3] border border-slate-200 dark:border-[#3c4043] text-xs font-bold transition cursor-pointer disabled:opacity-50"
                >
                  <SkipForward className="w-3.5 h-3.5" />
                  <span>تخطي</span>
                </button>
                <button
                  type="button"
                  disabled={reviewBusy}
                  onClick={handleReviewApprove}
                  className="inline-flex items-center gap-1.5 px-6 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black shadow-xs transition cursor-pointer disabled:opacity-60"
                >
                  {reviewBusy ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <CheckCircle2 className="w-4 h-4" />
                  )}
                  <span>{reviewBusy ? 'جارٍ التنفيذ...' : 'موافق'}</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ============================================================ */}
        {/* STATE 3B — Batch Auto-Reconcile Execution (auto)              */}
        {/* ============================================================ */}
        {step === 'auto_running' && (
          <div className="py-8 px-4 text-center space-y-4">
            {!batchError ? (
              <>
                <div className="w-14 h-14 mx-auto rounded-2xl bg-indigo-50 dark:bg-[#8ab4f8]/15 text-indigo-600 dark:text-[#8ab4f8] flex items-center justify-center">
                  <Loader2 className="w-7 h-7 animate-spin" />
                </div>
                <div className="space-y-1">
                  <p className="text-sm sm:text-base font-black text-slate-900 dark:text-[#e3e3e3]">
                    جاري تنفيذ التسوية التلقائية على {toLatinDigits(activeModeRows.length)} بند...
                  </p>
                  <p className="text-xs font-semibold text-slate-500 dark:text-[#c4c7c5]">
                    يتم تنفيذ كل بند داخل معاملة ذرية مستقلة مع تخطي أي بند عليه مانع مخزني بأمان.
                  </p>
                </div>
              </>
            ) : (
              <div className="space-y-4">
                <div className="rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 p-4 text-rose-800 dark:text-rose-200 space-y-1">
                  <AlertTriangle className="w-6 h-6 text-rose-600 dark:text-rose-400 mx-auto mb-1" />
                  <p className="text-xs sm:text-sm font-black">تعذر إتمام التسوية الجماعية</p>
                  <p className="text-xs font-semibold">{batchError}</p>
                </div>
                <div className="flex items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setBatchError(null);
                      setStep('choose_style');
                    }}
                    className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#333539] text-slate-700 dark:text-[#e3e3e3] border border-slate-200 dark:border-[#3c4043] text-xs font-bold cursor-pointer"
                  >
                    رجوع
                  </button>
                  <button
                    type="button"
                    onClick={runBatchAutoReconcile}
                    className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black cursor-pointer"
                  >
                    إعادة المحاولة
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ============================================================ */}
        {/* STATE 4 — Completion Summary                                  */}
        {/* ============================================================ */}
        {step === 'summary' && summaryResult && (
          <div className="space-y-4">
            {/* Hero Result Banner */}
            <div
              className={`rounded-2xl border p-4 text-center space-y-1.5 ${
                summaryResult.reconciled_count > 0
                  ? 'bg-emerald-50/70 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800/60'
                  : 'bg-amber-50/70 dark:bg-amber-950/30 border-amber-200 dark:border-amber-800/60'
              }`}
            >
              {summaryResult.reconciled_count > 0 ? (
                <CheckCircle2 className="w-8 h-8 text-emerald-600 dark:text-emerald-400 mx-auto" />
              ) : (
                <AlertTriangle className="w-8 h-8 text-amber-600 dark:text-amber-400 mx-auto" />
              )}
              <h4
                className={`text-sm sm:text-base font-black ${
                  summaryResult.reconciled_count > 0
                    ? 'text-emerald-900 dark:text-emerald-200'
                    : 'text-amber-900 dark:text-amber-200'
                }`}
              >
                تمت تسوية {toLatinDigits(summaryResult.reconciled_count)} بند بنجاح
              </h4>
              <p className="text-[11px] font-semibold text-slate-600 dark:text-[#c4c7c5]">
                {summaryResult.mode === 'sync_to_planned'
                  ? 'وضع التسوية: التسوية على رقم التصميم'
                  : 'وضع التسوية: التسوية على المقصوص الفعلي بالقص'}
              </p>
            </div>

            {/* Metric Cards */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
              <div className="rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] p-2.5">
                <p className="text-[10px] font-bold text-slate-500 dark:text-[#c4c7c5]">تمت تسويته</p>
                <p className="text-base font-black text-emerald-700 dark:text-emerald-400 font-mono tabular-nums">
                  {toLatinDigits(summaryResult.reconciled_count)}
                </p>
              </div>
              <div className="rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] p-2.5">
                <p className="text-[10px] font-bold text-slate-500 dark:text-[#c4c7c5]">تم تخطيه</p>
                <p className="text-base font-black text-amber-700 dark:text-amber-400 font-mono tabular-nums">
                  {toLatinDigits(summaryResult.skipped_count)}
                </p>
              </div>
              <div className="rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] p-2.5">
                <p className="text-[10px] font-bold text-slate-500 dark:text-[#c4c7c5]">
                  إجمالي المخصوم (كجم)
                </p>
                <p className="text-base font-black text-rose-700 dark:text-rose-400 font-mono tabular-nums">
                  {formatNum(summaryResult.total_deducted_kg)}
                </p>
              </div>
              <div className="rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] p-2.5">
                <p className="text-[10px] font-bold text-slate-500 dark:text-[#c4c7c5]">
                  إجمالي المرتجع (كجم)
                </p>
                <p className="text-base font-black text-blue-700 dark:text-[#8ab4f8] font-mono tabular-nums">
                  {formatNum(summaryResult.total_refunded_kg)}
                </p>
              </div>
            </div>

            {/* Skipped Items Collapsible/Scrollable List */}
            {summaryResult.skipped.length > 0 && (
              <div className="rounded-2xl bg-slate-50 dark:bg-[#28292c] border border-amber-200 dark:border-amber-800/60 overflow-hidden">
                <button
                  type="button"
                  onClick={() => setSkippedListExpanded((v) => !v)}
                  className="w-full flex items-center justify-between gap-2 px-3.5 py-2.5 text-xs font-black text-amber-900 dark:text-amber-200 hover:bg-amber-50/70 dark:hover:bg-amber-950/30 transition cursor-pointer"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                    <span>
                      البنود المتخطاة ({toLatinDigits(summaryResult.skipped.length)}) وأسباب التخطي
                    </span>
                  </span>
                  {skippedListExpanded ? (
                    <ChevronUp className="w-4 h-4" />
                  ) : (
                    <ChevronDown className="w-4 h-4" />
                  )}
                </button>

                {skippedListExpanded && (
                  <div className="max-h-56 overflow-y-auto divide-y divide-slate-200 dark:divide-[#3c4043] border-t border-amber-200/80 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20]">
                    {summaryResult.skipped.map((item, idx) => (
                      <div
                        key={`skip-${item.model_id}-${item.fabric_color_id}-${idx}`}
                        className="p-3 space-y-1 text-xs"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-black text-indigo-700 dark:text-[#8ab4f8] font-mono">
                            موديل {toLatinDigits(item.model_code || item.model_id)}
                          </span>
                          {item.fabric_label && (
                            <span className="font-bold text-slate-700 dark:text-[#e3e3e3]">
                              • {item.fabric_label}
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] font-semibold text-rose-700 dark:text-rose-300 leading-relaxed">
                          {item.reason}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="flex justify-end pt-2 border-t border-slate-200 dark:border-[#3c4043]">
              <button
                type="button"
                onClick={() => onClose(summaryResult.reconciled_count > 0, summaryResult)}
                className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black shadow-xs transition cursor-pointer"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>إغلاق وتحديث الجدول</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
