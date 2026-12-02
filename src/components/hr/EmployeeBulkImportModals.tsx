import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  EyeOff,
  FileSpreadsheet,
  Search,
  Sparkles,
  Trash2,
  Upload,
  UserCheck,
  X
} from 'lucide-react';
import { api } from '../../api/client';
import {
  HR_DEPARTMENT_LABELS,
  HREmployee,
  HREmployeeBulkImportResult,
  HREmployeeMissingField,
  HRJobTitle,
  HRRuleApplicationMode
} from '../../types';
import { formatLatinNumber, toLatinDigits } from '../../utils/latinDigits';
import { ErrorNote, inputClass, labelClass, Modal, RULE_APPLICATION_LABELS } from './hrShared';

export const MISSING_FIELD_LABELS: Record<HREmployeeMissingField, string> = {
  job: 'الوظيفة / القسم',
  biometric_code: 'كود البصمة',
  monthly_salary: 'المرتب الشهري'
};

type QuickEditState = {
  name: string;
  job_id: string;
  employee_code: string;
  monthly_salary: string;
  rank_level: number;
  rule_application_mode: HRRuleApplicationMode;
  hire_date: string;
  termination_date: string;
  phone: string;
  notes: string;
};

const buildQuickEditState = (emp: HREmployee, forcedRankLevel: number, canChooseRank: boolean): QuickEditState => ({
  name: emp.name || '',
  job_id: emp.job_id || '',
  employee_code: toLatinDigits(emp.employee_code || ''),
  monthly_salary:
    emp.monthly_salary !== null && emp.monthly_salary !== undefined && emp.monthly_salary > 0
      ? toLatinDigits(String(emp.monthly_salary))
      : '',
  rank_level: canChooseRank ? Number(emp.rank_level ?? 3) : forcedRankLevel,
  rule_application_mode: emp.rule_application_mode || 'auto',
  hire_date: toLatinDigits(emp.hire_date || ''),
  termination_date: toLatinDigits(emp.termination_date || ''),
  phone: toLatinDigits(emp.phone || ''),
  notes: emp.notes || ''
});

// ---------------------------------------------------------------------------
// 1) نافذة استيراد الموظفين بالجملة (Excel / CSV)
// ---------------------------------------------------------------------------

