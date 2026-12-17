import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Loader2,
  RefreshCw,
  Scale,
  Search,
  X
} from 'lucide-react';
import { api } from '../api/client';
import { useApp } from '../context/AppContext';
import { Fabric, FabricColor, FabricCycleCountSession } from '../types';
import { formatLatinDateTime, toLatinDigits } from '../utils/latinDigits';
import { useModalBackHandler } from '../utils/mobileBackNav';

interface FabricCycleCountModalProps {
  open: boolean;
  onClose: () => void;
  targetColorId?: string | null;
}

type CycleCountTab = 'new' | 'archive';
type RowFilterPill = 'all' | 'positive_stock' | 'entered_only';

const normalizeArabicSearch = (value: string): string =>
  toLatinDigits(value || '')
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ')
    .trim();

const formatTodayTitle = (): string => {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return toLatinDigits(`جرد مخزن القماش — ${y}/${m}/${d}`);
};

const round3 = (n: number): number => Math.round(n * 1000) / 1000;
const round2 = (n: number): number => Math.round(n * 100) / 100;

const fmtKg = (n: number): string =>
  toLatinDigits(round3(n).toLocaleString('en-US', { maximumFractionDigits: 3 }));

const fmtPct = (n: number): string =>
  toLatinDigits(round2(n).toLocaleString('en-US', { maximumFractionDigits: 2 }));

interface ComputedCountRow {
  color: FabricColor;
  fabric: Fabric | undefined;
  fabricName: string;
  unit: string;
  label: string;
  systemKg: number;
  rawInput: string;
  hasInput: boolean;
  actualKg: number | null;
  varianceKg: number;
  variancePct: number;
  hasVariance: boolean;
  isShortage: boolean;
  isSurplus: boolean;
  isSignificantShortage: boolean;
  note: string;
}

