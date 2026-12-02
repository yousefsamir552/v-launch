import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Users, Briefcase, Clock, Plus, Search, Pencil, Trash2, X, Save,
  AlertTriangle, CalendarDays, Building2, Coffee, Timer, Info, Wallet,
  Scale, Banknote, RefreshCw, Download, Upload, FileSpreadsheet, FileText,
  CheckCircle2, XCircle, UsersRound, LayoutList, History, Printer, BarChart3,
  Link2, UserCheck
} from 'lucide-react';
import { useApp } from '../../context/AppContext';
import {
  escapeHtml,
  logClientPrintAction,
  openUnifiedPrintWindow,
  renderSignatureBar
} from '../../utils/printShared';
import { formatLatinNumber, toLatinDigits } from '../../utils/latinDigits';
import { api } from '../../api/client';
import {
  HRJobTitle, HREmployee, HRAttendanceSettings, HRAttendanceRule,
  HRAttendanceRecord, HRAttendanceStatus, HRAttendanceStats,
  HRAttendanceImportResult, HRUnmatchedCodeGroup, HRReviewStatus, HRAbsenceDecision, HRWeeklyOffOverride, HRPenalty, HRPenaltyType,
  HRLoan, HRDepartmentKey, HR_DEPARTMENTS, HR_DEPARTMENT_LABELS,
  HR_WEEK_DAYS, HRWeekDayKey, HRRuleApplicationMode, HRRuleViolationType,
  HRRuleDeductionType, HRRuleApplyMode, HROvertimeRule, HROvertimeRewardType
} from '../../types';
import {
  inputClass, labelClass, formatMoney, VIOLATION_LABELS, DEDUCTION_LABELS,
  APPLY_MODE_LABELS, RULE_APPLICATION_LABELS, Modal, ErrorNote, PlaceholderPanel,
  ATTENDANCE_STATUS_LABELS, REVIEW_STATUS_LABELS, ABSENCE_DECISION_LABELS, PENALTY_TYPE_LABELS,
  todayISO, currentMonth, WEEK_DAY_AR, WEEK_DAY_KEYS, DEFAULT_WEEKLY_OFF_INDEX,
  weeklyOffIndexFromKey, weeklyOffDayLabel, formatDayLabel, isoDate,
  weekDatesBeforeWeeklyOff, weeklyOffRatioForAbsences, weeklyOffRatioLabel,
  weeklyOffDeductionForDate, sumWeeklyOffDeductionsForEmployeeMonth,
  dailyRateFor, hourlyRateFor, workingHoursPerDayFor, timeToMinutes, lateMinutesFor, matchLateRule,
  effectiveAbsenceDecision, isAttendedRecord, isExcusedUnpaidRecord, recordNeedsSupervisorDecision,
  MonthAccrual, computeMonthAccrual
} from './hrShared';

interface AttendanceRecordForm {
  employee_id: string;
  date: string;
  check_in: string;
  check_out: string;
  status: HRAttendanceStatus;
  is_excused: boolean;
  absence_decision: HRAbsenceDecision;
  excuse_note: string;
  calculated_deduction_days: string;
  calculated_deduction_hours: string;
  weekly_off_worked_hours: string;
  weekly_off_hour_multiplier_override: string;
  weekly_off_override: HRWeeklyOffOverride;
  review_status: HRReviewStatus;
}

const emptyRecordForm = (employeeId: string): AttendanceRecordForm => ({
  employee_id: employeeId,
  date: todayISO(),
  check_in: '08:00',
  check_out: '17:00',
  status: 'present',
  is_excused: false,
  absence_decision: '',
  excuse_note: '',
  calculated_deduction_days: '0',
  calculated_deduction_hours: '0',
  weekly_off_worked_hours: '',
  weekly_off_hour_multiplier_override: '',
  weekly_off_override: 'default',
  review_status: 'auto_applied'
});

/** بطاقة إحصاء صغيرة أعلى شاشة سجل الحضور والانصراف. */
const AttendanceStatCard: React.FC<{
  label: string;
  value: React.ReactNode;
  hint?: string;
  tone: 'slate' | 'emerald' | 'rose' | 'amber' | 'blue' | 'indigo';
  icon: React.ReactNode;
}> = ({ label, value, hint, tone, icon }) => {
  const tones: Record<string, string> = {
    slate: 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200',
    emerald: 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800/60 text-emerald-700 dark:text-emerald-300',
    rose: 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800/60 text-rose-700 dark:text-rose-300',
    amber: 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800/60 text-amber-700 dark:text-amber-300',
    blue: 'bg-blue-50 dark:bg-blue-950/40 border-blue-200 dark:border-blue-800/60 text-blue-700 dark:text-blue-300',
    indigo: 'bg-indigo-50 dark:bg-indigo-950/40 border-indigo-200 dark:border-indigo-800/60 text-indigo-700 dark:text-indigo-300'
  };

  return (
    <div className={`rounded-2xl border p-3 ${tones[tone]}`}>
      <div className="flex items-center justify-between gap-2">
        <p className="text-[10px] font-black tracking-wide opacity-80">{label}</p>
        {icon}
      </div>
      <p className="mt-1 text-lg font-black font-mono leading-none">{value}</p>
      {hint ? <p className="mt-1 text-[10px] font-bold opacity-70">{hint}</p> : null}
    </div>
  );
};

