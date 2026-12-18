import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Box,
  Check,
  ChevronDown,
  Flame,
  Gauge,
  Package,
  Pencil,
  Plus,
  Printer,
  Scissors,
  Search,
  Shirt,
  Sparkles,
  Tag,
  Trash2,
  Users,
  X
} from 'lucide-react';
import type {
  ProductionSpeedDepartmentKey,
  ProductionSpeedGranularityKey,
  ProductionSpeedPeriodKey,
  ProductionSpeedUnitKey,
  ProductionSpeedWorkerOption,
  SavedProductionSpeedMonitor
} from '../../types';
import { toLatinDigits } from '../../utils/latinDigits';

/* ------------------------------------------------------------------ */
/* Shared Department, Unit, Period & Palette Metadata                  */
/* ------------------------------------------------------------------ */

export interface SpeedDepartmentMeta {
  key: ProductionSpeedDepartmentKey;
  label: string;
  sectionLabel: string;
  color: string;
  darkColor: string;
  badgeClass: string;
  workerTracked: boolean;
  icon: React.ComponentType<{ className?: string }>;
}

export const SPEED_DEPARTMENTS: SpeedDepartmentMeta[] = [
  {
    key: 'cutting',
    label: 'القص',
    sectionLabel: 'قسم القص',
    color: '#4F46E5',
    darkColor: '#8ab4f8',
    badgeClass:
      'bg-indigo-50 dark:bg-[#8ab4f8]/15 text-indigo-700 dark:text-[#8ab4f8] border-indigo-200 dark:border-[#8ab4f8]/35',
    workerTracked: true,
    icon: Scissors
  },
  {
    key: 'printing',
    label: 'المطابع والتطريز',
    sectionLabel: 'المطابع والتطريز',
    color: '#0284C7',
    darkColor: '#60a5fa',
    badgeClass:
      'bg-sky-50 dark:bg-sky-950/50 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-800/70',
    workerTracked: false,
    icon: Printer
  },
  {
    key: 'sewing',
    label: 'المكن والخياطة',
    sectionLabel: 'المكن والخياطة',
    color: '#D97706',
    darkColor: '#fbbf24',
    badgeClass:
      'bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800/70',
    workerTracked: false,
    icon: Shirt
  },
  {
    key: 'finishing',
    label: 'التشطيب',
    sectionLabel: 'قسم التشطيب',
    color: '#7C3AED',
    darkColor: '#c084fc',
    badgeClass:
      'bg-violet-50 dark:bg-violet-950/50 text-violet-700 dark:text-violet-300 border-violet-200 dark:border-violet-800/70',
    workerTracked: true,
    icon: Sparkles
  },
  {
    key: 'ironing',
    label: 'المكواة',
    sectionLabel: 'قسم المكواة',
    color: '#EA580C',
    darkColor: '#fb923c',
    badgeClass:
      'bg-orange-50 dark:bg-orange-950/50 text-orange-700 dark:text-orange-300 border-orange-200 dark:border-orange-800/70',
    workerTracked: true,
    icon: Flame
  },
  {
    key: 'packaging',
    label: 'التعبئة والتغليف',
    sectionLabel: 'التعبئة والتغليف',
    color: '#0D9488',
    darkColor: '#2dd4bf',
    badgeClass:
      'bg-teal-50 dark:bg-teal-950/50 text-teal-700 dark:text-teal-300 border-teal-200 dark:border-teal-800/70',
    workerTracked: true,
    icon: Box
  },
  {
    key: 'dozens',
    label: 'الدَست',
    sectionLabel: 'قسم الدَست',
    color: '#059669',
    darkColor: '#34d399',
    badgeClass:
      'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/70',
    workerTracked: false,
    icon: Package
  }
];

export const SPEED_DEPARTMENT_MAP = Object.fromEntries(
  SPEED_DEPARTMENTS.map((d) => [d.key, d])
) as Record<ProductionSpeedDepartmentKey, SpeedDepartmentMeta>;

export const WORKER_TRACKED_DEPTS = new Set<ProductionSpeedDepartmentKey>([
  'cutting',
  'finishing',
  'ironing',
  'packaging'
]);

export const SPEED_UNIT_OPTIONS: Array<{
  key: ProductionSpeedUnitKey;
  label: string;
  phrase: string;
  fullLabel: string;
}> = [
  { key: 'piece', label: 'قطعة', phrase: 'بالقطعة', fullLabel: 'بالقطعة (قطعة)' },
  { key: 'set', label: 'طقم', phrase: 'بالطقم', fullLabel: 'بالطقم (طقم)' },
  { key: 'model', label: 'موديل', phrase: 'بالموديل', fullLabel: 'بالموديل (موديل)' },
  { key: 'dozen', label: 'دستة', phrase: 'بالدستة', fullLabel: 'بالدستة (دستة)' }
];