export const FabricCycleCountModal: React.FC<FabricCycleCountModalProps> = ({
  open,
  onClose,
  targetColorId = null
}) => {
  const { fabrics, fabricColors, refreshState, addFlashMessage } = useApp();

  useModalBackHandler(open, onClose);

  const isSingleColorMode = Boolean(targetColorId);
  const singleInputRef = useRef<HTMLInputElement | null>(null);
  const [singleScaleInput, setSingleScaleInput] = useState<string>('');
  const [singleNote, setSingleNote] = useState<string>('');

  const [activeTab, setActiveTab] = useState<CycleCountTab>('new');
  const [title, setTitle] = useState<string>(() => formatTodayTitle());
  const [sessionNote, setSessionNote] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedFabricId, setSelectedFabricId] = useState<string>('all');
  const [filterPill, setFilterPill] = useState<RowFilterPill>('all');

  // Map color.id -> raw input string for actual weighed kg (blank = skip)
  const [scaleInputs, setScaleInputs] = useState<Record<string, string>>({});
  const [rowNotes, setRowNotes] = useState<Record<string, string>>({});

  // Confirmation step before submitting
  const [showConfirmStep, setShowConfirmStep] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);

  // Archive sessions state
  const [sessions, setSessions] = useState<FabricCycleCountSession[]>([]);
  const [loadingSessions, setLoadingSessions] = useState<boolean>(false);
  const [sessionsError, setSessionsError] = useState<string>('');
  const [expandedSessionIds, setExpandedSessionIds] = useState<Record<number, boolean>>({});

  const fetchSessions = useCallback(async () => {
    setLoadingSessions(true);
    setSessionsError('');
    try {
      const data = await api.getFabricCycleCounts();
      setSessions(Array.isArray(data) ? data : []);
    } catch (err: any) {
      setSessionsError(err?.message || 'تعذر تحميل أرشيف الجرود السابقة.');
    } finally {
      setLoadingSessions(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setShowConfirmStep(false);
    if (targetColorId) {
      setSingleScaleInput('');
      setSingleNote('');
      requestAnimationFrame(() => {
        singleInputRef.current?.focus();
      });
      return;
    }
    setTitle(formatTodayTitle());
    fetchSessions();
  }, [open, targetColorId, fetchSessions]);

  const fabricsById = useMemo(() => {
    const map = new Map<string, Fabric>();
    fabrics.forEach((f) => map.set(f.id, f));
    return map;
  }, [fabrics]);

  const allRows: ComputedCountRow[] = useMemo(() => {
    return fabricColors
      .filter((col) => {
        const fab = fabricsById.get(col.fabric_id);
        return !fab || !fab.is_deleted;
      })
      .map((color) => {
        const fabric = fabricsById.get(color.fabric_id);
        const fabricName = fabric?.name || 'خامة غير معروفة';
        const unit = fabric?.unit || 'كجم';
        const label = `${fabricName} - ${color.color_code}${color.color_name ? ` (${color.color_name})` : ''}`;
        const systemKg = round3(Math.max(0, Number(color.quantity) || 0));
        const rawInput = scaleInputs[color.id] ?? '';
        const cleaned = toLatinDigits(rawInput).trim();
        const parsed = cleaned === '' ? NaN : Number(cleaned);
        const hasInput = cleaned !== '' && Number.isFinite(parsed) && parsed >= 0;
        const actualKg = hasInput ? round3(parsed) : null;
        const varianceKg = actualKg !== null ? round3(actualKg - systemKg) : 0;
        const variancePct =
          actualKg === null
            ? 0
            : systemKg > 0
            ? round2((varianceKg / systemKg) * 100)
            : varianceKg > 0
            ? 100
            : 0;
        const hasVariance = hasInput && Math.abs(varianceKg) >= 0.001;
        const isShortage = hasVariance && varianceKg < 0;
        const isSurplus = hasVariance && varianceKg > 0;
        const isSignificantShortage =
          isShortage && (Math.abs(varianceKg) >= 5 || Math.abs(variancePct) >= 2);

        return {
          color,
          fabric,
          fabricName,
          unit,
          label,
          systemKg,
          rawInput,
          hasInput,
          actualKg,
          varianceKg,
          variancePct,
          hasVariance,
          isShortage,
          isSurplus,
          isSignificantShortage,
          note: rowNotes[color.id] || ''
        };
      })
      .sort((a, b) => a.label.localeCompare(b.label, 'ar'));
  }, [fabricColors, fabricsById, scaleInputs, rowNotes]);

  const filteredRows = useMemo(() => {
    const q = normalizeArabicSearch(searchQuery);
    return allRows.filter((row) => {
      if (selectedFabricId !== 'all' && row.color.fabric_id !== selectedFabricId) return false;
      if (filterPill === 'positive_stock' && row.systemKg <= 0) return false;
      if (filterPill === 'entered_only' && !row.hasInput) return false;
      if (q) {
        const hay = normalizeArabicSearch(
          `${row.fabricName} ${row.color.color_code} ${row.color.color_name || ''}`
        );
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [allRows, searchQuery, selectedFabricId, filterPill]);

  const enteredRows = useMemo(() => allRows.filter((r) => r.hasInput), [allRows]);
  const varianceRows = useMemo(() => enteredRows.filter((r) => r.hasVariance), [enteredRows]);

  const summary = useMemo(() => {
    let shortageKg = 0;
    let surplusKg = 0;
    let significantShortageCount = 0;
    varianceRows.forEach((row) => {
      if (row.isShortage) {
        shortageKg += Math.abs(row.varianceKg);
        if (row.isSignificantShortage) significantShortageCount += 1;
      } else if (row.isSurplus) {
        surplusKg += row.varianceKg;
      }
    });
    return {
      countedCount: enteredRows.length,
      varianceCount: varianceRows.length,
      shortageKg: round3(shortageKg),
      surplusKg: round3(surplusKg),
      significantShortageCount
    };
  }, [enteredRows, varianceRows]);

  const handleScaleChange = (colorId: string, val: string) => {
    const clean = toLatinDigits(val);
    setScaleInputs((prev) => ({ ...prev, [colorId]: clean }));
  };

  const targetSingleRow = useMemo(() => {
    if (!targetColorId) return null;
    return allRows.find((r) => r.color.id === targetColorId) || null;
  }, [allRows, targetColorId]);

  const singleComputed = useMemo(() => {
    if (!targetSingleRow) return null;
    const systemKg = targetSingleRow.systemKg;
    const cleaned = toLatinDigits(singleScaleInput).trim();
    const parsed = cleaned === '' ? NaN : Number(cleaned);
    const hasInput = cleaned !== '' && Number.isFinite(parsed) && parsed >= 0;
    const actualKg = hasInput ? round3(parsed) : null;
    const varianceKg = actualKg !== null ? round3(actualKg - systemKg) : 0;
    const variancePct =
      actualKg === null
        ? 0
        : systemKg > 0
        ? round2((varianceKg / systemKg) * 100)
        : varianceKg > 0
        ? 100
        : 0;
    const hasVariance = hasInput && Math.abs(varianceKg) >= 0.001;
    const isShortage = hasVariance && varianceKg < 0;
    const isSurplus = hasVariance && varianceKg > 0;
    const isSignificantShortage =
      isShortage && (Math.abs(varianceKg) >= 5 || Math.abs(variancePct) >= 2);
    return {
      row: targetSingleRow,
      systemKg,
      hasInput,
      actualKg,
      varianceKg,
      variancePct,
      hasVariance,
      isShortage,
      isSurplus,
      isSignificantShortage
    };
  }, [targetSingleRow, singleScaleInput]);

  const handleCommitSingleColor = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || !singleComputed || !singleComputed.hasInput || singleComputed.actualKg === null) {
      return;
    }
    setSubmitting(true);
    try {
      const { row, actualKg, varianceKg } = singleComputed;
      const cleanNote = singleNote.trim();
      const created = await api.createFabricCycleCount({
        title: toLatinDigits(`جرد فعلي للون — ${row.label}`),
        note: cleanNote,
        items: [
          {
            fabric_color_id: row.color.id,
            actual_scale_kg: actualKg,
            note: cleanNote
          }
        ]
      });
      await refreshState();
      const diffText =
        Math.abs(varianceKg) >= 0.001
          ? ` (الفرق: ${varianceKg > 0 ? '+' : ''}${fmtKg(varianceKg)} ${row.unit})`
          : ' (مطابق تماماً)';
      const anomalyMsg =
        created.anomalies_created_count && created.anomalies_created_count > 0
          ? ' • تم إرسال تنبيه عجز جوهري لرقابة الخامات'
          : '';
      addFlashMessage(`تم اعتماد تسوية اللون ${row.label}${diffText}${anomalyMsg}`);
      onClose();
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر اعتماد تسوية هذا اللون.', 'danger');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCommitCycleCount = async () => {
    if (submitting || enteredRows.length === 0) return;
    setSubmitting(true);
    try {
      const payload = {
        title: title.trim() || formatTodayTitle(),
        note: sessionNote.trim(),
        items: enteredRows.map((row) => ({
          fabric_color_id: row.color.id,
          actual_scale_kg: row.actualKg as number,
          note: row.note.trim()
        }))
      };
      const created = await api.createFabricCycleCount(payload);
      await refreshState();
      setScaleInputs({});
      setRowNotes({});
      setSessionNote('');
      setShowConfirmStep(false);
      setTitle(formatTodayTitle());
      setSessions((prev) => [created, ...prev.filter((s) => s.id !== created.id)]);
      setExpandedSessionIds((prev) => ({ ...prev, [created.id]: true }));
      setActiveTab('archive');
      const anomalyMsg =
        created.anomalies_created_count && created.anomalies_created_count > 0
          ? ` • تم إرسال ${toLatinDigits(created.anomalies_created_count)} تنبيه عجز لرقابة الخامات`
          : '';
      addFlashMessage(
        `تم اعتماد الجرد الفعلي (${toLatinDigits(created.total_items_counted)} لون، فروقات: ${toLatinDigits(created.items_with_variance)})${anomalyMsg}`
      );
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر اعتماد تسوية الجرد الفعلي.', 'danger');
    } finally {
      setSubmitting(false);
    }
  };

  if (!open) return null;

  if (isSingleColorMode) {
    return (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-2 sm:p-4"
        onClick={(e) => {
          if (e.target === e.currentTarget && !submitting) onClose();
        }}
      >
        <div className="bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] rounded-2xl shadow-2xl w-full max-w-lg overflow-hidden animate-in fade-in zoom-in-95 duration-150">
          {/* Header */}
          <div className="px-5 py-4 border-b border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <span className="w-9 h-9 rounded-xl bg-emerald-100 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 flex items-center justify-center shrink-0">
                <Scale className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />
              </span>
              <div className="min-w-0">
                <h2 className="text-sm sm:text-base font-black text-slate-900 dark:text-[#e3e3e3] truncate">
                  الجرد الفعلي بالميزان — لون واحد
                </h2>
                <p className="text-[11px] font-bold text-slate-500 dark:text-[#c4c7c5]">
                  تسوية رصيد اللون على الميزان ذرياً وتوثيق الفرق في السجل
                </p>
              </div>
            </div>
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="p-1.5 rounded-xl text-slate-500 dark:text-[#c4c7c5] hover:text-slate-900 dark:hover:text-[#e3e3e3] hover:bg-slate-200/70 dark:hover:bg-[#323438] transition cursor-pointer"
              aria-label="إغلاق"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {!singleComputed ? (
            <div className="p-6 text-center space-y-3">
              <p className="text-xs font-bold text-slate-600 dark:text-[#c4c7c5]">
                لم يتم العثور على بيانات هذا اللون في المخزن.
              </p>
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-full bg-slate-200 dark:bg-[#28292c] text-xs font-black text-slate-800 dark:text-[#e3e3e3] cursor-pointer"
              >
                إغلاق
              </button>
            </div>
          ) : (
            <form onSubmit={handleCommitSingleColor} className="p-5 space-y-4">
              {/* Target Color Card */}
              <div className="rounded-2xl border border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] p-3.5 flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <span
                    className="w-10 h-10 rounded-xl border border-slate-300 dark:border-[#3c4043] shadow-inner shrink-0"
                    style={{ backgroundColor: singleComputed.row.color.hex_code || '#64748b' }}
                  />
                  <div className="min-w-0">
                    <p className="text-xs font-black text-slate-900 dark:text-[#e3e3e3] truncate">
                      {singleComputed.row.fabricName}
                    </p>
                    <p className="text-[11px] font-bold text-indigo-700 dark:text-[#8ab4f8] truncate">
                      {singleComputed.row.color.color_code}
                      {singleComputed.row.color.color_name
                        ? ` (${singleComputed.row.color.color_name})`
                        : ''}
                    </p>
                  </div>
                </div>
                <div className="text-end shrink-0">
                  <span className="block text-[10px] font-bold text-slate-500 dark:text-[#c4c7c5]">
                    الرصيد الدفتري الحالي
                  </span>
                  <strong className="text-base font-black text-slate-900 dark:text-[#e3e3e3] tabular-nums">
                    {fmtKg(singleComputed.systemKg)}{' '}
                    <span className="text-[11px] font-bold opacity-75">
                      {singleComputed.row.unit}
                    </span>
                  </strong>
                </div>
              </div>

              {/* Actual Scale Weight Input */}
              <label className="block">
                <span className="block text-xs font-black text-slate-700 dark:text-[#e3e3e3] mb-1.5">
                  الوزن الفعلي على الميزان ({singleComputed.row.unit}) *
                </span>
                <input
                  ref={singleInputRef}
                  type="number"
                  min={0}
                  step="0.001"
                  required
                  value={singleScaleInput}
                  onChange={(e) => setSingleScaleInput(toLatinDigits(e.target.value))}
                  placeholder={`مثال: ${fmtKg(singleComputed.systemKg)}`}
                  className="w-full px-4 py-3 rounded-xl border-2 border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#131314] text-center text-lg font-black text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] outline-none focus:border-emerald-500 dark:focus:border-[#8ab4f8] tabular-nums"
                />
              </label>

              {/* Live Variance Display */}
              <div
                className={`rounded-2xl border p-3.5 transition ${
                  !singleComputed.hasInput
                    ? 'border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c]/60'
                    : singleComputed.isShortage
                    ? 'border-rose-300 dark:border-rose-800/70 bg-rose-50/70 dark:bg-rose-950/30'
                    : 'border-emerald-300 dark:border-emerald-800/70 bg-emerald-50/70 dark:bg-emerald-950/30'
                }`}
              >
                <div className="flex items-center justify-between gap-2 text-xs font-black tabular-nums">
                  <span className="text-slate-600 dark:text-[#c4c7c5]">الفرق المحسوب تلقائياً:</span>
                  {!singleComputed.hasInput ? (
                    <span className="text-slate-400 dark:text-[#8e918f]">أدخل الوزن الفعلي لعرض الفرق</span>
                  ) : singleComputed.hasVariance ? (
                    <span
                      className={`text-sm font-black ${
                        singleComputed.isShortage
                          ? 'text-rose-700 dark:text-rose-400'
                          : 'text-emerald-700 dark:text-emerald-400'
                      }`}
                    >
                      {singleComputed.varianceKg > 0 ? '+' : ''}
                      {fmtKg(singleComputed.varianceKg)} {singleComputed.row.unit} (
                      {singleComputed.variancePct > 0 ? '+' : ''}
                      {fmtPct(singleComputed.variancePct)}%)
                    </span>
                  ) : (
                    <span className="text-sm font-black text-emerald-700 dark:text-emerald-400">
                      مطابق 0 ✓
                    </span>
                  )}
                </div>

                {singleComputed.isSignificantShortage && (
                  <div className="mt-2.5 pt-2.5 border-t border-rose-200 dark:border-rose-800/50 flex items-center gap-2 text-[11px] font-black text-rose-800 dark:text-rose-300">
                    <AlertTriangle className="w-4 h-4 shrink-0 text-rose-600 dark:text-rose-400" />
                    <span>
                      تنبيه: عجز جوهري (≥ 5 كجم أو ≥ 2%) — سيتم إرسال إشعار فوري لرقابة الخامات.
                    </span>
                  </div>
                )}
              </div>

              {/* Optional Note */}
              <label className="block">
                <span className="block text-xs font-black text-slate-700 dark:text-[#c4c7c5] mb-1">
                  ملاحظة التسوية / سبب الفرق (اختياري)
                </span>
                <input
                  type="text"
                  value={singleNote}
                  onChange={(e) => setSingleNote(e.target.value)}
                  placeholder="مثال: وزن الرول المتبقي على الميزان الرقمي..."
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-bold text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] outline-none focus:border-indigo-500 dark:focus:border-[#8ab4f8]"
                />
              </label>

              {/* Actions */}
              <div className="flex items-center gap-2 pt-1">
                <button
                  type="submit"
                  disabled={submitting || !singleComputed.hasInput}
                  className="flex-1 inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black shadow-sm transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {submitting ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>جارٍ اعتماد التسوية...</span>
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="w-4 h-4" />
                      <span>اعتماد تسوية هذا اللون</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={onClose}
                  className="px-4 py-2.5 rounded-full bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] text-xs font-black transition cursor-pointer disabled:opacity-50"
                >
                  إلغاء
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-2 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
    >
      <div className="bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] rounded-2xl shadow-2xl w-full max-w-6xl max-h-[92vh] flex flex-col overflow-hidden">
        {/* Modal Header */}
        <div className="px-4 sm:px-6 py-4 border-b border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <span className="w-10 h-10 rounded-xl bg-indigo-100 dark:bg-[#8ab4f8]/15 border border-indigo-200 dark:border-[#8ab4f8]/30 flex items-center justify-center shrink-0">
              <Scale className="w-5 h-5 text-indigo-700 dark:text-[#8ab4f8]" />
            </span>
            <div className="min-w-0">
              <h2 className="text-base sm:text-lg font-black text-slate-900 dark:text-[#e3e3e3] truncate">
                الجرد الفعلي وتسوية الميزان (مخزن القماش)
              </h2>
              <p className="text-[11px] font-bold text-slate-600 dark:text-[#c4c7c5]">
                أدخل الأوزان الفعلية على الميزان لمطابقة الرصيد الدفتري وتوثيق الفروقات ذرياً
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <div className="inline-flex rounded-xl p-1 bg-slate-200/80 dark:bg-[#1e1f20] border border-slate-300/60 dark:border-[#3c4043]">
              <button
                type="button"
                onClick={() => {
                  setActiveTab('new');
                  setShowConfirmStep(false);
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-black transition cursor-pointer flex items-center gap-1.5 ${
                  activeTab === 'new'
                    ? 'bg-indigo-600 text-white shadow-xs'
                    : 'text-slate-700 dark:text-[#c4c7c5] hover:bg-white/70 dark:hover:bg-[#28292c]'
                }`}
              >
                <Scale className="w-3.5 h-3.5" />
                <span>جرد جديد</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setActiveTab('archive');
                  setShowConfirmStep(false);
                  fetchSessions();
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-black transition cursor-pointer flex items-center gap-1.5 ${
                  activeTab === 'archive'
                    ? 'bg-indigo-600 text-white shadow-xs'
                    : 'text-slate-700 dark:text-[#c4c7c5] hover:bg-white/70 dark:hover:bg-[#28292c]'
                }`}
              >
                <Archive className="w-3.5 h-3.5" />
                <span>أرشيف الجرود السابقة</span>
                <span
                  className={`px-1.5 py-0.2 rounded-full text-[10px] font-black tabular-nums ${
                    activeTab === 'archive'
                      ? 'bg-white/20 text-white'
                      : 'bg-slate-300/70 dark:bg-[#3c4043] text-slate-700 dark:text-[#e3e3e3]'
                  }`}
                >
                  {toLatinDigits(sessions.length)}
                </span>
              </button>
            </div>

            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="p-2 rounded-xl text-slate-500 dark:text-[#c4c7c5] hover:text-slate-900 dark:hover:text-[#e3e3e3] hover:bg-slate-200/70 dark:hover:bg-[#3c4043] transition cursor-pointer"
              aria-label="إغلاق"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Body */}
        {activeTab === 'new' ? (
          showConfirmStep ? (
            /* Confirmation Step — Lists ONLY non-zero variance rows */
            <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4">
              <div className="rounded-2xl border border-indigo-200 dark:border-[#8ab4f8]/30 bg-indigo-50/60 dark:bg-[#28292c] p-4 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-black text-slate-900 dark:text-[#e3e3e3]">
                    مراجعة واعتماد تسوية الجرد: {title.trim() || formatTodayTitle()}
                  </h3>
                  <p className="text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mt-0.5 tabular-nums">
                    إجمالي الألوان الموزونة: {toLatinDigits(summary.countedCount)} • ألوان بها فروقات:{' '}
                    {toLatinDigits(summary.varianceCount)} • عجز: -{fmtKg(summary.shortageKg)} كجم • زيادة: +
                    {fmtKg(summary.surplusKg)} كجم
                  </p>
                </div>
                {summary.significantShortageCount > 0 && (
                  <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-rose-100 dark:bg-rose-950/50 border border-rose-300 dark:border-rose-800/70 text-rose-800 dark:text-rose-300 text-[11px] font-black">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      سيُرسل تنبيه لرقابة الخامات على {toLatinDigits(summary.significantShortageCount)} عجز جوهري
                    </span>
                  </span>
                )}
              </div>

              {varianceRows.length === 0 ? (
                <div className="rounded-2xl border border-emerald-200 dark:border-emerald-800/60 bg-emerald-50/60 dark:bg-emerald-950/30 p-6 text-center space-y-2">
                  <CheckCircle2 className="w-8 h-8 text-emerald-600 dark:text-emerald-400 mx-auto" />
                  <p className="text-sm font-black text-emerald-900 dark:text-emerald-300">
                    جميع الألوان الموزونة ({toLatinDigits(summary.countedCount)}) مطابقة للرصيد الدفتري بنسبة 100%
                  </p>
                  <p className="text-xs font-bold text-emerald-800/80 dark:text-emerald-200/80">
                    سيتم أرشفة تقرير الجرد دون أي تعديل على أرصدة المخزن.
                  </p>
                </div>
              ) : (
                <div className="rounded-2xl border border-slate-200 dark:border-[#3c4043] overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full text-right border-collapse">
                      <thead>
                        <tr className="bg-slate-50 dark:bg-[#28292c] border-b border-slate-200 dark:border-[#3c4043] text-[11px] font-black text-slate-600 dark:text-[#c4c7c5]">
                          <th className="py-2.5 px-3">الخامة واللون</th>
                          <th className="py-2.5 px-3 text-center">الرصيد الدفتري</th>
                          <th className="py-2.5 px-3 text-center">الوزن الفعلي</th>
                          <th className="py-2.5 px-3 text-center">الفرق (كجم)</th>
                          <th className="py-2.5 px-3 text-center">النسبة %</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 dark:divide-[#3c4043]">
                        {varianceRows.map((row) => (
                          <tr
                            key={row.color.id}
                            className={
                              row.isShortage
                                ? 'bg-rose-50/50 dark:bg-rose-950/25'
                                : 'bg-emerald-50/50 dark:bg-emerald-950/25'
                            }
                          >
                            <td className="py-2.5 px-3 text-xs font-black text-slate-900 dark:text-[#e3e3e3]">
                              <div className="flex items-center gap-2">
                                <span
                                  className="w-3.5 h-3.5 rounded-full border border-slate-400/50 shrink-0"
                                  style={{ backgroundColor: row.color.hex_code || '#64748b' }}
                                />
                                <span>{row.label}</span>
                              </div>
                            </td>
                            <td className="py-2.5 px-3 text-center text-xs font-bold text-slate-700 dark:text-[#c4c7c5] tabular-nums">
                              {fmtKg(row.systemKg)} {row.unit}
                            </td>
                            <td className="py-2.5 px-3 text-center text-xs font-black text-slate-900 dark:text-[#e3e3e3] tabular-nums">
                              {fmtKg(row.actualKg || 0)} {row.unit}
                            </td>
                            <td
                              className={`py-2.5 px-3 text-center text-xs font-black tabular-nums ${
                                row.isShortage
                                  ? 'text-rose-700 dark:text-rose-400'
                                  : 'text-emerald-700 dark:text-emerald-400'
                              }`}
                            >
                              {row.varianceKg > 0 ? '+' : ''}
                              {fmtKg(row.varianceKg)} {row.unit}
                            </td>
                            <td
                              className={`py-2.5 px-3 text-center text-xs font-black tabular-nums ${
                                row.isShortage
                                  ? 'text-rose-700 dark:text-rose-400'
                                  : 'text-emerald-700 dark:text-emerald-400'
                              }`}
                            >
                              {row.variancePct > 0 ? '+' : ''}
                              {fmtPct(row.variancePct)}%
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          ) : (
            /* New Cycle Count Workspace */
            <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
              {/* Title & Session Note */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <label className="block">
                  <span className="block text-[11px] font-black text-slate-700 dark:text-[#c4c7c5] mb-1">
                    عنوان جلسة الجرد
                  </span>
                  <input
                    type="text"
                    value={title}
                    onChange={(e) => setTitle(toLatinDigits(e.target.value))}
                    placeholder={formatTodayTitle()}
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-bold text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] outline-none focus:border-indigo-500"
                  />
                </label>
                <label className="block">
                  <span className="block text-[11px] font-black text-slate-700 dark:text-[#c4c7c5] mb-1">
                    ملاحظات عامة على الجرد (اختياري)
                  </span>
                  <input
                    type="text"
                    value={sessionNote}
                    onChange={(e) => setSessionNote(e.target.value)}
                    placeholder="مثال: جرد أسبوعي للمخزن الرئيسي..."
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-bold text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] outline-none focus:border-indigo-500"
                  />
                </label>
              </div>

              {/* Search, Fabric Type Dropdown, and Filter Pills */}
              <div className="bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] rounded-2xl p-3 flex flex-wrap items-center gap-2.5">
                <div className="relative flex-1 min-w-[200px]">
                  <Search className="w-4 h-4 text-slate-400 dark:text-[#8e918f] absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="بحث باسم الخامة أو كود اللون أو اسمه..."
                    className="w-full pr-9 pl-3 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] text-xs font-bold text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] outline-none focus:border-indigo-500"
                  />
                </div>

                <select
                  value={selectedFabricId}
                  onChange={(e) => setSelectedFabricId(e.target.value)}
                  className="px-3 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] text-xs font-bold text-slate-800 dark:text-[#e3e3e3] outline-none focus:border-indigo-500 cursor-pointer"
                >
                  <option value="all">كل الخامات ({toLatinDigits(fabrics.filter((f) => !f.is_deleted).length)})</option>
                  {fabrics
                    .filter((f) => !f.is_deleted)
                    .map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.name}
                      </option>
                    ))}
                </select>

                <div className="flex flex-wrap items-center gap-1.5">
                  {(
                    [
                      { id: 'all', label: 'الكل' },
                      { id: 'positive_stock', label: 'ذات رصيد > 0' },
                      { id: 'entered_only', label: `تم إدخال وزن لها (${toLatinDigits(enteredRows.length)})` }
                    ] as Array<{ id: RowFilterPill; label: string }>
                  ).map((pill) => (
                    <button
                      key={pill.id}
                      type="button"
                      onClick={() => setFilterPill(pill.id)}
                      className={`px-3 py-1.5 rounded-full text-[11px] font-black border transition cursor-pointer ${
                        filterPill === pill.id
                          ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                          : 'bg-white dark:bg-[#1e1f20] text-slate-700 dark:text-[#c4c7c5] border-slate-300 dark:border-[#3c4043] hover:border-indigo-400'
                      }`}
                    >
                      {pill.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Desktop Table */}
              <div className="hidden md:block rounded-2xl border border-slate-200 dark:border-[#3c4043] overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-right border-collapse">
                    <thead>
                      <tr className="bg-slate-50 dark:bg-[#28292c] border-b border-slate-200 dark:border-[#3c4043] text-[11px] font-black text-slate-600 dark:text-[#c4c7c5]">
                        <th className="py-2.5 px-3">الخامة واللون</th>
                        <th className="py-2.5 px-3 text-center w-32">الرصيد الدفتري</th>
                        <th className="py-2.5 px-3 text-center w-44">الوزن الفعلي على الميزان (كجم)</th>
                        <th className="py-2.5 px-3 text-center w-32">الفرق (كجم)</th>
                        <th className="py-2.5 px-3 text-center w-24">النسبة %</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-[#3c4043]">
                      {filteredRows.length === 0 ? (
                        <tr>
                          <td
                            colSpan={5}
                            className="py-8 text-center text-xs font-bold text-slate-500 dark:text-[#8e918f]"
                          >
                            لا توجد ألوان مطابقة لمعايير التصفية الحالية.
                          </td>
                        </tr>
                      ) : (
                        filteredRows.map((row) => (
                          <tr
                            key={row.color.id}
                            className={`transition ${
                              row.isShortage
                                ? 'bg-rose-50/40 dark:bg-rose-950/20'
                                : row.isSurplus
                                ? 'bg-emerald-50/40 dark:bg-emerald-950/20'
                                : row.hasInput
                                ? 'bg-indigo-50/30 dark:bg-[#8ab4f8]/5'
                                : 'hover:bg-slate-50/80 dark:hover:bg-[#28292c]/60'
                            }`}
                          >
                            <td className="py-2 px-3">
                              <div className="flex items-center gap-2 min-w-0">
                                <span
                                  className="w-4 h-4 rounded-full border border-slate-400/50 shrink-0"
                                  style={{ backgroundColor: row.color.hex_code || '#64748b' }}
                                />
                                <div className="min-w-0">
                                  <p className="text-xs font-black text-slate-900 dark:text-[#e3e3e3] truncate">
                                    {row.fabricName}{' '}
                                    <span className="text-indigo-700 dark:text-[#8ab4f8]">
                                      • {row.color.color_code}
                                    </span>
                                  </p>
                                  {row.color.color_name && (
                                    <p className="text-[10px] font-bold text-slate-500 dark:text-[#c4c7c5] truncate">
                                      {row.color.color_name}
                                    </p>
                                  )}
                                </div>
                              </div>
                            </td>
                            <td className="py-2 px-3 text-center text-xs font-black text-slate-800 dark:text-[#e3e3e3] tabular-nums">
                              {fmtKg(row.systemKg)} <span className="text-[10px] opacity-70">{row.unit}</span>
                            </td>
                            <td className="py-2 px-3 text-center">
                              <input
                                type="number"
                                min={0}
                                step="0.001"
                                value={row.rawInput}
                                onChange={(e) => handleScaleChange(row.color.id, e.target.value)}
                                placeholder="تخطي (فارغ)"
                                className="w-36 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] text-center text-xs font-black text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] outline-none focus:border-indigo-500 tabular-nums"
                              />
                            </td>
                            <td className="py-2 px-3 text-center text-xs font-black tabular-nums">
                              {!row.hasInput ? (
                                <span className="text-slate-400 dark:text-[#8e918f]">—</span>
                              ) : row.hasVariance ? (
                                <span
                                  className={
                                    row.isShortage
                                      ? 'text-rose-700 dark:text-rose-400'
                                      : 'text-emerald-700 dark:text-emerald-400'
                                  }
                                >
                                  {row.varianceKg > 0 ? '+' : ''}
                                  {fmtKg(row.varianceKg)}
                                </span>
                              ) : (
                                <span className="text-emerald-600 dark:text-emerald-400">0 ✓</span>
                              )}
                            </td>
                            <td className="py-2 px-3 text-center text-xs font-black tabular-nums">
                              {!row.hasInput ? (
                                <span className="text-slate-400 dark:text-[#8e918f]">—</span>
                              ) : (
                                <span
                                  className={
                                    row.isShortage
                                      ? 'text-rose-700 dark:text-rose-400'
                                      : row.isSurplus
                                      ? 'text-emerald-700 dark:text-emerald-400'
                                      : 'text-slate-600 dark:text-[#c4c7c5]'
                                  }
                                >
                                  {row.variancePct > 0 ? '+' : ''}
                                  {fmtPct(row.variancePct)}%
                                </span>
                              )}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Mobile-First Cards */}
              <div className="md:hidden space-y-2.5">
                {filteredRows.length === 0 ? (
                  <div className="rounded-xl border border-slate-200 dark:border-[#3c4043] p-6 text-center text-xs font-bold text-slate-500 dark:text-[#8e918f]">
                    لا توجد ألوان مطابقة لمعايير التصفية الحالية.
                  </div>
                ) : (
                  filteredRows.map((row) => (
                    <div
                      key={row.color.id}
                      className={`rounded-xl border p-3 space-y-2 ${
                        row.isShortage
                          ? 'border-rose-300 dark:border-rose-800/70 bg-rose-50/40 dark:bg-rose-950/20'
                          : row.isSurplus
                          ? 'border-emerald-300 dark:border-emerald-800/70 bg-emerald-50/40 dark:bg-emerald-950/20'
                          : 'border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#28292c]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className="w-4 h-4 rounded-full border border-slate-400/50 shrink-0"
                            style={{ backgroundColor: row.color.hex_code || '#64748b' }}
                          />
                          <p className="text-xs font-black text-slate-900 dark:text-[#e3e3e3] truncate">
                            {row.label}
                          </p>
                        </div>
                        <span className="text-[11px] font-black text-slate-600 dark:text-[#c4c7c5] tabular-nums shrink-0">
                          دفتري: {fmtKg(row.systemKg)} {row.unit}
                        </span>
                      </div>

                      <div className="grid grid-cols-2 gap-2 items-center">
                        <input
                          type="number"
                          min={0}
                          step="0.001"
                          value={row.rawInput}
                          onChange={(e) => handleScaleChange(row.color.id, e.target.value)}
                          placeholder="الوزن بالميزان (فارغ=تخطي)"
                          className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] text-xs font-black text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] outline-none focus:border-indigo-500 tabular-nums"
                        />
                        <div className="text-center rounded-lg bg-slate-100/80 dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] py-1.5 px-2 text-xs font-black tabular-nums">
                          {!row.hasInput ? (
                            <span className="text-slate-400 dark:text-[#8e918f]">لم يُوزن</span>
                          ) : row.hasVariance ? (
                            <span
                              className={
                                row.isShortage
                                  ? 'text-rose-700 dark:text-rose-400'
                                  : 'text-emerald-700 dark:text-emerald-400'
                              }
                            >
                              {row.varianceKg > 0 ? '+' : ''}
                              {fmtKg(row.varianceKg)} ({row.variancePct > 0 ? '+' : ''}
                              {fmtPct(row.variancePct)}%)
                            </span>
                          ) : (
                            <span className="text-emerald-600 dark:text-emerald-400">مطابق 0 ✓</span>
                          )}
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          )
        ) : (
          /* Archive Tab */
          <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-bold text-slate-600 dark:text-[#c4c7c5]">
                سجل جلسات الجرد الفعلي المعتمدة — اضغط على أي جلسة لعرض تفاصيل كل لون
              </p>
              <button
                type="button"
                onClick={fetchSessions}
                disabled={loadingSessions}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-slate-100 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] text-xs font-bold text-slate-700 dark:text-[#e3e3e3] hover:bg-slate-200 dark:hover:bg-[#3c4043] transition cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingSessions ? 'animate-spin' : ''}`} />
                <span>تحديث</span>
              </button>
            </div>

            {sessionsError && (
              <div className="rounded-xl border border-rose-300 dark:border-rose-800/70 bg-rose-50 dark:bg-rose-950/30 p-3 text-xs font-bold text-rose-700 dark:text-rose-300">
                {sessionsError}
              </div>
            )}

            {loadingSessions && sessions.length === 0 ? (
              <div className="py-12 flex flex-col items-center justify-center gap-2 text-slate-500 dark:text-[#8e918f]">
                <Loader2 className="w-6 h-6 animate-spin" />
                <span className="text-xs font-bold">جارٍ تحميل أرشيف الجرود...</span>
              </div>
            ) : sessions.length === 0 ? (
              <div className="rounded-2xl border border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] p-10 text-center space-y-2">
                <Archive className="w-8 h-8 text-slate-400 dark:text-[#8e918f] mx-auto" />
                <p className="text-sm font-black text-slate-700 dark:text-[#e3e3e3]">
                  لا توجد جلسات جرد فعلي مسجلة بعد
                </p>
                <p className="text-xs font-bold text-slate-500 dark:text-[#c4c7c5]">
                  ابدأ أول جلسة جرد من تبويب «جرد جديد» لمطابقة أرصدة القماش على الميزان.
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {sessions.map((session) => {
                  const isExpanded = Boolean(expandedSessionIds[session.id]);
                  return (
                    <div
                      key={session.id}
                      className="rounded-2xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#28292c] overflow-hidden shadow-xs"
                    >
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedSessionIds((prev) => ({
                            ...prev,
                            [session.id]: !prev[session.id]
                          }))
                        }
                        className="w-full p-4 flex flex-wrap items-center justify-between gap-3 text-right hover:bg-slate-50/80 dark:hover:bg-[#3c4043]/40 transition cursor-pointer"
                      >
                        <div className="min-w-0 space-y-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-sm font-black text-slate-900 dark:text-[#e3e3e3]">
                              {session.title}
                            </span>
                            <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] text-[10px] font-bold text-slate-600 dark:text-[#c4c7c5] tabular-nums">
                              {formatLatinDateTime(session.created_at)}
                            </span>
                          </div>
                          <p className="text-[11px] font-bold text-slate-500 dark:text-[#c4c7c5]">
                            بواسطة: <strong className="text-slate-800 dark:text-[#e3e3e3]">{session.created_by || 'النظام'}</strong>
                            {session.note ? ` • ${session.note}` : ''}
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 text-[11px] font-black tabular-nums">
                          <span className="px-2.5 py-1 rounded-full bg-indigo-50 dark:bg-[#8ab4f8]/15 text-indigo-800 dark:text-[#8ab4f8] border border-indigo-200 dark:border-[#8ab4f8]/30">
                            {toLatinDigits(session.total_items_counted)} لون
                          </span>
                          <span className="px-2.5 py-1 rounded-full bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60">
                            عجز: -{fmtKg(session.total_shortage_kg)} كجم
                          </span>
                          <span className="px-2.5 py-1 rounded-full bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60">
                            زيادة: +{fmtKg(session.total_surplus_kg)} كجم
                          </span>
                          {isExpanded ? (
                            <ChevronUp className="w-4 h-4 text-slate-500 dark:text-[#c4c7c5]" />
                          ) : (
                            <ChevronDown className="w-4 h-4 text-slate-500 dark:text-[#c4c7c5]" />
                          )}
                        </div>
                      </button>

                      {isExpanded && (
                        <div className="border-t border-slate-200 dark:border-[#3c4043] bg-slate-50/50 dark:bg-[#1e1f20] overflow-x-auto">
                          <table className="w-full text-right border-collapse">
                            <thead>
                              <tr className="border-b border-slate-200 dark:border-[#3c4043] text-[10px] font-black text-slate-600 dark:text-[#c4c7c5]">
                                <th className="py-2 px-3">الخامة واللون</th>
                                <th className="py-2 px-3 text-center">الرصيد الدفتري</th>
                                <th className="py-2 px-3 text-center">الوزن الفعلي</th>
                                <th className="py-2 px-3 text-center">الفرق (كجم)</th>
                                <th className="py-2 px-3 text-center">النسبة %</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-200/80 dark:divide-[#3c4043]">
                              {(session.items || []).map((item) => {
                                const isShort = item.variance_kg <= -0.001;
                                const isSurp = item.variance_kg >= 0.001;
                                return (
                                  <tr key={item.id} className="text-xs">
                                    <td className="py-2 px-3 font-bold text-slate-800 dark:text-[#e3e3e3]">
                                      {item.fabric_label}
                                      {item.note && (
                                        <span className="block text-[10px] text-slate-500 dark:text-[#8e918f]">
                                          {item.note}
                                        </span>
                                      )}
                                    </td>
                                    <td className="py-2 px-3 text-center font-bold text-slate-600 dark:text-[#c4c7c5] tabular-nums">
                                      {fmtKg(item.system_kg_before)}
                                    </td>
                                    <td className="py-2 px-3 text-center font-black text-slate-900 dark:text-[#e3e3e3] tabular-nums">
                                      {fmtKg(item.actual_scale_kg)}
                                    </td>
                                    <td
                                      className={`py-2 px-3 text-center font-black tabular-nums ${
                                        isShort
                                          ? 'text-rose-700 dark:text-rose-400'
                                          : isSurp
                                          ? 'text-emerald-700 dark:text-emerald-400'
                                          : 'text-slate-500 dark:text-[#8e918f]'
                                      }`}
                                    >
                                      {item.variance_kg > 0 ? '+' : ''}
                                      {fmtKg(item.variance_kg)}
                                    </td>
                                    <td
                                      className={`py-2 px-3 text-center font-black tabular-nums ${
                                        isShort
                                          ? 'text-rose-700 dark:text-rose-400'
                                          : isSurp
                                          ? 'text-emerald-700 dark:text-emerald-400'
                                          : 'text-slate-500 dark:text-[#8e918f]'
                                      }`}
                                    >
                                      {item.variance_pct > 0 ? '+' : ''}
                                      {fmtPct(item.variance_pct)}%
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Live Summary Footer (visible in New Cycle Count tab) */}
        {activeTab === 'new' && (
          <div className="px-4 sm:px-6 py-3.5 border-t border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] flex flex-wrap items-center justify-between gap-3 shrink-0">
            <div className="flex flex-wrap items-center gap-2 sm:gap-3 text-xs font-black tabular-nums">
              <span className="text-slate-800 dark:text-[#e3e3e3]">
                تم وزن {toLatinDigits(summary.countedCount)} لون
              </span>
              <span className="text-slate-400 dark:text-[#8e918f]">|</span>
              <span className="text-indigo-700 dark:text-[#8ab4f8]">
                فروقات: {toLatinDigits(summary.varianceCount)}
              </span>
              <span className="text-slate-400 dark:text-[#8e918f]">|</span>
              <span className="text-rose-700 dark:text-rose-400">
                عجز: -{fmtKg(summary.shortageKg)} كجم
              </span>
              <span className="text-slate-400 dark:text-[#8e918f]">|</span>
              <span className="text-emerald-700 dark:text-emerald-400">
                زيادة: +{fmtKg(summary.surplusKg)} كجم
              </span>
            </div>

            <div className="flex items-center gap-2">
              {showConfirmStep ? (
                <>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => setShowConfirmStep(false)}
                    className="px-4 py-2 rounded-full bg-slate-200 dark:bg-[#1e1f20] hover:bg-slate-300 dark:hover:bg-[#3c4043] text-slate-800 dark:text-[#e3e3e3] text-xs font-black transition cursor-pointer disabled:opacity-50"
                  >
                    رجوع للتعديل
                  </button>
                  <button
                    type="button"
                    disabled={submitting || summary.countedCount === 0}
                    onClick={handleCommitCycleCount}
                    className="inline-flex items-center gap-1.5 px-5 py-2 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black shadow-sm transition cursor-pointer disabled:opacity-50"
                  >
                    {submitting ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>جارٍ اعتماد التسوية...</span>
                      </>
                    ) : (
                      <>
                        <CheckCircle2 className="w-4 h-4" />
                        <span>تأكيد واعتماد التسوية نهائياً</span>
                      </>
                    )}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  disabled={summary.countedCount === 0}
                  onClick={() => setShowConfirmStep(true)}
                  className="inline-flex items-center gap-1.5 px-5 py-2 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black shadow-sm transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>اعتماد تسوية الجرد</span>
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