/** نافذة مراجعة أكواد البصمة غير المعروفة (سلسة بدون تحديث الصفحة — بنفس روح شاشة استكمال الموظفين). */
const UnmatchedBiometricCodesModal: React.FC<{
  items: HRUnmatchedCodeGroup[];
  employees: HREmployee[];
  onClose: () => void;
  onCodeResolved: (code: string, payload: { employeeName: string; resolvedPunches: number; codeUpdated: boolean }) => void;
  onCodeDismissed: (code: string, deletedPunches: number) => void;
  onAllDismissed: (codesCount: number, deletedPunches: number) => void;
}> = ({
  items,
  employees,
  onClose,
  onCodeResolved,
  onCodeDismissed,
  onAllDismissed
}) => {
  const [sidebarSearch, setSidebarSearch] = useState('');
  const [selectedCode, setSelectedCode] = useState<string | null>(items[0]?.biometric_code || null);
  const [employeeSearch, setEmployeeSearch] = useState('');
  const [selectedEmployeeId, setSelectedEmployeeId] = useState('');
  const [updateEmployeeCode, setUpdateEmployeeCode] = useState(true);
  const [actionError, setActionError] = useState('');
  const [isResolving, setIsResolving] = useState(false);
  const [isDismissingOne, setIsDismissingOne] = useState(false);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [isClearingAll, setIsClearingAll] = useState(false);
  const [clearAllError, setClearAllError] = useState('');
  const [resolvedCountSession, setResolvedCountSession] = useState(0);

  const totalPunches = useMemo(
    () => items.reduce((sum, item) => sum + item.days_count, 0),
    [items]
  );

  const filteredItems = useMemo(() => {
    const q = toLatinDigits(sidebarSearch).trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (item) =>
        toLatinDigits(item.biometric_code).toLowerCase().includes(q) ||
        item.months.some((m) => m.includes(q)) ||
        item.dates.some((d) => d.includes(q))
    );
  }, [items, sidebarSearch]);

  useEffect(() => {
    if (items.length === 0) {
      setSelectedCode(null);
      return;
    }
    if (!selectedCode || !items.some((i) => i.biometric_code === selectedCode)) {
      setSelectedCode(items[0].biometric_code);
    }
  }, [items, selectedCode]);

  const currentItem = useMemo(
    () => items.find((i) => i.biometric_code === selectedCode) || items[0] || null,
    [items, selectedCode]
  );

  useEffect(() => {
    setActionError('');
    setSelectedEmployeeId('');
    setEmployeeSearch('');
    setUpdateEmployeeCode(true);
  }, [currentItem?.biometric_code]);

  // ترتيب الموظفين بحيث يظهر الموظفون بدون كود بصمة أولاً لسهولة الربط السريع
  const sortedEmployees = useMemo(() => {
    const q = toLatinDigits(employeeSearch).trim().toLowerCase();
    const list = employees.filter((emp) => {
      if (!q) return true;
      return (
        emp.name.toLowerCase().includes(q) ||
        toLatinDigits(emp.employee_code || '').toLowerCase().includes(q) ||
        (emp.job_title || '').toLowerCase().includes(q)
      );
    });
    return [...list].sort((a, b) => {
      const aEmpty = !(a.employee_code || '').trim() ? 0 : 1;
      const bEmpty = !(b.employee_code || '').trim() ? 0 : 1;
      if (aEmpty !== bEmpty) return aEmpty - bEmpty;
      return a.name.localeCompare(b.name);
    });
  }, [employees, employeeSearch]);

  const selectedEmployeeObj = useMemo(
    () => employees.find((e) => e.id === selectedEmployeeId) || null,
    [employees, selectedEmployeeId]
  );

  const computeNextCodeAfter = (removingCode: string): string | null => {
    const idx = items.findIndex((i) => i.biometric_code === removingCode);
    if (idx === -1) return items[0]?.biometric_code || null;
    if (idx + 1 < items.length) return items[idx + 1].biometric_code;
    if (idx - 1 >= 0) return items[idx - 1].biometric_code;
    return null;
  };

  const handleResolve = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!currentItem) return;
    if (!selectedEmployeeId) {
      setActionError('يرجى اختيار الموظف المطلوب ربط هذا الكود به.');
      return;
    }
    setActionError('');
    setIsResolving(true);
    const nextCode = computeNextCodeAfter(currentItem.biometric_code);
    try {
      const res = await api.resolveHRUnmatchedAttendanceCode({
        biometric_code: currentItem.biometric_code,
        employee_id: selectedEmployeeId,
        update_employee_code: updateEmployeeCode
      });
      setResolvedCountSession((c) => c + 1);
      setSelectedCode(nextCode);
      onCodeResolved(currentItem.biometric_code, {
        employeeName: res.employee_name || selectedEmployeeObj?.name || '',
        resolvedPunches: res.resolved_punches || currentItem.days_count,
        codeUpdated: Boolean(res.employee_code_updated)
      });
    } catch (err: any) {
      setActionError(err?.message || 'تعذر ربط الكود واستيراد البصمات.');
    } finally {
      setIsResolving(false);
    }
  };

  const handleDismissOne = async () => {
    if (!currentItem) return;
    setActionError('');
    setIsDismissingOne(true);
    const nextCode = computeNextCodeAfter(currentItem.biometric_code);
    try {
      const res = await api.dismissHRUnmatchedAttendanceCodes({
        biometric_code: currentItem.biometric_code
      });
      setSelectedCode(nextCode);
      onCodeDismissed(currentItem.biometric_code, res.deleted_punches_count || currentItem.days_count);
    } catch (err: any) {
      setActionError(err?.message || 'تعذر تجاهل/حذف هذا الكود.');
    } finally {
      setIsDismissingOne(false);
    }
  };

  const handleConfirmClearAll = async () => {
    setClearAllError('');
    setIsClearingAll(true);
    try {
      const res = await api.dismissHRUnmatchedAttendanceCodes({ dismiss_all: true });
      setConfirmClearAll(false);
      onAllDismissed(res.dismissed_codes_count || items.length, res.deleted_punches_count || totalPunches);
    } catch (err: any) {
      setClearAllError(err?.message || 'تعذر مسح جميع الأكواد غير المعروفة.');
    } finally {
      setIsClearingAll(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-900/55 backdrop-blur-xs"
      dir="rtl"
      onClick={onClose}
    >
      <div
        className="bg-white dark:bg-slate-900 w-[97vw] max-w-5xl h-[86vh] max-h-[760px] rounded-3xl shadow-2xl border border-slate-200 dark:border-slate-800 overflow-hidden flex flex-col relative"
        onClick={(event) => event.stopPropagation()}
      >
        {/* الهيدر */}
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 bg-gradient-to-l from-amber-50/90 dark:from-amber-950/40 via-white dark:via-slate-900 to-white dark:to-slate-900 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-2xl bg-amber-100 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 flex items-center justify-center shrink-0">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-sm font-black text-slate-900 dark:text-slate-100">مراجعة أكواد البصمة غير المعروفة</h3>
                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-800/60 text-[11px] font-black font-mono">
                  الأكواد المتبقية: {formatLatinNumber(items.length)}
                </span>
                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-800 text-[11px] font-black font-mono">
                  إجمالي الأيام: {formatLatinNumber(totalPunches)}
                </span>
                {resolvedCountSession > 0 && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800/60 text-[11px] font-black font-mono">
                    <UserCheck className="w-3.5 h-3.5" />
                    تم الربط الآن: {formatLatinNumber(resolvedCountSession)}
                  </span>
                )}
              </div>
              <p className="text-[11px] font-bold text-slate-500 dark:text-slate-400 mt-0.5">
                اربط كل كود بصمة غير معروف بموظف موجود لاستيراد بصماته فوراً، أو تجاهله دون التأثير على باقي الشيت
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-700 dark:hover:text-slate-100 transition cursor-pointer shrink-0"
            title="إغلاق"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* المحتوى */}
        {items.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-3">
            <div className="w-16 h-16 rounded-3xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
              <CheckCircle2 className="w-8 h-8" />
            </div>
            <h4 className="text-base font-black text-slate-900 dark:text-slate-100">
              ممتاز! لا توجد أكواد بصمة غير معروفة
            </h4>
            <p className="text-xs font-bold text-slate-500 dark:text-slate-400 max-w-md">
              تمت معالجة جميع أكواد البصمة المعلّقة، وسجلات الحضور محدّثة تلقائياً.
            </p>
            <button
              type="button"
              onClick={onClose}
              className="px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black transition cursor-pointer"
            >
              العودة لسجل الحضور
            </button>
          </div>
        ) : (
          <div className="flex-1 min-h-0 flex flex-col md:flex-row overflow-hidden">
            {/* القائمة الجانبية */}
            <aside className="w-full md:w-80 lg:w-[330px] border-b md:border-b-0 md:border-l border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/50 flex flex-col min-h-0 max-h-[34vh] md:max-h-none shrink-0">
              <div className="p-3 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-2.5" />
                  <input
                    value={sidebarSearch}
                    onChange={(event) => setSidebarSearch(event.target.value)}
                    placeholder="بحث برقم الكود أو الشهر..."
                    className={`${inputClass} pr-8 py-1.5 text-[11px]`}
                  />
                </div>
                <div className="flex items-center justify-between text-[10px] font-black text-slate-500 dark:text-slate-400 px-0.5">
                  <span>الأكواد المعلّقة</span>
                  <span className="font-mono">
                    {formatLatinNumber(filteredItems.length)} / {formatLatinNumber(items.length)}
                  </span>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto divide-y divide-slate-200/70 dark:divide-slate-800">
                {filteredItems.length === 0 ? (
                  <div className="p-5 text-center text-[11px] font-bold text-slate-400">
                    لا توجد أكواد مطابقة للبحث
                  </div>
                ) : (
                  filteredItems.map((item) => {
                    const isSelected = currentItem?.biometric_code === item.biometric_code;
                    return (
                      <button
                        key={item.biometric_code}
                        type="button"
                        onClick={() => setSelectedCode(item.biometric_code)}
                        className={`w-full text-right px-3.5 py-2.5 transition cursor-pointer flex flex-col gap-1 ${
                          isSelected
                            ? 'bg-amber-50 dark:bg-amber-950/40 border-r-4 border-r-amber-500'
                            : 'hover:bg-white dark:hover:bg-slate-800'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className={`text-xs font-black font-mono ${
                              isSelected ? 'text-amber-900 dark:text-amber-200' : 'text-slate-800 dark:text-slate-100'
                            }`}
                          >
                            كود: {toLatinDigits(item.biometric_code)}
                          </span>
                          <span className="px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-800/60 text-[10px] font-black font-mono shrink-0">
                            {formatLatinNumber(item.days_count)} يوم
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2 text-[10px] font-bold text-slate-500 dark:text-slate-400 font-mono">
                          <span>
                            {item.first_date}
                            {item.last_date && item.last_date !== item.first_date ? ` ← ${item.last_date}` : ''}
                          </span>
                          <span>{item.months.join('، ')}</span>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>

              {/* زر مسح الكل */}
              <div className="p-3 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setClearAllError('');
                    setConfirmClearAll(true);
                  }}
                  className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 dark:hover:bg-rose-950/70 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60 text-[11px] font-black transition cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  تجاهل / مسح الكل ({formatLatinNumber(items.length)})
                </button>
              </div>
            </aside>

            {/* بطاقة الإجراء للكود المختار */}
            <section className="flex-1 min-w-0 overflow-y-auto p-5 bg-white dark:bg-slate-900">
              {currentItem && (
                <form onSubmit={handleResolve} className="max-w-2xl mx-auto space-y-4">
                  {/* بطاقة بيانات الكود */}
                  <div className="p-4 rounded-2xl bg-amber-50/70 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <div className="text-[10px] font-black text-amber-700 dark:text-amber-300">كود البصمة غير المربوط</div>
                      <div className="text-xl font-black font-mono text-slate-900 dark:text-slate-100 mt-0.5">
                        {toLatinDigits(currentItem.biometric_code)}
                      </div>
                      <p className="text-[11px] font-bold text-slate-600 dark:text-slate-300 mt-0.5">
                        له{' '}
                        <span className="font-mono font-black text-amber-900 dark:text-amber-200">
                          {formatLatinNumber(currentItem.days_count)}
                        </span>{' '}
                        يوم مسجّل في الشهور:{' '}
                        <span className="font-mono font-black">{currentItem.months.join('، ')}</span>
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleDismissOne()}
                      disabled={isDismissingOne || isResolving}
                      className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-white dark:bg-slate-900 hover:bg-rose-50 dark:hover:bg-rose-950/50 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60 text-[11px] font-black transition cursor-pointer shrink-0 disabled:opacity-60"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      {isDismissingOne ? 'جاري الحذف...' : 'تجاهل / حذف هذا الكود'}
                    </button>
                  </div>

                  {/* ربط الكود بموظف موجود */}
                  <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-800 space-y-3">
                    <div className="flex items-center gap-2 text-slate-900 dark:text-slate-100">
                      <Link2 className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                      <h4 className="text-xs font-black">ربط الكود بموظف موجود واستيراد بصماته فوراً</h4>
                    </div>

                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-2.5" />
                      <input
                        value={employeeSearch}
                        onChange={(event) => setEmployeeSearch(event.target.value)}
                        placeholder="ابحث باسم الموظف أو الوظيفة..."
                        className={`${inputClass} pr-8 py-1.5 text-[11px]`}
                      />
                    </div>

                    <div>
                      <label className={labelClass}>اختر الموظف</label>
                      <select
                        value={selectedEmployeeId}
                        onChange={(event) => setSelectedEmployeeId(event.target.value)}
                        className={inputClass}
                      >
                        <option value="">— اختر موظفاً لربط البصمات به —</option>
                        {sortedEmployees.map((emp) => {
                          const hasCode = Boolean((emp.employee_code || '').trim());
                          return (
                            <option key={emp.id} value={emp.id}>
                              {emp.name}
                              {hasCode
                                ? ` (كود حالي: ${toLatinDigits(emp.employee_code || '')})`
                                : ' — (بدون كود بصمة)'}
                              {emp.job_title ? ` • ${emp.job_title}` : ''}
                            </option>
                          );
                        })}
                      </select>
                    </div>

                    <label className="flex items-start gap-2 text-[11px] font-bold text-slate-700 dark:text-slate-200 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={updateEmployeeCode}
                        onChange={(event) => setUpdateEmployeeCode(event.target.checked)}
                        className="mt-0.5 rounded border-slate-300 dark:border-slate-700 accent-indigo-600 text-indigo-600 dark:text-indigo-400 focus:ring-indigo-500 bg-white dark:bg-slate-800/80"
                      />
                      <span>
                        حفظ كود البصمة <strong className="font-mono">{toLatinDigits(currentItem.biometric_code)}</strong>{' '}
                        في ملف الموظف تلقائياً إن كان كود بصمته فارغاً (لتجنب تكرار المراجعة في الشهور القادمة)
                      </span>
                    </label>

                    {selectedEmployeeObj && (selectedEmployeeObj.employee_code || '').trim() && (
                      <div className="px-3 py-2 rounded-xl bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800/60 text-blue-800 dark:text-blue-300 text-[10px] font-bold">
                        ملاحظة: هذا الموظف يملك بالفعل كود بصمة{' '}
                        <strong className="font-mono">{toLatinDigits(selectedEmployeeObj.employee_code || '')}</strong>،
                        سيتم استيراد البصمات له مع الاحتفاظ بكوده الحالي دون تعديله.
                      </div>
                    )}

                    <ErrorNote message={actionError} />

                    <div className="flex items-center justify-end gap-2 pt-1">
                      <button
                        type="submit"
                        disabled={!selectedEmployeeId || isResolving || isDismissingOne}
                        className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black transition cursor-pointer disabled:opacity-50 shadow-xs"
                      >
                        <Link2 className="w-4 h-4" />
                        {isResolving
                          ? 'جاري الربط والاستيراد...'
                          : `ربط واستيراد ${formatLatinNumber(currentItem.days_count)} يوم فوراً`}
                      </button>
                    </div>
                  </div>

                  {/* معاينة البصمات والتواريخ المسجلة لهذا الكود */}
                  <div className="rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden">
                    <div className="px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                      <span className="text-[11px] font-black text-slate-700 dark:text-slate-200">
                        البصمات والتواريخ المسجّلة لهذا الكود
                      </span>
                      <span className="text-[10px] font-black font-mono text-slate-500 dark:text-slate-400">
                        {formatLatinNumber(currentItem.punches.length)} سجل
                      </span>
                    </div>
                    <div className="max-h-56 overflow-y-auto">
                      <table className="w-full text-right text-[11px]">
                        <thead className="bg-slate-50/80 dark:bg-slate-800/80 text-slate-500 dark:text-slate-400 font-black border-b border-slate-200 dark:border-slate-800 sticky top-0">
                          <tr>
                            <th className="px-3 py-2">التاريخ</th>
                            <th className="px-3 py-2">وقت الحضور</th>
                            <th className="px-3 py-2">وقت الانصراف</th>
                            <th className="px-3 py-2">الحالة المتوقعة</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                          {currentItem.punches.map((punch) => {
                            const statusBadge =
                              punch.check_in && punch.check_out
                                ? {
                                    text: 'حضور مكتمل',
                                    cls: 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                                  }
                                : punch.check_in || punch.check_out
                                  ? {
                                      text: 'بصمة ناقصة (للمراجعة)',
                                      cls: 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800/60'
                                    }
                                  : {
                                      text: 'غياب',
                                      cls: 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800/60'
                                    };
                            return (
                              <tr key={`${punch.id}-${punch.work_date}`} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/60">
                                <td className="px-3 py-2 font-mono font-bold text-slate-800 dark:text-slate-100">
                                  {punch.work_date}
                                </td>
                                <td className="px-3 py-2 font-mono font-bold text-slate-700 dark:text-slate-200">
                                  {punch.check_in || '—'}
                                </td>
                                <td className="px-3 py-2 font-mono font-bold text-slate-700 dark:text-slate-200">
                                  {punch.check_out || '—'}
                                </td>
                                <td className="px-3 py-2">
                                  <span
                                    className={`inline-flex px-2 py-0.5 rounded-full border text-[10px] font-black ${statusBadge.cls}`}
                                  >
                                    {statusBadge.text}
                                  </span>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </form>
              )}
            </section>
          </div>
        )}

        {/* نافذة التأكيد الصريحة لمسح جميع الأكواد غير المعروفة */}
        {confirmClearAll && (
          <div className="absolute inset-0 z-20 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
            <div className="bg-white dark:bg-slate-900 rounded-3xl border border-rose-200 dark:border-rose-800/60 shadow-2xl max-w-md w-full p-5 space-y-4">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-2xl bg-rose-100 dark:bg-rose-950/50 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <div>
                  <h4 className="text-sm font-black text-slate-900 dark:text-slate-100">
                    تأكيد مسح جميع أكواد البصمة غير المعروفة
                  </h4>
                  <p className="text-[11px] font-bold text-slate-600 dark:text-slate-300 mt-1 leading-relaxed">
                    سيتم تجاهل وحذف{' '}
                    <strong className="font-mono text-rose-700 dark:text-rose-300">{formatLatinNumber(items.length)}</strong> كود
                    غير معروف بإجمالي{' '}
                    <strong className="font-mono text-rose-700 dark:text-rose-300">{formatLatinNumber(totalPunches)}</strong> بصمة
                    معلّقة نهائياً، ولن يتم استيرادها لسجلات الحضور (مع تسجيل الإجراء في سجل المراقبة).
                  </p>
                </div>
              </div>
              <ErrorNote message={clearAllError} />
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmClearAll(false)}
                  disabled={isClearingAll}
                  className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-[11px] font-black transition cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="button"
                  onClick={() => void handleConfirmClearAll()}
                  disabled={isClearingAll}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-black transition cursor-pointer disabled:opacity-60"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  {isClearingAll ? 'جاري المسح...' : 'نعم، مسح الكل نهائياً'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export const AttendanceRecordsPanel: React.FC<{
  employees: HREmployee[];
  onRefreshEmployees?: () => void | Promise<void>;
}> = ({ employees, onRefreshEmployees }) => {
  const { addFlashMessage, logAction, globalSettings } = useApp();

  const [records, setRecords] = useState<HRAttendanceRecord[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [month, setMonth] = useState(currentMonth());
  const [employeeFilter, setEmployeeFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editing, setEditing] = useState<HRAttendanceRecord | null>(null);
  const [form, setForm] = useState<AttendanceRecordForm>(emptyRecordForm(''));
  const [formError, setFormError] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<HRAttendanceRecord | null>(null);
  const [deleteError, setDeleteError] = useState('');
  const [isDeleting, setIsDeleting] = useState(false);

  // عرض السجل اليومي (بالأيام) أو حسب الموظف
  const [viewMode, setViewMode] = useState<'day' | 'employee'>('day');
  const [selectedDay, setSelectedDay] = useState('');
  const [selectedEmployee, setSelectedEmployee] = useState('');

  // إحصاءات السيرفر لبطاقات أعلى الشاشة
  const [stats, setStats] = useState<HRAttendanceStats | null>(null);

  // شيت البصمة (تحميل القالب / رفع الشيت / مراجعة الأكواد غير المعروفة)
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [isDownloading, setIsDownloading] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadErrors, setUploadErrors] = useState<{ row: number; message: string }[]>([]);
  const [unmatchedCodes, setUnmatchedCodes] = useState<HRUnmatchedCodeGroup[]>([]);
  const [isUnmatchedModalOpen, setIsUnmatchedModalOpen] = useState(false);
  // يوم الإجازة الأسبوعية وإعدادات ساعات الشيفت المعتمدة من السيرفر.
  const [settings, setSettings] = useState<HRAttendanceSettings | null>(null);
  const [weeklyOffIndex, setWeeklyOffIndex] = useState<number>(DEFAULT_WEEKLY_OFF_INDEX);
  const weeklyOffLabel = weeklyOffDayLabel(weeklyOffIndex);
  const shiftHoursLabel = Number(workingHoursPerDayFor(settings).toFixed(2));
  const [onlyNeedsDecision, setOnlyNeedsDecision] = useState(false);

  // إدخال بصمة يدوية / تسجيل عذر
  const [timeTarget, setTimeTarget] = useState<HRAttendanceRecord | null>(null);
  const [timeForm, setTimeForm] = useState({ check_in: '', check_out: '' });
  const [timeError, setTimeError] = useState('');
  const [isSavingTime, setIsSavingTime] = useState(false);
  const [excuseTarget, setExcuseTarget] = useState<HRAttendanceRecord | null>(null);
  const [excuseNote, setExcuseNote] = useState('');
  const [excuseError, setExcuseError] = useState('');
  const [isSavingExcuse, setIsSavingExcuse] = useState(false);

  const loadRecords = useCallback(async () => {
    setIsLoading(true);
    try {
      const [res, settingsRes] = await Promise.all([
        api.getHRAttendanceRecords({ month, includePrevWeek: true }),
        api.getHRAttendanceSettings().catch(() => null)
      ]);
      setRecords(Array.isArray(res) ? res : []);
      setSettings(settingsRes || null);
      setWeeklyOffIndex(weeklyOffIndexFromKey(settingsRes?.weekly_off_day));
    } catch (err: any) {
      addFlashMessage(err?.message || 'فشل تحميل سجل الحضور من السيرفر', 'danger');
    } finally {
      setIsLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [month]);

  useEffect(() => {
    void loadRecords();
  }, [loadRecords]);

  const loadStats = useCallback(async () => {
    try {
      const res = await api.getHRAttendanceStats(month);
      setStats((res as HRAttendanceStats) || null);
    } catch {
      // بطاقات الإحصاءات اختيارية ولا يجب أن تعطل الشاشة عند تعذر تحميلها
      setStats(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [month]);

  const loadUnmatchedCodes = useCallback(async () => {
    try {
      const res = await api.getHRUnmatchedAttendanceCodes();
      setUnmatchedCodes(Array.isArray(res?.items) ? res.items : []);
    } catch {
      setUnmatchedCodes([]);
    }
  }, []);

  useEffect(() => {
    void loadStats();
  }, [loadStats]);

  useEffect(() => {
    void loadUnmatchedCodes();
  }, [loadUnmatchedCodes]);

  // إعادة تصفير اختيار اليوم/الموظف عند تغيير الشهر حتى لا تبقى تصفية قديمة.
  useEffect(() => {
    setSelectedDay('');
    setSelectedEmployee('');
  }, [month]);

  const filteredRecords = useMemo(() => {
    return records.filter((record) => {
      if (month && !(record.date || '').startsWith(month)) return false;
      if (employeeFilter && record.employee_id !== employeeFilter) return false;
      if (statusFilter && record.status !== statusFilter) return false;
      return true;
    });
  }, [records, month, employeeFilter, statusFilter]);

  const summary = useMemo(() => {
    let absents = 0;
    let pending = 0;
    let needsDecision = 0;
    let present = 0;
    let approvedDeductionHours = 0;
    let approvedDeductionDays = 0;
    let pendingDeductionHours = 0;
    let pendingDeductionDays = 0;
    filteredRecords.forEach((record) => {
      if (record.status === 'present') present += 1;
      if (record.status === 'absent') absents += 1;
      if (record.review_status === 'pending_review') pending += 1;
      if (recordNeedsSupervisorDecision(record)) needsDecision += 1;
      const d = Number(record.calculated_deduction_days) || 0;
      const h = Number(record.calculated_deduction_hours) || 0;
      const recordDay = new Date(`${record.date}T00:00:00`);
      if (recordDay.getDay() === weeklyOffIndex && !record.check_in) return;
      if (!isAttendedRecord(record)) {
        if (isExcusedUnpaidRecord(record) || record.review_status === 'rejected') return;
        approvedDeductionDays += d > 0 || h > 0 || record.manual_deduction ? d : 1;
        approvedDeductionHours += h;
        return;
      }
      if (record.is_excused || record.review_status === 'rejected') return;
      if (record.review_status === 'pending_review') {
        pendingDeductionDays += d;
        pendingDeductionHours += h;
      } else {
        approvedDeductionDays += d;
        approvedDeductionHours += h;
      }
    });
    return {
      present,
      absents,
      pending,
      needsDecision,
      deductionHours: Math.round(approvedDeductionHours * 100) / 100,
      deductionDays: Math.round(approvedDeductionDays * 100) / 100,
      pendingDeductionHours: Math.round(pendingDeductionHours * 100) / 100,
      pendingDeductionDays: Math.round(pendingDeductionDays * 100) / 100
    };
  }, [filteredRecords, weeklyOffIndex]);

  // نسبة التزام بديلة تُحسب محلياً في حال تعذر جلب إحصاءات السيرفر.
  const localCompliance = filteredRecords.length
    ? Math.round((summary.present / filteredRecords.length) * 100)
    : 0;

  // السجلات المعروضة فعلياً حسب نمط العرض (يومي / حسب الموظف) + فلتر "يحتاج قرار المشرف"
  const visibleRecords = useMemo(() => {
    let list = filteredRecords;
    if (onlyNeedsDecision) {
      list = list.filter(recordNeedsSupervisorDecision);
    }
    if (viewMode === 'day' && selectedDay) {
      list = list.filter((record) => record.date === selectedDay);
    }
    if (viewMode === 'employee' && selectedEmployee) {
      list = list.filter((record) => record.employee_id === selectedEmployee);
    }
    return list;
  }, [filteredRecords, onlyNeedsDecision, viewMode, selectedDay, selectedEmployee]);

  // تجميع السجلات على الأيام (عرض اليوم الواحد)
  const dayGroups = useMemo(() => {
    const map = new Map<
      string,
      { date: string; total: number; present: number; absent: number; missingPunch: number; pending: number }
    >();
    filteredRecords.forEach((record) => {
      const key = record.date || '';
      if (!key) return;
      const bucket =
        map.get(key) ||
        { date: key, total: 0, present: 0, absent: 0, missingPunch: 0, pending: 0 };
      bucket.total += 1;
      if (record.status === 'present') bucket.present += 1;
      if (record.status === 'absent') bucket.absent += 1;
      if (record.status === 'missing_punch') bucket.missingPunch += 1;
      if (record.review_status === 'pending_review') bucket.pending += 1;
      map.set(key, bucket);
    });
    return Array.from(map.values()).sort((a, b) => b.date.localeCompare(a.date));
  }, [filteredRecords]);

  // تجميع السجلات حسب الموظف (عرض الموظفين)
  const employeeGroups = useMemo(() => {
    const map = new Map<
      string,
      {
        employeeId: string;
        name: string;
        code: string;
        total: number;
        absent: number;
        missingPunch: number;
        pending: number;
        deductionDays: number;
        deductionHours: number;
      }
    >();
    filteredRecords.forEach((record) => {
      const employee = employees.find((item) => item.id === record.employee_id);
      const key = record.employee_id;
      const bucket =
        map.get(key) ||
        {
          employeeId: key,
          name: record.employee_name || employee?.name || '-',
          code: record.employee_code || employee?.employee_code || '-',
          total: 0,
          absent: 0,
          missingPunch: 0,
          pending: 0,
          deductionDays: 0,
          deductionHours: 0
        };
      bucket.total += 1;
      if (record.status === 'absent') bucket.absent += 1;
      if (record.status === 'missing_punch') bucket.missingPunch += 1;
      if (record.review_status === 'pending_review') bucket.pending += 1;
      bucket.deductionDays += Number(record.calculated_deduction_days) || 0;
      bucket.deductionHours += Number(record.calculated_deduction_hours) || 0;
      map.set(key, bucket);
    });
    return Array.from(map.values()).sort(
      (a, b) => b.absent - a.absent || a.name.localeCompare(b.name)
    );
  }, [filteredRecords, employees]);

  // تفصيل شهري للموظف المختار في عرض الموظفين
  const monthlyBreakdown = useMemo(() => {
    if (viewMode !== 'employee' || !selectedEmployee) return [];
    const map = new Map<
      string,
      { month: string; total: number; present: number; absent: number; missing: number; days: number; hours: number }
    >();
    filteredRecords
      .filter((record) => record.employee_id === selectedEmployee)
      .forEach((record) => {
        const key = (record.date || '').slice(0, 7);
        if (!key) return;
        const bucket =
          map.get(key) ||
          { month: key, total: 0, present: 0, absent: 0, missing: 0, days: 0, hours: 0 };
        bucket.total += 1;
        if (record.status === 'present') bucket.present += 1;
        if (record.status === 'absent') bucket.absent += 1;
        if (record.status === 'missing_punch') bucket.missing += 1;
        bucket.days += Number(record.calculated_deduction_days) || 0;
        bucket.hours += Number(record.calculated_deduction_hours) || 0;
        map.set(key, bucket);
      });
    return Array.from(map.values()).sort((a, b) => b.month.localeCompare(a.month));
  }, [filteredRecords, selectedEmployee, viewMode]);

  const updateForm = (patch: Partial<AttendanceRecordForm>) =>
    setForm((prev) => ({ ...prev, ...patch }));

  const openCreate = () => {
    setEditing(null);
    setForm(emptyRecordForm(employees[0]?.id || ''));
    setFormError('');
    setIsFormOpen(true);
  };

  const openEdit = (record: HRAttendanceRecord) => {
    setEditing(record);
    setForm({
      employee_id: record.employee_id,
      date: record.date || todayISO(),
      check_in: record.check_in || '',
      check_out: record.check_out || '',
      status: record.status || 'present',
      is_excused: !!record.is_excused,
      absence_decision: (record.absence_decision || '') as HRAbsenceDecision,
      excuse_note: record.excuse_note || '',
      calculated_deduction_days: String(record.calculated_deduction_days ?? 0),
      calculated_deduction_hours: String(record.calculated_deduction_hours ?? 0),
      weekly_off_worked_hours:
        record.weekly_off_worked_hours !== undefined && record.weekly_off_worked_hours !== null
          ? String(record.weekly_off_worked_hours)
          : '',
      weekly_off_hour_multiplier_override:
        record.weekly_off_hour_multiplier_override !== undefined &&
        record.weekly_off_hour_multiplier_override !== null
          ? String(record.weekly_off_hour_multiplier_override)
          : '',
      weekly_off_override: (record.weekly_off_override || 'default') as HRWeeklyOffOverride,
      review_status: record.review_status || 'auto_applied'
    });
    setFormError('');
    setIsFormOpen(true);
  };

  const closeForm = () => {
    setIsFormOpen(false);
    setEditing(null);
    setFormError('');
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!form.employee_id) {
      setFormError('يرجى اختيار الموظف');
      return;
    }
    if (!form.date) {
      setFormError('تاريخ السجل مطلوب');
      return;
    }

    setIsSaving(true);
    setFormError('');
    // الخصم اليدوي يُحترم ويُحفظ دائماً عند تغيير المشرف لقيم الخصم (بما في ذلك تصفيرها إلى 0).
    const manualDays = Number(form.calculated_deduction_days) || 0;
    const manualHours = Number(form.calculated_deduction_hours) || 0;
    const originalDays = editing ? Number(editing.calculated_deduction_days) || 0 : 0;
    const originalHours = editing ? Number(editing.calculated_deduction_hours) || 0 : 0;
    const deductionsChanged =
      Math.abs(manualDays - originalDays) > 1e-9 ||
      Math.abs(manualHours - originalHours) > 1e-9;
    const timingOrStatusChanged =
      !editing ||
      (editing.check_in || '') !== (form.check_in || '') ||
      (editing.check_out || '') !== (form.check_out || '') ||
      editing.status !== form.status ||
      (editing.absence_decision || '') !== (form.absence_decision || '');
    const isAbsenceStatus = form.status === 'absent' || form.status === 'leave';
    const effectiveIsExcused = isAbsenceStatus
      ? form.absence_decision === 'excused_unpaid' || form.absence_decision === 'paid_company'
      : form.is_excused;
    const manualDeduction =
      !effectiveIsExcused &&
      (deductionsChanged || (!!editing?.manual_deduction && !timingOrStatusChanged));
    const payload: any = {
      employee_id: form.employee_id,
      date: form.date,
      check_in: isAbsenceStatus && form.absence_decision ? null : form.check_in || null,
      check_out: isAbsenceStatus && form.absence_decision ? null : form.check_out || null,
      status: form.status,
      is_excused: effectiveIsExcused,
      absence_decision: isAbsenceStatus ? form.absence_decision : '',
      excuse_note: form.excuse_note.trim(),
      calculated_deduction_days: manualDays,
      calculated_deduction_hours: manualHours,
      weekly_off_worked_hours:
        form.weekly_off_worked_hours !== '' ? Number(form.weekly_off_worked_hours) : null,
      weekly_off_hour_multiplier_override:
        form.weekly_off_hour_multiplier_override !== ''
          ? Number(form.weekly_off_hour_multiplier_override)
          : null,
      weekly_off_override: form.weekly_off_override || 'default',
      review_status: form.review_status,
      manual_deduction: manualDeduction,
      recalculate: !manualDeduction
    };

    try {
      if (editing) {
        await api.updateHRAttendanceRecord(editing.id, payload);
        addFlashMessage('تم تعديل سجل الحضور بنجاح');
        logAction('الموارد البشرية', `تعديل سجل حضور بتاريخ ${form.date}`);
      } else {
        await api.createHRAttendanceRecord(payload);
        addFlashMessage('تم إضافة سجل الحضور بنجاح');
        logAction('الموارد البشرية', `إضافة سجل حضور بتاريخ ${form.date}`);
      }
      closeForm();
      await loadRecords();
    } catch (err: any) {
      setFormError(err?.message || 'فشل حفظ سجل الحضور');
    } finally {
      setIsSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setIsDeleting(true);
    setDeleteError('');
    try {
      await api.deleteHRAttendanceRecord(deleteTarget.id);
      addFlashMessage('تم حذف سجل الحضور بنجاح');
      logAction('الموارد البشرية', `حذف سجل حضور بتاريخ ${deleteTarget.date}`);
      setDeleteTarget(null);
      await loadRecords();
    } catch (err: any) {
      setDeleteError(err?.message || 'فشل حذف سجل الحضور');
    } finally {
      setIsDeleting(false);
    }
  };

  const handleReview = async (record: HRAttendanceRecord, reviewStatus: HRReviewStatus) => {
    try {
      const payload: Record<string, unknown> = { review_status: reviewStatus };
      if (reviewStatus === 'rejected') {
        // رفض الخصم يعني عدم تطبيقه على المرتب.
        payload.calculated_deduction_days = 0;
        payload.calculated_deduction_hours = 0;
      }
      await api.updateHRAttendanceRecord(record.id, payload);
      addFlashMessage(
        reviewStatus === 'approved' ? 'تم اعتماد الخصم المحتسب' : 'تم رفض الخصم المحتسب'
      );
      logAction(
        'الموارد البشرية',
        `${reviewStatus === 'approved' ? 'اعتماد' : 'رفض'} خصم حضور للموظف ${
          record.employee_name || record.employee_code || ''
        }`
      );
      await Promise.all([loadRecords(), loadStats()]);
    } catch (err: any) {
      addFlashMessage(err?.message || 'فشل تحديث حالة المراجعة', 'danger');
    }
  };

  /** قرار المشرف السريع للغياب (الخيارات الثلاثة الرسمية). */
  const handleAbsenceDecision = async (
    record: HRAttendanceRecord,
    decision: 'unexcused' | 'excused_unpaid' | 'paid_company'
  ) => {
    try {
      await api.updateHRAttendanceRecord(record.id, {
        status: record.status === 'leave' ? 'leave' : 'absent',
        absence_decision: decision,
        is_excused: decision !== 'unexcused',
        review_status: 'approved'
      });
      addFlashMessage(`تم اعتماد قرار الغياب: ${ABSENCE_DECISION_LABELS[decision]}`);
      logAction(
        'الموارد البشرية',
        `قرار غياب (${ABSENCE_DECISION_LABELS[decision]}) للموظف ${
          record.employee_name || record.employee_code || ''
        } بتاريخ ${record.date}`
      );
      await Promise.all([loadRecords(), loadStats()]);
    } catch (err: any) {
      addFlashMessage(err?.message || 'فشل تحديث قرار الغياب', 'danger');
    }
  };

  /** قرار المشرف السريع على يوم الإجازة الأسبوعية (الأحد): تلقائي / إلغاء خصم يوم / إلغاء خصم يومين. */
  const handleWeeklyOffOverride = async (
    record: HRAttendanceRecord,
    override: HRWeeklyOffOverride
  ) => {
    const labels: Record<HRWeeklyOffOverride, string> = {
      default: 'إجازة عادية (تلقائي)',
      deduct_1: `إلغاء إجازة ${weeklyOffLabel} (خصم يوم)`,
      deduct_2: `إلغاء إجازة ${weeklyOffLabel} (خصم يومين)`
    };
    try {
      await api.updateHRAttendanceRecord(record.id, {
        weekly_off_override: override
      });
      addFlashMessage(`تم حفظ قرار ${weeklyOffLabel}: ${labels[override]}`);
      logAction(
        'الموارد البشرية',
        `قرار إجازة أسبوعية (${labels[override]}) للموظف ${
          record.employee_name || record.employee_code || ''
        } بتاريخ ${record.date}`
      );
      await Promise.all([loadRecords(), loadStats()]);
    } catch (err: any) {
      addFlashMessage(err?.message || 'فشل تحديث قرار الإجازة الأسبوعية', 'danger');
    }
  };

  // تحميل قالب الحضور الفارغ الجديد (Excel .xlsx بـ 4 أعمدة فقط)
  const handleDownloadTemplate = async () => {
    setIsDownloading(true);
    try {
      const blob = await api.downloadHRAttendanceTemplate(month);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `attendance_template_${month || currentMonth()}.xlsx`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      addFlashMessage('تم تحميل قالب الحضور الفارغ (Excel)، الصق بيانات البصمة في الأعمدة الأربعة ثم ارفعه');
      logAction('الموارد البشرية', `تحميل قالب حضور فارغ (.xlsx) لشهر ${month}`);
    } catch (err: any) {
      addFlashMessage(err?.message || 'فشل تحميل قالب البصمة', 'danger');
    } finally {
      setIsDownloading(false);
    }
  };

  // رفع شيت البصمة واحتساب التأخير والغياب التلقائي وحفظ الأكواد غير المعروفة للمراجعة
  const handleSheetSelected = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setIsUploading(true);
    setUploadErrors([]);
    try {
      const result = (await api.uploadHRAttendanceSheet(file, month)) as HRAttendanceImportResult;
      setUploadErrors(result.errors || []);
      const parts = [
        `${result.imported} سجل جديد`,
        `${result.updated} تحديث`
      ];
      if (result.auto_absent) {
        parts.push(`${result.auto_absent} غياب تلقائي`);
      }
      if (result.unmatched_codes_count) {
        parts.push(`${result.unmatched_codes_count} كود بصمة غير معروف للمراجعة`);
      }
      if (result.skipped) {
        parts.push(`${result.skipped} صف فارغ متجاهل`);
      }
      if (result.error_count) {
        parts.push(`${result.error_count} صف به أخطاء`);
      }
      addFlashMessage(`تم رفع الشيت: ${parts.join(' — ')}`);
      logAction('الموارد البشرية', `رفع شيت بصمة ${file.name}`);
      await Promise.all([loadRecords(), loadStats(), loadUnmatchedCodes()]);
    } catch (err: any) {
      addFlashMessage(err?.message || 'فشل رفع شيت البصمة', 'danger');
    } finally {
      setIsUploading(false);
    }
  };

  // طباعة تقرير حضور يومي (يعتمد على السجلات المعروضة حالياً)
  const handlePrintDailyReport = () => {
    const list = [...visibleRecords].sort((a, b) => a.date.localeCompare(b.date));
    if (list.length === 0) {
      addFlashMessage('لا توجد سجلات لطباعتها', 'danger');
      return;
    }
    const rowsHtml = list
      .map((record) => {
        const employee = employees.find((item) => item.id === record.employee_id);
        return `<tr>
          <td>${escapeHtml(record.date)}</td>
          <td>${escapeHtml(record.employee_name || employee?.name || '-')}</td>
          <td>${escapeHtml(record.employee_code || employee?.employee_code || '-')}</td>
          <td>${escapeHtml(record.check_in || '—')}</td>
          <td>${escapeHtml(record.check_out || '—')}</td>
          <td>${escapeHtml(ATTENDANCE_STATUS_LABELS[record.status] || record.status)}</td>
          <td>${Number(record.calculated_deduction_days) || 0} يوم / ${Number(record.calculated_deduction_hours) || 0} ساعة</td>
          <td>${Number(record.overtime_days) || 0} يوم / ${Number(record.overtime_hours) || 0} ساعة</td>
          <td>${(Number(record.sunday_deduction_days) || 0) > 0 ? `${Number(record.sunday_deduction_days)} يوم` : '—'}</td>
        </tr>`;
      })
      .join('');
    const title = selectedDay
      ? `تقرير حضور يوم ${formatDayLabel(selectedDay)}`
      : `تقرير حضور شهر ${month}`;
    const bodyHtml = `
      <div class="p-kpis">
        <div class="p-kpi"><span class="p-kpi-label">عدد السجلات</span><span class="p-kpi-val">${list.length.toLocaleString('en-US')}</span></div>
        <div class="p-kpi"><span class="p-kpi-label">حضور</span><span class="p-kpi-val ok">${summary.present.toLocaleString('en-US')}</span></div>
        <div class="p-kpi"><span class="p-kpi-label">غياب</span><span class="p-kpi-val bad">${summary.absents.toLocaleString('en-US')}</span></div>
        <div class="p-kpi"><span class="p-kpi-label">بانتظار المراجعة</span><span class="p-kpi-val warn">${summary.pending.toLocaleString('en-US')}</span></div>
      </div>
      <table>
        <thead>
          <tr>
            <th>التاريخ</th><th class="text-right">الموظف</th><th>الكود</th><th>الحضور</th>
            <th>الانصراف</th><th>الحالة</th><th>الخصم</th><th>الإضافي</th><th>خصم ${escapeHtml(weeklyOffLabel)}</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
      ${renderSignatureBar(['مسؤول شؤون العاملين', 'اعتماد الإدارة'], true)}
    `;
    const opened = openUnifiedPrintWindow({
      documentTitle: title,
      mode: 'multi-page-table',
      orientation: 'landscape',
      header: {
        siteName: globalSettings.site_name,
        logo: globalSettings.logo,
        title,
        subtitle: 'كشف سجلات الحضور والانصراف والخصومات والإضافي'
      },
      bodyHtml,
      onPopupBlocked: () => addFlashMessage('فضلاً اسمح بالنوافذ المنبثقة لطباعة التقرير', 'danger')
    });
    if (opened) {
      logClientPrintAction('الموارد البشرية', `طباعة ${title} (${list.length} سجل)`, title);
    }
  };

  // إدخال بصمة يدوية لم تُسجل على الماكينة
  const openManualTime = (record: HRAttendanceRecord) => {
    setTimeTarget(record);
    setTimeForm({
      check_in: (record.check_in || '').slice(0, 5),
      check_out: (record.check_out || '').slice(0, 5)
    });
    setTimeError('');
  };

  const handleSaveManualTime = async () => {
    if (!timeTarget) return;
    if (!timeForm.check_in && !timeForm.check_out) {
      setTimeError('أدخل بصمة الحضور أو الانصراف على الأقل');
      return;
    }
    setIsSavingTime(true);
    setTimeError('');
    try {
      await api.updateHRAttendanceRecord(timeTarget.id, {
        check_in: timeForm.check_in || null,
        check_out: timeForm.check_out || null,
        recalculate: true
      });
      addFlashMessage('تم تسجيل البصمة اليدوية وإعادة احتساب التأخير');
      logAction('الموارد البشرية', `إدخال بصمة يدوية بتاريخ ${timeTarget.date}`);
      setTimeTarget(null);
      await Promise.all([loadRecords(), loadStats()]);
    } catch (err: any) {
      setTimeError(err?.message || 'فشل حفظ البصمة اليدوية');
    } finally {
      setIsSavingTime(false);
    }
  };

  // تسجيل عذر (يلغي الخصم المحتسب) أو إلغاؤه
  const openExcuse = (record: HRAttendanceRecord) => {
    setExcuseTarget(record);
    setExcuseNote(record.excuse_note || '');
    setExcuseError('');
  };

  const handleSaveExcuse = async (remove = false) => {
    if (!excuseTarget) return;
    if (!remove && !excuseNote.trim()) {
      setExcuseError('اكتب سبب العذر قبل الحفظ');
      return;
    }
    setIsSavingExcuse(true);
    setExcuseError('');
    try {
      const payload: Record<string, unknown> = {
        is_excused: !remove,
        excuse_note: remove ? '' : excuseNote.trim(),
        recalculate: true
      };
      if (excuseTarget.status === 'absent' || excuseTarget.status === 'leave') {
        payload.absence_decision = remove ? 'unexcused' : 'excused_unpaid';
        payload.review_status = 'approved';
      }
      await api.updateHRAttendanceRecord(excuseTarget.id, payload);
      addFlashMessage(remove ? 'تم إلغاء العذر وإعادة الخصم' : 'تم تسجيل العذر وإلغاء الخصم');
      logAction(
        'الموارد البشرية',
        `${remove ? 'إلغاء' : 'تسجيل'} عذر حضور بتاريخ ${excuseTarget.date}`
      );
      setExcuseTarget(null);
      await Promise.all([loadRecords(), loadStats()]);
    } catch (err: any) {
      setExcuseError(err?.message || 'فشل حفظ العذر');
    } finally {
      setIsSavingExcuse(false);
    }
  };

  return (
    <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200/80 dark:border-slate-800 shadow-xs overflow-hidden">
      <div className="p-4 border-b border-slate-100 dark:border-slate-800 flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-black text-slate-900 dark:text-slate-100">سجل الحضور والانصراف</h2>
          <p className="text-[11px] font-bold text-slate-500 dark:text-slate-400 mt-0.5">
            سجلات البصمة اليومية وخصومات التأخير، مع مراجعة يدوية قبل الخصم من المرتب عند الحاجة.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {/* زرّي الإكسيل ملتصقين: تحميل قالب فارغ + رفع شيت البصمة وتفريغه بالـ ID */}
          <div className="inline-flex rounded-xl overflow-hidden border border-slate-300 dark:border-slate-600 shadow-xs">
            <button
              type="button"
              onClick={() => void handleDownloadTemplate()}
              disabled={isDownloading}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 text-[11px] font-black hover:bg-slate-50 dark:hover:bg-slate-700 transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed border-l border-slate-300 dark:border-slate-600"
            >
              {isDownloading ? (
                <RefreshCw className="w-4 h-4 animate-spin" />
              ) : (
                <Download className="w-4 h-4" />
              )}
              تحميل قالب فارغ
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={isUploading}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2 bg-indigo-600 text-white text-[11px] font-black hover:bg-indigo-700 transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isUploading ? (
                <RefreshCw className="w-4 h-4 animate-spin" />
              ) : (
                <Upload className="w-4 h-4" />
              )}
              رفع شيت البصمة وتفريغه بالـ ID
            </button>
          </div>
          {unmatchedCodes.length > 0 && (
            <button
              type="button"
              onClick={() => setIsUnmatchedModalOpen(true)}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-amber-50 dark:bg-amber-950/40 hover:bg-amber-100 dark:hover:bg-amber-950/70 text-amber-900 dark:text-amber-200 border border-amber-300 dark:border-amber-800/60 text-[11px] font-black transition cursor-pointer shadow-xs"
            >
              <span>⚠️ أكواد بصمة تحتاج مراجعة</span>
              <span className="inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full bg-amber-500 text-white text-[10px] font-black font-mono">
                {formatLatinNumber(unmatchedCodes.length)}
              </span>
            </button>
          )}
          <button
            type="button"
            onClick={handlePrintDailyReport}
            className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-700 text-[11px] font-black transition cursor-pointer"
          >
            <FileText className="w-4 h-4" />
            طباعة تقرير حضور يومي
          </button>
          <button
            type="button"
            onClick={openCreate}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-black transition cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            إضافة سجل يدوي
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".xlsx,.xlsm,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            onChange={(event) => void handleSheetSelected(event)}
            className="hidden"
          />
        </div>
      </div>

      <div className="p-4 bg-slate-50/60 dark:bg-slate-800/50 border-b border-slate-100 dark:border-slate-800 grid grid-cols-1 md:grid-cols-3 gap-2">
        <input
          type="month"
          value={month}
          onChange={(event) => setMonth(event.target.value)}
          className={`${inputClass} font-mono`}
        />
        <select
          value={employeeFilter}
          onChange={(event) => setEmployeeFilter(event.target.value)}
          className={inputClass}
        >
          <option value="">كل الموظفين</option>
          {employees.map((employee) => (
            <option key={employee.id} value={employee.id}>
              {employee.name} ({employee.employee_code})
            </option>
          ))}
        </select>
        <select
          value={statusFilter}
          onChange={(event) => setStatusFilter(event.target.value)}
          className={inputClass}
        >
          <option value="">كل الحالات</option>
          {(Object.keys(ATTENDANCE_STATUS_LABELS) as HRAttendanceStatus[]).map((key) => (
            <option key={key} value={key}>
              {ATTENDANCE_STATUS_LABELS[key]}
            </option>
          ))}
        </select>
      </div>

      {/* تنبيه بقواعد الشيت */}
      <div className="px-4 pt-3">
        <div className="flex items-start gap-2 px-3 py-2 rounded-xl bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800/60 text-blue-800 dark:text-blue-300 text-[11px] font-bold">
          <Info className="w-4 h-4 shrink-0" />
          <span>
            يقبل النظام القالب الفارغ ذو الـ 4 أعمدة (كود البصمة، التاريخ، وقت الحضور، وقت الانصراف) بصيغة
            Excel أو CSV، وكذلك شيت جهاز البصمة الخام مباشرةً مع تجاهل الأعمدة الإضافية تلقائياً. تُسجَّل
            أيام العمل غير الموجودة في الشيت غياباً تلقائياً مع احترام يوم الإجازة الأسبوعية ({weeklyOffLabel})،
            وتُحفظ أي أكواد بصمة غير معروفة في قائمة المراجعة دون تعطيل رفع الشيت.
          </span>
        </div>
      </div>

      {/* بطاقات الإحصاءات الثلاث: الالتزام — متوسط الغياب اليومي — أكثر قسم غياب */}
      <div className="px-4 pt-4 grid grid-cols-1 md:grid-cols-3 gap-2">
        <AttendanceStatCard
          label="نسبة الالتزام"
          value={`${stats?.compliance_percent ?? localCompliance}%`}
          hint={`${stats?.present ?? summary.present} حضور من ${stats?.total_records ?? filteredRecords.length}`}
          tone="emerald"
          icon={<CheckCircle2 className="w-4 h-4" />}
        />
        <AttendanceStatCard
          label="متوسط الغياب اليومي"
          value={stats?.average_daily_absence ?? 0}
          hint={`إجمالي أيام الغياب: ${stats?.absent ?? summary.absents}`}
          tone="rose"
          icon={<AlertTriangle className="w-4 h-4" />}
        />
        <AttendanceStatCard
          label="أكثر قسم فيه غياب"
          value={stats?.worst_department?.label || '—'}
          hint={
            stats?.worst_department
              ? `${stats.worst_department.absent} غياب من ${stats.worst_department.total} سجل (${stats.worst_department.rate}%)`
              : 'لا توجد بيانات كافية'
          }
          tone="indigo"
          icon={<Building2 className="w-4 h-4" />}
        />
      </div>

      {uploadErrors.length > 0 && (
        <div className="mx-4 mt-3 p-3 rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60">
          <div className="flex items-start justify-between gap-2">
            <p className="text-[11px] font-black text-rose-700 dark:text-rose-300">
              صفوف لم يتم استيرادها من الشيت ({uploadErrors.length})
            </p>
            <button
              type="button"
              onClick={() => setUploadErrors([])}
              className="p-1 rounded-lg text-rose-500 hover:bg-rose-100 dark:hover:bg-rose-950/70 transition cursor-pointer"
              title="إخفاء"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <ul className="mt-1.5 space-y-1 max-h-32 overflow-y-auto">
            {uploadErrors.map((error, index) => (
              <li
                key={`${error.row}-${index}`}
                className="text-[11px] font-bold text-rose-700 dark:text-rose-300 flex items-center gap-1.5"
              >
                <XCircle className="w-3 h-3 shrink-0" />
                صف {error.row}: {error.message}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* التبديل بين عرض اليوم الواحد وعرض الموظف */}
      <div className="px-4 pt-3 flex flex-wrap items-center gap-2">
        <div className="inline-flex p-0.5 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
          <button
            type="button"
            onClick={() => setViewMode('day')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-black transition cursor-pointer ${
              viewMode === 'day'
                ? 'bg-indigo-600 text-white shadow-xs'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100'
            }`}
          >
            <LayoutList className="w-3.5 h-3.5" />
            عرض يومي
          </button>
          <button
            type="button"
            onClick={() => setViewMode('employee')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-black transition cursor-pointer ${
              viewMode === 'employee'
                ? 'bg-indigo-600 text-white shadow-xs'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100'
            }`}
          >
            <UsersRound className="w-3.5 h-3.5" />
            عرض الموظفين
          </button>
        </div>

        {viewMode === 'day' ? (
          <select
            value={selectedDay}
            onChange={(event) => setSelectedDay(event.target.value)}
            className={`${inputClass} md:w-56`}
          >
            <option value="">كل أيام الشهر</option>
            {dayGroups.map((group) => (
              <option key={group.date} value={group.date}>
                {formatDayLabel(group.date)} — {group.total} سجل
              </option>
            ))}
          </select>
        ) : (
          <select
            value={selectedEmployee}
            onChange={(event) => setSelectedEmployee(event.target.value)}
            className={`${inputClass} md:w-64`}
          >
            <option value="">كل الموظفين</option>
            {employeeGroups.map((group) => (
              <option key={group.employeeId} value={group.employeeId}>
                {group.name} ({group.code}) — {group.total} يوم
              </option>
            ))}
          </select>
        )}

        {(selectedDay || selectedEmployee || onlyNeedsDecision) && (
          <button
            type="button"
            onClick={() => {
              setSelectedDay('');
              setSelectedEmployee('');
              setOnlyNeedsDecision(false);
            }}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-black text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
            إلغاء التصفية
          </button>
        )}

        {/* زر فلتر سريع بارز: يحتاج قرار المشرف */}
        <button
          type="button"
          onClick={() => setOnlyNeedsDecision((prev) => !prev)}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-[11px] font-black transition cursor-pointer ${
            onlyNeedsDecision
              ? 'bg-amber-500 border-amber-600 text-white shadow-xs'
              : summary.needsDecision > 0
                ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-300 dark:border-amber-800/60 text-amber-800 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-950/70'
                : 'bg-slate-50 dark:bg-slate-800/70 border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
          }`}
        >
          <AlertTriangle className="w-3.5 h-3.5" />
          <span>⚠️ يحتاج قرار المشرف</span>
          <span
            className={`px-1.5 py-0.5 rounded-full text-[10px] font-mono font-black ${
              onlyNeedsDecision
                ? 'bg-white/20 dark:bg-slate-900/20 text-white'
                : summary.needsDecision > 0
                  ? 'bg-amber-200 dark:bg-amber-900/50 text-amber-900 dark:text-amber-200'
                  : 'bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300'
            }`}
          >
            {summary.needsDecision}
          </span>
        </button>
      </div>

      <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-800 text-[11px] font-black text-slate-700 dark:text-slate-200">
          <CalendarDays className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
          السجلات المعروضة: {visibleRecords.length}
        </span>
        <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-[11px] font-black text-rose-700 dark:text-rose-300">
          <AlertTriangle className="w-3.5 h-3.5" />
          غياب: {summary.absents}
        </span>
        <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-[11px] font-black text-amber-700 dark:text-amber-300">
          <Clock className="w-3.5 h-3.5" />
          يحتاج قرار: {summary.needsDecision}
        </span>
        <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800/60 text-[11px] font-black text-indigo-700 dark:text-indigo-300">
          <Banknote className="w-3.5 h-3.5" />
          خصم معتمد: {summary.deductionDays} يوم / {summary.deductionHours} ساعة
        </span>
        {(summary.pendingDeductionDays > 0 || summary.pendingDeductionHours > 0) && (
          <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-50/70 dark:bg-amber-950/40 border border-dashed border-amber-300 dark:border-amber-800/60 text-[11px] font-black text-amber-800 dark:text-amber-300">
            <Timer className="w-3.5 h-3.5" />
            قيد المراجعة (غير مخصوم): {summary.pendingDeductionDays} يوم / {summary.pendingDeductionHours} ساعة
          </span>
        )}
      </div>

      {/* ملخص الأيام في العرض اليومي */}
      {viewMode === 'day' && dayGroups.length > 0 && (
        <div className="px-4 pt-3 flex gap-2 overflow-x-auto pb-1">
          {dayGroups.slice(0, 14).map((group) => {
            const isActive = selectedDay === group.date;
            return (
              <button
                key={group.date}
                type="button"
                onClick={() => setSelectedDay(isActive ? '' : group.date)}
                className={`shrink-0 px-3 py-2 rounded-xl border text-right transition cursor-pointer ${
                  isActive
                    ? 'bg-indigo-600 border-indigo-600 text-white'
                    : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200 hover:border-indigo-300 dark:hover:border-indigo-500/50'
                }`}
              >
                <p className="text-[11px] font-black whitespace-nowrap">
                  {formatDayLabel(group.date)}
                </p>
                <p
                  className={`text-[10px] font-bold whitespace-nowrap mt-0.5 ${
                    isActive ? 'text-indigo-100' : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  {group.present} حضور • {group.absent} غياب
                  {group.pending > 0 ? ` • ${group.pending} مراجعة` : ''}
                </p>
              </button>
            );
          })}
        </div>
      )}

      {/* تفصيل شهري للموظف المختار في عرض الموظفين */}
      {viewMode === 'employee' && selectedEmployee && monthlyBreakdown.length > 0 && (
        <div className="px-4 pt-3 flex flex-wrap gap-2">
          {monthlyBreakdown.map((row) => (
            <div key={row.month} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 py-2">
              <p className="text-[11px] font-black text-slate-700 dark:text-slate-200 font-mono">{row.month}</p>
              <p className="text-[10px] font-bold text-slate-500 dark:text-slate-400">
                {row.present} حضور • {row.absent} غياب • {row.missing} بصمة ناقصة
              </p>
              <p className="text-[10px] font-bold text-indigo-600 dark:text-indigo-400 font-mono">
                خصم: {row.days} يوم / {row.hours} ساعة
              </p>
            </div>
          ))}
        </div>
      )}

      {isLoading ? (
        <div className="p-10 text-center text-xs font-bold text-slate-400">جاري التحميل...</div>
      ) : visibleRecords.length === 0 ? (
        <div className="p-10 text-center">
          <Clock className="w-8 h-8 mx-auto text-slate-300 dark:text-slate-600 mb-2" />
          <p className="text-xs font-black text-slate-700 dark:text-slate-200">لا توجد سجلات حضور مطابقة للاختيار الحالي</p>
          <p className="text-[11px] font-bold text-slate-500 dark:text-slate-400 mt-1">
            حمّل قالب البصمة الفارغ وارفعه بعد ملء الأوقات، أو أضف سجلاً يدوياً للمراجعة.
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 dark:bg-slate-800/80 text-slate-500 dark:text-slate-400">
              <tr>
                <th className="text-right px-4 py-2.5 font-black whitespace-nowrap">التاريخ</th>
                <th className="text-right px-4 py-2.5 font-black whitespace-nowrap">الموظف</th>
                <th className="text-center px-4 py-2.5 font-black whitespace-nowrap">الحضور</th>
                <th className="text-center px-4 py-2.5 font-black whitespace-nowrap">الانصراف</th>
                <th className="text-center px-4 py-2.5 font-black whitespace-nowrap">الحالة</th>
                <th className="text-center px-4 py-2.5 font-black whitespace-nowrap">الخصم</th>
                <th className="text-center px-4 py-2.5 font-black whitespace-nowrap">المراجعة</th>
                <th className="text-center px-4 py-2.5 font-black whitespace-nowrap">إجراءات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {visibleRecords.map((record) => {
                const employee = employees.find((item) => item.id === record.employee_id);
                return (
                  <tr key={record.id} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/60">
                    <td className="px-4 py-3 font-mono font-bold text-slate-700 dark:text-slate-200 whitespace-nowrap">
                      <p>{record.date}</p>
                      <p className="text-[10px] font-bold text-slate-400 flex items-center gap-1">
                        {formatDayLabel(record.date)}
                        {(record.review_status === 'pending_review' ||
                          employee?.rule_application_mode === 'manual_review') && (
                          <span
                            className="inline-block w-1.5 h-1.5 rounded-full bg-amber-500"
                            title="موظف بنظام المراجعة اليدوية"
                          />
                        )}
                      </p>
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <p className="font-black text-slate-900 dark:text-slate-100">
                        {record.employee_name || employee?.name || '-'}
                      </p>
                      <p className="font-bold text-[10px] text-slate-400 font-mono">
                        {record.employee_code || employee?.employee_code || '-'}
                      </p>
                    </td>
                    <td className="px-4 py-3 text-center font-mono font-bold text-slate-600 dark:text-slate-300">
                      <span className={!record.check_in ? 'text-rose-600 dark:text-rose-400' : undefined}>
                        {record.check_in || '—'}
                      </span>
                      {!record.check_in && (
                        <p className="text-[9px] font-black text-rose-600 dark:text-rose-400 mt-0.5">نسيان بصمة</p>
                      )}
                    </td>
                    <td className="px-4 py-3 text-center font-mono font-bold text-slate-600 dark:text-slate-300">
                      <span className={!record.check_out ? 'text-rose-600 dark:text-rose-400' : undefined}>
                        {record.check_out || '—'}
                      </span>
                      {!record.check_out && (
                        <p className="text-[9px] font-black text-rose-600 dark:text-rose-400 mt-0.5">نسيان بصمة</p>
                      )}
                    </td>
                    <td className="px-4 py-3 text-center">
                      <span
                        className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-black border ${
                          record.status === 'present'
                            ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                            : record.status === 'absent'
                              ? 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800/60'
                              : record.status === 'missing_punch'
                                ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800/60'
                                : 'bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-800/60'
                        }`}
                      >
                        {ATTENDANCE_STATUS_LABELS[record.status] || record.status}
                      </span>
                      {record.status === 'absent' ||
                      (record.status === 'leave' &&
                        new Date(`${record.date}T00:00:00`).getDay() !== weeklyOffIndex) ? (
                        <div className="mt-1.5 space-y-1">
                          <span
                            className={`inline-block px-1.5 py-0.5 rounded-md text-[9px] font-black border ${
                              !record.absence_decision && !record.is_excused
                                ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-300 dark:border-amber-800/60'
                                : effectiveAbsenceDecision(record) === 'paid_company'
                                  ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                                  : effectiveAbsenceDecision(record) === 'excused_unpaid'
                                    ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800/60'
                                    : 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800/60'
                            }`}
                          >
                            {!record.absence_decision && !record.is_excused
                              ? '⚠️ بانتظار القرار (افتراضي: بدون عذر)'
                              : ABSENCE_DECISION_LABELS[effectiveAbsenceDecision(record)]}
                          </span>
                          <div className="flex flex-wrap items-center justify-center gap-1">
                            <button
                              type="button"
                              onClick={() => void handleAbsenceDecision(record, 'unexcused')}
                              className={`px-1.5 py-0.5 rounded-md text-[9px] font-black border transition cursor-pointer ${
                                record.absence_decision === 'unexcused'
                                  ? 'bg-rose-600 text-white border-rose-700'
                                  : 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800/60 hover:bg-rose-100 dark:hover:bg-rose-950/70'
                              }`}
                              title="بدون عذر: خصم يومين + يدخل في خصم الإجازة الأسبوعية"
                            >
                              🔴 بدون عذر (خصم يومين)
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleAbsenceDecision(record, 'excused_unpaid')}
                              className={`px-1.5 py-0.5 rounded-md text-[9px] font-black border transition cursor-pointer ${
                                record.absence_decision === 'excused_unpaid'
                                  ? 'bg-amber-500 text-white border-amber-600'
                                  : 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800/60 hover:bg-amber-100 dark:hover:bg-amber-950/70'
                              }`}
                              title="بعذر: خصم اليوم فقط دون جزاء إضافي ودون خصم إجازة أسبوعية"
                            >
                              🟡 بعذر (خصم اليوم فقط)
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleAbsenceDecision(record, 'paid_company')}
                              className={`px-1.5 py-0.5 rounded-md text-[9px] font-black border transition cursor-pointer ${
                                record.absence_decision === 'paid_company'
                                  ? 'bg-emerald-600 text-white border-emerald-700'
                                  : 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60 hover:bg-emerald-100 dark:hover:bg-emerald-950/70'
                              }`}
                              title="على حساب الشركة: مدفوع الأجر بالكامل 100%"
                            >
                              🟢 على حساب الشركة (مدفوع)
                            </button>
                          </div>
                        </div>
                      ) : new Date(`${record.date}T00:00:00`).getDay() === weeklyOffIndex ? (
                        <div className="mt-1.5 space-y-1">
                          <span
                            className={`inline-block px-1.5 py-0.5 rounded-md text-[9px] font-black border ${
                              record.weekly_off_override === 'deduct_2'
                                ? 'bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-300 border-rose-300 dark:border-rose-800/60'
                                : record.weekly_off_override === 'deduct_1'
                                  ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-300 dark:border-amber-800/60'
                                  : 'bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-800/60'
                            }`}
                          >
                            {record.weekly_off_override === 'deduct_2'
                              ? `إلغاء إجازة ${weeklyOffLabel} (خصم يومين)`
                              : record.weekly_off_override === 'deduct_1'
                                ? `إلغاء إجازة ${weeklyOffLabel} (خصم يوم)`
                                : `إجازة ${weeklyOffLabel} عادية (تلقائي)`}
                          </span>
                          <div className="flex flex-wrap items-center justify-center gap-1">
                            <button
                              type="button"
                              onClick={() => void handleWeeklyOffOverride(record, 'default')}
                              className={`px-1.5 py-0.5 rounded-md text-[9px] font-black border transition cursor-pointer ${
                                !record.weekly_off_override || record.weekly_off_override === 'default'
                                  ? 'bg-indigo-600 text-white border-indigo-700'
                                  : 'bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800/60 hover:bg-indigo-100 dark:hover:bg-indigo-950/70'
                              }`}
                              title="احتساب يوم الإجازة الأسبوعية تلقائياً حسب شرائح الغياب"
                            >
                              إجازة عادية (تلقائي)
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleWeeklyOffOverride(record, 'deduct_1')}
                              className={`px-1.5 py-0.5 rounded-md text-[9px] font-black border transition cursor-pointer ${
                                record.weekly_off_override === 'deduct_1'
                                  ? 'bg-amber-500 text-white border-amber-600'
                                  : 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800/60 hover:bg-amber-100 dark:hover:bg-amber-950/70'
                              }`}
                              title="إلغاء إجازة الأسبوع وخصم يوم واحد (يُعامل كيوم غير مدفوع)"
                            >
                              إلغاء إجازة {weeklyOffLabel} (خصم يوم)
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleWeeklyOffOverride(record, 'deduct_2')}
                              className={`px-1.5 py-0.5 rounded-md text-[9px] font-black border transition cursor-pointer ${
                                record.weekly_off_override === 'deduct_2'
                                  ? 'bg-rose-600 text-white border-rose-700'
                                  : 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800/60 hover:bg-rose-100 dark:hover:bg-rose-950/70'
                              }`}
                              title="إلغاء إجازة الأسبوع وخصم يومين (مثلاً تغيّب عن حضور طارئ)"
                            >
                              إلغاء إجازة {weeklyOffLabel} (خصم يومين)
                            </button>
                          </div>
                        </div>
                      ) : record.is_excused ? (
                        <p className="mt-1 text-[10px] font-bold text-slate-500 dark:text-slate-400">بعذر</p>
                      ) : null}
                      {record.status === 'missing_punch' && (
                        <button
                          type="button"
                          onClick={() => openManualTime(record)}
                          className="mt-1 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-amber-700 dark:text-amber-300 text-[9px] font-black hover:bg-amber-100 dark:hover:bg-amber-950/70 transition cursor-pointer"
                          title="نسيان بصمة — إدخال الوقت الناقص يدوياً"
                        >
                          <AlertTriangle className="w-3 h-3" />
                          نسيان بصمة (حضور مؤقت) — إدخال الوقت
                        </button>
                      )}
                    </td>
                    <td className="px-4 py-3 text-center whitespace-nowrap">
                      <p className="font-black text-slate-800 dark:text-slate-100 font-mono">
                        {Number(record.calculated_deduction_days) || 0} يوم
                      </p>
                      <p className="font-bold text-[10px] text-slate-500 dark:text-slate-400 font-mono">
                        {Number(record.calculated_deduction_hours) || 0} ساعة
                      </p>
                      {(Number(record.overtime_days) || 0) > 0 ||
                      (Number(record.overtime_hours) || 0) > 0 ? (
                        <p className="font-bold text-[10px] text-emerald-600 dark:text-emerald-400 font-mono mt-0.5">
                          إضافي: {Number(record.overtime_days) || 0} يوم /{' '}
                          {Number(record.overtime_hours) || 0} ساعة
                        </p>
                      ) : null}
                      {(Number(record.sunday_deduction_days) || 0) > 0 && (
                        <p className="font-black text-[10px] text-rose-600 dark:text-rose-400 font-mono mt-0.5">
                          خصم {weeklyOffLabel}: {Number(record.sunday_deduction_days) || 0} يوم
                        </p>
                      )}
                      {record.sunday_deduction_note && (
                        <p className="text-[9px] font-bold text-slate-400 max-w-[170px] whitespace-normal mt-0.5">
                          {record.sunday_deduction_note}
                        </p>
                      )}
                    </td>
                    <td className="px-4 py-3 text-center whitespace-nowrap">
                      <span
                        className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-black border ${
                          record.review_status === 'pending_review'
                            ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800/60'
                            : record.review_status === 'rejected'
                              ? 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-800'
                              : 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                        }`}
                      >
                        {REVIEW_STATUS_LABELS[record.review_status] || record.review_status}
                      </span>
                      {record.review_status === 'pending_review' && (
                        <div className="flex items-center justify-center gap-1 mt-1">
                          <button
                            type="button"
                            onClick={() => void handleReview(record, 'approved')}
                            className="px-2 py-0.5 rounded-md bg-emerald-600 text-white text-[10px] font-black hover:bg-emerald-700 transition cursor-pointer"
                          >
                            قبول الخصم
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleReview(record, 'rejected')}
                            className="px-2 py-0.5 rounded-md bg-rose-600 text-white text-[10px] font-black hover:bg-rose-700 transition cursor-pointer"
                          >
                            رفض الخصم
                          </button>
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center justify-center gap-1">
                        <button
                          type="button"
                          onClick={() => openManualTime(record)}
                          title="إدخال بصمة يدوية"
                          className="p-1.5 rounded-lg text-slate-400 hover:bg-blue-50 dark:hover:bg-blue-950/50 hover:text-blue-600 dark:hover:text-blue-300 transition cursor-pointer"
                        >
                          <Timer className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => openExcuse(record)}
                          title={record.is_excused ? 'تعديل / إلغاء العذر' : 'تسجيل عذر'}
                          className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-black transition cursor-pointer ${
                            record.is_excused
                              ? 'text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 hover:bg-emerald-100 dark:hover:bg-emerald-950/70'
                              : 'text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-800 hover:bg-emerald-50 dark:hover:bg-emerald-950/50 hover:text-emerald-700 dark:hover:text-emerald-300 hover:border-emerald-200 dark:hover:border-emerald-700'
                          }`}
                        >
                          <FileText className="w-3 h-3" />
                          {record.is_excused ? 'إلغاء العذر' : 'تسجيل عذر'}
                        </button>
                        <button
                          type="button"
                          onClick={() => openEdit(record)}
                          title="تعديل"
                          className="p-1.5 rounded-lg text-slate-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/50 hover:text-indigo-600 dark:hover:text-indigo-300 transition cursor-pointer"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setDeleteError('');
                            setDeleteTarget(record);
                          }}
                          title="حذف"
                          className="p-1.5 rounded-lg text-slate-400 hover:bg-rose-50 dark:hover:bg-rose-950/50 hover:text-rose-600 dark:hover:text-rose-300 transition cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {isFormOpen && (
        <Modal
          title={editing ? 'تعديل سجل حضور' : 'إضافة سجل حضور يدوي'}
          subtitle="يُحسب الخصم من قواعد الحضور، ويمكن تعديله يدوياً مع تسجيل حالة المراجعة"
          onClose={closeForm}
          maxWidthClass="max-w-2xl"
        >
          <form onSubmit={handleSubmit} className="space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className={labelClass}>الموظف *</label>
                <select
                  value={form.employee_id}
                  onChange={(event) => updateForm({ employee_id: event.target.value })}
                  className={inputClass}
                >
                  <option value="">اختر الموظف</option>
                  {employees.map((employee) => (
                    <option key={employee.id} value={employee.id}>
                      {employee.name} ({employee.employee_code})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelClass}>التاريخ *</label>
                <input
                  type="date"
                  value={form.date}
                  onChange={(event) => updateForm({ date: event.target.value })}
                  className={`${inputClass} font-mono`}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div>
                <label className={labelClass}>بصمة الحضور</label>
                <input
                  type="time"
                  value={form.check_in}
                  onChange={(event) => updateForm({ check_in: event.target.value })}
                  className={`${inputClass} font-mono`}
                />
              </div>
              <div>
                <label className={labelClass}>بصمة الانصراف</label>
                <input
                  type="time"
                  value={form.check_out}
                  onChange={(event) => updateForm({ check_out: event.target.value })}
                  className={`${inputClass} font-mono`}
                />
              </div>
              <div>
                <label className={labelClass}>حالة الحضور</label>
                <select
                  value={form.status}
                  onChange={(event) =>
                    updateForm({ status: event.target.value as HRAttendanceStatus })
                  }
                  className={inputClass}
                >
                  {(Object.keys(ATTENDANCE_STATUS_LABELS) as HRAttendanceStatus[]).map((key) => (
                    <option key={key} value={key}>
                      {ATTENDANCE_STATUS_LABELS[key]}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {form.status === 'absent' || form.status === 'leave' ? (
              <div className="space-y-2 p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-800">
                <label className={labelClass}>قرار الغياب (اختر أحد الخيارات الثلاثة)</label>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                  {(
                    [
                      {
                        key: 'unexcused',
                        label: '🔴 بدون عذر (خصم يومين)',
                        hint: '1 يوم غياب + 1 يوم جزاء + خصم الأحد',
                        activeClass: 'bg-rose-600 text-white border-rose-700',
                        idleClass: 'bg-white dark:bg-slate-900 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800/60 hover:bg-rose-50 dark:hover:bg-rose-950/40'
                      },
                      {
                        key: 'excused_unpaid',
                        label: '🟡 بعذر (خصم اليوم فقط)',
                        hint: 'خصم اليوم بدون جزاء إضافي (ويدخل في عدّاد الأحد)',
                        activeClass: 'bg-amber-500 text-white border-amber-600',
                        idleClass: 'bg-white dark:bg-slate-900 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800/60 hover:bg-amber-50 dark:hover:bg-amber-950/40'
                      },
                      {
                        key: 'paid_company',
                        label: '🟢 على حساب الشركة (مدفوع)',
                        hint: 'مدفوع الأجر بالكامل 100%',
                        activeClass: 'bg-emerald-600 text-white border-emerald-700',
                        idleClass: 'bg-white dark:bg-slate-900 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60 hover:bg-emerald-50 dark:hover:bg-emerald-950/40'
                      }
                    ] as const
                  ).map((opt) => {
                    const selected = form.absence_decision === opt.key;
                    return (
                      <button
                        key={opt.key}
                        type="button"
                        onClick={() =>
                          updateForm({
                            absence_decision: opt.key,
                            is_excused: opt.key !== 'unexcused',
                            review_status: 'approved'
                          })
                        }
                        className={`p-2.5 rounded-xl border text-right transition cursor-pointer ${
                          selected ? opt.activeClass : opt.idleClass
                        }`}
                      >
                        <p className="text-[11px] font-black">{opt.label}</p>
                        <p className={`text-[9px] font-bold mt-0.5 ${selected ? 'opacity-90' : 'opacity-70'}`}>
                          {opt.hint}
                        </p>
                      </button>
                    );
                  })}
                </div>
                {(form.absence_decision === 'excused_unpaid' ||
                  form.absence_decision === 'paid_company') && (
                  <div className="pt-1">
                    <label className={labelClass}>ملاحظة / سبب العذر أو الاستثناء</label>
                    <input
                      value={form.excuse_note}
                      onChange={(event) => updateForm({ excuse_note: event.target.value })}
                      placeholder="مثال: إجازة مرضية بموافقة الإدارة"
                      className={inputClass}
                    />
                  </div>
                )}
              </div>
            ) : (
              <>
                <label className="flex items-center gap-2 px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.is_excused}
                    onChange={(event) => updateForm({ is_excused: event.target.checked })}
                    className="w-4 h-4 accent-indigo-600"
                  />
                  <span className="text-[11px] font-black text-slate-700 dark:text-slate-200">
                    تأخير / انصراف بعذر (إلغاء خصم التأخير على هذا اليوم)
                  </span>
                </label>

                {form.is_excused && (
                  <div>
                    <label className={labelClass}>سبب العذر</label>
                    <input
                      value={form.excuse_note}
                      onChange={(event) => updateForm({ excuse_note: event.target.value })}
                      placeholder="مثال: إذن تأخير بموافقة الإدارة"
                      className={inputClass}
                    />
                  </div>
                )}
              </>
            )}

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div>
                <label className={labelClass}>خصم (أيام)</label>
                <input
                  type="number"
                  min="0"
                  step="0.25"
                  value={form.calculated_deduction_days}
                  onChange={(event) => updateForm({ calculated_deduction_days: event.target.value })}
                  className={`${inputClass} font-mono`}
                />
              </div>
              <div>
                <label className={labelClass}>خصم (ساعات)</label>
                <input
                  type="number"
                  min="0"
                  step="0.25"
                  value={form.calculated_deduction_hours}
                  onChange={(event) =>
                    updateForm({ calculated_deduction_hours: event.target.value })
                  }
                  className={`${inputClass} font-mono`}
                />
              </div>
              <div>
                <label className={labelClass}>حالة المراجعة</label>
                <select
                  value={form.review_status}
                  onChange={(event) =>
                    updateForm({ review_status: event.target.value as HRReviewStatus })
                  }
                  className={inputClass}
                >
                  {(Object.keys(REVIEW_STATUS_LABELS) as HRReviewStatus[]).map((key) => (
                    <option key={key} value={key}>
                      {REVIEW_STATUS_LABELS[key]}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {form.date && new Date(`${form.date}T00:00:00`).getDay() === weeklyOffIndex && (
              <div className="space-y-3 p-3 rounded-2xl bg-blue-50/70 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800/60">
                <div>
                  <label className={labelClass}>قرار إجازة {weeklyOffLabel} (للمشرف)</label>
                  <select
                    value={form.weekly_off_override}
                    onChange={(event) =>
                      updateForm({ weekly_off_override: event.target.value as HRWeeklyOffOverride })
                    }
                    className={inputClass}
                  >
                    <option value="default">إجازة عادية (تلقائي حسب شرائح الغياب)</option>
                    <option value="deduct_1">إلغاء إجازة {weeklyOffLabel} (خصم يوم واحد — غير مدفوع)</option>
                    <option value="deduct_2">إلغاء إجازة {weeklyOffLabel} (خصم يومين — غياب طوارئ)</option>
                  </select>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <label className={labelClass}>
                      ساعات العمل الفعلية يوم {weeklyOffLabel} (اختياري — تُحسب تلقائياً من البصمات)
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="0.25"
                      placeholder="مثال: 5"
                      value={form.weekly_off_worked_hours}
                      onChange={(event) => updateForm({ weekly_off_worked_hours: event.target.value })}
                      className={`${inputClass} font-mono`}
                    />
                  </div>
                  <div>
                    <label className={labelClass}>
                      معامل ساعات يوم {weeklyOffLabel} المخصص (اختياري — افتراضي الإعدادات)
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="0.25"
                      placeholder="مثال: 1.5"
                      value={form.weekly_off_hour_multiplier_override}
                      onChange={(event) =>
                        updateForm({ weekly_off_hour_multiplier_override: event.target.value })
                      }
                      className={`${inputClass} font-mono`}
                    />
                  </div>
                </div>
              </div>
            )}

            <div className="flex items-start gap-2 px-3 py-2 rounded-xl bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800/60 text-blue-800 dark:text-blue-300 text-[11px] font-bold">
              <Info className="w-4 h-4 shrink-0" />
              <span>
                يُعاد احتساب التأخير تلقائياً من قواعد الحضور عند الحفظ. عدّل «خصم (أيام/ساعات)»
                يدوياً لتجاوز القواعد (بما في ذلك تصفير الخصم إلى 0). القيمة المالية = (أيام × المرتب ÷ 30) + (ساعات × المرتب ÷
                30 ÷ {shiftHoursLabel} ساعة).
              </span>
            </div>

            <ErrorNote message={formError} />

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={closeForm}
                className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-[11px] font-black hover:bg-slate-200 dark:hover:bg-slate-700 transition cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={isSaving}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-black transition cursor-pointer disabled:opacity-60"
              >
                <Save className="w-4 h-4" />
                {isSaving ? 'جاري الحفظ...' : 'حفظ السجل'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {timeTarget && (
        <Modal
          title="إدخال بصمة يدوية"
          subtitle="تُستخدم عند نسيان البصمة على الماكينة، ويُعاد احتساب التأخير تلقائياً بعد الحفظ"
          onClose={() => {
            setTimeTarget(null);
            setTimeError('');
          }}
          maxWidthClass="max-w-md"
        >
          <div className="space-y-3">
            <div className="px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-800">
              <p className="text-[11px] font-black text-slate-800 dark:text-slate-100">
                {timeTarget.employee_name || '-'}{' '}
                <span className="font-mono text-slate-400">({timeTarget.employee_code || '-'})</span>
              </p>
              <p className="text-[10px] font-bold text-slate-500 dark:text-slate-400 font-mono mt-0.5">
                {formatDayLabel(timeTarget.date)} — {timeTarget.date}
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className={labelClass}>بصمة الحضور</label>
                <input
                  type="time"
                  value={timeForm.check_in}
                  onChange={(event) =>
                    setTimeForm((prev) => ({ ...prev, check_in: event.target.value }))
                  }
                  className={`${inputClass} font-mono`}
                />
              </div>
              <div>
                <label className={labelClass}>بصمة الانصراف</label>
                <input
                  type="time"
                  value={timeForm.check_out}
                  onChange={(event) =>
                    setTimeForm((prev) => ({ ...prev, check_out: event.target.value }))
                  }
                  className={`${inputClass} font-mono`}
                />
              </div>
            </div>

            <div className="flex items-start gap-2 px-3 py-2 rounded-xl bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800/60 text-blue-800 dark:text-blue-300 text-[11px] font-bold">
              <Info className="w-4 h-4 shrink-0" />
              <span>
                الخصم الحالي: {Number(timeTarget.calculated_deduction_days) || 0} يوم /{' '}
                {Number(timeTarget.calculated_deduction_hours) || 0} ساعة، وسيتم تحديثه بعد الحفظ.
              </span>
            </div>

            <ErrorNote message={timeError} />

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  setTimeTarget(null);
                  setTimeError('');
                }}
                className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-[11px] font-black hover:bg-slate-200 dark:hover:bg-slate-700 transition cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="button"
                onClick={() => void handleSaveManualTime()}
                disabled={isSavingTime}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-black transition cursor-pointer disabled:opacity-60"
              >
                <Save className="w-4 h-4" />
                {isSavingTime ? 'جاري الحفظ...' : 'حفظ البصمة'}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {excuseTarget && (
        <Modal
          title={excuseTarget.is_excused ? 'تعديل / إلغاء العذر' : 'تسجيل عذر حضور'}
          subtitle="تسجيل العذر يلغي الخصم المحتسب على هذا اليوم"
          onClose={() => {
            setExcuseTarget(null);
            setExcuseError('');
          }}
          maxWidthClass="max-w-md"
        >
          <div className="space-y-3">
            <div className="px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-800">
              <p className="text-[11px] font-black text-slate-800 dark:text-slate-100">
                {excuseTarget.employee_name || '-'}{' '}
                <span className="font-mono text-slate-400">
                  ({excuseTarget.employee_code || '-'})
                </span>
              </p>
              <p className="text-[10px] font-bold text-slate-500 dark:text-slate-400 font-mono mt-0.5">
                {formatDayLabel(excuseTarget.date)} — {excuseTarget.date}
              </p>
            </div>

            <div>
              <label className={labelClass}>سبب العذر *</label>
              <input
                value={excuseNote}
                onChange={(event) => setExcuseNote(event.target.value)}
                placeholder="مثال: إجازة مرضية بموافقة الإدارة"
                className={inputClass}
              />
            </div>

            <div className="flex items-start gap-2 px-3 py-2 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 text-emerald-800 dark:text-emerald-300 text-[11px] font-bold">
              <Info className="w-4 h-4 shrink-0" />
              <span>
                الخصم الحالي: {Number(excuseTarget.calculated_deduction_days) || 0} يوم /{' '}
                {Number(excuseTarget.calculated_deduction_hours) || 0} ساعة، وسيتم تصفيره بعد حفظ
                العذر.
              </span>
            </div>

            <ErrorNote message={excuseError} />

            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  setExcuseTarget(null);
                  setExcuseError('');
                }}
                className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-[11px] font-black hover:bg-slate-200 dark:hover:bg-slate-700 transition cursor-pointer"
              >
                إلغاء
              </button>
              {excuseTarget.is_excused && (
                <button
                  type="button"
                  onClick={() => void handleSaveExcuse(true)}
                  disabled={isSavingExcuse}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60 text-[11px] font-black hover:bg-rose-100 dark:hover:bg-rose-950/70 transition cursor-pointer disabled:opacity-60"
                >
                  <XCircle className="w-4 h-4" />
                  إلغاء العذر
                </button>
              )}
              <button
                type="button"
                onClick={() => void handleSaveExcuse(false)}
                disabled={isSavingExcuse}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 text-white text-[11px] font-black hover:bg-emerald-700 transition cursor-pointer disabled:opacity-60"
              >
                <CheckCircle2 className="w-4 h-4" />
                {isSavingExcuse ? 'جاري الحفظ...' : 'حفظ العذر'}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {deleteTarget && (
        <Modal
          title="تأكيد حذف سجل الحضور"
          subtitle="لا يمكن التراجع عن هذه العملية"
          onClose={() => {
            setDeleteTarget(null);
            setDeleteError('');
          }}
          maxWidthClass="max-w-md"
        >
          <div className="space-y-3">
            <div className="flex items-start gap-2 px-3 py-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-rose-800 dark:text-rose-300 text-[11px] font-bold">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>
                سيتم حذف سجل حضور بتاريخ <strong className="font-mono">{deleteTarget.date}</strong>{' '}
                للموظف{' '}
                <strong>
                  {deleteTarget.employee_name ||
                    employees.find((item) => item.id === deleteTarget.employee_id)?.name ||
                    '-'}
                </strong>
                .
              </span>
            </div>
            <ErrorNote message={deleteError} />
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  setDeleteTarget(null);
                  setDeleteError('');
                }}
                className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-[11px] font-black hover:bg-slate-200 dark:hover:bg-slate-700 transition cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="button"
                onClick={() => void handleDelete()}
                disabled={isDeleting}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-rose-600 text-white text-[11px] font-black hover:bg-rose-700 transition cursor-pointer disabled:opacity-60"
              >
                <Trash2 className="w-4 h-4" />
                {isDeleting ? 'جاري الحذف...' : 'حذف السجل'}
              </button>
            </div>
          </div>
        </Modal>
      )}
      {isUnmatchedModalOpen && (
        <UnmatchedBiometricCodesModal
          items={unmatchedCodes}
          employees={employees}
          onClose={() => setIsUnmatchedModalOpen(false)}
          onCodeResolved={(code, info) => {
            setUnmatchedCodes((prev) => prev.filter((item) => item.biometric_code !== code));
            addFlashMessage(
              `تم ربط كود البصمة ${code} بالموظف ${info.employeeName} واستيراد ${formatLatinNumber(info.resolvedPunches)} يوم` +
                (info.codeUpdated ? ' وتحديث كود بصمته' : '')
            );
            logAction('الموارد البشرية', `ربط كود بصمة غير معروف (${code}) بالموظف ${info.employeeName}`);
            void Promise.all([
              loadRecords(),
              loadStats(),
              info.codeUpdated && onRefreshEmployees ? Promise.resolve(onRefreshEmployees()) : Promise.resolve()
            ]);
          }}
          onCodeDismissed={(code, deletedPunches) => {
            setUnmatchedCodes((prev) => prev.filter((item) => item.biometric_code !== code));
            addFlashMessage(
              `تم تجاهل وحذف كود البصمة غير المعروف ${code} (${formatLatinNumber(deletedPunches)} بصمة)`
            );
            logAction('الموارد البشرية', `تجاهل/حذف كود بصمة غير معروف (${code})`);
          }}
          onAllDismissed={(codesCount, deletedPunches) => {
            setUnmatchedCodes([]);
            addFlashMessage(
              `تم مسح جميع الأكواد غير المعروفة (${formatLatinNumber(codesCount)} كود / ${formatLatinNumber(deletedPunches)} بصمة)`
            );
            logAction('الموارد البشرية', `مسح جميع أكواد البصمة غير المعروفة (${codesCount} كود)`);
          }}
        />
      )}
    </div>
  );
};


