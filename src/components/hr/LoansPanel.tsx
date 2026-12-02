import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Users, Briefcase, Clock, Plus, Search, Pencil, Trash2, X, Save,
  AlertTriangle, CalendarDays, Building2, Coffee, Timer, Info, Wallet,
  Scale, Banknote, RefreshCw, Download, Upload, FileSpreadsheet, FileText,
  CheckCircle2, XCircle, UsersRound, LayoutList, History, Printer, BarChart3
} from 'lucide-react';
import { useApp } from '../../context/AppContext';
import {
  escapeHtml,
  logClientPrintAction,
  openUnifiedPrintWindow,
  renderSignatureBar,
  renderUnifiedPrintHeader
} from '../../utils/printShared';
import { toLatinDigits } from '../../utils/latinDigits';
import { api } from '../../api/client';
import {
  HRJobTitle, HREmployee, HRAttendanceSettings, HRAttendanceRule,
  HRAttendanceRecord, HRAttendanceStatus, HRAttendanceStats,
  HRAttendanceImportResult, HRReviewStatus, HRPenalty, HRPenaltyType,
  HRLoan, HRDepartmentKey, HR_DEPARTMENTS, HR_DEPARTMENT_LABELS,
  HR_WEEK_DAYS, HRWeekDayKey, HRRuleApplicationMode, HRRuleViolationType,
  HRRuleDeductionType, HRRuleApplyMode, HROvertimeRule, HROvertimeRewardType
} from '../../types';
import {
  inputClass, labelClass, formatMoney, VIOLATION_LABELS, DEDUCTION_LABELS,
  APPLY_MODE_LABELS, RULE_APPLICATION_LABELS, Modal, ErrorNote, PlaceholderPanel,
  ATTENDANCE_STATUS_LABELS, REVIEW_STATUS_LABELS, PENALTY_TYPE_LABELS,
  todayISO, currentMonth, WEEK_DAY_AR, WEEK_DAY_KEYS, DEFAULT_WEEKLY_OFF_INDEX,
  weeklyOffIndexFromKey, weeklyOffDayLabel, formatDayLabel, isoDate,
  weekDatesBeforeWeeklyOff, weeklyOffRatioForAbsences, weeklyOffRatioLabel,
  weeklyOffDeductionForDate, sumWeeklyOffDeductionsForEmployeeMonth,
  dailyRateFor, hourlyRateFor, workingHoursPerDayFor, timeToMinutes, lateMinutesFor, matchLateRule,
  isAttendedRecord, MonthAccrual, computeMonthAccrual, computeEmployeeMonthPayroll
} from './hrShared';

interface LoanDueRow {
  employee: HREmployee;
  salary: number;
  workdays: number;
  earnedDays: number;
  earnedDaysRaw: number;
  overtimeMoney: number;
  attendedDays: number;
  paidSundayDays: number;
  attendanceDeductionDays: number;
  attendanceDeductionHours: number;
  sundayDeductionDays: number;
  penaltyDays: number;
  penaltyHours: number;
  previousLoans: number;
  netPayRaw: number;
  currentDue: number;
}