export const EmployeeBulkImportModal: React.FC<{
  onClose: () => void;
  onImportSuccess: (result: HREmployeeBulkImportResult) => void;
  onOpenQuickComplete: () => void;
  onDownloadTemplate: () => void | Promise<void>;
  isDownloadingTemplate: boolean;
}> = ({
  onClose,
  onImportSuccess,
  onOpenQuickComplete,
  onDownloadTemplate,
  isDownloadingTemplate
}) => {
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<HREmployeeBulkImportResult | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const acceptFile = (file: File | null) => {
    setError('');
    setResult(null);
    if (!file) return;
    const lower = file.name.toLowerCase();
    if (!lower.endsWith('.xlsx') && !lower.endsWith('.xlsm') && !lower.endsWith('.csv')) {
      setError('صيغة الملف غير مدعومة. يرجى رفع ملف Excel (.xlsx) أو CSV (.csv).');
      return;
    }
    setSelectedFile(file);
  };

  const handleUpload = async () => {
    if (!selectedFile) {
      setError('يرجى اختيار ملف Excel أو CSV أولاً.');
      return;
    }
    setIsUploading(true);
    setError('');
    try {
      const res: HREmployeeBulkImportResult = await api.bulkImportHREmployees(selectedFile);
      setResult(res);
      onImportSuccess(res);
    } catch (err: any) {
      setError(err?.message || 'فشل استيراد ملف الموظفين. تأكد من سلامة الملف والمحاولة مرة أخرى.');
    } finally {
      setIsUploading(false);
    }
  };

  return (
    <Modal
      title="استيراد الموظفين بالجملة (Excel / CSV)"
      subtitle="ارفع شيت الموظفين لإضافتهم أو تحديث بياناتهم تلقائياً بكود البصمة دون تكرار"
      onClose={onClose}
      maxWidthClass="max-w-2xl"
    >
      <div className="space-y-4">
        <div className="p-3 rounded-2xl bg-indigo-50/70 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800/60 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="text-[11px] font-bold text-indigo-900 dark:text-indigo-200 leading-relaxed">
            يدعم الملفات بصيغة <span className="font-mono font-black">.xlsx</span> و{' '}
            <span className="font-mono font-black">.csv</span> (تحويل الأرقام العربية تلقائياً، تطبيق القيم
            الافتراضية للتأخير والوردية، وتحديث الخانات الممتلئة فقط بكود البصمة).
          </div>
          <button
            type="button"
            onClick={() => void onDownloadTemplate()}
            disabled={isDownloadingTemplate}
            className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-xl bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 text-slate-800 dark:text-slate-100 text-[11px] font-black hover:bg-slate-50 dark:hover:bg-slate-700 transition cursor-pointer shrink-0 disabled:opacity-60"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            {isDownloadingTemplate ? 'جاري التحميل...' : 'تحميل قالب Excel'}
          </button>
        </div>

        {/* منطقة السحب والإفلات */}
        <div
          onDragOver={(event) => {
            event.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={(event) => {
            event.preventDefault();
            setIsDragging(false);
            const dropped = event.dataTransfer.files?.[0] || null;
            acceptFile(dropped);
          }}
          onClick={() => fileInputRef.current?.click()}
          className={`rounded-2xl border-2 border-dashed p-6 text-center transition cursor-pointer ${
            isDragging
              ? 'border-indigo-500 bg-indigo-50/70 dark:bg-indigo-950/40'
              : selectedFile
                ? 'border-emerald-400 bg-emerald-50/50 dark:bg-emerald-950/40'
                : 'border-slate-300 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-800/50 hover:border-indigo-400 dark:hover:border-indigo-500 hover:bg-indigo-50/30 dark:hover:bg-indigo-950/40'
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept=".xlsx,.xlsm,.csv"
            className="hidden"
            onChange={(event) => {
              const f = event.target.files?.[0] || null;
              event.target.value = '';
              acceptFile(f);
            }}
          />
          <div className="w-12 h-12 mx-auto rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs flex items-center justify-center text-indigo-600 dark:text-indigo-400 mb-2.5">
            <Upload className="w-5 h-5" />
          </div>
          {selectedFile ? (
            <div className="space-y-1">
              <p className="text-xs font-black text-emerald-800 dark:text-emerald-300">{selectedFile.name}</p>
              <p className="text-[11px] font-bold text-slate-500 dark:text-slate-400 font-mono">
                {formatLatinNumber(Math.max(1, Math.round(selectedFile.size / 1024)))} KB — اضغط لتغيير الملف
              </p>
            </div>
          ) : (
            <div className="space-y-1">
              <p className="text-xs font-black text-slate-800 dark:text-slate-100">
                اسحب ملف Excel أو CSV هنا أو اضغط لاختياره من جهازك
              </p>
              <p className="text-[11px] font-bold text-slate-500 dark:text-slate-400">
                يمكن استيراد 160+ موظف في ثوانٍ واستكمال أي بيانات ناقصة فوراً
              </p>
            </div>
          )}
        </div>

        <ErrorNote message={error} />

        {/* ملخص نتيجة الاستيراد */}
        {result && (
          <div className="rounded-2xl border border-emerald-200 dark:border-emerald-800/60 bg-emerald-50/50 dark:bg-emerald-950/40 p-4 space-y-3">
            <div className="flex items-center gap-2 text-emerald-800 dark:text-emerald-300">
              <CheckCircle2 className="w-5 h-5 shrink-0" />
              <h4 className="text-xs font-black">تمت عملية الاستيراد بنجاح</h4>
            </div>

            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="rounded-xl bg-white dark:bg-slate-900 border border-emerald-200 dark:border-emerald-800/60 p-2.5">
                <div className="text-lg font-black font-mono text-emerald-700 dark:text-emerald-300">
                  {formatLatinNumber(result.created_count)}
                </div>
                <div className="text-[10px] font-bold text-slate-600 dark:text-slate-300">تمت إضافتهم</div>
              </div>
              <div className="rounded-xl bg-white dark:bg-slate-900 border border-blue-200 dark:border-blue-800/60 p-2.5">
                <div className="text-lg font-black font-mono text-blue-700 dark:text-blue-300">
                  {formatLatinNumber(result.updated_count)}
                </div>
                <div className="text-[10px] font-bold text-slate-600 dark:text-slate-300">تم تحديثهم</div>
              </div>
              <div className="rounded-xl bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-800/60 p-2.5">
                <div className="text-lg font-black font-mono text-amber-700 dark:text-amber-300">
                  {formatLatinNumber(result.incomplete_count)}
                </div>
                <div className="text-[10px] font-bold text-slate-600 dark:text-slate-300">ينقصهم بيانات</div>
              </div>
            </div>

            {result.skipped_rows > 0 && (
              <p className="text-[11px] font-bold text-slate-600 dark:text-slate-300">
                تم تجاهل{' '}
                <span className="font-mono font-black">{formatLatinNumber(result.skipped_rows)}</span> صف
                (صف المثال الإرشادي أو صفوف غير مكتملة الاسم).
              </p>
            )}

            {result.errors && result.errors.length > 0 && (
              <div className="rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 p-2.5 space-y-1 max-h-32 overflow-y-auto">
                <div className="text-[10px] font-black text-amber-900 dark:text-amber-200">
                  ملاحظات أثناء الاستيراد ({formatLatinNumber(result.errors.length)}):
                </div>
                {result.errors.map((item, idx) => (
                  <div key={`${item.row}-${idx}`} className="text-[10px] font-bold text-amber-800 dark:text-amber-300">
                    • {toLatinDigits(item.message)}
                  </div>
                ))}
              </div>
            )}

            {result.incomplete_count > 0 && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenQuickComplete();
                }}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-black transition cursor-pointer shadow-xs"
              >
                <Sparkles className="w-4 h-4" />
                فتح شاشة استكمال البيانات السريع الآن ({formatLatinNumber(result.incomplete_count)})
              </button>
            )}
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-[11px] font-black hover:bg-slate-200 dark:hover:bg-slate-700 transition cursor-pointer"
          >
            {result ? 'إغلاق' : 'إلغاء'}
          </button>
          <button
            type="button"
            onClick={() => void handleUpload()}
            disabled={!selectedFile || isUploading}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-black transition cursor-pointer disabled:opacity-50"
          >
            <Upload className="w-4 h-4" />
            {isUploading ? 'جاري الاستيراد...' : 'بدء الاستيراد'}
          </button>
        </div>
      </div>
    </Modal>
  );
};

// ---------------------------------------------------------------------------
// 2) نافذة «استكمال البيانات السريع» (Fast Focus Split-View — بدون ريفريش!)
// ---------------------------------------------------------------------------

export const QuickCompleteEmployeesModal: React.FC<{
  incompleteEmployees: HREmployee[];
  initialSelectedId?: string | null;
  jobTitles: HRJobTitle[];
  canViewSalary: boolean;
  canChooseRank: boolean;
  currentUserRank: number;
  forcedRankLevel: number;
  rankOptions: Array<{ value: number; label: string; description?: string }>;
  onClose: () => void;
  onEmployeeUpdated: (updated: HREmployee) => void;
  onEmployeesDismissed: (employeeIds: string[]) => void;
  onEmployeesDeleted: (employeeIds: string[]) => void;
}> = ({
  incompleteEmployees,
  initialSelectedId,
  jobTitles,
  canViewSalary,
  canChooseRank,
  currentUserRank,
  forcedRankLevel,
  rankOptions,
  onClose,
  onEmployeeUpdated,
  onEmployeesDismissed,
  onEmployeesDeleted
}) => {
  // حماية مزدوجة: إخفاء خيارات المستويات عن المستوى الثالث، ومنع إظهار المستوى الأول للمستوى الثاني
  const safeRankOptions = useMemo(() => {
    if (!canChooseRank || currentUserRank === 3) return [];
    return rankOptions.filter((opt) => {
      if (opt.value === 0) return false;
      if (currentUserRank === 2 && opt.value === 1) return false;
      return true;
    });
  }, [canChooseRank, currentUserRank, rankOptions]);
  const showRankSelector = canChooseRank && currentUserRank !== 3 && safeRankOptions.length > 1;
  const [sidebarSearch, setSidebarSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(
    initialSelectedId || incompleteEmployees[0]?.id || null
  );
  const [showAllFields, setShowAllFields] = useState(false);
  const [editState, setEditState] = useState<QuickEditState | null>(null);
  const [saveError, setSaveError] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [isDismissingOne, setIsDismissingOne] = useState(false);
  const [completedCountSession, setCompletedCountSession] = useState(0);

  // نوافذ التأكيد الصريح لتجاهل الباقي أو المسح النهائي
  const [confirmMode, setConfirmMode] = useState<null | 'dismiss_all' | 'delete_all'>(null);
  const [isBulkActing, setIsBulkActing] = useState(false);
  const [bulkError, setBulkError] = useState('');

  // مراجع للتركيز التلقائي السريع (autoFocus) على أول خانة ناقصة عند كل انتقال
  const jobRef = useRef<HTMLSelectElement | null>(null);
  const codeRef = useRef<HTMLInputElement | null>(null);
  const salaryRef = useRef<HTMLInputElement | null>(null);

  const filteredList = useMemo(() => {
    const q = toLatinDigits(sidebarSearch).trim().toLowerCase();
    if (!q) return incompleteEmployees;
    return incompleteEmployees.filter(
      (emp) =>
        emp.name.toLowerCase().includes(q) ||
        toLatinDigits(emp.employee_code || '').toLowerCase().includes(q)
    );
  }, [incompleteEmployees, sidebarSearch]);

  // الحفاظ على اختيار صالح دائماً (الانتقال التلقائي للتالي عند إزالة الحالي)
  useEffect(() => {
    if (incompleteEmployees.length === 0) {
      setSelectedId(null);
      return;
    }
    if (!selectedId || !incompleteEmployees.some((e) => e.id === selectedId)) {
      setSelectedId(incompleteEmployees[0].id);
    }
  }, [incompleteEmployees, selectedId]);

  const currentEmployee = useMemo(
    () => incompleteEmployees.find((e) => e.id === selectedId) || incompleteEmployees[0] || null,
    [incompleteEmployees, selectedId]
  );

  const currentMissing: HREmployeeMissingField[] = useMemo(
    () => (Array.isArray(currentEmployee?.missing_fields) ? currentEmployee!.missing_fields! : []),
    [currentEmployee]
  );

  // تهيئة حقول البطاقة والتركيز التلقائي على أول حقل ناقص فور تغير الموظف
  useEffect(() => {
    if (!currentEmployee) {
      setEditState(null);
      return;
    }
    setEditState(buildQuickEditState(currentEmployee, forcedRankLevel, canChooseRank));
    setSaveError('');
    setShowAllFields(false);

    const timer = window.setTimeout(() => {
      const missing = currentEmployee.missing_fields || [];
      if (missing.includes('job') && jobRef.current) {
        jobRef.current.focus();
      } else if (missing.includes('biometric_code') && codeRef.current) {
        codeRef.current.focus();
      } else if (canViewSalary && missing.includes('monthly_salary') && salaryRef.current) {
        salaryRef.current.focus();
      }
    }, 30);
    return () => window.clearTimeout(timer);
  }, [currentEmployee?.id, forcedRankLevel, canChooseRank, canViewSalary]);

  const computeNextIdAfter = (removingId: string): string | null => {
    const idx = incompleteEmployees.findIndex((e) => e.id === removingId);
    if (idx === -1) return incompleteEmployees[0]?.id || null;
    if (idx + 1 < incompleteEmployees.length) return incompleteEmployees[idx + 1].id;
    if (idx - 1 >= 0) return incompleteEmployees[idx - 1].id;
    return null;
  };

  const handleSaveAndNext = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!currentEmployee || !editState) return;
    setSaveError('');

    const payload: Record<string, any> = {};

    if (showAllFields) {
      const trimmedName = editState.name.trim();
      if (!trimmedName) {
        setSaveError('اسم الموظف مطلوب.');
        return;
      }
      if (trimmedName !== currentEmployee.name) payload.name = trimmedName;
      if (editState.rule_application_mode !== currentEmployee.rule_application_mode) {
        payload.rule_application_mode = editState.rule_application_mode;
      }
      if (showRankSelector && editState.rank_level !== Number(currentEmployee.rank_level ?? 3)) {
        payload.rank_level = editState.rank_level;
      }
      if (editState.hire_date !== (currentEmployee.hire_date || '')) {
        payload.hire_date = editState.hire_date || null;
      }
      if (editState.termination_date !== (currentEmployee.termination_date || '')) {
        payload.termination_date = editState.termination_date || null;
      }
      if (editState.phone.trim() !== (currentEmployee.phone || '')) {
        payload.phone = editState.phone.trim();
      }
      if (editState.notes.trim() !== (currentEmployee.notes || '')) {
        payload.notes = editState.notes.trim();
      }
    }

    // الحقول الناقصة أو المعدلة
    if (editState.job_id && editState.job_id !== (currentEmployee.job_id || '')) {
      payload.job_id = editState.job_id;
    }

    const cleanCode = toLatinDigits(editState.employee_code).trim();
    if (cleanCode && cleanCode !== (currentEmployee.employee_code || '')) {
      payload.employee_code = cleanCode;
    }

    if (canViewSalary && editState.monthly_salary.trim() !== '') {
      const salNum = Number(toLatinDigits(editState.monthly_salary).trim());
      if (!Number.isFinite(salNum) || salNum <= 0) {
        setSaveError('المرتب الشهري يجب أن يكون رقماً أكبر من صفر.');
        return;
      }
      if (salNum !== Number(currentEmployee.monthly_salary ?? 0)) {
        payload.monthly_salary = salNum;
      }
    }

    if (Object.keys(payload).length === 0) {
      setSaveError('يرجى إدخال قيمة واحدة على الأقل لاستكمال بيانات هذا الموظف أو اضغط «تجاهل هذا الموظف».');
      return;
    }

    const nextCandidateId = computeNextIdAfter(currentEmployee.id);
    setIsSaving(true);
    try {
      const saved: HREmployee = await api.patchHREmployee(currentEmployee.id, payload);
      onEmployeeUpdated(saved);
      const stillIncomplete =
        !saved.skip_incomplete_review &&
        Array.isArray(saved.missing_fields) &&
        saved.missing_fields.length > 0;
      if (!stillIncomplete) {
        setCompletedCountSession((c) => c + 1);
        setSelectedId(nextCandidateId);
      } else {
        // تم حفظ جزء من البيانات ولا يزال ينقصه حقل آخر؛ حدّث الحالة المحلية للبطاقة وانتقل بالتركيز
        setEditState(buildQuickEditState(saved, forcedRankLevel, canChooseRank));
      }
    } catch (err: any) {
      setSaveError(err?.message || 'فشل حفظ بيانات الموظف.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleDismissCurrent = async () => {
    if (!currentEmployee) return;
    setSaveError('');
    setIsDismissingOne(true);
    const nextCandidateId = computeNextIdAfter(currentEmployee.id);
    try {
      const saved: HREmployee = await api.patchHREmployee(currentEmployee.id, {
        skip_incomplete_review: true
      });
      onEmployeeUpdated(saved);
      setSelectedId(nextCandidateId);
    } catch (err: any) {
      setSaveError(err?.message || 'تعذر تجاهل الموظف حالياً.');
    } finally {
      setIsDismissingOne(false);
    }
  };

  const handleConfirmBulkAction = async () => {
    const remainingIds = incompleteEmployees.map((e) => e.id);
    if (remainingIds.length === 0) {
      setConfirmMode(null);
      return;
    }
    setIsBulkActing(true);
    setBulkError('');
    try {
      if (confirmMode === 'dismiss_all') {
        const res = await api.dismissIncompleteHREmployees(remainingIds);
        const ids: string[] = Array.isArray(res?.employee_ids) ? res.employee_ids : remainingIds;
        onEmployeesDismissed(ids);
        setConfirmMode(null);
      } else if (confirmMode === 'delete_all') {
        const res = await api.bulkDeleteIncompleteHREmployees(remainingIds, true);
        const ids: string[] = Array.isArray(res?.employee_ids) ? res.employee_ids : remainingIds;
        onEmployeesDeleted(ids);
        setConfirmMode(null);
      }
    } catch (err: any) {
      setBulkError(err?.message || 'فشل تنفيذ العملية الجماعية.');
    } finally {
      setIsBulkActing(false);
    }
  };

  const showJobField = showAllFields || currentMissing.includes('job');
  const showCodeField = showAllFields || currentMissing.includes('biometric_code');
  const showSalaryField = canViewSalary && (showAllFields || currentMissing.includes('monthly_salary'));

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
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 bg-gradient-to-l from-amber-50/80 dark:from-amber-950/40 via-white dark:via-slate-900 to-white dark:to-slate-900 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-2xl bg-amber-100 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 flex items-center justify-center shrink-0">
              <Sparkles className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-sm font-black text-slate-900 dark:text-slate-100">استكمال البيانات السريع للموظفين</h3>
                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-800/60 text-[11px] font-black font-mono">
                  المتبقي: {formatLatinNumber(incompleteEmployees.length)}
                </span>
                {completedCountSession > 0 && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800/60 text-[11px] font-black font-mono">
                    <UserCheck className="w-3.5 h-3.5" />
                    مكتمل الآن: {formatLatinNumber(completedCountSession)}
                  </span>
                )}
              </div>
              <p className="text-[11px] font-bold text-slate-500 dark:text-slate-400 mt-0.5">
                أكمل الحقول الناقصة واضغط Enter للحفظ والانتقال الفوري للتالي بدون تحديث الصفحة
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-700 dark:hover:text-slate-100 transition cursor-pointer shrink-0"
            title="إغلاق (يُحفظ كل ما تم تعديله تلقائياً)"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* جسم النافذة (Split View) */}
        {incompleteEmployees.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-3">
            <div className="w-16 h-16 rounded-3xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
              <CheckCircle2 className="w-8 h-8" />
            </div>
            <h4 className="text-base font-black text-slate-900 dark:text-slate-100">
              ممتاز! تم استكمال جميع بيانات الموظفين
            </h4>
            <p className="text-xs font-bold text-slate-500 dark:text-slate-400 max-w-md">
              لا يوجد موظفون ينقصهم بيانات حالياً. جميع التعديلات محفوظة ومحدّثة في الجدول.
            </p>
            <button
              type="button"
              onClick={onClose}
              className="px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black transition cursor-pointer"
            >
              العودة لقائمة الموظفين
            </button>
          </div>
        ) : (
          <div className="flex-1 min-h-0 flex flex-col md:flex-row overflow-hidden">
            {/* الجزء الأيمن: القائمة + بحث + أزرار تجاهل/حذف المتبقيين */}
            <aside className="w-full md:w-80 lg:w-[340px] border-b md:border-b-0 md:border-l border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/50 flex flex-col min-h-0 max-h-[34vh] md:max-h-none shrink-0">
              <div className="p-3 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-2.5" />
                  <input
                    value={sidebarSearch}
                    onChange={(event) => setSidebarSearch(event.target.value)}
                    placeholder="بحث سريع في النواقص..."
                    className={`${inputClass} pr-8 py-1.5 text-[11px]`}
                  />
                </div>
                <div className="flex items-center justify-between text-[10px] font-black text-slate-500 dark:text-slate-400 px-0.5">
                  <span>الموظفون الناقصون</span>
                  <span className="font-mono">
                    {formatLatinNumber(filteredList.length)} / {formatLatinNumber(incompleteEmployees.length)}
                  </span>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto divide-y divide-slate-200/70 dark:divide-slate-800">
                {filteredList.length === 0 ? (
                  <div className="p-5 text-center text-[11px] font-bold text-slate-400">
                    لا توجد نتائج مطابقة للبحث
                  </div>
                ) : (
                  filteredList.map((emp) => {
                    const isSelected = currentEmployee?.id === emp.id;
                    const missing = emp.missing_fields || [];
                    return (
                      <button
                        key={emp.id}
                        type="button"
                        onClick={() => setSelectedId(emp.id)}
                        className={`w-full text-right px-3.5 py-2.5 transition cursor-pointer flex flex-col gap-1 ${
                          isSelected
                            ? 'bg-indigo-50 dark:bg-indigo-950/40 border-r-4 border-r-indigo-600'
                            : 'hover:bg-white dark:hover:bg-slate-800'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className={`text-xs font-black truncate ${
                              isSelected ? 'text-indigo-900 dark:text-indigo-200' : 'text-slate-800 dark:text-slate-100'
                            }`}
                          >
                            {emp.name}
                          </span>
                          {emp.employee_code ? (
                            <span className="font-mono text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-200/80 dark:bg-slate-700 text-slate-700 dark:text-slate-200 shrink-0">
                              {toLatinDigits(emp.employee_code)}
                            </span>
                          ) : (
                            <span className="text-[9px] font-black px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 shrink-0">
                              بدون بصمة
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1 flex-wrap">
                          {missing.map((key) => (
                            <span
                              key={key}
                              className="px-1.5 py-0.5 rounded-md bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60 text-[9px] font-black"
                            >
                              ناقص: {MISSING_FIELD_LABELS[key] || key}
                            </span>
                          ))}
                        </div>
                      </button>
                    );
                  })
                )}
              </div>

              {/* أزرار أسفل القائمة: تجاهل الباقي + مسح المتبقيين نهائياً */}
              <div className="p-3 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setBulkError('');
                    setConfirmMode('dismiss_all');
                  }}
                  className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-[11px] font-black transition cursor-pointer"
                >
                  <EyeOff className="w-3.5 h-3.5" />
                  تجاهل الباقي ({formatLatinNumber(incompleteEmployees.length)})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setBulkError('');
                    setConfirmMode('delete_all');
                  }}
                  className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 dark:hover:bg-rose-950/70 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60 text-[11px] font-black transition cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  مسح المتبقيين نهائياً ({formatLatinNumber(incompleteEmployees.length)})
                </button>
              </div>
            </aside>

            {/* الجزء الأيسر: بطاقة الموظف الحالي */}
            <section className="flex-1 min-w-0 overflow-y-auto p-5 bg-white dark:bg-slate-900">
              {currentEmployee && editState && (
                <form onSubmit={handleSaveAndNext} className="max-w-xl mx-auto space-y-4">
                  {/* بطاقة تعريف الموظف */}
                  <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-800 space-y-2.5">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-[10px] font-black text-slate-400">الموظف الحالي</div>
                        <h4 className="text-base font-black text-slate-900 dark:text-slate-100 break-words">
                          {currentEmployee.name}
                        </h4>
                      </div>
                      {currentEmployee.employee_code ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs font-black font-mono text-slate-700 dark:text-slate-200 shrink-0">
                          كود البصمة: {toLatinDigits(currentEmployee.employee_code)}
                        </span>
                      ) : (
                        <span className="inline-flex items-center px-2.5 py-1 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-[11px] font-black text-amber-800 dark:text-amber-300 shrink-0">
                          بدون كود بصمة
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-[10px] font-black text-slate-500 dark:text-slate-400">المطلوب استكماله:</span>
                      {currentMissing.map((fieldKey) => (
                        <span
                          key={fieldKey}
                          className="inline-flex items-center px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/50 text-amber-900 dark:text-amber-200 border border-amber-300 dark:border-amber-800/60 text-[10px] font-black"
                        >
                          {MISSING_FIELD_LABELS[fieldKey] || fieldKey}
                        </span>
                      ))}
                    </div>
                  </div>

                  {/* الحقول الناقصة المطلوب إضافتها */}
                  <div className="space-y-3">
                    {showJobField && (
                      <div>
                        <label className={labelClass}>
                          الوظيفة / القسم{' '}
                          {currentMissing.includes('job') && <span className="text-rose-600 dark:text-rose-400">*</span>}
                        </label>
                        <select
                          ref={jobRef}
                          value={editState.job_id}
                          onChange={(event) =>
                            setEditState((prev) =>
                              prev ? { ...prev, job_id: event.target.value } : prev
                            )
                          }
                          className={`${inputClass} ${
                            currentMissing.includes('job') ? 'border-amber-400 bg-amber-50/25 dark:bg-amber-950/40' : ''
                          }`}
                        >
                          <option value="">اختر الوظيفة / القسم</option>
                          {jobTitles.map((job) => (
                            <option key={job.id} value={job.id}>
                              {job.title} - {HR_DEPARTMENT_LABELS[job.department] || job.department}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}

                    {showCodeField && (
                      <div>
                        <label className={labelClass}>
                          كود البصمة (ID الماكينة){' '}
                          {currentMissing.includes('biometric_code') && (
                            <span className="text-rose-600 dark:text-rose-400">*</span>
                          )}
                        </label>
                        <input
                          ref={codeRef}
                          value={editState.employee_code}
                          onChange={(event) =>
                            setEditState((prev) =>
                              prev
                                ? { ...prev, employee_code: toLatinDigits(event.target.value) }
                                : prev
                            )
                          }
                          placeholder="مثال: 1025"
                          dir="ltr"
                          className={`${inputClass} font-mono text-right ${
                            currentMissing.includes('biometric_code')
                              ? 'border-amber-400 bg-amber-50/25 dark:bg-amber-950/40'
                              : ''
                          }`}
                        />
                      </div>
                    )}

                    {showSalaryField && (
                      <div>
                        <label className={labelClass}>
                          المرتب الشهري (ج.م){' '}
                          {currentMissing.includes('monthly_salary') && (
                            <span className="text-rose-600 dark:text-rose-400">*</span>
                          )}
                        </label>
                        <input
                          ref={salaryRef}
                          type="number"
                          min="0"
                          step="0.01"
                          value={editState.monthly_salary}
                          onChange={(event) =>
                            setEditState((prev) =>
                              prev
                                ? { ...prev, monthly_salary: toLatinDigits(event.target.value) }
                                : prev
                            )
                          }
                          placeholder="مثال: 5000"
                          dir="ltr"
                          className={`${inputClass} font-mono text-right ${
                            currentMissing.includes('monthly_salary')
                              ? 'border-amber-400 bg-amber-50/25 dark:bg-amber-950/40'
                              : ''
                          }`}
                        />
                      </div>
                    )}
                  </div>

                  {/* خيار إظهار باقي الحقول */}
                  <div>
                    <button
                      type="button"
                      onClick={() => setShowAllFields((v) => !v)}
                      className="inline-flex items-center gap-1 text-[11px] font-black text-indigo-700 dark:text-indigo-300 hover:text-indigo-900 dark:hover:text-indigo-200 transition cursor-pointer"
                    >
                      {showAllFields ? (
                        <>
                          <ChevronUp className="w-3.5 h-3.5" />
                          إخفاء باقي الحقول
                        </>
                      ) : (
                        <>
                          <ChevronDown className="w-3.5 h-3.5" />
                          {showRankSelector
                            ? 'إظهار باقي الحقول (الاسم، نطاق الرؤية، القواعد، التواريخ، الهاتف...)'
                            : 'إظهار باقي الحقول (الاسم، القواعد، التواريخ، الهاتف...)'}
                        </>
                      )}
                    </button>
                  </div>

                  {showAllFields && (
                    <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-800 space-y-3">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className={labelClass}>اسم الموظف</label>
                          <input
                            value={editState.name}
                            onChange={(event) =>
                              setEditState((prev) =>
                                prev ? { ...prev, name: event.target.value } : prev
                              )
                            }
                            className={inputClass}
                          />
                        </div>
                        <div>
                          <label className={labelClass}>الهاتف</label>
                          <input
                            value={editState.phone}
                            onChange={(event) =>
                              setEditState((prev) =>
                                prev ? { ...prev, phone: toLatinDigits(event.target.value) } : prev
                              )
                            }
                            className={`${inputClass} font-mono`}
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className={labelClass}>طريقة تطبيق التأخير والخصم</label>
                          <select
                            value={editState.rule_application_mode}
                            onChange={(event) =>
                              setEditState((prev) =>
                                prev
                                  ? {
                                      ...prev,
                                      rule_application_mode: event.target
                                        .value as HRRuleApplicationMode
                                    }
                                  : prev
                              )
                            }
                            className={inputClass}
                          >
                            <option value="auto">{RULE_APPLICATION_LABELS.auto}</option>
                            <option value="manual_review">
                              {RULE_APPLICATION_LABELS.manual_review}
                            </option>
                          </select>
                        </div>

                        {showRankSelector && (
                          <div>
                            <label className={labelClass}>نطاق الرؤية والتحكم</label>
                            <select
                              value={editState.rank_level}
                              onChange={(event) =>
                                setEditState((prev) =>
                                  prev ? { ...prev, rank_level: Number(event.target.value) } : prev
                                )
                              }
                              className={inputClass}
                            >
                              {safeRankOptions.map((opt) => (
                                <option key={opt.value} value={opt.value}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                          </div>
                        )}
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className={labelClass}>تاريخ التعيين</label>
                          <input
                            type="date"
                            value={editState.hire_date}
                            onChange={(event) =>
                              setEditState((prev) =>
                                prev ? { ...prev, hire_date: event.target.value } : prev
                              )
                            }
                            className={`${inputClass} font-mono`}
                          />
                        </div>
                        <div>
                          <label className={labelClass}>تاريخ ترك العمل</label>
                          <input
                            type="date"
                            value={editState.termination_date}
                            onChange={(event) =>
                              setEditState((prev) =>
                                prev ? { ...prev, termination_date: event.target.value } : prev
                              )
                            }
                            className={`${inputClass} font-mono`}
                          />
                        </div>
                      </div>

                      <div>
                        <label className={labelClass}>ملاحظات</label>
                        <input
                          value={editState.notes}
                          onChange={(event) =>
                            setEditState((prev) =>
                              prev ? { ...prev, notes: event.target.value } : prev
                            )
                          }
                          className={inputClass}
                        />
                      </div>
                    </div>
                  )}

                  <ErrorNote message={saveError} />

                  {/* أزرار الحفظ والتالي / تجاهل هذا الموظف */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                    <button
                      type="button"
                      onClick={() => void handleDismissCurrent()}
                      disabled={isSaving || isDismissingOne}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-black transition cursor-pointer disabled:opacity-50"
                    >
                      <EyeOff className="w-4 h-4" />
                      {isDismissingOne ? 'جاري التجاهل...' : 'تجاهل هذا الموظف'}
                    </button>

                    <button
                      type="submit"
                      disabled={isSaving || isDismissingOne}
                      className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black transition cursor-pointer shadow-xs disabled:opacity-60"
                    >
                      <span>{isSaving ? 'جاري الحفظ...' : 'حفظ والتالي'}</span>
                      <ArrowLeft className="w-4 h-4" />
                    </button>
                  </div>
                </form>
              )}
            </section>
          </div>
        )}

        {/* نافذة التأكيد الصريح لتجاهل الباقي أو الحذف النهائي */}
        {confirmMode && (
          <div
            className="absolute inset-0 z-20 bg-slate-900/55 backdrop-blur-xs flex items-center justify-center p-4"
            onClick={() => !isBulkActing && setConfirmMode(null)}
          >
            <div
              className="bg-white dark:bg-slate-900 w-full max-w-md rounded-3xl border border-slate-200 dark:border-slate-800 shadow-2xl p-5 space-y-4"
              onClick={(event) => event.stopPropagation()}
            >
              <div className="flex items-start gap-3">
                <div
                  className={`w-10 h-10 rounded-2xl flex items-center justify-center shrink-0 ${
                    confirmMode === 'delete_all'
                      ? 'bg-rose-100 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300'
                      : 'bg-amber-100 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300'
                  }`}
                >
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <div className="space-y-1">
                  <h4 className="text-sm font-black text-slate-900 dark:text-slate-100">
                    {confirmMode === 'delete_all'
                      ? 'تأكيد المسح النهائي للموظفين المتبقين'
                      : 'تأكيد تجاهل الموظفين المتبقين'}
                  </h4>
                  {confirmMode === 'delete_all' ? (
                    <p className="text-xs font-bold text-rose-700 dark:text-rose-300 leading-relaxed">
                      تحذير: سيتم حذف{' '}
                      <strong className="font-mono text-sm">
                        {formatLatinNumber(incompleteEmployees.length)}
                      </strong>{' '}
                      موظفاً نهائياً من قاعدة البيانات ولا يمكن التراجع عن هذه العملية!
                    </p>
                  ) : (
                    <p className="text-xs font-bold text-slate-600 dark:text-slate-300 leading-relaxed">
                      سيتم إخفاء{' '}
                      <strong className="font-mono text-sm">
                        {formatLatinNumber(incompleteEmployees.length)}
                      </strong>{' '}
                      موظفاً من قائمة استكمال البيانات الناقصة فقط، مع بقائهم محفوظين داخل النظام.
                    </p>
                  )}
                </div>
              </div>

              <ErrorNote message={bulkError} />

              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={isBulkActing}
                  onClick={() => setConfirmMode(null)}
                  className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-black transition cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="button"
                  disabled={isBulkActing}
                  onClick={() => void handleConfirmBulkAction()}
                  className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-white text-xs font-black transition cursor-pointer disabled:opacity-60 ${
                    confirmMode === 'delete_all'
                      ? 'bg-rose-600 hover:bg-rose-700'
                      : 'bg-amber-500 hover:bg-amber-600'
                  }`}
                >
                  {confirmMode === 'delete_all' ? (
                    <>
                      <Trash2 className="w-3.5 h-3.5" />
                      {isBulkActing
                        ? 'جاري الحذف...'
                        : `نعم، احذف (${formatLatinNumber(incompleteEmployees.length)}) نهائياً`}
                    </>
                  ) : (
                    <>
                      <EyeOff className="w-3.5 h-3.5" />
                      {isBulkActing ? 'جاري التجاهل...' : 'تأكيد التجاهل'}
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
