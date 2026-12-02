import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Users, Briefcase, Clock, Plus, Search, Pencil, Trash2, X, Save,
  AlertTriangle, CalendarDays, Building2, Coffee, Timer, Info, Wallet,
  Scale, Banknote, RefreshCw, Download, Upload, FileSpreadsheet, FileText,
  CheckCircle2, XCircle, UsersRound, LayoutList, History, Printer, BarChart3,
  Lock, Unlock
} from 'lucide-react';
import { useApp } from '../../context/AppContext';
import {
  escapeHtml,
  logClientPrintAction,
  openUnifiedPrintWindow,
  renderSignatureBar,
  renderUnifiedPrintHeader
} from '../../utils/printShared';
import { api } from '../../api/client';
import {
  HRJobTitle, HREmployee, HRAttendanceSettings, HRAttendanceRule,
  HRAttendanceRecord, HRAttendanceStatus, HRAttendanceStats,
  HRAttendanceImportResult, HRReviewStatus, HRPenalty, HRPenaltyType,
  HRLoan, HRDirectBonus, HRDepartmentKey, HR_DEPARTMENTS, HR_DEPARTMENT_LABELS,
  HR_WEEK_DAYS, HRWeekDayKey, HRRuleApplicationMode, HRRuleViolationType,
  HRRuleDeductionType, HRRuleApplyMode, HROvertimeRule, HROvertimeRewardType
} from '../../types';
import {
  inputClass, labelClass, formatMoney, VIOLATION_LABELS, DEDUCTION_LABELS,
  APPLY_MODE_LABELS, RULE_APPLICATION_LABELS, Modal, ErrorNote, PlaceholderPanel,
  ATTENDANCE_STATUS_LABELS, REVIEW_STATUS_LABELS, PENALTY_TYPE_LABELS,
  todayISO, currentMonth, WEEK_DAY_AR, WEEK_DAY_KEYS, DEFAULT_WEEKLY_OFF_INDEX,
  weeklyOffIndexFromKey, weeklyOffDayLabel, formatDayLabel, isoDate,
  weekDatesBeforeWeeklyOff, eligibleWeekDates, weeklyOffRatioForAbsences, weeklyOffRatioLabel,
  weeklyOffDeductionForDate, sumWeeklyOffDeductionsForEmployeeMonth,
  dailyRateFor, hourlyRateFor, workingHoursPerDayFor, timeToMinutes, lateMinutesFor, matchLateRule,
  earlyMinutesFor, matchEarlyDepartureRule,
  effectiveAbsenceDecision, isAttendedRecord, isExcusedUnpaidRecord, isUnexcusedAbsenceRecord,
  absenceExtraPenaltyDaysFor, MonthAccrual, computeMonthAccrual, computeEmployeeMonthPayroll
} from './hrShared';

interface PayrollRow {
  employee: HREmployee;
  baseSalary: number;
  dayRate: number;
  hourRate: number;
  attendedDays: number;
  paidSundayDays: number;
  workedWeeklyOffDays: number;
  weeklyOffExtraDays: number;
  weeklyOffPartialHours: number;
  earnedDays: number;
  earnedBase: number;
  overtimeDays: number;
  overtimeHours: number;
  overtimePay: number;
  directBonusPay: number;
  recurringBonusPay: number;
  bonusPay: number;
  bonusBreakdown: Array<{ kind?: string; label?: string; amount?: number; note?: string; base_amount?: number }>;
  attendanceDays: number;
  attendanceHours: number;
  attendanceDeduction: number;
  sundayDeductionDays: number;
  sundayDeduction: number;
  penaltyDays: number;
  penaltyHours: number;
  penaltyDeduction: number;
  regularLoanDeduction: number;
  carryoverDebtDeduction: number;
  loanDeduction: number;
  totalDeduction: number;
  exactNetPay: number;
  roundedNetPay: number;
  netPay: number;
  payableCash: number;
  carryoverDebtNext: number;
  graceUsedMinutes: number;
  graceLimitMinutes: number;
  graceExceeded: boolean;
}