export const SPEED_PERIOD_OPTIONS: Array<{
  key: ProductionSpeedPeriodKey;
  label: string;
}> = [
  { key: '7d', label: 'آخر 7 أيام' },
  { key: '14d', label: 'آخر 14 يوم' },
  { key: '30d', label: 'آخر 30 يوم' },
  { key: '90d', label: 'آخر 90 يوم' },
  { key: 'this_month', label: 'هذا الشهر' },
  { key: 'today', label: 'اليوم' },
  { key: 'custom', label: 'فترة مخصصة' }
];

export const SPEED_GRANULARITY_OPTIONS: Array<{
  key: ProductionSpeedGranularityKey;
  label: string;
}> = [
  { key: 'daily', label: 'يومي' },
  { key: 'weekly', label: 'أسبوعي' },
  { key: 'monthly', label: 'شهري' }
];

/** Distinct high-contrast color palette for multi-worker & multi-monitor comparison series. */
export const SERIES_PALETTE_LIGHT = [
  '#4F46E5', // Indigo
  '#059669', // Emerald
  '#EA580C', // Orange
  '#0284C7', // Sky
  '#9333EA', // Purple
  '#E11D48', // Rose
  '#0D9488', // Teal
  '#D97706', // Amber
  '#2563EB', // Blue
  '#DB2777'  // Pink
];

export const SERIES_PALETTE_DARK = [
  '#8ab4f8', // Google Blue
  '#34d399', // Emerald
  '#fb923c', // Orange
  '#38bdf8', // Sky
  '#c084fc', // Violet
  '#fb7185', // Rose
  '#2dd4bf', // Teal
  '#fbbf24', // Amber
  '#a5b4fc', // Soft Indigo
  '#f472b6'  // Pink
];

export function getSeriesColor(index: number, isDark: boolean): string {
  const palette = isDark ? SERIES_PALETTE_DARK : SERIES_PALETTE_LIGHT;
  return palette[index % palette.length];
}

/* ------------------------------------------------------------------ */
/* Shared outside-click + Escape hook                                  */
/* ------------------------------------------------------------------ */