export const LoansPanel: React.FC<{ employees: HREmployee[] }> = ({ employees }) => {
  const { addFlashMessage, logAction, globalSettings } = useApp();

  const [loans, setLoans] = useState<HRLoan[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [month, setMonth] = useState(currentMonth());
  const [employeeFilter, setEmployeeFilter] = useState('');
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editing, setEditing] = useState<HRLoan | null>(null);
  const [form, setForm] = useState({
    employee_id: '',
    date: todayISO(),
    amount: '',
    installments_count: '1',
    notes: ''
  });
  const [formError, setFormError] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [splitTarget, setSplitTarget] = useState<HRLoan | null>(null);
  const [splitCount, setSplitCount] = useState('2');
  const [splitError, setSplitError] = useState('');
  const [isSplitting, setIsSplitting] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<HRLoan | null>(null);
  const [deleteError, setDeleteError] = useState('');
  const [isDeleting, setIsDeleting] = useState(false);
  const [attendanceRecords, setAttendanceRecords] = useState<HRAttendanceRecord[]>([]);
  const [penalties, setPenalties] = useState<HRPenalty[]>([]);
  const [settings, setSettings] = useState<HRAttendanceSettings | null>(null);
  // يوم الإجازة الأسبوعية من إعدادات الحضور (الأحد افتراضياً) — يُستخدم في احتساب الاستحقاق.
  const weeklyOffIndex = weeklyOffIndexFromKey(settings?.weekly_off_day);
  const weeklyOffLabel = weeklyOffDayLabel(weeklyOffIndex);
  const shiftHours = workingHoursPerDayFor(settings);
  const weeklyOffMultiplier =
    Number(settings?.weekly_off_work_multiplier ?? 1.0) >= 0
      ? Number(settings?.weekly_off_work_multiplier ?? 1.0)
      : 1.0;
  const [dueSearch, setDueSearch] = useState('');
  const [overLimit, setOverLimit] = useState<{ amount: number; limit: number } | null>(null);
  const [pendingLoanPayload, setPendingLoanPayload] = useState<any | null>(null);

  // نافذة طباعة ورقة كشف السُلف الأسبوعية/اليومية (A4 بالطول)
  const getArabicDayName = (isoStr: string): string => {
    const parts = (isoStr || '').split('-').map((n) => parseInt(n, 10));
    if (parts.length === 3 && !parts.some(Number.isNaN)) {
      const d = new Date(parts[0], parts[1] - 1, parts[2]);
      return WEEK_DAY_AR[d.getDay()] || 'السبت';
    }
    return WEEK_DAY_AR[new Date().getDay()] || 'السبت';
  };
  const [isLoanSheetOpen, setIsLoanSheetOpen] = useState(false);
  const [sheetDepartment, setSheetDepartment] = useState<string>('');
  const [sheetDate, setSheetDate] = useState<string>(todayISO());
  const [sheetDayName, setSheetDayName] = useState<string>(() => getArabicDayName(todayISO()));
  const [sheetBlankRows, setSheetBlankRows] = useState<number>(20);

  // فترة الاستحقاق: متطابقة مع PayrollPanel (اليوم الأخير من الشهر = شهر مكتمل 30 يوماً، وأول يوم لا ينزلق للشهر السابق).
  const duePeriod = useMemo(() => {
    const now = new Date();
    const year = now.getFullYear();
    const monthIndex = now.getMonth();
    const lastDayOfMonth = new Date(year, monthIndex + 1, 0).getDate();
    const isFirstDay = now.getDate() === 1;
    const isLastDay = now.getDate() >= lastDayOfMonth;
    const monthStart = new Date(year, monthIndex, 1);
    const yesterday = new Date(year, monthIndex, now.getDate() - 1);
    const todayIsoStr = isoDate(now);
    const dates: string[] = [];
    if (!isFirstDay) {
      const endCursor = isLastDay ? new Date(year, monthIndex, lastDayOfMonth) : yesterday;
      for (let cursor = new Date(monthStart); cursor <= endCursor; cursor.setDate(cursor.getDate() + 1)) {
        dates.push(isoDate(cursor));
      }
    }
    const datesThroughToday = [...dates];
    if (!datesThroughToday.includes(todayIsoStr)) {
      datesThroughToday.push(todayIsoStr);
    }
    const workdaysCount = dates.filter((d) => new Date(`${d}T00:00:00`).getDay() !== weeklyOffIndex).length;
    const upToIso = isLastDay ? undefined : isoDate(yesterday);
    const yesterdayLabel = isLastDay
      ? `نهاية الشهر (${String(lastDayOfMonth).padStart(2, '0')}/${String(monthIndex + 1).padStart(2, '0')}/${year})`
      : isFirstDay
        ? `بداية الشهر (${String(now.getDate()).padStart(2, '0')}/${String(monthIndex + 1).padStart(2, '0')}/${year})`
        : `${String(yesterday.getDate()).padStart(2, '0')}/${String(yesterday.getMonth() + 1).padStart(2, '0')}/${yesterday.getFullYear()}`;
    return {
      monthKey: `${year}-${String(monthIndex + 1).padStart(2, '0')}`,
      upToIso,
      yesterdayIso: isoDate(yesterday),
      todayIso: todayIsoStr,
      yesterdayLabel,
      workdays: Math.min(workdaysCount, 30),
      dates,
      datesThroughToday
    };
  }, [weeklyOffIndex]);

  const loadLoans = useCallback(async () => {
    setIsLoading(true);
    try {
      const [loansRes, attendanceRes, penaltiesRes, settingsRes] = await Promise.all([
        api.getHRLoans(),
        api
          .getHRAttendanceRecords({ month: duePeriod.monthKey, includePrevWeek: true })
          .catch(() => [] as HRAttendanceRecord[]),
        api.getHRPenalties().catch(() => [] as HRPenalty[]),
        api.getHRAttendanceSettings().catch(() => null)
      ]);
      setLoans(Array.isArray(loansRes) ? loansRes : []);
      setAttendanceRecords(Array.isArray(attendanceRes) ? attendanceRes : []);
      setPenalties(Array.isArray(penaltiesRes) ? penaltiesRes : []);
      setSettings(settingsRes || null);
    } catch (err: any) {
      addFlashMessage(err?.message || 'فشل تحميل السُلف من السيرفر', 'danger');
    } finally {
      setIsLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [month, duePeriod.monthKey]);

  useEffect(() => {
    void loadLoans();
  }, [loadLoans]);

  const filteredLoans = useMemo(() => {
    return loans.filter((loan) => {
      if (month && !(loan.date || '').startsWith(month)) return false;
      if (employeeFilter && loan.employee_id !== employeeFilter) return false;
      return true;
    });
  }, [loans, month, employeeFilter]);

  const totalAmount = useMemo(
    () => filteredLoans.reduce((sum, loan) => sum + (Number(loan.amount) || 0), 0),
    [filteredLoans]
  );

  // المستحق الحالي يُحسب بنفس دالة computeEmployeeMonthPayroll الموحدة مع شاشة المرتبات (مع تقييد العرض >= 0).
  const loanDueRows = useMemo<LoanDueRow[]>(() => {
    return employees
      .filter((emp) => emp.is_active !== false)
      .map((employee) => {
        const calc = computeEmployeeMonthPayroll({
          employee,
          records: attendanceRecords,
          penalties,
          loans,
          monthKey: duePeriod.monthKey,
          settings,
          upToIso: duePeriod.upToIso,
          maxEventDateIso: duePeriod.todayIso,
          weeklyOffIndex,
          shiftHours,
          weeklyOffMultiplier
        });
        return {
          employee,
          salary: Number(employee.monthly_salary) || 0,
          workdays: duePeriod.workdays,
          earnedDays: calc.accrual.earnedDays,
          earnedDaysRaw: calc.accrual.earnedDaysRaw,
          overtimeMoney: calc.overtimePayRaw,
          attendedDays: calc.accrual.attendedDays,
          paidSundayDays: calc.accrual.paidSundayDays,
          attendanceDeductionDays: calc.attendanceDays,
          attendanceDeductionHours: calc.attendanceHours,
          sundayDeductionDays: calc.accrual.sundayDeductionDays,
          penaltyDays: calc.penaltyDays,
          penaltyHours: calc.penaltyHours,
          previousLoans: calc.loanDeductionRaw,
          netPayRaw: calc.netPayRaw,
          currentDue: Math.max(0, calc.netPayRaw)
        };
      });
  }, [employees, attendanceRecords, penalties, loans, duePeriod, settings, weeklyOffIndex, shiftHours, weeklyOffMultiplier]);

  const dueGroups = useMemo(() => {
    const query = dueSearch.trim().toLowerCase();
    const map = new Map<string, LoanDueRow[]>();
    loanDueRows
      .filter(
        (row) =>
          !query ||
          `${row.employee.name} ${row.employee.employee_code}`.toLowerCase().includes(query)
      )
      .forEach((row) => {
        const key = row.employee.department || 'other';
        if (!map.has(key)) map.set(key, []);
        map.get(key)!.push(row);
      });
    return Array.from(map.entries()).map(([key, rows]) => ({
      key,
      label: key === 'other' ? 'بدون قسم' : HR_DEPARTMENT_LABELS[key as HRDepartmentKey] || key,
      rows
    }));
  }, [loanDueRows, dueSearch]);

  const dueTotals = useMemo(
    () =>
      loanDueRows.reduce(
        (acc, row) => {
          acc.salary += row.salary;
          acc.previousLoans += row.previousLoans;
          acc.currentDue += row.currentDue;
          return acc;
        },
        { salary: 0, previousLoans: 0, currentDue: 0 }
      ),
    [loanDueRows]
  );

  const selectedEmployeeDue = useMemo(() => {
    const row = loanDueRows.find((item) => item.employee.id === form.employee_id);
    if (!row) return 0;
    // عند تعديل سلفة قائمة لنفس الموظف وفي نفس الشهر نضيف قيمتها القديمة قبل التقييد بصفر.
    const sameEmpAndMonth =
      !!editing &&
      editing.employee_id === form.employee_id &&
      (editing.date || '').startsWith(duePeriod.monthKey);
    const editingAmount = sameEmpAndMonth ? Number(editing?.amount) || 0 : 0;
    return Math.max(0, sameEmpAndMonth ? row.netPayRaw + editingAmount : row.currentDue);
  }, [loanDueRows, form.employee_id, editing, duePeriod.monthKey]);

  const activeDepartmentEmployees = useMemo(() => {
    if (!sheetDepartment) return [] as HREmployee[];
    return employees
      .filter((emp) => {
        if (emp.is_active === false) return false;
        if (sheetDepartment === '__all__') return true;
        return emp.department === sheetDepartment;
      })
      .sort((a, b) => (a.name || '').localeCompare(b.name || '', 'ar'));
  }, [employees, sheetDepartment]);

  const openLoanSheetModal = () => {
    const today = todayISO();
    setSheetDate(today);
    setSheetDayName(getArabicDayName(today));
    setIsLoanSheetOpen(true);
  };

  const printEmptyLoanForm = () => {
    const ROWS_PER_PAGE = 20;
    const deptLabel =
      sheetDepartment === '__all__'
        ? 'جميع الأقسام'
        : sheetDepartment
        ? HR_DEPARTMENT_LABELS[sheetDepartment as HRDepartmentKey] || sheetDepartment
        : '';

    const cleanIso = toLatinDigits(sheetDate || todayISO()).replace(/-/g, '/');
    const cleanDay = (sheetDayName || getArabicDayName(sheetDate || todayISO())).trim();

    const rowNames: string[] = sheetDepartment
      ? activeDepartmentEmployees.map((emp) => (emp.name || '').trim()).filter(Boolean)
      : Array.from({ length: Math.max(1, Math.min(80, Number(sheetBlankRows) || 20)) }, () => '');

    const finalRows =
      rowNames.length > 0
        ? rowNames
        : Array.from({ length: ROWS_PER_PAGE }, () => '');

    const pages: string[][] = [];
    for (let i = 0; i < finalRows.length; i += ROWS_PER_PAGE) {
      pages.push(finalRows.slice(i, i + ROWS_PER_PAGE));
    }
    const totalPages = Math.max(1, pages.length);

    const sheetsHtml = pages.map((pageRows, pageIndex) => {
      const headerHtml = renderUnifiedPrintHeader({
        siteName: globalSettings.site_name,
        logo: globalSettings.logo,
        title: 'كشف سُلف الموظفين',
        subtitle: deptLabel ? `إدارة الموارد البشرية — قسم ${deptLabel}` : 'إدارة الموارد البشرية',
        metaItems:
          totalPages > 1
            ? [`صفحة ${toLatinDigits(String(pageIndex + 1))} من ${toLatinDigits(String(totalPages))}`]
            : [],
        compact: true
      });

      const titleLine = `
        <div class="loan-sheet-banner">
          <span class="loan-sheet-title">
            سلف ${escapeHtml(cleanDay)} :
            <span dir="ltr" style="unicode-bidi: isolate;" class="num">${escapeHtml(cleanIso)}</span>
          </span>
          ${
            deptLabel
              ? `<span class="loan-sheet-dept">( ${escapeHtml(deptLabel)} )</span>`
              : ''
          }
        </div>
      `;

      const tableRowsHtml = pageRows
        .map(
          (empName) => `
          <tr>
            <td class="col-name">${empName ? escapeHtml(toLatinDigits(empName)) : '&nbsp;'}</td>
            <td class="col-blank">&nbsp;</td>
            <td class="col-blank">&nbsp;</td>
            <td class="col-sign">&nbsp;</td>
          </tr>`
        )
        .join('');

      return `
        <div class="loan-sheet-wrap">
          ${headerHtml}
          ${titleLine}
          <table class="loan-sheet-table">
            <thead>
              <tr>
                <th class="col-name-h">الاسم</th>
                <th class="col-blank-h">السلفة</th>
                <th class="col-blank-h">المستحق</th>
                <th class="col-sign-h">استلام</th>
              </tr>
            </thead>
            <tbody>
              ${tableRowsHtml}
            </tbody>
          </table>
          <div class="loan-sheet-footer">
            ${renderSignatureBar(
              ['توقيع مدير الإنتاج', 'توقيع الحسابات', 'توقيع مدير المصنع'],
              true
            )}
          </div>
        </div>
      `;
    });

    const docTitle = `كشف سلف ${cleanDay} ${cleanIso}${deptLabel ? ` - ${deptLabel}` : ''}`;
    const opened = openUnifiedPrintWindow({
      documentTitle: docTitle,
      mode: 'fit-single-page',
      orientation: 'portrait',
      sheetsHtml,
      extraCss: `
        body, .sheet, .sheet-page {
          color: #000000 !important;
        }
        .sheet-page {
          page-break-after: always;
          break-after: page;
        }
        .sheet-page:last-child {
          page-break-after: auto;
          break-after: auto;
        }
        .print-header.is-compact {
          border-bottom: 2px solid #000000 !important;
          padding-bottom: 5px;
          margin-bottom: 7px;
        }
        .print-header .ph-factory-name,
        .print-header .ph-title,
        .print-header .ph-subtitle,
        .print-header .ph-factory-tag,
        .print-header .ph-meta,
        .print-header .ph-k {
          color: #000000 !important;
        }
        .loan-sheet-wrap {
          display: flex;
          flex-direction: column;
        }
        .loan-sheet-banner {
          display: flex;
          align-items: center;
          justify-content: center;
          flex-wrap: wrap;
          gap: 14px;
          background: #ffffff;
          border: 2px solid #000000;
          border-radius: 6px;
          padding: 7px 14px;
          margin-bottom: 9px;
          color: #000000;
        }
        .loan-sheet-title {
          font-size: 16px;
          font-weight: 900;
          color: #000000;
        }
        .loan-sheet-dept {
          font-size: 15px;
          font-weight: 900;
          color: #000000;
        }
        table.loan-sheet-table {
          width: 100%;
          border-collapse: collapse !important;
          table-layout: fixed;
          margin-bottom: 10px;
          color: #000000 !important;
        }
        table.loan-sheet-table th,
        table.loan-sheet-table td {
          border: 1.5px solid #000000 !important;
          color: #000000 !important;
          vertical-align: middle;
        }
        table.loan-sheet-table thead th {
          background: #f8f9fa !important;
          font-size: 13px;
          font-weight: 900;
          padding: 7px 6px;
          text-align: center;
        }
        table.loan-sheet-table thead th.col-name-h { width: 44%; }
        table.loan-sheet-table thead th.col-blank-h { width: 18%; }
        table.loan-sheet-table thead th.col-sign-h { width: 20%; }
        table.loan-sheet-table tbody td {
          height: 32px;
          padding: 3px 8px;
          background: #ffffff !important;
          font-size: 12.5px;
          font-weight: 800;
        }
        table.loan-sheet-table tbody td.col-name {
          text-align: right;
          padding-right: 10px;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        table.loan-sheet-table tbody td.col-blank,
        table.loan-sheet-table tbody td.col-sign {
          text-align: center;
        }
        .loan-sheet-footer {
          margin-top: 6px;
        }
        .print-signatures.is-compact {
          margin-top: 4px;
          gap: 10px;
        }
        .print-signatures.is-compact .print-sig-box {
          border: 1.5px solid #000000 !important;
          background: #ffffff !important;
          min-height: 68px;
          padding: 6px 8px 8px;
        }
        .print-signatures.is-compact .print-sig-label {
          color: #000000 !important;
          font-size: 11px;
          font-weight: 900;
        }
        .print-signatures.is-compact .print-sig-line {
          border-top: 1.2px dashed #000000 !important;
        }
      `,
      onPopupBlocked: () => addFlashMessage('فضلاً اسمح بالنوافذ المنبثقة للطباعة', 'danger')
    });
    if (opened) {
      logClientPrintAction(
        'الموارد البشرية',
        `طباعة كشف سلف ${cleanDay} (${cleanIso})${deptLabel ? ` — ${deptLabel}` : ' (ورقة فارغة)'}`,
        deptLabel ? `كشف سلف ${deptLabel}` : 'ورقة سلف فارغة'
      );
      setIsLoanSheetOpen(false);
    }
  };

  const printLoansReport = () => {
    if (loanDueRows.length === 0) {
      addFlashMessage('لا توجد بيانات لطباعتها', 'danger');
      return;
    }
    const body = dueGroups
      .map(
        (group) => `<div class="p-sec">${escapeHtml(group.label)} (${group.rows.length} موظف)</div>
        <table>
          <thead><tr>
            <th>الكود</th><th class="text-right">الموظف</th><th>المرتب</th><th>الأيام المستحقة</th>
            <th>خصم التأخير</th><th>خصم ${escapeHtml(weeklyOffLabel)}</th><th>الجزاءات</th>
            <th>السُلف السابقة</th><th>المستحق الحالي</th>
          </tr></thead>
          <tbody>
            ${group.rows
              .map((row) => {
                const attendanceDays = row.attendanceDeductionDays + row.attendanceDeductionHours / shiftHours;
                const penaltyDays = row.penaltyDays + row.penaltyHours / shiftHours;
                return `<tr>
                  <td class="mono">${escapeHtml(row.employee.employee_code || '-')}</td>
                  <td class="text-right"><strong>${escapeHtml(row.employee.name)}</strong></td>
                  <td class="num">${formatMoney(row.salary)}</td>
                  <td class="num">${row.earnedDays.toFixed(2)}</td>
                  <td class="num">${attendanceDays.toFixed(2)} يوم</td>
                  <td class="num">${row.sundayDeductionDays.toFixed(2)} يوم</td>
                  <td class="num">${penaltyDays.toFixed(2)} يوم</td>
                  <td class="num bad">${formatMoney(row.previousLoans)}</td>
                  <td class="num ok"><strong>${formatMoney(row.currentDue)}</strong></td>
                </tr>`;
              })
              .join('')}
          </tbody>
        </table>`
      )
      .join('');

    const bodyHtml = `
      <div class="p-kpis">
        <div class="p-kpi"><span class="p-kpi-label">إجمالي المرتبات</span><span class="p-kpi-val">${formatMoney(dueTotals.salary)}</span></div>
        <div class="p-kpi"><span class="p-kpi-label">إجمالي السُلف السابقة</span><span class="p-kpi-val bad">${formatMoney(dueTotals.previousLoans)}</span></div>
        <div class="p-kpi"><span class="p-kpi-label">إجمالي المستحق الحالي</span><span class="p-kpi-val ok">${formatMoney(dueTotals.currentDue)}</span></div>
      </div>
      ${body}
      ${renderSignatureBar(['إدارة الموارد البشرية', 'الحسابات والمراجعة', 'اعتماد الإدارة'], true)}
    `;

    const opened = openUnifiedPrintWindow({
      documentTitle: `تقرير السُلف والمستحقات — ${duePeriod.monthKey}`,
      mode: 'multi-page-table',
      orientation: 'landscape',
      header: {
        siteName: globalSettings.site_name,
        logo: globalSettings.logo,
        title: 'تقرير السُلف والمستحقات',
        subtitle: `شهر ${duePeriod.monthKey} — من أول الشهر حتى ${duePeriod.yesterdayLabel}`,
        metaItems: [`أيام العمل: ${duePeriod.workdays}`]
      },
      bodyHtml,
      onPopupBlocked: () => addFlashMessage('فضلاً اسمح بالنوافذ المنبثقة للطباعة', 'danger')
    });
    if (opened) {
      logClientPrintAction(
        'الموارد البشرية',
        `طباعة تقرير السُلف والمستحقات لشهر ${duePeriod.monthKey}`,
        `سُلف شهر ${duePeriod.monthKey}`
      );
    }
  };

  const updateForm = (patch: Partial<typeof form>) =>
    setForm((prev) => ({ ...prev, ...patch }));

  const openCreateFor = (employeeId?: string) => {
    setEditing(null);
    setForm({
      employee_id: employeeId || employees[0]?.id || '',
      date: todayISO(),
      amount: '',
      installments_count: '1',
      notes: ''
    });
    setFormError('');
    setIsFormOpen(true);
  };

  const openCreate = () => openCreateFor();

  const openEdit = (loan: HRLoan) => {
    setEditing(loan);
    setForm({
      employee_id: loan.employee_id,
      date: loan.date || todayISO(),
      amount: String(loan.amount ?? ''),
      installments_count: String(loan.installments_count ?? 1),
      notes: loan.notes || ''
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
      setFormError('تاريخ السلفة مطلوب');
      return;
    }
    const amount = Number(form.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      setFormError('قيمة السلفة يجب أن تكون أكبر من صفر');
      return;
    }

    const installmentsCount = editing ? 1 : Math.max(1, Math.min(36, Math.round(Number(form.installments_count) || 1)));
    const payload: any = {
      employee_id: form.employee_id,
      date: form.date,
      amount,
      ...(editing ? {} : { installments_count: installmentsCount }),
      notes: form.notes.trim()
    };

    const firstInstallment = installmentsCount > 1 ? amount / installmentsCount : amount;
    // تنبيه عند تجاوز الحد الأقصى (المستحق الحالي) مع السماح بالمتابعة بعد التأكيد.
    if (firstInstallment > selectedEmployeeDue + 0.0001) {
      setPendingLoanPayload(payload);
      setOverLimit({ amount: firstInstallment, limit: selectedEmployeeDue });
      return;
    }

    await saveLoan(payload);
  };

  const handleSplitSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!splitTarget) return;
    const count = Math.round(Number(splitCount) || 0);
    if (count < 2 || count > 36) {
      setSplitError('عدد الأقساط يجب أن يكون بين 2 و 36 شهراً');
      return;
    }
    setIsSplitting(true);
    setSplitError('');
    try {
      await api.splitHRLoanInstallments(splitTarget.id, count);
      addFlashMessage(`تم تقسيط المبلغ على ${count} أقساط شهرية بنجاح`);
      logAction('الموارد البشرية', `تقسيط سلفة/مديونية بقيمة ${splitTarget.amount} على ${count} شهور`);
      setSplitTarget(null);
      await loadLoans();
    } catch (err: any) {
      setSplitError(err?.message || 'فشل تقسيط المبلغ');
    } finally {
      setIsSplitting(false);
    }
  };

  const saveLoan = async (payload: any) => {
    setIsSaving(true);
    setFormError('');
    try {
      if (editing) {
        await api.updateHRLoan(editing.id, payload);
        addFlashMessage('تم تعديل السلفة بنجاح');
        logAction('الموارد البشرية', `تعديل سلفة بقيمة ${payload.amount} بتاريخ ${payload.date}`);
      } else {
        await api.createHRLoan(payload);
        addFlashMessage('تم إضافة السلفة بنجاح');
        logAction('الموارد البشرية', `إضافة سلفة بقيمة ${payload.amount} بتاريخ ${payload.date}`);
      }
      closeForm();
      await loadLoans();
    } catch (err: any) {
      setFormError(err?.message || 'فشل حفظ السلفة');
    } finally {
      setIsSaving(false);
    }
  };

  const confirmOverLimit = async () => {
    if (!pendingLoanPayload || isSaving) return;
    const payload = pendingLoanPayload;
    setOverLimit(null);
    setPendingLoanPayload(null);
    await saveLoan(payload);
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setIsDeleting(true);
    setDeleteError('');
    try {
      await api.deleteHRLoan(deleteTarget.id);
      addFlashMessage('تم حذف السلفة بنجاح');
      logAction('الموارد البشرية', `حذف سلفة بتاريخ ${deleteTarget.date}`);
      setDeleteTarget(null);
      await loadLoans();
    } catch (err: any) {
      setDeleteError(err?.message || 'فشل حذف السلفة');
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200/80 dark:border-slate-800 shadow-xs overflow-hidden">
      <div className="p-4 border-b border-slate-100 dark:border-slate-800 flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-black text-slate-900 dark:text-slate-100">سُلف الموظفين</h2>
          <p className="text-[11px] font-bold text-slate-500 dark:text-slate-400 mt-0.5">
            كل سلفة تُخصم من مرتب نفس الشهر، ولا يمكن أن يتجاوز إجمالي السُلف قيمة المرتب.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={openLoanSheetModal}
            className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-700 text-[11px] font-black transition cursor-pointer"
          >
            <Printer className="w-4 h-4" />
            طباعة ورقة السُلف
          </button>
          <button
            type="button"
            onClick={printLoansReport}
            className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-700 text-[11px] font-black transition cursor-pointer"
          >
            <FileText className="w-4 h-4" />
            تقرير السُلف
          </button>
          <button
            type="button"
            onClick={openCreate}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-black transition cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            صرف سلفة
          </button>
        </div>
      </div>

      <div className="p-4 bg-slate-50/60 dark:bg-slate-800/50 border-b border-slate-100 dark:border-slate-800 grid grid-cols-1 md:grid-cols-2 gap-2">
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
      </div>

      <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-800 text-[11px] font-black text-slate-700 dark:text-slate-200">
          <Wallet className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
          عدد السُلف: {filteredLoans.length}
        </span>
        <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-[11px] font-black text-amber-700 dark:text-amber-300">
          <Banknote className="w-3.5 h-3.5" />
          إجمالي السُلف المسجلة: {formatMoney(totalAmount)}
        </span>
        <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-[11px] font-black text-rose-700 dark:text-rose-300">
          <Banknote className="w-3.5 h-3.5" />
          السُلف السابقة: {formatMoney(dueTotals.previousLoans)}
        </span>
        <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 text-[11px] font-black text-emerald-700 dark:text-emerald-300">
          <Wallet className="w-3.5 h-3.5" />
          المستحق الحالي: {formatMoney(dueTotals.currentDue)}
        </span>
      </div>

      {/* استحقاق السُلف: من أول الشهر حتى أمس، مجمّع حسب القسم */}
      <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex flex-col md:flex-row md:items-center justify-between gap-2">
        <div>
          <h3 className="text-xs font-black text-slate-900 dark:text-slate-100">استحقاق السُلف حتى أمس</h3>
          <p className="text-[10px] font-bold text-slate-500 dark:text-slate-400 mt-0.5">
            من أول الشهر حتى {duePeriod.yesterdayLabel} — أيام العمل: {duePeriod.workdays} ({weeklyOffLabel} أجازة
            مدفوعة)
          </p>
        </div>
        <input
          value={dueSearch}
          onChange={(event) => setDueSearch(event.target.value)}
          placeholder="بحث بالاسم أو الكود"
          className={`${inputClass} md:w-64`}
        />
      </div>

      {isLoading ? (
        <div className="p-10 text-center text-xs font-bold text-slate-400">جاري التحميل...</div>
      ) : dueGroups.length === 0 ? (
        <div className="p-8 text-center">
          <Users className="w-8 h-8 mx-auto text-slate-300 dark:text-slate-600 mb-2" />
          <p className="text-xs font-black text-slate-700 dark:text-slate-200">لا توجد بيانات استحقاق</p>
          <p className="text-[11px] font-bold text-slate-500 dark:text-slate-400 mt-1">
            {dueSearch.trim()
              ? 'لا توجد نتائج مطابقة لبحثك.'
              : 'أضف موظفين لعرض المستحقات.'}
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 dark:bg-slate-800/80 text-slate-500 dark:text-slate-400">
              <tr>
                <th className="text-right px-4 py-2.5 font-black whitespace-nowrap">الكود</th>
                <th className="text-right px-4 py-2.5 font-black whitespace-nowrap">الموظف</th>
                <th className="text-center px-4 py-2.5 font-black whitespace-nowrap">المرتب</th>
                <th className="text-center px-4 py-2.5 font-black whitespace-nowrap">
                  الأيام المستحقة حتى أمس
                </th>
                <th className="text-center px-4 py-2.5 font-black whitespace-nowrap">
                  السُلف السابقة
                </th>
                <th className="text-center px-4 py-2.5 font-black whitespace-nowrap">
                  المستحق الحالي
                </th>
                <th className="text-center px-4 py-2.5 font-black whitespace-nowrap">إجراءات</th>
              </tr>
            </thead>
            {dueGroups.map((group) => (
              <tbody key={group.key} className="divide-y divide-slate-100 dark:divide-slate-800">
                <tr className="bg-slate-50/80 dark:bg-slate-800/50">
                  <td colSpan={7} className="px-4 py-2 font-black text-slate-700 dark:text-slate-200">
                    {group.label}{' '}
                    <span className="text-[10px] font-bold text-slate-400">
                      ({group.rows.length} موظف)
                    </span>
                  </td>
                </tr>
                {group.rows.map((row) => (
                  <tr key={row.employee.id} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/60">
                    <td className="px-4 py-3 font-mono font-bold text-slate-600 dark:text-slate-300 whitespace-nowrap">
                      {row.employee.employee_code || '-'}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <p className="font-black text-slate-900 dark:text-slate-100">{row.employee.name}</p>
                      <p className="font-bold text-[10px] text-slate-400">
                        {row.employee.job_title || ''}
                      </p>
                    </td>
                    <td className="px-4 py-3 text-center font-mono font-bold text-slate-700 dark:text-slate-200 whitespace-nowrap">
                      {formatMoney(row.salary)}
                    </td>
                    <td className="px-4 py-3 text-center font-mono font-bold text-slate-600 dark:text-slate-300">
                      {row.earnedDays.toFixed(2)}
                    </td>
                    <td className="px-4 py-3 text-center font-mono font-bold text-amber-600 dark:text-amber-400 whitespace-nowrap">
                      {formatMoney(row.previousLoans)}
                    </td>
                    <td className="px-4 py-3 text-center font-mono font-black text-emerald-700 dark:text-emerald-300 whitespace-nowrap">
                      {formatMoney(row.currentDue)}
                    </td>
                    <td className="px-4 py-3 text-center">
                      <button
                        type="button"
                        onClick={() => openCreateFor(row.employee.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] font-black transition cursor-pointer"
                      >
                        <Plus className="w-3 h-3" />
                        صرف سلفة
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            ))}
          </table>
        </div>
      )}

      <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800">
        <h3 className="text-xs font-black text-slate-900 dark:text-slate-100">سجل السُلف المسجلة</h3>
      </div>

      {isLoading ? (
        <div className="p-10 text-center text-xs font-bold text-slate-400">جاري التحميل...</div>
      ) : filteredLoans.length === 0 ? (
        <div className="p-10 text-center">
          <Wallet className="w-8 h-8 mx-auto text-slate-300 dark:text-slate-600 mb-2" />
          <p className="text-xs font-black text-slate-700 dark:text-slate-200">لا توجد سُلف مسجلة لهذا الشهر</p>
          <p className="text-[11px] font-bold text-slate-500 dark:text-slate-400 mt-1">
            أضف سلفة جديدة ليتم خصمها تلقائياً من مرتب الموظف في المرتبات.
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 dark:bg-slate-800/80 text-slate-500 dark:text-slate-400">
              <tr>
                <th className="text-right px-4 py-2.5 font-black whitespace-nowrap">التاريخ</th>
                <th className="text-right px-4 py-2.5 font-black whitespace-nowrap">الموظف</th>
                <th className="text-center px-4 py-2.5 font-black whitespace-nowrap">المبلغ</th>
                <th className="text-right px-4 py-2.5 font-black whitespace-nowrap">ملاحظات</th>
                <th className="text-center px-4 py-2.5 font-black whitespace-nowrap">إجراءات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {filteredLoans.map((loan) => {
                const employee = employees.find((item) => item.id === loan.employee_id);
                return (
                  <tr key={loan.id} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/60">
                    <td className="px-4 py-3 font-mono font-bold text-slate-700 dark:text-slate-200 whitespace-nowrap">
                      {loan.date}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <p className="font-black text-slate-900 dark:text-slate-100">
                        {loan.employee_name || employee?.name || '-'}
                      </p>
                      <p className="font-bold text-[10px] text-slate-400 font-mono">
                        {loan.employee_code || employee?.employee_code || '-'}
                      </p>
                    </td>
                    <td className="px-4 py-3 text-center font-mono font-black text-rose-600 dark:text-rose-400 whitespace-nowrap">
                      <div>{formatMoney(Number(loan.amount) || 0)}</div>
                      {(loan.installments_count || 1) > 1 && (
                        <div className="text-[10px] font-bold text-indigo-600 dark:text-indigo-400 mt-0.5">
                          قسط {loan.installment_number || 1}/{loan.installments_count} من{' '}
                          {formatMoney(Number(loan.total_amount || loan.amount) || 0)}
                        </div>
                      )}
                      {loan.loan_kind === 'carryover_debt' && (
                        <span className="inline-block mt-0.5 px-2 py-0.5 rounded-full text-[9px] font-black bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60">
                          مديونية مرحّلة {loan.source_month ? `من ${loan.source_month}` : ''}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 font-bold text-slate-600 dark:text-slate-300 max-w-[260px] truncate">
                      {loan.notes || '—'}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center justify-center gap-1">
                        {!loan.parent_loan_id && (loan.installments_count || 1) === 1 && (
                          <button
                            type="button"
                            onClick={() => {
                              setSplitTarget(loan);
                              setSplitCount('2');
                              setSplitError('');
                            }}
                            title="تقسيط على عدة شهور"
                            className="px-2 py-1 rounded-lg text-[10px] font-black bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-950/70 border border-amber-200 dark:border-amber-800/60 transition cursor-pointer"
                          >
                            تقسيط
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => openEdit(loan)}
                          title="تعديل"
                          className="p-1.5 rounded-lg text-slate-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/50 hover:text-indigo-600 dark:hover:text-indigo-300 transition cursor-pointer"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setDeleteError('');
                            setDeleteTarget(loan);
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
          title={editing ? 'تعديل سلفة' : 'صرف سلفة جديدة'}
          subtitle="تُخصم السلفة بالكامل من مرتب نفس الشهر في المرتبات"
          onClose={closeForm}
          maxWidthClass="max-w-xl"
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
                <label className={labelClass}>تاريخ السلفة *</label>
                <input
                  type="date"
                  value={form.date}
                  onChange={(event) => updateForm({ date: event.target.value })}
                  className={`${inputClass} font-mono`}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className={labelClass}>قيمة السلفة (ج.م) *</label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={form.amount}
                  onChange={(event) => updateForm({ amount: event.target.value })}
                  placeholder="0.00"
                  className={`${inputClass} font-mono`}
                />
              </div>
              {!editing && (
                <div>
                  <label className={labelClass}>عدد الأقساط (شهور)</label>
                  <input
                    type="number"
                    min="1"
                    max="36"
                    value={form.installments_count}
                    onChange={(event) => updateForm({ installments_count: event.target.value })}
                    className={`${inputClass} font-mono`}
                  />
                </div>
              )}
            </div>
            <p className="text-[10px] font-bold text-slate-500 dark:text-slate-400">
              المستحق الحالي للموظف حتى أمس: <span className="font-mono">{formatMoney(selectedEmployeeDue)}</span>
              {!editing && Number(form.installments_count) > 1 && Number(form.amount) > 0 && (
                <>
                  {' — '}قيمة القسط الشهري التقريبي:{' '}
                  <strong className="font-mono text-indigo-700 dark:text-indigo-300">
                    {formatMoney(Number(form.amount) / Math.max(1, Math.round(Number(form.installments_count) || 1)))}
                  </strong>{' '}
                  × {Math.round(Number(form.installments_count) || 1)} شهور.
                </>
              )}
            </p>

            <div>
              <label className={labelClass}>ملاحظات</label>
              <textarea
                value={form.notes}
                onChange={(event) => updateForm({ notes: event.target.value })}
                rows={2}
                className={inputClass}
                placeholder="سبب السلفة أو طريقة السداد..."
              />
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
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-black transition cursor-pointer disabled:opacity-60"
              >
                <Save className="w-4 h-4" />
                {isSaving ? 'جاري الحفظ...' : 'حفظ السلفة'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {overLimit && (
        <Modal
          title="قيمة السلفة تتجاوز الحد الأقصى"
          subtitle="يمكنك المتابعة بعد التأكيد"
          onClose={() => {
            setOverLimit(null);
            setPendingLoanPayload(null);
          }}
          maxWidthClass="max-w-md"
        >
          <div className="space-y-3">
            <div className="flex items-start gap-2 px-3 py-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-amber-900 dark:text-amber-200 text-[11px] font-bold">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>
                قيمة السلفة المطلوبة{' '}
                <strong className="font-mono">{formatMoney(overLimit.amount)}</strong> تتجاوز
                المستحق الحالي{' '}
                <strong className="font-mono">{formatMoney(overLimit.limit)}</strong> للموظف حتى
                أمس. هل تريد المتابعة على مسؤوليتك؟
              </span>
            </div>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  setOverLimit(null);
                  setPendingLoanPayload(null);
                }}
                className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-[11px] font-black hover:bg-slate-200 dark:hover:bg-slate-700 transition cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="button"
                onClick={() => void confirmOverLimit()}
                disabled={isSaving}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-[11px] font-black transition cursor-pointer disabled:opacity-60"
              >
                <CheckCircle2 className="w-4 h-4" />
                {isSaving ? 'جاري الحفظ...' : 'متابعة وحفظ'}
              </button>
            </div>
          </div>
        </Modal>
      )}


      {splitTarget && (
        <Modal
          title="تقسيط السلفة / المديونية على عدة شهور"
          subtitle={`الإجمالي: ${formatMoney(Number(splitTarget.amount) || 0)} — يبدأ من ${splitTarget.date}`}
          onClose={() => setSplitTarget(null)}
          maxWidthClass="max-w-md"
        >
          <form onSubmit={handleSplitSubmit} className="space-y-3">
            <div>
              <label className={labelClass}>عدد الأقساط الشهرية (2 إلى 36 شهراً)</label>
              <input
                type="number"
                min="2"
                max="36"
                value={splitCount}
                onChange={(event) => setSplitCount(event.target.value)}
                className={`${inputClass} font-mono`}
              />
              {Number(splitCount) >= 2 && (
                <p className="text-[11px] font-bold text-indigo-700 dark:text-indigo-300 mt-1.5 font-mono">
                  قيمة القسط الشهري: {formatMoney((Number(splitTarget.amount) || 0) / Math.round(Number(splitCount)))} ×{' '}
                  {Math.round(Number(splitCount))} شهور
                </p>
              )}
            </div>
            <ErrorNote message={splitError} />
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setSplitTarget(null)}
                className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-[11px] font-black hover:bg-slate-200 dark:hover:bg-slate-700 transition cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={isSplitting}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-black transition cursor-pointer disabled:opacity-60"
              >
                <Save className="w-4 h-4" />
                {isSplitting ? 'جاري التقسيط...' : 'تأكيد التقسيط'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {isLoanSheetOpen && (
        <Modal
          title="طباعة ورقة كشف السُلف (A4)"
          subtitle="كشف سُلف يدوي فارغ في خانات الأرقام والتوقيع، بأسماء الموظفين النشطين أو ورقة فارغة"
          onClose={() => setIsLoanSheetOpen(false)}
          maxWidthClass="max-w-lg"
        >
          <div className="space-y-4">
            <div>
              <label className={labelClass}>القسم</label>
              <select
                value={sheetDepartment}
                onChange={(e) => setSheetDepartment(e.target.value)}
                className={inputClass}
              >
                <option value="">بدون اسم قسم / ورقة فارغة</option>
                {HR_DEPARTMENTS.map((dept) => {
                  const cnt = employees.filter(
                    (emp) => emp.is_active !== false && emp.department === dept.key
                  ).length;
                  return (
                    <option key={dept.key} value={dept.key}>
                      {dept.label} ({cnt} موظف نشط)
                    </option>
                  );
                })}
                <option value="__all__">
                  جميع الأقسام ({employees.filter((emp) => emp.is_active !== false).length} موظف نشط)
                </option>
              </select>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className={labelClass}>تاريخ الكشف</label>
                <input
                  type="date"
                  value={sheetDate}
                  onChange={(e) => {
                    const nextDate = e.target.value;
                    setSheetDate(nextDate);
                    if (nextDate) {
                      setSheetDayName(getArabicDayName(nextDate));
                    }
                  }}
                  className={`${inputClass} font-mono`}
                />
              </div>
              <div>
                <label className={labelClass}>اليوم (في العنوان: سلف [اليوم])</label>
                <select
                  value={sheetDayName}
                  onChange={(e) => setSheetDayName(e.target.value)}
                  className={inputClass}
                >
                  {['السبت', 'الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة'].map(
                    (d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    )
                  )}
                </select>
              </div>
            </div>

            {!sheetDepartment && (
              <div>
                <label className={labelClass}>عدد الصفوف الفارغة</label>
                <input
                  type="number"
                  min={5}
                  max={80}
                  value={sheetBlankRows}
                  onChange={(e) => setSheetBlankRows(Math.max(5, Math.min(80, parseInt(e.target.value, 10) || 20)))}
                  className={`${inputClass} font-mono`}
                />
              </div>
            )}

            <div className="rounded-2xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-800 p-3 text-[11px] font-bold text-slate-700 dark:text-slate-200 space-y-1">
              <div className="flex items-center justify-between">
                <span>معاينة العنوان:</span>
                <span className="font-black text-slate-900 dark:text-slate-100">
                  سلف {sheetDayName} :{' '}
                  <span dir="ltr" className="font-mono">
                    {toLatinDigits((sheetDate || todayISO()).replace(/-/g, '/'))}
                  </span>
                  {sheetDepartment
                    ? ` ( ${
                        sheetDepartment === '__all__'
                          ? 'جميع الأقسام'
                          : HR_DEPARTMENT_LABELS[sheetDepartment as HRDepartmentKey] || sheetDepartment
                      } )`
                    : ''}
                </span>
              </div>
              <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
                <span>عدد الصفوف / الصفحات:</span>
                <span className="font-mono font-black text-slate-800 dark:text-slate-100">
                  {sheetDepartment
                    ? `${activeDepartmentEmployees.length} موظف • ${Math.max(
                        1,
                        Math.ceil(Math.max(1, activeDepartmentEmployees.length) / 20)
                      )} صفحة A4`
                    : `${sheetBlankRows} صف فارغ • ${Math.max(
                        1,
                        Math.ceil(sheetBlankRows / 20)
                      )} صفحة A4`}
                </span>
              </div>
              <p className="text-[10px] text-slate-500 dark:text-slate-400 pt-1">
                تبقى خانات «السلفة» و«المستحق» و«استلام» فارغة تماماً للكتابة والتوقيع بالقلم، مع تكرار الهيدر والتوقيعات الثلاثة في كل صفحة تلقائياً.
              </p>
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setIsLoanSheetOpen(false)}
                className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-[11px] font-black hover:bg-slate-200 dark:hover:bg-slate-700 transition cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="button"
                onClick={printEmptyLoanForm}
                className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-700 text-[11px] font-black transition cursor-pointer"
              >
                <Printer className="w-4 h-4" />
                طباعة ورقة السُلف
              </button>
            </div>
          </div>
        </Modal>
      )}

      {deleteTarget && (
        <Modal
          title="تأكيد حذف السلفة"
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
                سيتم حذف سلفة بقيمة{' '}
                <strong className="font-mono">{formatMoney(Number(deleteTarget.amount) || 0)}</strong>{' '}
                بتاريخ <strong className="font-mono">{deleteTarget.date}</strong> للموظف{' '}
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
                {isDeleting ? 'جاري الحذف...' : 'حذف السلفة'}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
};