export const PayrollPanel: React.FC<{ employees: HREmployee[] }> = ({ employees }) => {
  const { addFlashMessage, logAction, globalSettings, currentUser, canManagePermissions, canManageHR } = useApp();

  const [month, setMonth] = useState(currentMonth());
  const [records, setRecords] = useState<HRAttendanceRecord[]>([]);
  const [loans, setLoans] = useState<HRLoan[]>([]);
  const [penalties, setPenalties] = useState<HRPenalty[]>([]);
  const [directBonuses, setDirectBonuses] = useState<HRDirectBonus[]>([]);
  const [settings, setSettings] = useState<HRAttendanceSettings | null>(null);
  const [previewRowsRaw, setPreviewRowsRaw] = useState<any[]>([]);
  const [previewTotalsRaw, setPreviewTotalsRaw] = useState<any | null>(null);
  const [lockedSnapshot, setLockedSnapshot] = useState<any | null>(null);
  const [isLockModalOpen, setIsLockModalOpen] = useState(false);
  const [isUnlockModalOpen, setIsUnlockModalOpen] = useState(false);
  const [lockNotes, setLockNotes] = useState('');
  const [isLocking, setIsLocking] = useState(false);
  const [isLoading, setIsLoading] = useState(true);

  const canUnlockPayroll = Boolean(
    lockedSnapshot?.can_unlock ??
      (currentUser?.is_sudo ||
        currentUser?.username?.toLowerCase() === 'sudo' ||
        canManagePermissions() ||
        canManageHR())
  );

  const effectiveSettings = (lockedSnapshot?.settings_snapshot || settings) as HRAttendanceSettings | null;
  // يوم الإجازة الأسبوعية المدفوعة من الإعدادات (الأحد افتراضياً).
  const weeklyOffIndex = weeklyOffIndexFromKey(effectiveSettings?.weekly_off_day);
  const weeklyOffLabel = weeklyOffDayLabel(weeklyOffIndex);
  const shiftHours = workingHoursPerDayFor(effectiveSettings);
  const weeklyOffMultiplier =
    Number(effectiveSettings?.weekly_off_work_multiplier ?? 1.0) >= 0
      ? Number(effectiveSettings?.weekly_off_work_multiplier ?? 1.0)
      : 1.0;

  const loadPayrollData = useCallback(async () => {
    setIsLoading(true);
    try {
      // مصدر الحساب الوحيد (Single Source of Truth): قراءة كشف الشهر محسوباً بالكامل في الباك إند بدقة Decimal.
      const [previewRes, recordsRes, loansRes, penaltiesRes, bonusesRes, settingsRes] = await Promise.all([
        api.getHRPayrollPreview(month),
        api.getHRAttendanceRecords({ month, includePrevWeek: true }).catch(() => []),
        api.getHRLoans(month).catch(() => []),
        api.getHRPenalties(month).catch(() => []),
        api.getHRDirectBonuses(month).catch(() => []),
        api.getHRAttendanceSettings().catch(() => null)
      ]);
      setPreviewRowsRaw(Array.isArray(previewRes?.rows) ? previewRes.rows : []);
      setPreviewTotalsRaw(previewRes?.totals || null);
      setLockedSnapshot(previewRes?.is_locked ? previewRes.snapshot : null);
      setRecords(Array.isArray(recordsRes) ? recordsRes : []);
      setLoans(Array.isArray(loansRes) ? loansRes : []);
      setPenalties(Array.isArray(penaltiesRes) ? penaltiesRes : []);
      setDirectBonuses(Array.isArray(bonusesRes) ? bonusesRes : []);
      setSettings(previewRes?.settings_snapshot || settingsRes || null);
    } catch (err: any) {
      addFlashMessage(err?.message || 'فشل تحميل بيانات المرتبات', 'danger');
    } finally {
      setIsLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [month]);

  useEffect(() => {
    void loadPayrollData();
  }, [loadPayrollData]);

  const handleLockMonth = async () => {
    setIsLocking(true);
    try {
      const res = await api.lockHRPayroll(month, lockNotes.trim());
      setLockedSnapshot(res?.snapshot || null);
      if (Array.isArray(res?.snapshot?.rows)) {
        setPreviewRowsRaw(res.snapshot.rows);
        setPreviewTotalsRaw(res.snapshot.totals || null);
      }
      setIsLockModalOpen(false);
      setLockNotes('');
      addFlashMessage(`تم اعتماد وإغلاق كشف رواتب شهر ${month} بنجاح وتجميد كافة الأرقام وترحيل أي أرصدة سالبة`, 'success');
      logAction('الموارد البشرية', `اعتماد وإغلاق كشف مرتبات شهر ${month}`);
    } catch (err: any) {
      addFlashMessage(err?.message || 'فشل اعتماد وإغلاق الشهر', 'danger');
    } finally {
      setIsLocking(false);
    }
  };

  const handleUnlockMonth = async () => {
    setIsLocking(true);
    try {
      await api.unlockHRPayroll(month);
      setLockedSnapshot(null);
      setIsUnlockModalOpen(false);
      addFlashMessage(`تم إعادة فتح كشف رواتب شهر ${month}`, 'info');
      logAction('الموارد البشرية', `إعادة فتح كشف مرتبات شهر ${month}`);
      await loadPayrollData();
    } catch (err: any) {
      addFlashMessage(err?.message || 'فشل إعادة فتح الشهر', 'danger');
    } finally {
      setIsLocking(false);
    }
  };

  const rows = useMemo<PayrollRow[]>(() => {
    const empById = new Map(employees.map((e) => [e.id, e]));
    const sourceRows =
      lockedSnapshot && Array.isArray(lockedSnapshot.rows) ? lockedSnapshot.rows : previewRowsRaw;
    return sourceRows.map((item: any) => {
      const matched = empById.get(String(item.employee_id || ''));
      const baseSalary = Number(item.base_salary) || 0;
      const netPay = Number(item.net_pay) || 0;
      const exactNetPay =
        item.exact_net_pay !== undefined && item.exact_net_pay !== null
          ? Number(item.exact_net_pay)
          : netPay;
      const payableCash =
        item.payable_cash !== undefined && item.payable_cash !== null
          ? Number(item.payable_cash)
          : Math.max(0, netPay);
      return {
        employee: matched || ({
          id: String(item.employee_id || ''),
          employee_code: item.employee_code || '',
          name: item.employee_name || '—',
          job_id: '',
          job_title: item.job_title || '—',
          department: item.department || undefined,
          department_label: item.department_label || '',
          monthly_salary: baseSalary,
          hire_date: item.hire_date || null,
          termination_date: item.termination_date || null,
          rule_application_mode: 'auto',
          is_active: item.is_active !== false
        } as HREmployee),
        baseSalary,
        dayRate: Number(item.day_rate) || dailyRateFor(baseSalary),
        hourRate: Number(item.hour_rate) || hourlyRateFor(baseSalary, shiftHours),
        attendedDays: Number(item.attended_days) || 0,
        paidSundayDays: Number(item.paid_sunday_days) || 0,
        workedWeeklyOffDays: Number(item.worked_weekly_off_days) || 0,
        weeklyOffExtraDays: Number(item.weekly_off_extra_days) || 0,
        weeklyOffPartialHours: Number(item.weekly_off_partial_hours) || 0,
        earnedDays: Number(item.earned_days) || 0,
        earnedBase: Number(item.earned_base) || 0,
        overtimeDays: Number(item.overtime_days) || 0,
        overtimeHours: Number(item.overtime_hours) || 0,
        overtimePay: Number(item.overtime_pay) || 0,
        directBonusPay: Number(item.direct_bonus_pay) || 0,
        recurringBonusPay: Number(item.recurring_bonus_pay) || 0,
        bonusPay: Number(item.bonus_pay) || 0,
        bonusBreakdown: Array.isArray(item.bonus_breakdown) ? item.bonus_breakdown : [],
        attendanceDays: Number(item.attendance_days) || 0,
        attendanceHours: Number(item.attendance_hours) || 0,
        attendanceDeduction: Number(item.attendance_deduction) || 0,
        sundayDeductionDays: Number(item.sunday_deduction_days) || 0,
        sundayDeduction: Number(item.sunday_deduction) || 0,
        penaltyDays: Number(item.penalty_days) || 0,
        penaltyHours: Number(item.penalty_hours) || 0,
        penaltyDeduction: Number(item.penalty_deduction) || 0,
        regularLoanDeduction: Number(item.regular_loan_deduction ?? item.loan_deduction) || 0,
        carryoverDebtDeduction: Number(item.carryover_debt_deduction) || 0,
        loanDeduction: Number(item.loan_deduction) || 0,
        totalDeduction: Number(item.total_deduction) || 0,
        exactNetPay,
        roundedNetPay: Number(item.rounded_net_pay ?? netPay) || 0,
        netPay,
        payableCash,
        carryoverDebtNext: Number(item.carryover_debt_next) || (exactNetPay < 0 ? Math.abs(exactNetPay) : 0),
        graceUsedMinutes: Number(item.grace_used_minutes) || 0,
        graceLimitMinutes: Number(item.grace_limit_minutes) || 0,
        graceExceeded: Boolean(item.grace_exceeded)
      };
    });
  }, [employees, previewRowsRaw, lockedSnapshot, shiftHours]);

  const totals = useMemo(() => {
    const srcTotals = lockedSnapshot?.totals || previewTotalsRaw;
    if (srcTotals) {
      return {
        baseSalary: Number(srcTotals.base_salary) || 0,
        earnedBase: Number(srcTotals.earned_base) || 0,
        overtimePay: Number(srcTotals.overtime_pay) || 0,
        bonusPay: Number(srcTotals.bonus_pay) || 0,
        attendanceDeduction: Number(srcTotals.attendance_deduction) || 0,
        penaltyDeduction: Number(srcTotals.penalty_deduction) || 0,
        loanDeduction: Number(srcTotals.loan_deduction) || 0,
        carryoverDebtDeduction: Number(srcTotals.carryover_debt_deduction) || 0,
        totalDeduction: Number(srcTotals.total_deduction) || 0,
        payableCash: Number(srcTotals.payable_cash ?? srcTotals.net_pay) || 0,
        netPay: Number(srcTotals.payable_cash ?? srcTotals.net_pay) || 0
      };
    }
    return rows.reduce(
      (acc, row) => ({
        baseSalary: acc.baseSalary + row.baseSalary,
        earnedBase: acc.earnedBase + row.earnedBase,
        overtimePay: acc.overtimePay + row.overtimePay,
        bonusPay: acc.bonusPay + row.bonusPay,
        attendanceDeduction: acc.attendanceDeduction + row.attendanceDeduction,
        penaltyDeduction: acc.penaltyDeduction + row.penaltyDeduction,
        loanDeduction: acc.loanDeduction + row.loanDeduction,
        carryoverDebtDeduction: acc.carryoverDebtDeduction + row.carryoverDebtDeduction,
        totalDeduction: acc.totalDeduction + row.totalDeduction,
        payableCash: acc.payableCash + Math.max(0, row.payableCash),
        netPay: acc.netPay + Math.max(0, row.payableCash)
      }),
      {
        baseSalary: 0,
        earnedBase: 0,
        overtimePay: 0,
        bonusPay: 0,
        attendanceDeduction: 0,
        penaltyDeduction: 0,
        loanDeduction: 0,
        carryoverDebtDeduction: 0,
        totalDeduction: 0,
        payableCash: 0,
        netPay: 0
      }
    );
  }, [rows, lockedSnapshot, previewTotalsRaw]);

  const workerDepartment = (row: PayrollRow) =>
    row.employee.department_label ||
    (row.employee.department ? HR_DEPARTMENT_LABELS[row.employee.department] : '—');

  const formatDayAmountLabel = (days: number): string => {
    const rounded = Math.round(days * 100) / 100;
    if (Math.abs(rounded - 0.25) < 0.01) return 'ربع يوم';
    if (Math.abs(rounded - 0.5) < 0.01) return 'نصف يوم';
    if (Math.abs(rounded - 0.75) < 0.01) return 'ثلاثة أرباع يوم';
    if (Math.abs(rounded - 1) < 0.01) return 'يوم واحد';
    if (Math.abs(rounded - 2) < 0.01) return 'يومين';
    return `${rounded} يوم`;
  };

  const formatRuleDeductionLabel = (rule: HRAttendanceRule | null | undefined): string => {
    if (!rule) return '';
    const val = Number(rule.deduction_value) || 0;
    if (val <= 0) return 'بدون خصم';
    if (rule.deduction_type === 'days') return `خصم ${formatDayAmountLabel(val)}`;
    return `خصم ${val} ساعة`;
  };

  const formatDeductionPairLabel = (days: number, hours: number): string => {
    const parts: string[] = [];
    if (days > 0) parts.push(formatDayAmountLabel(days));
    if (hours > 0) parts.push(`${Math.round(hours * 100) / 100} ساعة`);
    return parts.join(' و ');
  };

  const buildWorkerSheetHtml = (row: PayrollRow) => {
    // نُبقي سجلات الأسبوع السابق من الشهر الماضي داخل recordsByDate حتى يتطابق خصم أول يوم إجازة 100% مع جدول المرتبات.
    const recordsByDate = new Map<string, HRAttendanceRecord>();
    records
      .filter((record) => record.employee_id === row.employee.id)
      .forEach((record) => recordsByDate.set(record.date, record));

    // سُلف الشهر موزّعة على أيام تواريخها لتظهر في صف اليوم نفسه.
    const employeeMonthLoans = loans.filter(
      (loan) => loan.employee_id === row.employee.id && (loan.date || '').startsWith(month)
    );
    const loansByDate = new Map<string, HRLoan[]>();
    employeeMonthLoans.forEach((loan) => {
      const key = loan.date;
      if (!loansByDate.has(key)) loansByDate.set(key, []);
      loansByDate.get(key)!.push(loan);
    });

    // جزاءات الشهر اليدوية موزّعة على تواريخها.
    const employeeMonthPenalties = penalties.filter(
      (p) => p.employee_id === row.employee.id && (p.date || '').startsWith(month)
    );
    const penaltiesByDate = new Map<string, HRPenalty[]>();
    employeeMonthPenalties.forEach((p) => {
      const key = p.date;
      if (!penaltiesByDate.has(key)) penaltiesByDate.set(key, []);
      penaltiesByDate.get(key)!.push(p);
    });

    // المكافآت الفورية للشهر موزّعة على تواريخها.
    const employeeMonthBonuses = directBonuses.filter(
      (b) => b.employee_id === row.employee.id && (b.date || '').startsWith(month)
    );
    const bonusesByDate = new Map<string, HRDirectBonus[]>();
    employeeMonthBonuses.forEach((b) => {
      const key = b.date;
      if (!bonusesByDate.has(key)) bonusesByDate.set(key, []);
      bonusesByDate.get(key)!.push(b);
    });

    const [yearStr, monthStr] = month.split('-');
    const year = Number(yearStr);
    const monthNumber = Number(monthStr);
    const daysInMonth = year && monthNumber ? new Date(year, monthNumber, 0).getDate() : 30;
    const monthFirstIso = year && monthNumber ? isoDate(new Date(year, monthNumber - 1, 1)) : '';
    const monthLastIso = year && monthNumber ? isoDate(new Date(year, monthNumber - 1, daysInMonth)) : '';
    const today = new Date();
    const currentMonthKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}`;
    const lastDayOfCurrentMonth = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate();
    const upToIso =
      month === currentMonthKey && today.getDate() < lastDayOfCurrentMonth
        ? isoDate(new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1))
        : undefined;
    const monthComplete = !upToIso || (!!monthLastIso && upToIso >= monthLastIso);
    const hireDate = row.employee.hire_date || null;
    const terminationDate = row.employee.termination_date || null;
    const isPartialMonth =
      Boolean(hireDate && monthFirstIso && hireDate > monthFirstIso) ||
      Boolean(terminationDate && monthLastIso && terminationDate < monthLastIso);
    const dayRate = row.dayRate || dailyRateFor(row.baseSalary);
    const hourRate = row.hourRate || hourlyRateFor(row.baseSalary, shiftHours);
    const officialStart = row.employee.shift_start_time || effectiveSettings?.official_start_time || '08:00';
    const officialEnd = row.employee.shift_end_time || effectiveSettings?.official_end_time || '17:00';
    const extraAbsenceDaysDefault = absenceExtraPenaltyDaysFor(effectiveSettings?.rules_json);
    const rulesList = effectiveSettings?.rules_json || [];

    const dayRows: string[] = [];
    for (let day = 1; day <= daysInMonth; day += 1) {
      const cursor = new Date(year, monthNumber - 1, day);
      const iso = isoDate(cursor);
      const isWeeklyOff = cursor.getDay() === weeklyOffIndex;
      const record = recordsByDate.get(iso);
      const dayLabel = WEEK_DAY_AR[cursor.getDay()];
      const dateLabel = `${String(day).padStart(2, '0')}/${String(monthNumber).padStart(2, '0')}`;

      const dayLoans = loansByDate.get(iso) || [];
      const loansTotal = dayLoans.reduce((sum, loan) => sum + (Number(loan.amount) || 0), 0);
      const loansCell = loansTotal > 0 ? formatMoney(loansTotal) : '—';

      const dayPenalties = penaltiesByDate.get(iso) || [];
      const dayPenaltiesMoney = dayPenalties.reduce(
        (sum, p) => sum + (p.penalty_type === 'days' ? (Number(p.value) || 0) * dayRate : (Number(p.value) || 0) * hourRate),
        0
      );
      const dayBonuses = bonusesByDate.get(iso) || [];

      const extraNotes: string[] = [];
      dayPenalties.forEach((p) => {
        const valText =
          p.penalty_type === 'days'
            ? formatDayAmountLabel(Number(p.value) || 0)
            : `${Number(p.value) || 0} ساعة`;
        extraNotes.push(
          `جزاء يدوي (خصم ${valText}${p.reason ? `: ${p.reason}` : ''})`
        );
      });
      dayLoans.forEach((loan) => {
        const kindLabel =
          loan.loan_kind === 'carryover_debt'
            ? 'مديونية مرحّلة'
            : loan.loan_kind === 'installment'
              ? 'قسط سلفة'
              : 'سلفة';
        extraNotes.push(
          `${kindLabel} ${formatMoney(Number(loan.amount) || 0)}${loan.notes ? ` (${loan.notes})` : ''}`
        );
      });
      dayBonuses.forEach((b) => {
        extraNotes.push(
          `مكافأة ${formatMoney(Number(b.amount) || 0)}${b.reason ? ` (${b.reason})` : ''}`
        );
      });

      if ((hireDate && iso < hireDate) || (terminationDate && iso > terminationDate)) {
        const allNotes = ['خارج فترة التوظيف', ...extraNotes].join(' + ');
        dayRows.push(`<tr class="row-off">
          <td class="mono">${dateLabel} — ${dayLabel}</td><td>—</td><td>—</td><td>—</td>
          <td class="mono">${loansCell}</td><td class="mono">${dayPenaltiesMoney > 0 ? formatMoney(-dayPenaltiesMoney) : '—'}</td>
          <td class="note">${escapeHtml(allNotes)}</td></tr>`);
        continue;
      }

      // حساب نسبة خصم يوم الإجازة الأسبوعية مع احترام قرار المشرف (weekly_off_override).
      const overrideVal = (record?.weekly_off_override || 'default').trim();
      const scopedWeek = isWeeklyOff
        ? eligibleWeekDates(weekDatesBeforeWeeklyOff(iso), hireDate, terminationDate)
        : [];
      const hasWeekData = isWeeklyOff && scopedWeek.some((dateStr) => recordsByDate.has(dateStr));
      const weekAbsentCount = isWeeklyOff
        ? scopedWeek.filter((dateStr) => !isAttendedRecord(recordsByDate.get(dateStr))).length
        : 0;
      let weekOffRatio = 0;
      if (isWeeklyOff) {
        if (overrideVal === 'deduct_1') {
          weekOffRatio = 1;
        } else if (overrideVal === 'deduct_2') {
          weekOffRatio = 2;
        } else {
          weekOffRatio = hasWeekData
            ? weeklyOffRatioForAbsences(weekAbsentCount)
            : monthComplete && !isPartialMonth
              ? 1
              : 0;
        }
      }

      // يوم الإجازة الأسبوعية بدون بصمة حضور
      if (isWeeklyOff && !(record && record.check_in)) {
        const deduction = weekOffRatio * dayRate + dayPenaltiesMoney;
        const reasons: string[] = [];
        if (overrideVal === 'deduct_1') {
          reasons.push(`إلغاء إجازة ${weeklyOffLabel} بقرار المشرف (خصم يوم واحد)`);
        } else if (overrideVal === 'deduct_2') {
          reasons.push(`إلغاء إجازة ${weeklyOffLabel} بقرار المشرف (خصم يومين)`);
        } else if (weekOffRatio > 0) {
          reasons.push(
            hasWeekData
              ? `خصم ${weeklyOffRatioLabel(weekOffRatio)} من إجازة ${weeklyOffLabel} (غياب ${weekAbsentCount} أيام)`
              : `خصم يوم ${weeklyOffLabel} كاملاً (لا توجد سجلات عمل في الأسبوع)`
          );
        } else {
          reasons.push(
            hasWeekData
              ? `إجازة أسبوعية مدفوعة (${weeklyOffLabel})`
              : `إجازة ${weeklyOffLabel} (لا توجد سجلات عمل في الأسبوع)`
          );
        }
        if (record?.excuse_note) reasons.push(record.excuse_note);
        reasons.push(...extraNotes);
        dayRows.push(`<tr class="${weekOffRatio > 0 ? 'row-absent' : 'row-off'}">
          <td class="mono">${dateLabel} — ${dayLabel}</td><td>—</td><td>—</td><td>—</td>
          <td class="mono">${loansCell}</td>
          <td class="mono">${deduction > 0 ? formatMoney(-deduction) : '—'}</td>
          <td class="note">${escapeHtml(reasons.join(' + '))}</td></tr>`);
        continue;
      }

      if (!record) {
        const allNotes = ['لا يوجد سجل', ...extraNotes].join(' + ');
        dayRows.push(`<tr class="row-off">
          <td class="mono">${dateLabel} — ${dayLabel}</td><td>—</td><td>—</td><td>—</td>
          <td class="mono">${loansCell}</td><td class="mono">${dayPenaltiesMoney > 0 ? formatMoney(-dayPenaltiesMoney) : '—'}</td>
          <td class="note">${escapeHtml(allNotes)}</td></tr>`);
        continue;
      }

      const attended = isAttendedRecord(record);
      const excusedUnpaid = isExcusedUnpaidRecord(record);
      const decision = effectiveAbsenceDecision(record);
      const waivedByReview = record.review_status === 'rejected' || record.review_status === 'pending_review';
      const lateMinutes =
        (Number(record.late_minutes) || 0) > 0
          ? Math.round(Number(record.late_minutes))
          : lateMinutesFor(record.check_in, officialStart, officialEnd);
      const earlyMinutes =
        (Number(record.early_minutes) || 0) > 0
          ? Math.round(Number(record.early_minutes))
          : earlyMinutesFor(record.check_out, officialStart, officialEnd, record.check_in);

      const lateRule = lateMinutes > 0 ? matchLateRule(rulesList, lateMinutes) : null;
      const earlyRule = earlyMinutes > 0 ? matchEarlyDepartureRule(rulesList, earlyMinutes) : null;
      const isGraceManagedLate = Boolean(
        lateRule && lateRule.uses_monthly_grace && row.graceLimitMinutes > 0
      );

      let dedDays = 0;
      let dedHours = 0;
      if (!attended) {
        const isPendingAbsence = !record.absence_decision && !record.is_excused && record.review_status === 'pending_review';
        if (!excusedUnpaid && record.review_status !== 'rejected' && (!isPendingAbsence || record.manual_deduction)) {
          if (record.manual_deduction) {
            dedDays = Number(record.calculated_deduction_days) || 0;
            dedHours = Number(record.calculated_deduction_hours) || 0;
          } else {
            const sd = Number(record.calculated_deduction_days) || 0;
            const sh = Number(record.calculated_deduction_hours) || 0;
            if (sd > 0 || sh > 0) {
              dedDays = sd;
              dedHours = sh;
            } else {
              dedDays = extraAbsenceDaysDefault;
            }
          }
        }
      } else if (!record.is_excused && !waivedByReview && !(record.status === 'absent' || record.status === 'leave')) {
        if (record.manual_deduction) {
          dedDays = Number(record.calculated_deduction_days) || 0;
          dedHours = Number(record.calculated_deduction_hours) || 0;
        } else if (isGraceManagedLate) {
          if (
            row.graceExceeded &&
            lateRule &&
            (record.review_status === 'approved' ||
              (row.employee.rule_application_mode !== 'manual_review' &&
                lateRule.apply_mode !== 'manual_review'))
          ) {
            const rv = Number(lateRule.deduction_value) || 0;
            if (lateRule.deduction_type === 'days') dedDays += rv;
            else dedHours += rv;
          }
          if (
            earlyRule &&
            (record.review_status === 'approved' ||
              (row.employee.rule_application_mode !== 'manual_review' &&
                earlyRule.apply_mode !== 'manual_review'))
          ) {
            const rv = Number(earlyRule.deduction_value) || 0;
            if (earlyRule.deduction_type === 'days') dedDays += rv;
            else dedHours += rv;
          }
        } else {
          dedDays = Number(record.calculated_deduction_days) || 0;
          dedHours = Number(record.calculated_deduction_hours) || 0;
          if (dedDays === 0 && dedHours === 0) {
            if (
              lateRule &&
              (record.review_status === 'approved' ||
                (row.employee.rule_application_mode !== 'manual_review' &&
                  lateRule.apply_mode !== 'manual_review'))
            ) {
              const rv = Number(lateRule.deduction_value) || 0;
              if (lateRule.deduction_type === 'days') dedDays += rv;
              else dedHours += rv;
            }
            if (
              earlyRule &&
              (record.review_status === 'approved' ||
                (row.employee.rule_application_mode !== 'manual_review' &&
                  earlyRule.apply_mode !== 'manual_review'))
            ) {
              const rv = Number(earlyRule.deduction_value) || 0;
              if (earlyRule.deduction_type === 'days') dedDays += rv;
              else dedHours += rv;
            }
          }
        }
      }

      const attendanceDedMoney = dedDays * dayRate + dedHours * hourRate;
      const totalDayDeduction = attendanceDedMoney + dayPenaltiesMoney;
      const overtime = attended
        ? (Number(record.overtime_days) || 0) * dayRate +
          (Number(record.overtime_hours) || 0) * hourRate
        : 0;

      // بناء قائمة الملاحظات التفصيلية الكاملة لكل أسباب اليوم بدون إسقاط أي سبب!
      const reasons: string[] = [];

      if (record.status === 'absent' || record.status === 'leave') {
        if (decision === 'paid_company') {
          reasons.push('إجازة على حساب الشركة (مدفوعة 100%)');
        } else if (decision === 'excused_unpaid') {
          reasons.push('غياب بعذر (خصم يوم واحد)');
        } else if (record.review_status === 'rejected') {
          reasons.push('غياب (رفض الجزاء الإضافي — خصم يوم الغياب فقط)');
        } else if (!record.absence_decision && !record.is_excused && record.review_status === 'pending_review' && !record.manual_deduction) {
          reasons.push('غياب بانتظار قرار المشرف (خصم يوم الغياب فقط حتى الاعتماد)');
        } else if (record.manual_deduction) {
          const extraTxt = formatDeductionPairLabel(dedDays, dedHours);
          reasons.push(
            extraTxt
              ? `غياب بدون عذر (خصم يوم الغياب + جزاء يدوي ${extraTxt})`
              : 'غياب بدون عذر (خصم يوم الغياب فقط — تصفير الجزاء يدوياً)'
          );
        } else {
          const totalDaysOff = 1 + dedDays;
          reasons.push(
            `غياب بدون عذر (خصم ${formatDayAmountLabel(totalDaysOff)}: يوم غياب + ${formatDayAmountLabel(dedDays)} جزاء)`
          );
        }
        if (record.excuse_note) reasons.push(record.excuse_note);
      } else {
        if (isWeeklyOff) {
          if (record.weekly_off_worked_hours && Number(record.weekly_off_worked_hours) > 0) {
            reasons.push(`عمل يوم ${weeklyOffLabel} (${Number(record.weekly_off_worked_hours)} ساعة)`);
          } else {
            reasons.push(`عمل يوم ${weeklyOffLabel} (×${weeklyOffMultiplier})`);
          }
          if (overrideVal === 'deduct_1') {
            reasons.push(`إلغاء إجازة ${weeklyOffLabel} (خصم يوم واحد)`);
          } else if (overrideVal === 'deduct_2') {
            reasons.push(`إلغاء إجازة ${weeklyOffLabel} (خصم يومين)`);
          } else if (weekOffRatio > 0) {
            reasons.push(`خصم ${weeklyOffRatioLabel(weekOffRatio)} من الإجازة (غياب ${weekAbsentCount} أيام)`);
          }
        }

        if (record.status === 'missing_punch') {
          reasons.push('بصمة ناقصة (حضور مؤقت)');
        }

        // 1) سبب التأخير (بالتفصيل: بدون خصم ضمن السماح / تجاوز السماح بأثر رجعي / خصم شريحة / معذور / مرفوض)
        if (lateMinutes > 0 && !isWeeklyOff) {
          if (record.is_excused) {
            reasons.push(`تأخير ${lateMinutes} دقيقة (معذور — بدون خصم)`);
          } else if (record.review_status === 'rejected') {
            reasons.push(`تأخير ${lateMinutes} دقيقة (تم رفض الخصم — بدون خصم)`);
          } else if (record.review_status === 'pending_review') {
            reasons.push(`تأخير ${lateMinutes} دقيقة (بانتظار المراجعة — بدون خصم)`);
          } else if (isGraceManagedLate) {
            if (row.graceExceeded) {
              reasons.push(
                `تأخير ${lateMinutes} دقيقة (تجاوز رصيد السماح — ${formatRuleDeductionLabel(lateRule)} بأثر رجعي)`
              );
            } else {
              reasons.push(`تأخير ${lateMinutes} دقيقة (بدون خصم — ضمن السماح)`);
            }
          } else if (lateRule && (Number(lateRule.deduction_value) || 0) > 0) {
            const ruleApplied =
              record.manual_deduction ||
              record.review_status === 'approved' ||
              (row.employee.rule_application_mode !== 'manual_review' &&
                lateRule.apply_mode !== 'manual_review');
            reasons.push(
              ruleApplied
                ? `تأخير ${lateMinutes} دقيقة (${formatRuleDeductionLabel(lateRule)})`
                : `تأخير ${lateMinutes} دقيقة (بدون خصم)`
            );
          } else {
            reasons.push(`تأخير ${lateMinutes} دقيقة (بدون خصم)`);
          }
        }

        // 2) سبب الانصراف المبكر (مستقل تماماً عن التأخير — يظهر معه دائماً بعلامة +)
        if (earlyMinutes > 0 && !isWeeklyOff) {
          if (record.is_excused) {
            reasons.push(`انصراف مبكر ${earlyMinutes} دقيقة (معذور — بدون خصم)`);
          } else if (record.review_status === 'rejected') {
            reasons.push(`انصراف مبكر ${earlyMinutes} دقيقة (تم رفض الخصم — بدون خصم)`);
          } else if (record.review_status === 'pending_review') {
            reasons.push(`انصراف مبكر ${earlyMinutes} دقيقة (بانتظار المراجعة — بدون خصم)`);
          } else if (earlyRule && (Number(earlyRule.deduction_value) || 0) > 0) {
            const ruleApplied =
              record.manual_deduction ||
              record.review_status === 'approved' ||
              (row.employee.rule_application_mode !== 'manual_review' &&
                earlyRule.apply_mode !== 'manual_review');
            reasons.push(
              ruleApplied
                ? `انصراف مبكر ${earlyMinutes} دقيقة (${formatRuleDeductionLabel(earlyRule)})`
                : `انصراف مبكر ${earlyMinutes} دقيقة (بدون خصم)`
            );
          } else {
            reasons.push(`انصراف مبكر ${earlyMinutes} دقيقة (بدون خصم)`);
          }
        }

        // 3) تعديل/خصم يدوي من المشرف
        if (record.manual_deduction) {
          const manualTxt = formatDeductionPairLabel(dedDays, dedHours);
          reasons.push(manualTxt ? `خصم يدوي (${manualTxt})` : 'تصفير الخصم يدوياً (بدون خصم)');
        } else if (attendanceDedMoney > 0 && lateMinutes === 0 && earlyMinutes === 0) {
          const dedTxt = formatDeductionPairLabel(dedDays, dedHours);
          reasons.push(`خصم حضور (${dedTxt})`);
        }

        // 4) العمل الإضافي
        if (overtime > 0) {
          const otTxt = formatDeductionPairLabel(
            Number(record.overtime_days) || 0,
            Number(record.overtime_hours) || 0
          );
          reasons.push(`إضافي (${otTxt})`);
        }

        if (record.is_excused && lateMinutes === 0 && earlyMinutes === 0) {
          reasons.push(`بعذر${record.excuse_note ? `: ${record.excuse_note}` : ' (بدون خصم)'}`);
        } else if (record.excuse_note) {
          reasons.push(record.excuse_note);
        }

        if (reasons.length === 0) {
          reasons.push('حضور كامل');
        }
      }

      reasons.push(...extraNotes);

      let rowClass = 'row-ok';
      if (record.status === 'absent' && decision !== 'paid_company') rowClass = 'row-absent';
      else if (overtime > 0 || isWeeklyOff) rowClass = 'row-overtime';
      else if (record.status === 'missing_punch') rowClass = 'row-info';
      else if (record.status === 'leave') rowClass = 'row-off';
      else if (totalDayDeduction > 0) rowClass = 'row-warn';

      dayRows.push(`<tr class="${rowClass}">
        <td class="mono">${dateLabel} — ${dayLabel}</td>
        <td class="mono">${escapeHtml(record.check_in || '—')}</td>
        <td class="mono">${escapeHtml(record.check_out || '—')}</td>
        <td class="mono">${overtime ? formatMoney(overtime) : '—'}</td>
        <td class="mono">${loansCell}</td>
        <td class="mono">${totalDayDeduction > 0 ? formatMoney(-totalDayDeduction) : '—'}</td>
        <td class="note">${escapeHtml(reasons.join(' + '))}</td></tr>`);
    }
    const dayRowsHtml = dayRows.join('');
    const overtimeText = `${row.overtimeDays} يوم / ${row.overtimeHours} ساعة`;
    const attendanceText = `${row.attendanceDays.toFixed(2)} يوم / ${row.attendanceHours.toFixed(2)} ساعة`;
    const penaltyText = `${row.penaltyDays.toFixed(2)} يوم / ${row.penaltyHours.toFixed(2)} ساعة`;
    const regularAttendedDays = Math.max(0, row.attendedDays - row.workedWeeklyOffDays);
    const extraOffText =
      row.workedWeeklyOffDays > 0
        ? ` + عمل إجازة ${row.workedWeeklyOffDays}×${weeklyOffMultiplier} (${row.weeklyOffExtraDays.toFixed(2)} يوم)`
        : '';

    // بناء قسم «ملخص تفصيلي لأسباب الخصومات والإضافات» في أسفل الورقة
    const breakdownNotes: string[] = [];
    if (row.graceLimitMinutes > 0) {
      breakdownNotes.push(
        row.graceExceeded
          ? `رصيد سماح التأخير: تم استهلاك ${row.graceUsedMinutes} من ${row.graceLimitMinutes} دقيقة (تم التجاوز — خُصم التأخير بأثر رجعي)`
          : `رصيد سماح التأخير: تم استهلاك ${row.graceUsedMinutes} من ${row.graceLimitMinutes} دقيقة (ضمن السماح — بدون خصم)`
      );
    }
    if (row.sundayDeductionDays > 0) {
      breakdownNotes.push(
        `خصم أيام ${weeklyOffLabel}: ${row.sundayDeductionDays.toFixed(2)} يوم (${formatMoney(row.sundayDeduction)} — مطبّق ضمن الأيام المستحقة)`
      );
    }
    employeeMonthPenalties.forEach((p) => {
      const valText =
        p.penalty_type === 'days'
          ? formatDayAmountLabel(Number(p.value) || 0)
          : `${Number(p.value) || 0} ساعة`;
      const money =
        p.penalty_type === 'days'
          ? (Number(p.value) || 0) * dayRate
          : (Number(p.value) || 0) * hourRate;
      breakdownNotes.push(
        `جزاء يدوي (${p.date}): خصم ${valText} (${formatMoney(money)})${p.reason ? ` — ${p.reason}` : ''}`
      );
    });
    employeeMonthLoans.forEach((l) => {
      const kindLabel =
        l.loan_kind === 'carryover_debt'
          ? 'مديونية مرحّلة'
          : l.loan_kind === 'installment'
            ? 'قسط سلفة'
            : 'سلفة';
      breakdownNotes.push(
        `${kindLabel} (${l.date}): ${formatMoney(Number(l.amount) || 0)}${l.notes ? ` — ${l.notes}` : ''}`
      );
    });
    (row.bonusBreakdown || []).forEach((b) => {
      const amt = Number(b.amount) || 0;
      if (amt > 0 || b.note) {
        breakdownNotes.push(
          `مكافأة (${b.label || 'مكافأة'}): ${formatMoney(amt)}${b.note ? ` — ${b.note}` : ''}`
        );
      }
    });

    const notesSummaryHtml =
      breakdownNotes.length > 0
        ? `<div class="notes-breakdown">
            <div class="notes-breakdown-title">تفصيل الملاحظات وأسباب الخصومات والإضافات</div>
            <ul>${breakdownNotes.map((line) => `<li>${escapeHtml(line)}</li>`).join('')}</ul>
          </div>`
        : '';

    const headerHtml = renderUnifiedPrintHeader({
      siteName: globalSettings.site_name,
      logo: globalSettings.logo,
      title: `ورقة مرتب عامل — شهر ${month}`,
      subtitle: `${row.employee.name} (${row.employee.employee_code || '—'})`,
      metaItems: [`القسم: ${workerDepartment(row)}`],
      compact: true
    });

    return `
      ${headerHtml}
      <table class="info">
        <tr>
          <td class="label">اسم العامل</td><td><strong>${escapeHtml(row.employee.name)}</strong></td>
          <td class="label">كود البصمة</td><td class="mono"><strong>${escapeHtml(row.employee.employee_code || '-')}</strong></td>
        </tr>
        <tr>
          <td class="label">الوظيفة</td><td>${escapeHtml(row.employee.job_title || '—')}</td>
          <td class="label">القسم</td><td>${escapeHtml(workerDepartment(row))}</td>
        </tr>
        <tr>
          <td class="label">الأيام المستحقة</td>
          <td class="mono"><strong>${row.earnedDays.toFixed(2)} يوم</strong></td>
          <td class="label">تفصيل الأيام</td>
          <td class="mono">حضور ${regularAttendedDays.toFixed(2)} + ${escapeHtml(weeklyOffLabel)} ${row.paidSundayDays.toFixed(2)}${escapeHtml(extraOffText)}</td>
        </tr>
        <tr class="screen-only">
          <td class="label">المرتب الشهري</td>
          <td class="mono">${formatMoney(row.baseSalary)}</td>
          <td class="label">أجر اليوم / الساعة</td>
          <td class="mono">${formatMoney(dayRate)} / ${formatMoney(hourRate)}</td>
        </tr>
      </table>
      <table class="days">
        <thead><tr>
          <th style="width:17%">الأيام / التاريخ</th>
          <th style="width:8%">حضور</th>
          <th style="width:8%">انصراف</th>
          <th style="width:10%">الإضافي</th>
          <th style="width:10%">السُلف</th>
          <th style="width:10%">الخصومات</th>
          <th class="text-right" style="width:37%">الملاحظات (تفصيل الأسباب)</th>
        </tr></thead>
        <tbody>${dayRowsHtml}</tbody>
      </table>
      <div class="bottom-summary">
        <div class="bottom-grid">
          <table class="totals">
            <tr><td>الأجر المكتسب (${row.earnedDays.toFixed(2)} يوم)</td><td class="mono">${formatMoney(row.earnedBase)}</td></tr>
            <tr><td>إجمالي الإضافي (${overtimeText})</td><td class="mono pos">${formatMoney(row.overtimePay)}</td></tr>
            ${row.bonusPay > 0 ? `<tr><td>المكافآت (فورية ${formatMoney(row.directBonusPay)} + دورية ${formatMoney(row.recurringBonusPay)})</td><td class="mono pos">${formatMoney(row.bonusPay)}</td></tr>` : ''}
            <tr><td>خصم التأخير والانصراف والغياب الإضافي (${attendanceText})</td><td class="mono neg">${formatMoney(row.attendanceDeduction)}</td></tr>
            <tr><td>خصم أيام ${escapeHtml(weeklyOffLabel)} (${row.sundayDeductionDays.toFixed(2)} يوم — داخل المستحق)</td><td class="mono">${row.sundayDeduction > 0 ? formatMoney(row.sundayDeduction) : '—'}</td></tr>
            <tr><td>الجزاءات اليدوية (${penaltyText})</td><td class="mono neg">${formatMoney(row.penaltyDeduction)}</td></tr>
            <tr><td>السُلف والأقساط${row.carryoverDebtDeduction > 0 ? ` (تشمل مديونية مرحّلة ${formatMoney(row.carryoverDebtDeduction)})` : ''}</td><td class="mono neg">${formatMoney(row.loanDeduction)}</td></tr>
            <tr><td>إجمالي الخصومات</td><td class="mono neg">${formatMoney(row.totalDeduction)}</td></tr>
            ${Math.abs(row.exactNetPay - row.netPay) > 0.001 ? `<tr><td>الصافي الدقيق قبل التقريب</td><td class="mono">${formatMoney(row.exactNetPay)}</td></tr>` : ''}
            <tr class="net-row"><td>${row.netPay < 0 ? 'رصيد سالب يترحّل للشهر التالي (صرف كاش 0.00)' : 'صافي الصرف النهائي (مقرّب لأقرب 5 ج.م)'}</td><td class="mono">${formatMoney(row.netPay)}</td></tr>
          </table>
          ${notesSummaryHtml}
        </div>
      </div>
    `;
  };

  const workerSheetExtraCss = `
    body, .sheet, .print-root {
      color: #000000 !important;
      font-family: 'Cairo', 'Segoe UI', Tahoma, Arial, sans-serif;
    }
    .print-header {
      border-bottom: 2.5px solid #000000 !important;
      padding-bottom: 6px !important;
      margin-bottom: 8px !important;
    }
    .print-header .ph-factory-name,
    .print-header .ph-title {
      color: #000000 !important;
      font-size: 18px !important;
      font-weight: 900 !important;
    }
    .print-header .ph-subtitle,
    .print-header .ph-factory-tag,
    .print-header .ph-meta,
    .print-header .ph-k {
      color: #000000 !important;
      font-size: 13px !important;
      font-weight: 700 !important;
    }
    table.info, table.days, table.totals {
      border-collapse: collapse !important;
      width: 100%;
      color: #000000 !important;
    }
    table.info {
      font-size: 14px;
      margin-bottom: 8px;
    }
    table.info td {
      border: 1.5px solid #000000 !important;
      padding: 5px 8px;
      color: #000000 !important;
      font-weight: 700;
    }
    table.info td.label {
      background: #e5e7eb !important;
      color: #000000 !important;
      font-weight: 900;
      width: 16%;
      text-align: right;
    }
    table.days {
      font-size: 13px;
      margin-bottom: 10px;
      table-layout: fixed;
    }
    table.days th {
      font-size: 13.5px;
      padding: 5px 4px;
      background: #e5e7eb !important;
      color: #000000 !important;
      font-weight: 900 !important;
      border: 1.5px solid #000000 !important;
    }
    table.days tbody td {
      padding: 3.5px 5px;
      line-height: 1.3;
      border: 1.3px solid #000000 !important;
      color: #000000 !important;
      font-weight: 700;
      vertical-align: middle;
    }
    table.days td.note {
      text-align: right;
      font-size: 12.5px;
      color: #000000 !important;
      font-weight: 700;
      word-wrap: break-word;
    }
    .mono {
      font-family: 'Cairo', monospace !important;
      font-variant-numeric: tabular-nums;
      direction: ltr;
      unicode-bidi: isolate;
      color: #000000 !important;
    }
    .pos, .neg {
      color: #000000 !important;
      font-weight: 900 !important;
    }
    table.days tbody tr.row-ok td { background: #ffffff !important; }
    table.days tbody tr.row-warn td { background: #f3f4f6 !important; font-weight: 800; }
    table.days tbody tr.row-absent td { background: #e5e7eb !important; color: #000000 !important; font-weight: 900; }
    table.days tbody tr.row-overtime td { background: #ffffff !important; color: #000000 !important; font-weight: 800; }
    table.days tbody tr.row-info td { background: #f3f4f6 !important; color: #000000 !important; }
    table.days tbody tr.row-off td { background: #f9fafb !important; color: #111827 !important; }
    .bottom-summary {
      break-inside: avoid;
      page-break-inside: avoid;
      margin-top: 6px;
    }
    .bottom-grid {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    table.totals {
      width: 100%;
      font-size: 15px;
      margin-bottom: 4px;
    }
    table.totals td {
      border: 1.5px solid #000000 !important;
      padding: 6px 10px;
      line-height: 1.35;
      color: #000000 !important;
      font-weight: 800;
    }
    table.totals td:first-child {
      background: #e5e7eb !important;
      font-weight: 900;
      text-align: right;
      width: 72%;
    }
    table.totals tr.net-row td {
      background: #d1d5db !important;
      color: #000000 !important;
      font-weight: 900 !important;
      font-size: 18px !important;
      border: 2.5px solid #000000 !important;
      padding: 8px 10px;
    }
    .notes-breakdown {
      border: 1.8px solid #000000;
      border-radius: 6px;
      padding: 8px 12px;
      background: #ffffff;
      color: #000000;
    }
    .notes-breakdown-title {
      font-size: 15px;
      font-weight: 900;
      color: #000000;
      border-bottom: 1.5px solid #000000;
      padding-bottom: 4px;
      margin-bottom: 6px;
    }
    .notes-breakdown ul {
      margin: 0;
      padding-right: 18px;
      font-size: 13.5px;
      font-weight: 700;
      line-height: 1.45;
      color: #000000;
    }
    .notes-breakdown li {
      margin-bottom: 3px;
    }
  `;

  const printWorkerSheet = (row: PayrollRow) => {
    const opened = openUnifiedPrintWindow({
      documentTitle: `ورقة مرتب ${row.employee.name} - ${month}`,
      mode: 'fit-single-page',
      orientation: 'portrait',
      sheetsHtml: [buildWorkerSheetHtml(row)],
      extraCss: workerSheetExtraCss,
      onPopupBlocked: () => addFlashMessage('فضلاً اسمح بالنوافذ المنبثقة للطباعة', 'danger')
    });
    if (opened) {
      logClientPrintAction(
        'الموارد البشرية',
        `طباعة ورقة مرتب الموظف ${row.employee.name} لشهر ${month}`,
        row.employee.name
      );
    }
  };

  const printAllEnvelopes = () => {
    if (rows.length === 0) {
      addFlashMessage('لا يوجد موظفون لطباعة أوراقهم', 'danger');
      return;
    }
    const opened = openUnifiedPrintWindow({
      documentTitle: `أوراق مرتبات العمال — ${month}`,
      mode: 'fit-single-page',
      orientation: 'portrait',
      sheetsHtml: rows.map((row) => buildWorkerSheetHtml(row)),
      extraCss: workerSheetExtraCss,
      onPopupBlocked: () => addFlashMessage('فضلاً اسمح بالنوافذ المنبثقة للطباعة', 'danger')
    });
    if (opened) {
      logClientPrintAction(
        'الموارد البشرية',
        `طباعة أوراق مرتبات جميع العمال (${rows.length} موظف) لشهر ${month}`,
        `مرتبات شهر ${month}`
      );
    }
  };

  const printGroupPayrollTable = () => {
    if (rows.length === 0) {
      addFlashMessage('لا يوجد موظفون لطباعة كشف المرتبات', 'danger');
      return;
    }
    const rowsHtml = rows
      .map(
        (row, idx) => `<tr>
          <td class="num muted">${idx + 1}</td>
          <td class="mono">${escapeHtml(row.employee.employee_code || '-')}</td>
          <td class="text-right"><strong>${escapeHtml(row.employee.name)}</strong></td>
          <td class="text-right">${escapeHtml(row.employee.job_title || '—')} / ${escapeHtml(workerDepartment(row))}</td>
          <td class="num"><strong>${row.earnedDays.toFixed(2)}</strong><div class="sub">ح ${Math.max(0, row.attendedDays - row.workedWeeklyOffDays).toFixed(1)} + إ ${row.paidSundayDays.toFixed(1)}${row.workedWeeklyOffDays > 0 ? ` + ع ${row.workedWeeklyOffDays}×${weeklyOffMultiplier}` : ''}</div></td>
          <td class="num">${formatMoney(row.baseSalary)}</td>
          <td class="num"><strong>${formatMoney(row.earnedBase)}</strong></td>
          <td class="num ok">${formatMoney(row.overtimePay)}</td>
          <td class="num bad">${formatMoney(row.attendanceDeduction)}</td>
          <td class="num bad">${formatMoney(row.penaltyDeduction)}</td>
          <td class="num bad">${formatMoney(row.loanDeduction)}</td>
          <td class="num bad"><strong>${formatMoney(row.totalDeduction)}</strong></td>
          <td class="num ${row.netPay >= 0 ? 'ok' : 'bad'}"><strong>${formatMoney(row.netPay)}</strong></td>
          <td></td>
        </tr>`
      )
      .join('');

    const bodyHtml = `
      <div class="p-kpis">
        <div class="p-kpi"><span class="p-kpi-label">عدد الموظفين</span><span class="p-kpi-val">${rows.length.toLocaleString('en-US')}</span></div>
        <div class="p-kpi"><span class="p-kpi-label">إجمالي الأجور المكتسبة</span><span class="p-kpi-val">${formatMoney(totals.earnedBase)}</span></div>
        <div class="p-kpi"><span class="p-kpi-label">إجمالي الإضافي</span><span class="p-kpi-val ok">${formatMoney(totals.overtimePay)}</span></div>
        <div class="p-kpi"><span class="p-kpi-label">إجمالي الخصومات والسُلف</span><span class="p-kpi-val bad">${formatMoney(totals.totalDeduction)}</span></div>
        <div class="p-kpi"><span class="p-kpi-label">صافي المرتبات المستحقة</span><span class="p-kpi-val ok">${formatMoney(totals.netPay)}</span></div>
      </div>

      <table class="group-payroll-table">
        <thead>
          <tr>
            <th style="width:3%">#</th>
            <th style="width:6%">الكود</th>
            <th class="text-right" style="width:13%">الموظف</th>
            <th class="text-right" style="width:12%">الوظيفة / القسم</th>
            <th style="width:8%">الأيام المستحقة</th>
            <th style="width:7%">المرتب</th>
            <th style="width:7%">الأجر المكتسب</th>
            <th style="width:7%">الإضافي</th>
            <th style="width:7%">التأخير</th>
            <th style="width:6%">الجزاءات</th>
            <th style="width:6%">السُلف</th>
            <th style="width:7%">إجمالي الخصم</th>
            <th style="width:7%">الصافي</th>
            <th style="width:6%">التوقيع</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
        <tfoot>
          <tr class="total">
            <td colspan="6" class="text-right">الإجمالي العام (${rows.length} موظف)</td>
            <td class="num">${formatMoney(totals.earnedBase)}</td>
            <td class="num ok">${formatMoney(totals.overtimePay)}</td>
            <td class="num bad">${formatMoney(totals.attendanceDeduction)}</td>
            <td class="num bad">${formatMoney(totals.penaltyDeduction)}</td>
            <td class="num bad">${formatMoney(totals.loanDeduction)}</td>
            <td class="num bad">${formatMoney(totals.totalDeduction)}</td>
            <td class="num ok">${formatMoney(totals.netPay)}</td>
            <td></td>
          </tr>
        </tfoot>
      </table>

      ${renderSignatureBar(['إعداد الموارد البشرية', 'المراجعة والحسابات', 'اعتماد المدير العام'], true)}
    `;

    const opened = openUnifiedPrintWindow({
      documentTitle: `كشف المرتبات الجماعي — ${month}`,
      mode: 'multi-page-table',
      orientation: 'landscape',
      header: {
        siteName: globalSettings.site_name,
        logo: globalSettings.logo,
        title: `كشف المرتبات الجماعي — شهر ${month}`,
        subtitle: lockedSnapshot ? 'كشف معتمد ومغلق نهائياً' : 'كشف مرتبات الشهر التفصيلي لجميع العاملين',
        metaItems: [`عدد العمال: ${rows.length.toLocaleString('en-US')}`]
      },
      bodyHtml,
      extraCss: `
        table.group-payroll-table { font-size: 8.6px; }
        table.group-payroll-table th, table.group-payroll-table td { padding: 3.5px 4px; }
        .sub { font-size: 7.4px; color: #64748b; }
      `,
      onPopupBlocked: () => addFlashMessage('فضلاً اسمح بالنوافذ المنبثقة للطباعة', 'danger')
    });
    if (opened) {
      logClientPrintAction(
        'الموارد البشرية',
        `طباعة كشف المرتبات الجماعي (${rows.length} موظف) لشهر ${month}`,
        `كشف مرتبات ${month}`
      );
    }
  };

  return (
    <div className="space-y-4">
      <div className="bg-gradient-to-l from-emerald-50/90 via-white to-white dark:from-emerald-950/40 dark:via-slate-900 dark:to-slate-900 border border-emerald-200 dark:border-emerald-800/60 rounded-3xl p-5 shadow-sm">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <p className="text-[11px] font-bold text-emerald-700 dark:text-emerald-300">
              إجمالي المرتبات المطلوب دفعها حالياً
            </p>
            <p className="text-3xl font-black mt-1 font-mono text-emerald-700 dark:text-emerald-300">
              {formatMoney(totals.netPay)}
            </p>
            <p className="text-[11px] font-bold text-slate-600 dark:text-slate-300 mt-1">
              عدد العمال: {rows.length} — الأجور المكتسبة: {formatMoney(totals.earnedBase)} — إجمالي
              الخصومات: {formatMoney(totals.totalDeduction)}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {lockedSnapshot ? (
              canUnlockPayroll ? (
                <button
                  type="button"
                  onClick={() => setIsUnlockModalOpen(true)}
                  className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-[11px] font-black transition cursor-pointer"
                >
                  <Unlock className="w-4 h-4" />
                  الشهر معتمد ومغلق — إعادة فتح
                </button>
              ) : (
                <span className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60 text-[11px] font-black">
                  <Lock className="w-4 h-4" />
                  الشهر معتمد ومغلق
                </span>
              )
            ) : (
              <button
                type="button"
                onClick={() => setIsLockModalOpen(true)}
                disabled={rows.length === 0}
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-black transition cursor-pointer disabled:opacity-50"
              >
                <Lock className="w-4 h-4" />
                اعتماد وإغلاق الشهر
              </button>
            )}
            <button
              type="button"
              onClick={printGroupPayrollTable}
              disabled={rows.length === 0}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-700 text-[11px] font-black transition cursor-pointer shrink-0 disabled:opacity-50"
            >
              <Printer className="w-4 h-4" />
              طباعة كشف المرتبات الجماعي A4
            </button>
            <button
              type="button"
              onClick={printAllEnvelopes}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-700 text-[11px] font-black transition cursor-pointer shrink-0"
            >
              <Printer className="w-4 h-4" />
              طباعة أوراق مرتبات العمال للجميع A4
            </button>
          </div>
        </div>
      </div>

      {lockedSnapshot && (
        <div className="flex items-start gap-2.5 px-4 py-3 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800/60 text-amber-900 dark:text-amber-200 text-[11px] font-bold">
          <Lock className="w-4 h-4 shrink-0 mt-0.5 text-amber-700 dark:text-amber-300" />
          <div>
            <p className="font-black">
              تم اعتماد وإغلاق كشف رواتب شهر {month} وتجميد جميع الأرقام بشكل نهائي.
            </p>
            <p className="text-[10px] text-amber-800 dark:text-amber-300 mt-0.5">
              بواسطة: {lockedSnapshot.locked_by || 'الإدارة'}
              {lockedSnapshot.locked_at ? ` — بتاريخ ${String(lockedSnapshot.locked_at).slice(0, 16).replace('T', ' ')}` : ''}
              {lockedSnapshot.notes ? ` — ملاحظات: ${lockedSnapshot.notes}` : ''}
            </p>
          </div>
        </div>
      )}

      <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200/80 dark:border-slate-800 shadow-xs overflow-hidden">
        <div className="p-4 border-b border-slate-100 dark:border-slate-800 flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-black text-slate-900 dark:text-slate-100">مرتبات الشهر</h2>
            <p className="text-[11px] font-bold text-slate-500 dark:text-slate-400 mt-0.5">
              صافي المرتب = الأجر المكتسب (أيام الحضور + أيام {weeklyOffLabel} المدفوعة بحد أقصى 30 يوماً) +
              الإضافي − (التأخير + الجزاءات + السُلف).
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <input
              type="month"
              value={month}
              onChange={(event) => setMonth(event.target.value)}
              className={`${inputClass} font-mono w-auto`}
            />
            <button
              type="button"
              onClick={() => void loadPayrollData()}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-[11px] font-black text-slate-700 dark:text-slate-200 transition cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
              تحديث
            </button>
          </div>
        </div>

        <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-800 text-[11px] font-black text-slate-700 dark:text-slate-200">
            <Users className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
            عدد الموظفين: {rows.length}
          </span>
          <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-purple-50 dark:bg-purple-950/40 border border-purple-200 dark:border-purple-800/60 text-[11px] font-black text-purple-700 dark:text-purple-300">
            <Banknote className="w-3.5 h-3.5" />
            الأجور المكتسبة: {formatMoney(totals.earnedBase)}
          </span>
          <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 text-[11px] font-black text-emerald-700 dark:text-emerald-300">
            <Timer className="w-3.5 h-3.5" />
            الإضافي: {formatMoney(totals.overtimePay)}
          </span>
          <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800/60 text-[11px] font-black text-indigo-700 dark:text-indigo-300">
            المكافآت: {formatMoney(totals.bonusPay)}
          </span>
          <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-[11px] font-black text-rose-700 dark:text-rose-300">
            <AlertTriangle className="w-3.5 h-3.5" />
            إجمالي الخصومات: {formatMoney(totals.totalDeduction)}
          </span>
          <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 text-[11px] font-black text-emerald-700 dark:text-emerald-300">
            <Wallet className="w-3.5 h-3.5" />
            إجمالي الكاش المطلوب: {formatMoney(totals.payableCash)}
          </span>
        </div>

        {isLoading ? (
          <div className="p-10 text-center text-xs font-bold text-slate-400">جاري التحميل...</div>
        ) : rows.length === 0 ? (
          <div className="p-10 text-center">
            <Users className="w-8 h-8 mx-auto text-slate-300 dark:text-slate-600 mb-2" />
            <p className="text-xs font-black text-slate-700 dark:text-slate-200">لا يوجد موظفون لحساب المرتبات</p>
            <p className="text-[11px] font-bold text-slate-500 dark:text-slate-400 mt-1">
              أضف الموظفين أولاً من قسم الموظفين لتتمكن من إنشاء المرتبات.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/80 text-slate-500 dark:text-slate-400">
                <tr>
                  <th className="text-right px-4 py-2.5 font-black whitespace-nowrap">الموظف</th>
                  <th className="text-right px-4 py-2.5 font-black whitespace-nowrap">الوظيفة / القسم</th>
                  <th className="text-center px-4 py-2.5 font-black whitespace-nowrap">
                    الأيام المستحقة
                  </th>
                  <th className="text-center px-4 py-2.5 font-black whitespace-nowrap">
                    الأجر المكتسب
                  </th>
                  <th className="text-center px-4 py-2.5 font-black whitespace-nowrap">الإضافي</th>
                  <th className="text-center px-4 py-2.5 font-black whitespace-nowrap">المكافآت</th>
                  <th className="text-center px-4 py-2.5 font-black whitespace-nowrap">
                    خصم الحضور
                  </th>
                  <th className="text-center px-4 py-2.5 font-black whitespace-nowrap">جزاءات</th>
                  <th className="text-center px-4 py-2.5 font-black whitespace-nowrap">سُلف / مديونية</th>
                  <th className="text-center px-4 py-2.5 font-black whitespace-nowrap">صافي الصرف</th>
                  <th className="text-center px-4 py-2.5 font-black whitespace-nowrap">إجراءات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {rows.map((row) => (
                  <tr key={row.employee.id} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/60">
                    <td className="px-4 py-3 whitespace-nowrap">
                      <p className="font-black text-slate-900 dark:text-slate-100">{row.employee.name}</p>
                      <p className="font-bold text-[10px] text-slate-400 font-mono">
                        {row.employee.employee_code || '-'}
                      </p>
                    </td>
                    <td className="px-4 py-3 font-bold text-slate-600 dark:text-slate-300 whitespace-nowrap">
                      <p>{row.employee.job_title || '—'}</p>
                      <p className="text-[10px] text-slate-400">
                        {row.employee.department_label ||
                          (row.employee.department
                            ? HR_DEPARTMENT_LABELS[row.employee.department]
                            : '—')}
                      </p>
                    </td>
                    <td className="px-4 py-3 text-center font-mono font-black text-slate-800 dark:text-slate-100 whitespace-nowrap">
                      <p>{row.earnedDays.toFixed(2)} يوم</p>
                      <p className="text-[10px] text-slate-400">
                        حضور {Math.max(0, row.attendedDays - row.workedWeeklyOffDays).toFixed(2)} +{' '}
                        {weeklyOffLabel} {row.paidSundayDays.toFixed(2)}
                        {row.workedWeeklyOffDays > 0
                          ? ` + إجازة ${row.workedWeeklyOffDays}×${weeklyOffMultiplier}`
                          : ''}
                      </p>
                    </td>
                    <td className="px-4 py-3 text-center font-mono font-black text-slate-800 dark:text-slate-100 whitespace-nowrap">
                      <p>{formatMoney(row.earnedBase)}</p>
                      <p className="text-[10px] text-slate-400">من {formatMoney(row.baseSalary)}</p>
                    </td>
                    <td className="px-4 py-3 text-center font-mono font-bold text-emerald-600 dark:text-emerald-400 whitespace-nowrap">
                      <p>{formatMoney(row.overtimePay)}</p>
                      <p className="text-[10px] text-slate-400">
                        {row.overtimeDays} يوم / {row.overtimeHours} ساعة
                      </p>
                    </td>
                    <td className="px-4 py-3 text-center font-mono font-bold text-indigo-600 dark:text-indigo-400 whitespace-nowrap">
                      <p>{formatMoney(row.bonusPay)}</p>
                      {row.bonusPay > 0 && (
                        <p className="text-[10px] text-slate-400">
                          فوري {row.directBonusPay} / دوري {row.recurringBonusPay}
                        </p>
                      )}
                    </td>
                    <td className="px-4 py-3 text-center font-mono font-bold text-rose-600 dark:text-rose-400 whitespace-nowrap">
                      <p>{formatMoney(row.attendanceDeduction)}</p>
                      <p className="text-[10px] text-slate-400">
                        {row.attendanceDays} يوم / {row.attendanceHours} ساعة
                        {row.sundayDeductionDays > 0
                          ? ` (${weeklyOffLabel} ${row.sundayDeductionDays.toFixed(2)} يوم داخل المستحق)`
                          : ''}
                      </p>
                    </td>
                    <td className="px-4 py-3 text-center font-mono font-bold text-rose-600 dark:text-rose-400 whitespace-nowrap">
                      <p>{formatMoney(row.penaltyDeduction)}</p>
                      <p className="text-[10px] text-slate-400">
                        {row.penaltyDays} يوم / {row.penaltyHours} ساعة
                      </p>
                    </td>
                    <td className="px-4 py-3 text-center font-mono font-bold text-rose-600 dark:text-rose-400 whitespace-nowrap">
                      <p>{formatMoney(row.loanDeduction)}</p>
                      {row.carryoverDebtDeduction > 0 && (
                        <p className="text-[10px] text-amber-700 dark:text-amber-300 font-bold">
                          منها مديونية مرحّلة {formatMoney(row.carryoverDebtDeduction)}
                        </p>
                      )}
                    </td>
                    <td className="px-4 py-3 text-center font-mono font-black whitespace-nowrap">
                      <span
                        className={
                          row.netPay >= 0
                            ? 'px-2 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60'
                            : 'px-2 py-1 rounded-lg bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60'
                        }
                      >
                        {formatMoney(row.netPay)}
                      </span>
                      {Math.abs(row.exactNetPay - row.netPay) > 0.001 && (
                        <p className="text-[10px] text-slate-400 mt-1">
                          دقيق: {formatMoney(row.exactNetPay)}
                        </p>
                      )}
                      {row.netPay < 0 && (
                        <p className="text-[10px] text-rose-600 dark:text-rose-400 font-bold mt-1">
                          كاش 0.00 — يترحّل {formatMoney(row.carryoverDebtNext)}
                        </p>
                      )}
                    </td>
                    <td className="px-4 py-3 text-center">
                      <button
                        type="button"
                        onClick={() => printWorkerSheet(row)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-700 text-[10px] font-black transition cursor-pointer whitespace-nowrap"
                      >
                        <Printer className="w-3 h-3" />
                        ورقة العامل
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="bg-slate-50 dark:bg-slate-800/70">
                <tr>
                  <td className="px-4 py-3 font-black text-slate-900 dark:text-slate-100" colSpan={2}>
                    الإجمالي
                  </td>
                  <td className="px-4 py-3 text-center font-mono font-black text-slate-900 dark:text-slate-100">—</td>
                  <td className="px-4 py-3 text-center font-mono font-black text-slate-900 dark:text-slate-100">
                    {formatMoney(totals.earnedBase)}
                  </td>
                  <td className="px-4 py-3 text-center font-mono font-black text-emerald-700 dark:text-emerald-300">
                    {formatMoney(totals.overtimePay)}
                  </td>
                  <td className="px-4 py-3 text-center font-mono font-black text-indigo-700 dark:text-indigo-300">
                    {formatMoney(totals.bonusPay)}
                  </td>
                  <td className="px-4 py-3 text-center font-mono font-black text-rose-700 dark:text-rose-300">
                    {formatMoney(totals.attendanceDeduction)}
                  </td>
                  <td className="px-4 py-3 text-center font-mono font-black text-rose-700 dark:text-rose-300">
                    {formatMoney(totals.penaltyDeduction)}
                  </td>
                  <td className="px-4 py-3 text-center font-mono font-black text-rose-700 dark:text-rose-300">
                    {formatMoney(totals.loanDeduction)}
                  </td>
                  <td className="px-4 py-3 text-center font-mono font-black text-emerald-700 dark:text-emerald-300">
                    {formatMoney(totals.payableCash)}
                  </td>
                  <td className="px-4 py-3" />
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </div>

      <div className="flex items-start gap-2 px-4 py-3 rounded-2xl bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800/60 text-blue-800 dark:text-blue-300 text-[11px] font-bold">
        <Info className="w-4 h-4 shrink-0" />
        <span>
          يُحاسب الموظف المنتظم بالشهر (30 يوماً − الغياب − خصم {weeklyOffLabel})، بينما يُحاسب المعيَّن أو التارك في منتصف الشهر بالأيام الفعلية داخل فترة عمله فقط.
          الغياب بدون عذر = يومان (يوم غياب + يوم جزاء إضافي)، وبعذر = يوم واحد فقط، وعلى حساب الشركة = مدفوع 100%.
          العمل يوم {weeklyOffLabel} يُضاف فوق السقف بمعامل ×{weeklyOffMultiplier}، وراتب اليوم = المرتب ÷ 30 وراتب الساعة = راتب اليوم ÷ {Number(shiftHours.toFixed(2))} ساعة.
        </span>
      </div>

      {isLockModalOpen && (
        <Modal
          title={`اعتماد وإغلاق مرتبات شهر ${month}`}
          subtitle="سيتم تجميد المرتبات والأرصدة والقواعد لهذا الشهر بشكل دائم لحمايتها من أي تعديلات مستقبلية."
          onClose={() => setIsLockModalOpen(false)}
          maxWidthClass="max-w-lg"
          footer={
            <>
              <button
                type="button"
                onClick={() => setIsLockModalOpen(false)}
                className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-black text-slate-700 dark:text-slate-200 transition cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="button"
                disabled={isLocking}
                onClick={() => void handleLockMonth()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 text-white text-xs font-black hover:bg-emerald-700 cursor-pointer disabled:opacity-60"
              >
                <Lock className="w-3.5 h-3.5" />
                {isLocking ? 'جاري الإغلاق...' : 'تأكيد اعتماد وإغلاق الشهر'}
              </button>
            </>
          }
        >
          <div className="space-y-3">
            <div className="p-3 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 text-xs font-bold text-emerald-900 dark:text-emerald-200">
              إجمالي النقد المطلوب دفعه: <span className="font-mono font-black">{formatMoney(totals.netPay)}</span> — عدد العمال: {rows.length}
            </div>
            <div>
              <label className={labelClass}>ملاحظات الإغلاق (اختياري)</label>
              <textarea
                value={lockNotes}
                onChange={(e) => setLockNotes(e.target.value)}
                rows={2}
                placeholder="مثال: تم الصرف النقدي بالكامل ومراجعة السُلف..."
                className={inputClass}
              />
            </div>
          </div>
        </Modal>
      )}

      {isUnlockModalOpen && (
        <Modal
          title={`إعادة فتح كشف رواتب شهر ${month}`}
          subtitle="إعادة فتح الشهر ستسمح بتعديل الحضور والجزاءات والسُلف وإعادة حساب المرتبات وفق القواعد الحالية."
          onClose={() => setIsUnlockModalOpen(false)}
          maxWidthClass="max-w-md"
          footer={
            <>
              <button
                type="button"
                onClick={() => setIsUnlockModalOpen(false)}
                className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-black text-slate-700 dark:text-slate-200 transition cursor-pointer"
              >
                تراجع
              </button>
              <button
                type="button"
                disabled={isLocking}
                onClick={() => void handleUnlockMonth()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-black transition cursor-pointer disabled:opacity-60"
              >
                <Unlock className="w-3.5 h-3.5" />
                {isLocking ? 'جاري الفتح...' : 'تأكيد إعادة فتح الشهر'}
              </button>
            </>
          }
        >
          <p className="text-xs font-bold text-slate-600 dark:text-slate-300">
            هل أنت متأكد من إلغاء تجميد شهر <span className="font-mono font-black">{month}</span>؟
          </p>
        </Modal>
      )}
    </div>
  );
};