function usePopoverDismiss(
  isOpen: boolean,
  rootRef: React.RefObject<HTMLDivElement | null>,
  onClose: () => void
) {
  useEffect(() => {
    if (!isOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        onClose();
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, rootRef, onClose]);
}

/* ------------------------------------------------------------------ */
/* 1. SpeedSingleSelect (Custom Single-Select Popover)                 */
/* ------------------------------------------------------------------ */

export interface SpeedSelectOption<T extends string = string> {
  value: T;
  label: string;
  hint?: string;
  badgeText?: string;
  badgeClass?: string;
  icon?: React.ComponentType<{ className?: string }>;
}

interface SpeedSingleSelectProps<T extends string = string> {
  label?: string;
  value: T;
  options: SpeedSelectOption<T>[];
  onChange: (value: T) => void;
  placeholder?: string;
  searchable?: boolean;
  searchPlaceholder?: string;
  disabled?: boolean;
  compact?: boolean;
}

export function SpeedSingleSelect<T extends string = string>({
  label,
  value,
  options,
  onChange,
  placeholder = 'اختر...',
  searchable = false,
  searchPlaceholder = 'ابحث...',
  disabled = false,
  compact = false
}: SpeedSingleSelectProps<T>) {
  const [isOpen, setIsOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);

  const close = () => {
    setIsOpen(false);
    setSearchTerm('');
  };
  usePopoverDismiss(isOpen, rootRef, close);

  const selected = useMemo(
    () => options.find((opt) => opt.value === value) || null,
    [options, value]
  );

  const filtered = useMemo(() => {
    const term = toLatinDigits(searchTerm).trim().toLowerCase();
    if (!term) return options;
    return options.filter((opt) =>
      toLatinDigits(`${opt.label} ${opt.hint || ''} ${opt.badgeText || ''}`)
        .toLowerCase()
        .includes(term)
    );
  }, [options, searchTerm]);

  const SelectedIcon = selected?.icon;

  return (
    <div ref={rootRef} className="relative min-w-0">
      {label ? (
        <span className="mb-1 block text-[11px] font-bold text-slate-500 dark:text-[#9aa0a6]">
          {label}
        </span>
      ) : null}
      <button
        type="button"
        disabled={disabled}
        aria-expanded={isOpen}
        onClick={() => {
          if (disabled) return;
          if (isOpen) close();
          else setIsOpen(true);
        }}
        className={`w-full ${
          compact ? 'h-9 px-2.5 text-xs' : 'h-10 px-3 text-xs sm:text-sm'
        } rounded-xl border bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] flex items-center justify-between gap-2 text-start transition ${
          isOpen
            ? 'border-indigo-500 dark:border-[#8ab4f8] ring-2 ring-indigo-200/70 dark:ring-[#8ab4f8]/25'
            : 'border-slate-300 dark:border-[#3c4043] hover:border-indigo-300 dark:hover:border-[#8ab4f8]/60'
        } ${disabled ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer'}`}
      >
        <span className="flex items-center gap-2 min-w-0 flex-1">
          {SelectedIcon ? (
            <SelectedIcon className="h-3.5 w-3.5 shrink-0 text-indigo-600 dark:text-[#8ab4f8]" />
          ) : null}
          <span
            className={`truncate font-bold ${
              selected ? 'text-slate-900 dark:text-[#e3e3e3]' : 'text-slate-400 dark:text-[#9aa0a6]'
            }`}
          >
            {selected ? toLatinDigits(selected.label) : placeholder}
          </span>
        </span>
        <ChevronDown
          className={`h-4 w-4 shrink-0 text-slate-400 dark:text-[#9aa0a6] transition ${
            isOpen ? 'rotate-180' : ''
          }`}
        />
      </button>

      {isOpen && !disabled && (
        <div className="absolute z-50 mt-1.5 w-full min-w-[200px] rounded-2xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] shadow-2xl overflow-hidden">
          {searchable && (
            <div className="p-2 border-b border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c]">
              <div className="relative">
                <Search className="h-3.5 w-3.5 text-slate-400 dark:text-[#9aa0a6] absolute top-1/2 -translate-y-1/2 start-2.5" />
                <input
                  autoFocus
                  type="text"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(toLatinDigits(e.target.value))}
                  placeholder={searchPlaceholder}
                  className="w-full ps-8 pe-7 py-1.5 text-xs font-semibold rounded-lg border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#9aa0a6] focus:outline-none focus:ring-2 focus:ring-indigo-400 dark:focus:ring-[#8ab4f8]"
                />
                {searchTerm && (
                  <button
                    type="button"
                    onClick={() => setSearchTerm('')}
                    className="absolute top-1/2 -translate-y-1/2 end-2 w-4 h-4 rounded-full bg-slate-200 dark:bg-[#323438] text-slate-600 dark:text-[#c4c7c5] flex items-center justify-center cursor-pointer"
                  >
                    <X className="h-2.5 w-2.5" />
                  </button>
                )}
              </div>
            </div>
          )}

          <div className="max-h-64 overflow-y-auto divide-y divide-slate-100 dark:divide-[#3c4043]/60">
            {filtered.length === 0 ? (
              <div className="p-4 text-center text-xs font-semibold text-slate-400 dark:text-[#9aa0a6]">
                لا توجد خيارات مطابقة.
              </div>
            ) : (
              filtered.map((opt) => {
                const isSelected = opt.value === value;
                const Icon = opt.icon;
                return (
                  <button
                    key={opt.value || '__empty__'}
                    type="button"
                    onClick={() => {
                      onChange(opt.value);
                      close();
                    }}
                    className={`w-full px-3 py-2.5 flex items-center justify-between gap-2 text-start transition cursor-pointer ${
                      isSelected
                        ? 'bg-indigo-50/90 dark:bg-[#8ab4f8]/15 text-indigo-900 dark:text-[#e3e3e3]'
                        : 'hover:bg-slate-50 dark:hover:bg-[#28292c] text-slate-800 dark:text-[#e3e3e3]'
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      {Icon ? (
                        <Icon className="h-3.5 w-3.5 shrink-0 text-indigo-600 dark:text-[#8ab4f8]" />
                      ) : null}
                      <span className="min-w-0">
                        <span className="block text-xs font-bold truncate">
                          {toLatinDigits(opt.label)}
                        </span>
                        {opt.hint ? (
                          <span className="block text-[10px] text-slate-500 dark:text-[#9aa0a6] truncate">
                            {toLatinDigits(opt.hint)}
                          </span>
                        ) : null}
                      </span>
                    </span>
                    <span className="flex items-center gap-1.5 shrink-0">
                      {opt.badgeText ? (
                        <span
                          className={`px-2 py-0.5 rounded-full border text-[10px] font-bold ${
                            opt.badgeClass ||
                            'bg-slate-100 dark:bg-[#28292c] border-slate-200 dark:border-[#3c4043] text-slate-600 dark:text-[#c4c7c5]'
                          }`}
                        >
                          {toLatinDigits(opt.badgeText)}
                        </span>
                      ) : null}
                      {isSelected && (
                        <Check className="h-3.5 w-3.5 text-indigo-600 dark:text-[#8ab4f8] shrink-0" />
                      )}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 2. SavedMonitorsMultiPicker (المراقَب — replaces القسم!)            */
/* ------------------------------------------------------------------ */

interface SavedMonitorsMultiPickerProps {
  monitors: SavedProductionSpeedMonitor[];
  selectedIds: string[];
  onChange: (ids: string[]) => void;
  onAddNew: () => void;
  onEditMonitor: (monitor: SavedProductionSpeedMonitor) => void;
  onDeleteMonitor: (monitor: SavedProductionSpeedMonitor) => void;
}

export const SavedMonitorsMultiPicker: React.FC<SavedMonitorsMultiPickerProps> = ({
  monitors,
  selectedIds,
  onChange,
  onAddNew,
  onEditMonitor,
  onDeleteMonitor
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const close = () => setIsOpen(false);
  usePopoverDismiss(isOpen, rootRef, close);

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectedMonitors = useMemo(
    () => monitors.filter((m) => selectedSet.has(m.id)),
    [monitors, selectedSet]
  );

  const toggleMonitor = (id: string) => {
    if (selectedSet.has(id)) {
      if (selectedIds.length <= 1) return; // Always keep at least 1 active monitor
      onChange(selectedIds.filter((x) => x !== id));
    } else {
      onChange([...selectedIds, id]);
    }
  };

  const primaryDeptMeta =
    selectedMonitors.length === 1
      ? SPEED_DEPARTMENT_MAP[selectedMonitors[0].department] || SPEED_DEPARTMENTS[0]
      : null;
  const PrimaryIcon = primaryDeptMeta?.icon || Gauge;

  const triggerText = useMemo(() => {
    if (selectedMonitors.length === 0) return 'اختر مراقبة...';
    if (selectedMonitors.length === 1) {
      const m = selectedMonitors[0];
      const deptLbl = SPEED_DEPARTMENT_MAP[m.department]?.label || m.department;
      return toLatinDigits(m.name || deptLbl);
    }
    return `مقارنة ${toLatinDigits(selectedMonitors.length)} مراقبات`;
  }, [selectedMonitors]);

  return (
    <div ref={rootRef} className="relative min-w-0">
      <span className="mb-1 block text-[11px] font-bold text-slate-500 dark:text-[#9aa0a6]">
        المراقَب
      </span>
      <button
        type="button"
        aria-expanded={isOpen}
        onClick={() => setIsOpen((prev) => !prev)}
        className={`w-full h-10 px-3 text-xs sm:text-sm rounded-xl border bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] flex items-center justify-between gap-2 text-start transition cursor-pointer ${
          isOpen
            ? 'border-indigo-500 dark:border-[#8ab4f8] ring-2 ring-indigo-200/70 dark:ring-[#8ab4f8]/25'
            : 'border-slate-300 dark:border-[#3c4043] hover:border-indigo-300 dark:hover:border-[#8ab4f8]/60'
        }`}
      >
        <span className="flex items-center gap-2 min-w-0 flex-1">
          <PrimaryIcon className="h-4 w-4 shrink-0 text-indigo-600 dark:text-[#8ab4f8]" />
          <span className="truncate font-bold">{triggerText}</span>
        </span>
        <span className="flex items-center gap-1.5 shrink-0">
          {selectedMonitors.length > 1 && (
            <span className="px-2 py-0.5 rounded-full bg-indigo-600 dark:bg-[#8ab4f8]/20 text-white dark:text-[#8ab4f8] text-[10px] font-mono font-black tabular-nums">
              {toLatinDigits(selectedMonitors.length)}
            </span>
          )}
          <ChevronDown
            className={`h-4 w-4 text-slate-400 dark:text-[#9aa0a6] transition ${
              isOpen ? 'rotate-180' : ''
            }`}
          />
        </span>
      </button>

      {isOpen && (
        <div className="absolute z-50 mt-1.5 w-full min-w-[290px] sm:min-w-[330px] rounded-2xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] shadow-2xl overflow-hidden">
          <div className="px-3 py-2 border-b border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold text-slate-600 dark:text-[#c4c7c5]">
              حدد مراقبة واحدة أو أكثر للمقارنة
            </span>
            {monitors.length > 1 && selectedIds.length < monitors.length && (
              <button
                type="button"
                onClick={() => onChange(monitors.map((m) => m.id))}
                className="text-[10px] font-black text-indigo-600 dark:text-[#8ab4f8] hover:underline cursor-pointer"
              >
                مقارنة الكل
              </button>
            )}
          </div>

          <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 dark:divide-[#3c4043]/60">
            {monitors.map((mon) => {
              const isSelected = selectedSet.has(mon.id);
              const meta = SPEED_DEPARTMENT_MAP[mon.department] || SPEED_DEPARTMENTS[0];
              const DeptIcon = meta.icon;
              const unitObj = SPEED_UNIT_OPTIONS.find((u) => u.key === mon.unit);
              const periodObj = SPEED_PERIOD_OPTIONS.find((p) => p.key === mon.period);

              return (
                <div
                  key={mon.id}
                  className={`px-3 py-2.5 flex items-center gap-2 transition ${
                    isSelected
                      ? 'bg-indigo-50/80 dark:bg-[#8ab4f8]/12'
                      : 'hover:bg-slate-50 dark:hover:bg-[#28292c]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => toggleMonitor(mon.id)}
                    className="flex items-center gap-2.5 min-w-0 flex-1 text-start cursor-pointer"
                  >
                    <span
                      className={`w-4 h-4 rounded-md border flex items-center justify-center shrink-0 transition ${
                        isSelected
                          ? 'bg-indigo-600 border-indigo-600 dark:bg-[#8ab4f8] dark:border-[#8ab4f8] text-white dark:text-[#131314]'
                          : 'bg-white dark:bg-[#28292c] border-slate-300 dark:border-[#3c4043]'
                      }`}
                    >
                      {isSelected && <Check className="w-3 h-3 stroke-[3]" />}
                    </span>
                    <span
                      className={`w-7 h-7 rounded-lg border flex items-center justify-center shrink-0 ${meta.badgeClass}`}
                    >
                      <DeptIcon className="h-3.5 w-3.5" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <span className="block text-xs font-black text-slate-900 dark:text-[#e3e3e3] truncate">
                        {toLatinDigits(mon.name || meta.label)}
                      </span>
                      <span className="block text-[10px] text-slate-500 dark:text-[#9aa0a6] truncate">
                        {meta.label}
                        {unitObj ? ` • ${unitObj.phrase}` : ''}
                        {periodObj ? ` • ${toLatinDigits(periodObj.label)}` : ''}
                      </span>
                    </div>
                  </button>

                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        close();
                        onEditMonitor(mon);
                      }}
                      title="تعديل المراقبة"
                      className="p-1.5 rounded-lg text-slate-500 dark:text-[#c4c7c5] hover:bg-slate-200/80 dark:hover:bg-[#323438] transition cursor-pointer"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteMonitor(mon);
                      }}
                      title="حذف المراقبة"
                      className="p-1.5 rounded-lg text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/50 transition cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="p-2 border-t border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c]">
            <button
              type="button"
              onClick={() => {
                close();
                onAddNew();
              }}
              className="w-full flex items-center justify-center gap-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 px-3 py-2 text-xs font-bold text-white shadow-xs transition cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>إضافة مراقبة جديدة</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

/* ------------------------------------------------------------------ */
/* 3. WorkerMultiPicker (الموظف / العامل — Searchable Multi-Select)    */
/* ------------------------------------------------------------------ */

interface WorkerMultiPickerProps {
  label?: string;
  workers: ProductionSpeedWorkerOption[];
  selectedKeys: string[];
  onChange: (keys: string[]) => void;
  disabled?: boolean;
  disabledHint?: string;
}

export const WorkerMultiPicker: React.FC<WorkerMultiPickerProps> = ({
  label = 'الموظف / العامل',
  workers,
  selectedKeys,
  onChange,
  disabled = false,
  disabledHint
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const close = () => {
    setIsOpen(false);
    setSearchTerm('');
  };
  usePopoverDismiss(isOpen, rootRef, close);

  const selectedSet = useMemo(() => new Set(selectedKeys), [selectedKeys]);

  const filteredWorkers = useMemo(() => {
    const term = toLatinDigits(searchTerm).trim().toLowerCase();
    if (!term) return workers;
    return workers.filter((w) =>
      toLatinDigits(
        [w.name, w.employee_code, w.role_hint, w.department_label].filter(Boolean).join(' ')
      )
        .toLowerCase()
        .includes(term)
    );
  }, [workers, searchTerm]);

  const selectedNames = useMemo(() => {
    const map = new Map(workers.map((w) => [w.key, w.name]));
    return selectedKeys.map((k) => map.get(k) || k.replace(/^name:/, ''));
  }, [workers, selectedKeys]);

  const toggleWorker = (key: string) => {
    if (selectedSet.has(key)) {
      onChange(selectedKeys.filter((k) => k !== key));
    } else {
      onChange([...selectedKeys, key]);
    }
  };

  const triggerSummary = useMemo(() => {
    if (disabled && disabledHint) return disabledHint;
    if (selectedKeys.length === 0) return 'كل الموظفين';
    if (selectedNames.length === 1) return selectedNames[0];
    return `${toLatinDigits(selectedNames.length)} موظفين محددين`;
  }, [disabled, disabledHint, selectedKeys.length, selectedNames]);

  return (
    <div ref={rootRef} className="relative min-w-0">
      {label ? (
        <span className="mb-1 block text-[11px] font-bold text-slate-500 dark:text-[#9aa0a6]">
          {label}
        </span>
      ) : null}
      <button
        type="button"
        disabled={disabled}
        aria-expanded={isOpen}
        onClick={() => {
          if (disabled) return;
          if (isOpen) close();
          else setIsOpen(true);
        }}
        className={`w-full h-10 px-3 text-xs sm:text-sm rounded-xl border bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] flex items-center justify-between gap-2 text-start transition ${
          isOpen
            ? 'border-indigo-500 dark:border-[#8ab4f8] ring-2 ring-indigo-200/70 dark:ring-[#8ab4f8]/25'
            : selectedKeys.length > 0
            ? 'border-indigo-400 dark:border-[#8ab4f8]/70 bg-indigo-50/40 dark:bg-[#8ab4f8]/10'
            : 'border-slate-300 dark:border-[#3c4043] hover:border-indigo-300 dark:hover:border-[#8ab4f8]/60'
        } ${disabled ? 'opacity-55 cursor-not-allowed' : 'cursor-pointer'}`}
      >
        <span className="flex items-center gap-2 min-w-0 flex-1">
          <Users
            className={`h-4 w-4 shrink-0 ${
              selectedKeys.length > 0
                ? 'text-indigo-600 dark:text-[#8ab4f8]'
                : 'text-slate-400 dark:text-[#9aa0a6]'
            }`}
          />
          <span
            className={`truncate font-bold ${
              disabled
                ? 'text-slate-400 dark:text-[#9aa0a6]'
                : selectedKeys.length > 0
                ? 'text-indigo-800 dark:text-[#8ab4f8]'
                : 'text-slate-700 dark:text-[#e3e3e3]'
            }`}
          >
            {triggerSummary}
          </span>
        </span>
        <span className="flex items-center gap-1.5 shrink-0">
          {selectedKeys.length > 0 && !disabled && (
            <span className="px-2 py-0.5 rounded-full bg-indigo-600 dark:bg-[#8ab4f8]/20 text-white dark:text-[#8ab4f8] text-[10px] font-mono font-black tabular-nums">
              {toLatinDigits(selectedKeys.length)}
            </span>
          )}
          <ChevronDown
            className={`h-4 w-4 text-slate-400 dark:text-[#9aa0a6] transition ${
              isOpen ? 'rotate-180' : ''
            }`}
          />
        </span>
      </button>

      {isOpen && !disabled && (
        <div className="absolute z-50 mt-1.5 w-full min-w-[290px] sm:min-w-[340px] rounded-2xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] shadow-2xl overflow-hidden">
          <div className="p-2.5 border-b border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] space-y-2">
            <div className="relative">
              <Search className="h-3.5 w-3.5 text-slate-400 dark:text-[#9aa0a6] absolute top-1/2 -translate-y-1/2 start-2.5" />
              <input
                ref={inputRef}
                autoFocus
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(toLatinDigits(e.target.value))}
                placeholder="ابحث بالاسم أو كود الموظف أو التخصص..."
                className="w-full ps-8 pe-7 py-1.5 text-xs font-semibold rounded-lg border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#9aa0a6] focus:outline-none focus:ring-2 focus:ring-indigo-400 dark:focus:ring-[#8ab4f8]"
              />
              {searchTerm && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchTerm('');
                    inputRef.current?.focus();
                  }}
                  className="absolute top-1/2 -translate-y-1/2 end-2 w-4 h-4 rounded-full bg-slate-200 dark:bg-[#323438] text-slate-600 dark:text-[#c4c7c5] flex items-center justify-center cursor-pointer"
                >
                  <X className="h-2.5 w-2.5" />
                </button>
              )}
            </div>

            <div className="flex items-center justify-between gap-2 text-[10px]">
              <span className="font-bold text-slate-500 dark:text-[#9aa0a6]">
                المحدد:{' '}
                <strong className="font-mono text-slate-800 dark:text-[#e3e3e3]">
                  {toLatinDigits(selectedKeys.length)}
                </strong>{' '}
                / <span className="font-mono">{toLatinDigits(workers.length)}</span>
              </span>
              <div className="flex items-center gap-1.5">
                {workers.length > 0 && selectedKeys.length < workers.length && (
                  <button
                    type="button"
                    onClick={() => onChange(filteredWorkers.map((w) => w.key))}
                    className="px-2 py-0.5 rounded-lg text-indigo-600 dark:text-[#8ab4f8] hover:bg-indigo-50 dark:hover:bg-[#8ab4f8]/15 font-black transition cursor-pointer"
                  >
                    تحديد الكل
                  </button>
                )}
                {selectedKeys.length > 0 && (
                  <button
                    type="button"
                    onClick={() => onChange([])}
                    className="px-2 py-0.5 rounded-lg text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 font-black transition cursor-pointer"
                  >
                    مسح التحديد
                  </button>
                )}
                <button
                  type="button"
                  onClick={close}
                  className="px-2.5 py-0.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 dark:bg-[#8ab4f8]/20 dark:hover:bg-[#8ab4f8]/30 text-white dark:text-[#8ab4f8] font-black transition cursor-pointer"
                >
                  تم
                </button>
              </div>
            </div>
          </div>

          <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 dark:divide-[#3c4043]/60">
            {filteredWorkers.length === 0 ? (
              <div className="p-5 text-center text-xs font-semibold text-slate-400 dark:text-[#9aa0a6]">
                لا يوجد موظفون مطابقون لبحثك.
              </div>
            ) : (
              filteredWorkers.map((w) => {
                const isSelected = selectedSet.has(w.key);
                const deptMeta = SPEED_DEPARTMENT_MAP[w.department];
                return (
                  <button
                    key={w.key}
                    type="button"
                    onClick={() => toggleWorker(w.key)}
                    className={`w-full px-3 py-2 flex items-center gap-2.5 text-start transition cursor-pointer ${
                      isSelected
                        ? 'bg-indigo-50/90 dark:bg-[#8ab4f8]/15'
                        : 'hover:bg-slate-50 dark:hover:bg-[#28292c]'
                    }`}
                  >
                    <span
                      className={`w-4 h-4 rounded-md border flex items-center justify-center shrink-0 transition ${
                        isSelected
                          ? 'bg-indigo-600 border-indigo-600 dark:bg-[#8ab4f8] dark:border-[#8ab4f8] text-white dark:text-[#131314]'
                          : 'bg-white dark:bg-[#28292c] border-slate-300 dark:border-[#3c4043]'
                      }`}
                    >
                      {isSelected && <Check className="w-3 h-3 stroke-[3]" />}
                    </span>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-xs font-bold text-slate-900 dark:text-[#e3e3e3] truncate">
                          {toLatinDigits(w.name)}
                        </span>
                        {w.employee_code ? (
                          <span
                            dir="ltr"
                            className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-[#323438] text-[10px] font-mono font-bold text-slate-600 dark:text-[#c4c7c5]"
                          >
                            {toLatinDigits(w.employee_code)}
                          </span>
                        ) : null}
                      </div>
                      <div className="mt-0.5 flex items-center gap-1.5 flex-wrap">
                        <span
                          className={`px-1.5 py-0.2 rounded-full border text-[10px] font-bold ${
                            deptMeta?.badgeClass ||
                            'bg-slate-100 dark:bg-[#28292c] border-slate-200 dark:border-[#3c4043] text-slate-600 dark:text-[#c4c7c5]'
                          }`}
                        >
                          {w.role_hint || w.department_label}
                        </span>
                      </div>
                    </div>

                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-mono font-bold tabular-nums shrink-0 ${
                        w.logged_entries_count > 0
                          ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60'
                          : 'bg-slate-100 dark:bg-[#28292c] text-slate-400 dark:text-[#9aa0a6]'
                      }`}
                      title="عدد الإدخالات المسجلة خلال الفترة"
                    >
                      {toLatinDigits(w.logged_entries_count)}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
};

/* ------------------------------------------------------------------ */
/* 4. StageTaskMultiPicker (المرحلة الفرعية — Conditional Multi-Select) */
/* ------------------------------------------------------------------ */

interface StageTaskMultiPickerProps {
  tasks: string[];
  selectedTasks: string[];
  onChange: (tasks: string[]) => void;
}

export const StageTaskMultiPicker: React.FC<StageTaskMultiPickerProps> = ({
  tasks,
  selectedTasks,
  onChange
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);

  const close = () => {
    setIsOpen(false);
    setSearchTerm('');
  };
  usePopoverDismiss(isOpen, rootRef, close);

  const selectedSet = useMemo(() => new Set(selectedTasks), [selectedTasks]);
  const filteredTasks = useMemo(() => {
    const term = toLatinDigits(searchTerm).trim().toLowerCase();
    if (!term) return tasks;
    return tasks.filter((t) => toLatinDigits(t).toLowerCase().includes(term));
  }, [tasks, searchTerm]);

  const toggleTask = (task: string) => {
    if (selectedSet.has(task)) {
      onChange(selectedTasks.filter((x) => x !== task));
    } else {
      onChange([...selectedTasks, task]);
    }
  };

  const triggerLabel =
    selectedTasks.length === 0
      ? 'كل المراحل الفرعية'
      : selectedTasks.length === 1
      ? selectedTasks[0]
      : `${toLatinDigits(selectedTasks.length)} مراحل محددة`;

  return (
    <div ref={rootRef} className="relative min-w-0">
      <span className="mb-1 block text-[11px] font-bold text-slate-500 dark:text-[#9aa0a6]">
        المرحلة الفرعية
      </span>
      <button
        type="button"
        aria-expanded={isOpen}
        onClick={() => setIsOpen((prev) => !prev)}
        className={`w-full h-10 px-3 text-xs sm:text-sm rounded-xl border bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] flex items-center justify-between gap-2 text-start transition cursor-pointer ${
          isOpen
            ? 'border-indigo-500 dark:border-[#8ab4f8] ring-2 ring-indigo-200/70 dark:ring-[#8ab4f8]/25'
            : selectedTasks.length > 0
            ? 'border-violet-400 dark:border-violet-400/70 bg-violet-50/40 dark:bg-violet-950/30'
            : 'border-slate-300 dark:border-[#3c4043] hover:border-indigo-300 dark:hover:border-[#8ab4f8]/60'
        }`}
      >
        <span className="flex items-center gap-2 min-w-0 flex-1">
          <Tag className="h-3.5 w-3.5 shrink-0 text-violet-600 dark:text-violet-400" />
          <span className="truncate font-bold">{triggerLabel}</span>
        </span>
        <span className="flex items-center gap-1.5 shrink-0">
          {selectedTasks.length > 0 && (
            <span className="px-2 py-0.5 rounded-full bg-violet-600 dark:bg-violet-500/30 text-white dark:text-violet-300 text-[10px] font-mono font-black tabular-nums">
              {toLatinDigits(selectedTasks.length)}
            </span>
          )}
          <ChevronDown
            className={`h-4 w-4 text-slate-400 dark:text-[#9aa0a6] transition ${
              isOpen ? 'rotate-180' : ''
            }`}
          />
        </span>
      </button>

      {isOpen && (
        <div className="absolute z-50 mt-1.5 w-full min-w-[240px] rounded-2xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] shadow-2xl overflow-hidden">
          <div className="p-2 border-b border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] space-y-2">
            {tasks.length > 6 && (
              <div className="relative">
                <Search className="h-3.5 w-3.5 text-slate-400 dark:text-[#9aa0a6] absolute top-1/2 -translate-y-1/2 start-2.5" />
                <input
                  autoFocus
                  type="text"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(toLatinDigits(e.target.value))}
                  placeholder="ابحث عن مرحلة فرعية..."
                  className="w-full ps-8 pe-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#9aa0a6] focus:outline-none focus:ring-2 focus:ring-indigo-400 dark:focus:ring-[#8ab4f8]"
                />
              </div>
            )}
            <div className="flex items-center justify-between gap-2 text-[10px]">
              <span className="font-bold text-slate-500 dark:text-[#9aa0a6]">
                المحدد: <strong className="font-mono">{toLatinDigits(selectedTasks.length)}</strong>
              </span>
              <div className="flex items-center gap-1.5">
                {selectedTasks.length > 0 && (
                  <button
                    type="button"
                    onClick={() => onChange([])}
                    className="px-2 py-0.5 rounded-lg text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 font-black cursor-pointer"
                  >
                    مسح التحديد
                  </button>
                )}
                <button
                  type="button"
                  onClick={close}
                  className="px-2.5 py-0.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 dark:bg-[#8ab4f8]/20 text-white dark:text-[#8ab4f8] font-black cursor-pointer"
                >
                  تم
                </button>
              </div>
            </div>
          </div>

          <div className="max-h-60 overflow-y-auto divide-y divide-slate-100 dark:divide-[#3c4043]/60">
            {filteredTasks.map((task) => {
              const isSelected = selectedSet.has(task);
              return (
                <button
                  key={task}
                  type="button"
                  onClick={() => toggleTask(task)}
                  className={`w-full px-3 py-2 flex items-center gap-2.5 text-start transition cursor-pointer ${
                    isSelected
                      ? 'bg-violet-50/90 dark:bg-violet-950/40'
                      : 'hover:bg-slate-50 dark:hover:bg-[#28292c]'
                  }`}
                >
                  <span
                    className={`w-4 h-4 rounded-md border flex items-center justify-center shrink-0 transition ${
                      isSelected
                        ? 'bg-violet-600 border-violet-600 dark:bg-violet-400 dark:border-violet-400 text-white dark:text-[#131314]'
                        : 'bg-white dark:bg-[#28292c] border-slate-300 dark:border-[#3c4043]'
                    }`}
                  >
                    {isSelected && <Check className="w-3 h-3 stroke-[3]" />}
                  </span>
                  <span className="text-xs font-bold text-slate-900 dark:text-[#e3e3e3] truncate">
                    {toLatinDigits(task)}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
