import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Bell,
  BellOff,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FileSpreadsheet,
  Loader2,
  PenLine,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Trash2,
  UserCheck,
  Users,
  X
} from 'lucide-react';
import { api } from '../api/client';
import { useApp } from '../context/AppContext';
import {
  AssemblyStageRecord,
  ColorSizeMatrix,
  FinishingDailyLogEntry,
  FinishingRecord,
  FinishingWorkerOption,
  GarmentPart,
  Model,
  getPartLabel
} from '../types';
import { toLatinDigits } from '../utils/latinDigits';
import { useModalBackHandler } from '../utils/mobileBackNav';
import { ZoomableImage } from './ZoomableImage';

export type DailyProductionStageKind = 'finishing' | 'ironing' | 'packing';

export type StageDailyProductionRecord = Pick<
  FinishingRecord,
  | 'id'
  | 'model_id'
  | 'model_code'
  | 'vendor_name'
  | 'entry_date'
  | 'actual_exit_date'
  | 'pieces_count'
  | 'daily_log_reminder_enabled'
  | 'logged_days_count'
  | 'total_logged_entries'
> & {
  part_type?: string;
  piece_label?: string;
  part_label?: string;
  routing_group_id?: number | null;
  routing_piece_id?: number | null;
};

export interface FinishingDailyProductionModalProps {
  record: StageDailyProductionRecord | FinishingRecord | AssemblyStageRecord;
  model: Model;
  canEdit: boolean;
  stageKind?: DailyProductionStageKind;
  onClose: () => void;
  onRecordPatched: (
    recordId: string,
    patch: {
      daily_log_reminder_enabled?: boolean;
      logged_days_count?: number;
      total_logged_entries?: number;
    }
  ) => void;
}

interface LocalProductionRow {
  localKey: string;
  employee_id: number | null;
  worker_name: string;
  color_name: string;
  size_name: string;
  quantity: number;
  is_quantity_manual: boolean;
  stage_task: string;
  notes: string;
}

const ALL_COLORS_LABEL = 'كل الألوان';
const ALL_SIZES_LABEL = 'كل المقاسات';
const ALL_COLOR_KEYS = new Set(['كل الألوان', 'كل الالوان', 'الكل', 'all', 'all colors', '*']);
const ALL_SIZE_KEYS = new Set(['كل المقاسات', 'الكل', 'all', 'all sizes', '*']);

const resolveAutoQuantityFromMatrix = (
  matrix: ColorSizeMatrix | null | undefined,
  colorName: string,
  sizeName: string
): number => {
  if (!matrix) return 0;
  const rawC = toLatinDigits(String(colorName || '')).trim();
  const rawS = toLatinDigits(String(sizeName || '')).trim();
  if (!rawC && !rawS) return 0;

  const normC = rawC.toLowerCase();
  const normS = rawS.toLowerCase();
  const isAllC = normC === '' || ALL_COLOR_KEYS.has(normC);
  const isAllS = normS === '' || ALL_SIZE_KEYS.has(normS);

  if (isAllC && isAllS) {
    return Math.max(0, Math.round(Number(matrix.batch_total || 0)));
  }

  const cells = matrix.cells || {};
  const colorTotals = matrix.color_totals || {};
  const sizeTotals = matrix.size_totals || {};

  const colorMap = new Map<string, string>();
  Object.keys(colorTotals).forEach((k) => colorMap.set(toLatinDigits(k).trim().toLowerCase(), k));
  Object.keys(cells).forEach((k) => {
    const lk = toLatinDigits(k).trim().toLowerCase();
    if (!colorMap.has(lk)) colorMap.set(lk, k);
  });
  const sizeMap = new Map<string, string>();
  Object.keys(sizeTotals).forEach((k) => sizeMap.set(toLatinDigits(k).trim().toLowerCase(), k));

  const matchedC = !isAllC ? colorMap.get(normC) : undefined;
  const matchedS = !isAllS ? sizeMap.get(normS) : undefined;

  if (!isAllC && isAllS) {
    return matchedC ? Math.max(0, Math.round(Number(colorTotals[matchedC] || 0))) : 0;
  }
  if (isAllC && !isAllS) {
    return matchedS ? Math.max(0, Math.round(Number(sizeTotals[matchedS] || 0))) : 0;
  }
  if (!matchedC) return 0;
  const rowCells = cells[matchedC] || {};
  if (matchedS && matchedS in rowCells) {
    return Math.max(0, Math.round(Number(rowCells[matchedS] || 0)));
  }
  for (const [k, v] of Object.entries(rowCells)) {
    if (toLatinDigits(k).trim().toLowerCase() === normS) {
      return Math.max(0, Math.round(Number(v || 0)));
    }
  }
  return 0;
};

const STAGE_COPY: Record<
  DailyProductionStageKind,
  {
    deptLabel: string;
    daysHeading: string;
    taskPlaceholder: string;
    emptySubtitle: string;
  }
> = {
  finishing: {
    deptLabel: 'التشطيب',
    daysHeading: 'ورقات الأيام منذ دخول التشطيب',
    taskPlaceholder: 'مثال: قص فتلة، زراير، نظافة...',
    emptySubtitle: 'أضف العمال الذين عملوا على هذه القطعة مع تحديد اللون والمقاس والعدد والمرحلة والملاحظات.'
  },
  ironing: {
    deptLabel: 'المكواة',
    daysHeading: 'ورقات الأيام منذ دخول المكواة',
    taskPlaceholder: 'مثال: كي بخار، فرد، ياقة، تلميع...',
    emptySubtitle: 'أضف العمال الذين عملوا على هذه القطعة بالمكواة مع تحديد اللون والمقاس والعدد والمرحلة.'
  },
  packing: {
    deptLabel: 'التعبئة والتغليف',
    daysHeading: 'ورقات الأيام منذ دخول التعبئة والتغليف',
    taskPlaceholder: 'مثال: تطبيق، تعبئة كيس، ليبل، كرتون...',
    emptySubtitle: 'أضف العمال الذين عملوا على التعبئة والتغليف مع تحديد اللون والمقاس والعدد والمرحلة.'
  }
};

type SaveStatus = 'idle' | 'dirty' | 'saving' | 'saved' | 'error';

const normalizeGarmentPart = (raw?: string | null): GarmentPart | undefined => {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return undefined;
  if (s === 'shirt' || s.includes('تيشرت') || s.includes('تيشيرت') || s.includes('قميص')) {
    return 'shirt';
  }
  if (s === 'pants' || s.includes('بنطلون') || s.includes('بنطال') || s.includes('شورت')) {
    return 'pants';
  }
  if (s === 'jacket' || s.includes('جاكيت') || s.includes('سويت') || s.includes('معطف')) {
    return 'jacket';
  }
  if (s === 'single' || s.includes('قطعة واحدة') || s.includes('كامل')) {
    return 'single';
  }
  return undefined;
};

const getLocalTodayIso = (): string => {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};

const getLocalYesterdayIso = (): string => {
  const dt = new Date();
  dt.setDate(dt.getDate() - 1);
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};

const buildDateSequence = (startIso: string, endIso: string): string[] => {
  const parseLocal = (iso: string): Date | null => {
    const clean = toLatinDigits(String(iso || '')).trim().slice(0, 10);
    const match = clean.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) return null;
    return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  };
  const s = parseLocal(startIso) || new Date();
  const e = parseLocal(endIso) || new Date();
  if (e < s) {
    return [startIso.slice(0, 10)];
  }
  const out: string[] = [];
  const cur = new Date(s.getFullYear(), s.getMonth(), s.getDate());
  let guard = 0;
  while (cur <= e && guard < 180) {
    const y = cur.getFullYear();
    const m = String(cur.getMonth() + 1).padStart(2, '0');
    const d = String(cur.getDate()).padStart(2, '0');
    out.push(`${y}-${m}-${d}`);
    cur.setDate(cur.getDate() + 1);
    guard += 1;
  }
  return out;
};

const getArabicWeekday = (isoDate: string): string => {
  const match = toLatinDigits(isoDate).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return '';
  const dt = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  try {
    return new Intl.DateTimeFormat('ar-EG', { weekday: 'long' }).format(dt);
  } catch {
    return '';
  }
};

const makeRowKey = (() => {
  let seq = 1;
  return () => `row-${Date.now()}-${seq++}`;
})();

const entryToLocalRow = (
  e: FinishingDailyLogEntry,
  matrix?: ColorSizeMatrix | null
): LocalProductionRow => {
  const isManual = Boolean(e.is_quantity_manual);
  const rawQty = Number(e.quantity ?? 0);
  const autoQty = resolveAutoQuantityFromMatrix(matrix, e.color_name || '', e.size_name || '');
  const resolvedQty =
    Number.isFinite(rawQty) && rawQty > 0
      ? Math.round(rawQty)
      : !isManual && autoQty > 0
        ? autoQty
        : 0;
  return {
    localKey: makeRowKey(),
    employee_id: e.employee_id ?? null,
    worker_name: e.worker_name || '',
    color_name: e.color_name || '',
    size_name: e.size_name || '',
    quantity: resolvedQty,
    is_quantity_manual: isManual,
    stage_task: e.stage_task || '',
    notes: e.notes || ''
  };
};

const createBlankRow = (): LocalProductionRow => ({
  localKey: makeRowKey(),
  employee_id: null,
  worker_name: '',
  color_name: '',
  size_name: '',
  quantity: 0,
  is_quantity_manual: false,
  stage_task: '',
  notes: ''
});

/* -------------------------------------------------------------------------- */
/* Custom Searchable Combobox (ZERO native <select>, Material Dark compliant) */
/* -------------------------------------------------------------------------- */

interface ComboboxOption {
  id: string;
  label: string;
  sublabel?: string;
  badge?: string;
  employeeId?: number | null;
}

interface CustomSearchComboboxProps {
  value: string;
  onChange: (value: string, matchedOption?: ComboboxOption | null) => void;
  options: ComboboxOption[];
  placeholder: string;
  disabled?: boolean;
  inputRef?: React.Ref<HTMLInputElement>;
  allowFreeText?: boolean;
  freeTextPrefix?: string;
  emptyOptionsText?: string;
  isWorkerMatched?: boolean;
}

const CustomSearchCombobox: React.FC<CustomSearchComboboxProps> = ({
  value,
  onChange,
  options,
  placeholder,
  disabled = false,
  inputRef,
  allowFreeText = true,
  freeTextPrefix = 'تسجيل يدوياً:',
  emptyOptionsText = 'لا توجد خيارات مطابقة',
  isWorkerMatched = false
}) => {
  const [open, setOpen] = useState(false);
  const [highlightIndex, setHighlightIndex] = useState(0);
  const [menuStyle, setMenuStyle] = useState<React.CSSProperties>({});
  const containerRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const normalizedQuery = toLatinDigits(value || '').trim().toLowerCase();

  const filteredOptions = useMemo(() => {
    if (!normalizedQuery) return options;
    return options.filter((opt) => {
      const hay = toLatinDigits(
        `${opt.label} ${opt.sublabel || ''} ${opt.badge || ''}`
      ).toLowerCase();
      return hay.includes(normalizedQuery);
    });
  }, [options, normalizedQuery]);

  const exactMatchExists = useMemo(() => {
    if (!normalizedQuery) return true;
    return options.some(
      (opt) => toLatinDigits(opt.label).trim().toLowerCase() === normalizedQuery
    );
  }, [options, normalizedQuery]);

  const showFreeTextOption =
    allowFreeText && Boolean(value.trim()) && !exactMatchExists;

  const updateMenuPosition = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    const estimatedHeight = 230;
    const openUpward = spaceBelow < estimatedHeight && rect.top > spaceBelow;
    setMenuStyle({
      position: 'fixed',
      left: Math.max(8, Math.min(rect.left, window.innerWidth - Math.max(rect.width, 220) - 8)),
      width: Math.max(rect.width, 220),
      maxHeight: 230,
      zIndex: 90,
      ...(openUpward
        ? { bottom: window.innerHeight - rect.top + 4 }
        : { top: rect.bottom + 4 })
    });
  }, []);

  useEffect(() => {
    if (!open) return;
    updateMenuPosition();
    const onResizeOrScroll = (e: Event) => {
      if (menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) {
        return;
      }
      updateMenuPosition();
    };
    const onClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        containerRef.current &&
        !containerRef.current.contains(target) &&
        (!menuRef.current || !menuRef.current.contains(target))
      ) {
        setOpen(false);
      }
    };
    window.addEventListener('resize', onResizeOrScroll);
    window.addEventListener('scroll', onResizeOrScroll, true);
    document.addEventListener('mousedown', onClickOutside);
    return () => {
      window.removeEventListener('resize', onResizeOrScroll);
      window.removeEventListener('scroll', onResizeOrScroll, true);
      document.removeEventListener('mousedown', onClickOutside);
    };
  }, [open, updateMenuPosition]);

  useEffect(() => {
    setHighlightIndex(0);
  }, [normalizedQuery, open]);

  const totalItems = filteredOptions.length + (showFreeTextOption ? 1 : 0);

  const selectOption = (opt: ComboboxOption) => {
    onChange(opt.label, opt);
    setOpen(false);
  };

  const selectFreeText = () => {
    onChange(value.trim(), null);
    setOpen(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (disabled) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!open) {
        setOpen(true);
        return;
      }
      if (totalItems > 0) {
        setHighlightIndex((prev) => (prev + 1) % totalItems);
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (open && totalItems > 0) {
        setHighlightIndex((prev) => (prev - 1 + totalItems) % totalItems);
      }
    } else if (e.key === 'Enter') {
      if (!open) return;
      e.preventDefault();
      if (highlightIndex < filteredOptions.length) {
        selectOption(filteredOptions[highlightIndex]);
      } else if (showFreeTextOption) {
        selectFreeText();
      } else {
        setOpen(false);
      }
    } else if (e.key === 'Escape') {
      setOpen(false);
    }
  };

  return (
    <div ref={containerRef} className="relative w-full">
      <div className="relative flex items-center">
        <input
          ref={inputRef}
          type="text"
          disabled={disabled}
          value={value}
          onFocus={() => {
            if (!disabled) setOpen(true);
          }}
          onChange={(e) => {
            const nextVal = e.target.value;
            const exact = options.find(
              (o) =>
                toLatinDigits(o.label).trim().toLowerCase() ===
                toLatinDigits(nextVal).trim().toLowerCase()
            );
            onChange(nextVal, exact || null);
            if (!open) setOpen(true);
          }}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          className={`w-full ps-2.5 pe-7 py-2 rounded-xl border text-xs font-bold transition outline-none ${
            disabled
              ? 'bg-slate-50 dark:bg-[#28292c]/60 border-slate-200 dark:border-[#3c4043] text-slate-500 dark:text-[#9aa0a6] cursor-not-allowed'
              : 'bg-white dark:bg-[#28292c] border-slate-300 dark:border-[#3c4043] text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#9aa0a6] focus:border-indigo-500 dark:focus:border-[#8ab4f8] focus:ring-2 focus:ring-indigo-500/20 dark:focus:ring-[#8ab4f8]/20'
          }`}
        />
        {!disabled && (
          <button
            type="button"
            tabIndex={-1}
            onClick={() => setOpen((v) => !v)}
            className="absolute end-1.5 top-1/2 -translate-y-1/2 p-1 rounded-lg text-slate-400 dark:text-[#9aa0a6] hover:text-slate-700 dark:hover:text-[#e3e3e3] cursor-pointer"
            aria-label="عرض الخيارات"
          >
            {isWorkerMatched ? (
              <UserCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <ChevronDown
                className={`w-3.5 h-3.5 transition-transform ${open ? 'rotate-180' : ''}`}
              />
            )}
          </button>
        )}
      </div>

      {open && !disabled && (
        <div
          ref={menuRef}
          style={menuStyle}
          className="overflow-y-auto rounded-xl bg-white dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] shadow-xl py-1"
        >
          {filteredOptions.length > 0 ? (
            filteredOptions.map((opt, idx) => {
              const isSelected =
                toLatinDigits(opt.label).trim().toLowerCase() === normalizedQuery &&
                normalizedQuery !== '';
              const isHighlighted = idx === highlightIndex;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    selectOption(opt);
                  }}
                  onMouseEnter={() => setHighlightIndex(idx)}
                  className={`w-full text-start px-3 py-2 text-xs flex items-center justify-between gap-2 transition cursor-pointer ${
                    isHighlighted
                      ? 'bg-indigo-50 dark:bg-[#323438] text-indigo-800 dark:text-[#8ab4f8]'
                      : 'text-slate-800 dark:text-[#e3e3e3] hover:bg-slate-50 dark:hover:bg-[#323438]'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="font-extrabold truncate flex items-center gap-1.5">
                      <span>{toLatinDigits(opt.label)}</span>
                      {isSelected && (
                        <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                      )}
                    </div>
                    {opt.sublabel && (
                      <div className="text-[10px] font-semibold text-slate-500 dark:text-[#9aa0a6] truncate">
                        {toLatinDigits(opt.sublabel)}
                      </div>
                    )}
                  </div>
                  {opt.badge && (
                    <span className="shrink-0 px-1.5 py-0.5 rounded-md text-[10px] font-mono font-bold bg-slate-100 dark:bg-[#1e1f20] text-slate-600 dark:text-[#c4c7c5] border border-slate-200 dark:border-[#3c4043] tabular-nums">
                      {toLatinDigits(opt.badge)}
                    </span>
                  )}
                </button>
              );
            })
          ) : !showFreeTextOption ? (
            <div className="px-3 py-2.5 text-[11px] font-semibold text-slate-500 dark:text-[#9aa0a6] text-center">
              {emptyOptionsText}
            </div>
          ) : null}

          {showFreeTextOption && (
            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                selectFreeText();
              }}
              onMouseEnter={() => setHighlightIndex(filteredOptions.length)}
              className={`w-full text-start px-3 py-2 text-xs font-extrabold flex items-center gap-2 border-t border-slate-100 dark:border-[#3c4043] transition cursor-pointer ${
                highlightIndex === filteredOptions.length
                  ? 'bg-indigo-50 dark:bg-[#323438] text-indigo-700 dark:text-[#8ab4f8]'
                  : 'text-indigo-700 dark:text-[#8ab4f8] hover:bg-slate-50 dark:hover:bg-[#323438]'
              }`}
            >
              <PenLine className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">
                ✍️ {freeTextPrefix} {toLatinDigits(value.trim())}
              </span>
            </button>
          )}
        </div>
      )}
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* Main Modal Component                                                       */
/* -------------------------------------------------------------------------- */

export const FinishingDailyProductionModal: React.FC<FinishingDailyProductionModalProps> = ({
  record,
  model,
  canEdit,
  stageKind = 'finishing',
  onClose,
  onRecordPatched
}) => {
  const { getModelColorList, getModelSizeList, addFlashMessage } = useApp();
  const stageCopy = STAGE_COPY[stageKind] || STAGE_COPY.finishing;
  const isAssemblyStage = stageKind === 'ironing' || stageKind === 'packing';

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [workers, setWorkers] = useState<FinishingWorkerOption[]>([]);
  const [colorSizeMatrix, setColorSizeMatrix] = useState<ColorSizeMatrix | null>(null);
  const [availableDates, setAvailableDates] = useState<string[]>([]);
  const [daysMap, setDaysMap] = useState<Record<string, LocalProductionRow[]>>({});
  const [selectedDate, setSelectedDate] = useState<string>('');
  const [reminderEnabled, setReminderEnabled] = useState<boolean>(
    record.daily_log_reminder_enabled !== false
  );
  const [togglingReminder, setTogglingReminder] = useState(false);

  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle');
  const [saveErrorText, setSaveErrorText] = useState('');
  const [closingAndSaving, setClosingAndSaving] = useState(false);

  const daysMapRef = useRef<Record<string, LocalProductionRow[]>>({});
  daysMapRef.current = daysMap;
  const matrixRef = useRef<ColorSizeMatrix | null>(null);
  matrixRef.current = colorSizeMatrix;

  const dirtyDatesRef = useRef<Set<string>>(new Set());
  const debounceTimerRef = useRef<number | null>(null);
  const inFlightSavesRef = useRef<Map<string, Promise<boolean>>>(new Map());
  const daysNavRef = useRef<HTMLDivElement>(null);
  const activeTabBtnRef = useRef<HTMLButtonElement | null>(null);
  const lastAddedRowKeyRef = useRef<string | null>(null);
  const workerInputRefs = useRef<Map<string, HTMLInputElement | null>>(new Map());

  const todayIso = useMemo(() => getLocalTodayIso(), []);
  const yesterdayIso = useMemo(() => getLocalYesterdayIso(), []);

  const recPieceLabel =
    (record as any).piece_label || (record as any).part_label || '';
  const normalizedPart = useMemo(
    () =>
      stageKind === 'packing'
        ? undefined
        : normalizeGarmentPart(record.part_type) || normalizeGarmentPart(recPieceLabel),
    [stageKind, record.part_type, recPieceLabel]
  );

  const pieceLabel =
    stageKind === 'packing'
      ? recPieceLabel || 'الموديل بالكامل'
      : recPieceLabel ||
        (normalizedPart ? getPartLabel(normalizedPart) : String(record.part_type || 'قطعة'));

  // Model Colors & Sizes options (include "كل الألوان" and "كل المقاسات" + matrix colors/sizes)
  const colorOptions: ComboboxOption[] = useMemo(() => {
    const byPart = normalizedPart ? getModelColorList(model.id, normalizedPart) : [];
    const list = [
      ALL_COLORS_LABEL,
      ...(colorSizeMatrix?.colors || []),
      ...(byPart.length > 0 ? byPart : getModelColorList(model.id))
    ];
    const seen = new Set<string>();
    const opts: ComboboxOption[] = [];
    list.forEach((col) => {
      const clean = String(col || '').trim();
      if (!clean) return;
      const key = toLatinDigits(clean).toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      const totalForColor =
        clean === ALL_COLORS_LABEL
          ? colorSizeMatrix?.batch_total
          : colorSizeMatrix?.color_totals?.[clean];
      opts.push({
        id: `col-${clean}`,
        label: clean,
        badge:
          totalForColor && totalForColor > 0
            ? `${toLatinDigits(totalForColor.toLocaleString('en-US'))} ق`
            : undefined
      });
    });
    return opts;
  }, [getModelColorList, model.id, normalizedPart, colorSizeMatrix]);

  const sizeOptions: ComboboxOption[] = useMemo(() => {
    const rawSizes = getModelSizeList(model.id);
    const merged = [ALL_SIZES_LABEL, ...(colorSizeMatrix?.sizes || []), ...rawSizes];
    const seen = new Set<string>();
    const opts: ComboboxOption[] = [];
    merged.forEach((sz) => {
      const clean = String(sz || '').trim();
      if (!clean) return;
      const key = toLatinDigits(clean).toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      const totalForSize =
        clean === ALL_SIZES_LABEL
          ? colorSizeMatrix?.batch_total
          : colorSizeMatrix?.size_totals?.[clean];
      opts.push({
        id: `sz-${clean}`,
        label: clean,
        badge:
          totalForSize && totalForSize > 0
            ? `${toLatinDigits(totalForSize.toLocaleString('en-US'))} ق`
            : undefined
      });
    });
    return opts;
  }, [getModelSizeList, model.id, colorSizeMatrix]);

  const workerOptions: ComboboxOption[] = useMemo(
    () =>
      workers.map((w) => ({
        id: `emp-${w.id}`,
        label: w.name,
        sublabel: [w.job_title, w.department_label].filter(Boolean).join(' • '),
        badge: w.employee_code || undefined,
        employeeId: w.id
      })),
    [workers]
  );

  const loadInitialData = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const [logsRes, workersRes] = await Promise.all([
        isAssemblyStage
          ? api.getAssemblyDailyLogs(record.id)
          : api.getFinishingDailyLogs(record.id),
        (isAssemblyStage
          ? api.getAssemblyWorkers(stageKind === 'ironing' ? 'ironing' : 'packing')
          : api.getFinishingWorkers()
        ).catch(() => [] as FinishingWorkerOption[])
      ]);

      const matrix = logsRes.color_size_matrix || null;
      setColorSizeMatrix(matrix);
      matrixRef.current = matrix;

      const startIso =
        logsRes.entry_date || record.entry_date || todayIso;
      const endIso =
        logsRes.end_date || record.actual_exit_date || todayIso;
      const dates =
        Array.isArray(logsRes.available_dates) && logsRes.available_dates.length > 0
          ? logsRes.available_dates
          : buildDateSequence(startIso, endIso);

      const convertedDays: Record<string, LocalProductionRow[]> = {};
      dates.forEach((d) => {
        const rawList = logsRes.days?.[d] || [];
        convertedDays[d] = rawList.map((entry) => entryToLocalRow(entry, matrix));
      });
      // Also preserve any dates present in logsRes.days outside range just in case
      Object.entries(logsRes.days || {}).forEach(([d, list]) => {
        if (!convertedDays[d]) {
          convertedDays[d] = (list || []).map((entry) => entryToLocalRow(entry, matrix));
        }
      });

      setWorkers(Array.isArray(workersRes) ? workersRes : []);
      setAvailableDates(dates);
      setDaysMap(convertedDays);
      daysMapRef.current = convertedDays;
      setReminderEnabled(Boolean(logsRes.daily_log_reminder_enabled));

      // Default to today if available, otherwise the latest date in sequence
      const defaultDate = dates.includes(todayIso) ? todayIso : dates[dates.length - 1] || todayIso;
      setSelectedDate(defaultDate);
      setSaveStatus('idle');
    } catch (err: any) {
      setLoadError(err?.message || 'تعذر تحميل سجل الإنتاج اليومي. يرجى المحاولة مرة أخرى.');
    } finally {
      setLoading(false);
    }
  }, [isAssemblyStage, stageKind, record.id, record.entry_date, record.actual_exit_date, todayIso]);

  useEffect(() => {
    loadInitialData();
  }, [loadInitialData]);

  // Auto-scroll active day tab into view when selectedDate changes
  useEffect(() => {
    if (activeTabBtnRef.current) {
      activeTabBtnRef.current.scrollIntoView({
        behavior: 'smooth',
        inline: 'center',
        block: 'nearest'
      });
    }
  }, [selectedDate, loading]);

  // Focus newly added row's worker input
  useEffect(() => {
    const key = lastAddedRowKeyRef.current;
    if (!key) return;
    const input = workerInputRefs.current.get(key);
    if (input) {
      input.focus();
      lastAddedRowKeyRef.current = null;
    }
  });

  // Core save function for a specific date (never refreshes full app state!)
  const saveDateNow = useCallback(
    async (workDate: string): Promise<boolean> => {
      if (!canEdit || !workDate) return true;
      dirtyDatesRef.current.delete(workDate);
      const rowsSnapshot = daysMapRef.current[workDate] || [];
      const payload = rowsSnapshot
        .map((r) => ({
          employee_id: r.employee_id ?? null,
          worker_name: r.worker_name.trim(),
          color_name: r.color_name.trim(),
          size_name: r.size_name.trim(),
          quantity: Math.max(0, Math.round(Number(r.quantity) || 0)),
          is_quantity_manual: Boolean(r.is_quantity_manual),
          stage_task: r.stage_task.trim(),
          notes: r.notes.trim()
        }))
        .filter((r) => r.worker_name.length > 0);

      setSaveStatus('saving');
      setSaveErrorText('');

      const saveCall = isAssemblyStage
        ? api.saveAssemblyDailyLogs(record.id, workDate, payload)
        : api.saveFinishingDailyLogs(record.id, workDate, payload);

      const promise = saveCall
        .then((res) => {
          onRecordPatched(record.id, {
            logged_days_count: res.logged_days_count,
            total_logged_entries: res.total_logged_entries
          });
          if (dirtyDatesRef.current.size === 0) {
            setSaveStatus('saved');
          }
          return true;
        })
        .catch((err: any) => {
          dirtyDatesRef.current.add(workDate);
          setSaveStatus('error');
          setSaveErrorText(err?.message || 'تعذر الحفظ');
          return false;
        })
        .finally(() => {
          inFlightSavesRef.current.delete(workDate);
        });

      inFlightSavesRef.current.set(workDate, promise);
      return promise;
    },
    [canEdit, isAssemblyStage, record.id, onRecordPatched]
  );

  const flushAllPendingSaves = useCallback(async (): Promise<boolean> => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    const datesToFlush = Array.from(dirtyDatesRef.current);
    const results: boolean[] = [];
    for (const d of datesToFlush) {
      results.push(await saveDateNow(d));
    }
    const inFlight = Array.from(inFlightSavesRef.current.values());
    if (inFlight.length > 0) {
      const flightRes = await Promise.all(inFlight);
      results.push(...flightRes);
    }
    return results.every(Boolean);
  }, [saveDateNow]);

  const scheduleAutoSave = useCallback(
    (workDate: string) => {
      if (!canEdit || !workDate) return;
      dirtyDatesRef.current.add(workDate);
      setSaveStatus('dirty');
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
      }
      debounceTimerRef.current = window.setTimeout(() => {
        debounceTimerRef.current = null;
        const dates = Array.from(dirtyDatesRef.current);
        dates.forEach((d) => {
          void saveDateNow(d);
        });
      }, 600);
    },
    [canEdit, saveDateNow]
  );

  // Cleanup timer on unmount
  useEffect(() => {
    return () => {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
      }
    };
  }, []);

  const handleClose = useCallback(async () => {
    if (!canEdit) {
      onClose();
      return;
    }
    if (dirtyDatesRef.current.size > 0 || inFlightSavesRef.current.size > 0) {
      setClosingAndSaving(true);
      await flushAllPendingSaves();
      setClosingAndSaving(false);
    }
    onClose();
  }, [canEdit, flushAllPendingSaves, onClose]);

  useModalBackHandler(true, () => {
    void handleClose();
  });

  const handleSelectDate = (nextDate: string) => {
    if (!nextDate || nextDate === selectedDate) return;
    // Flush current day's pending save in background before switching instantaneously
    if (selectedDate && dirtyDatesRef.current.has(selectedDate)) {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      void saveDateNow(selectedDate);
    }
    setSelectedDate(nextDate);
  };

  const selectedDateIndex = availableDates.indexOf(selectedDate);
  const canGoPrevDay = selectedDateIndex > 0;
  const canGoNextDay =
    selectedDateIndex >= 0 && selectedDateIndex < availableDates.length - 1;

  const activeRows = daysMap[selectedDate] || [];

  const updateRow = (
    localKey: string,
    patch: Partial<Omit<LocalProductionRow, 'localKey'>>
  ) => {
    if (!canEdit || !selectedDate) return;
    setDaysMap((prev) => {
      const current = prev[selectedDate] || [];
      const next = current.map((row) => {
        if (row.localKey !== localKey) return row;
        const merged: LocalProductionRow = { ...row, ...patch };
        // Auto-calculate quantity in 0ms whenever color or size changes & user hasn't manually overridden it
        if (
          ('color_name' in patch || 'size_name' in patch) &&
          !('quantity' in patch) &&
          !merged.is_quantity_manual
        ) {
          merged.quantity = resolveAutoQuantityFromMatrix(
            matrixRef.current,
            merged.color_name,
            merged.size_name
          );
        }
        return merged;
      });
      const updatedMap = { ...prev, [selectedDate]: next };
      daysMapRef.current = updatedMap;
      return updatedMap;
    });
    scheduleAutoSave(selectedDate);
  };

  const resetRowQuantityToAuto = (localKey: string) => {
    if (!canEdit || !selectedDate) return;
    setDaysMap((prev) => {
      const current = prev[selectedDate] || [];
      const next = current.map((row) => {
        if (row.localKey !== localKey) return row;
        const autoQty = resolveAutoQuantityFromMatrix(
          matrixRef.current,
          row.color_name,
          row.size_name
        );
        return {
          ...row,
          quantity: autoQty,
          is_quantity_manual: false
        };
      });
      const updatedMap = { ...prev, [selectedDate]: next };
      daysMapRef.current = updatedMap;
      return updatedMap;
    });
    scheduleAutoSave(selectedDate);
  };

  const addRow = () => {
    if (!canEdit || !selectedDate) return;
    const newRow = createBlankRow();
    lastAddedRowKeyRef.current = newRow.localKey;
    setDaysMap((prev) => {
      const current = prev[selectedDate] || [];
      const updatedMap = { ...prev, [selectedDate]: [...current, newRow] };
      daysMapRef.current = updatedMap;
      return updatedMap;
    });
  };

  const deleteRow = (localKey: string) => {
    if (!canEdit || !selectedDate) return;
    setDaysMap((prev) => {
      const current = prev[selectedDate] || [];
      const next = current.filter((row) => row.localKey !== localKey);
      const updatedMap = { ...prev, [selectedDate]: next };
      daysMapRef.current = updatedMap;
      return updatedMap;
    });
    scheduleAutoSave(selectedDate);
  };

  const handleToggleReminder = async () => {
    if (!canEdit || togglingReminder) return;
    setTogglingReminder(true);
    const optimistic = !reminderEnabled;
    setReminderEnabled(optimistic);
    try {
      const res = isAssemblyStage
        ? await api.toggleAssemblyDailyReminder(record.id, optimistic)
        : await api.toggleFinishingDailyReminder(record.id, optimistic);
      setReminderEnabled(Boolean(res.daily_log_reminder_enabled));
      onRecordPatched(record.id, {
        daily_log_reminder_enabled: Boolean(res.daily_log_reminder_enabled)
      });
    } catch (err: any) {
      setReminderEnabled(!optimistic);
      addFlashMessage(err?.message || 'تعذر تغيير حالة التذكير اليومي', 'danger');
    } finally {
      setTogglingReminder(false);
    }
  };

  const loggedDaysTotal = useMemo(() => {
    return Object.values(daysMap).filter((rows) =>
      rows.some((r) => r.worker_name.trim().length > 0)
    ).length;
  }, [daysMap]);

  const activeDayFilledCount = useMemo(
    () => activeRows.filter((r) => r.worker_name.trim().length > 0).length,
    [activeRows]
  );

  const activeDayTotalPieces = useMemo(
    () =>
      activeRows.reduce(
        (sum, r) => (r.worker_name.trim().length > 0 ? sum + Math.max(0, Number(r.quantity) || 0) : sum),
        0
      ),
    [activeRows]
  );

  return (
    <div
      className="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4"
      onClick={() => {
        void handleClose();
      }}
    >
      <div
        className="bg-white dark:bg-[#1e1f20] rounded-2xl w-[97vw] sm:w-full max-w-6xl max-h-[92vh] flex flex-col shadow-2xl border border-slate-200 dark:border-[#3c4043] overflow-hidden animate-in fade-in zoom-in-95"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="p-4 sm:p-5 border-b border-slate-200 dark:border-[#3c4043] flex flex-col lg:flex-row lg:items-center justify-between gap-3 bg-white dark:bg-[#1e1f20]">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-12 h-12 rounded-xl border border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] p-1 shrink-0 flex items-center justify-center overflow-hidden">
              <ZoomableImage
                src={model.image}
                alt={model.model_code}
                downloadName={`${model.model_code}.jpg`}
                className="w-full h-full object-contain"
              />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-black text-base sm:text-lg text-slate-900 dark:text-[#e3e3e3] truncate">
                  تسجيل الإنتاج اليومي ({stageCopy.deptLabel}) — موديل {toLatinDigits(model.model_code)}
                </h3>
                <span className="px-2.5 py-0.5 rounded-full text-[11px] font-black bg-indigo-50 dark:bg-[#28292c] text-indigo-700 dark:text-[#8ab4f8] border border-indigo-200 dark:border-[#3c4043]">
                  {pieceLabel}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-semibold text-slate-600 dark:text-[#9aa0a6] mt-0.5">
                <span>
                  الجهة:{' '}
                  <strong className="text-slate-800 dark:text-[#e3e3e3]">
                    {record.vendor_name || '—'}
                  </strong>
                </span>
                <span>•</span>
                <span className="tabular-nums">
                  العدد المسلم:{' '}
                  <strong className="text-indigo-700 dark:text-[#8ab4f8] font-black">
                    {toLatinDigits(Number(record.pieces_count || 0).toLocaleString('en-US'))} قطعة
                  </strong>
                </span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {/* Compact Bell Toggle */}
            <button
              type="button"
              disabled={!canEdit || togglingReminder}
              onClick={handleToggleReminder}
              title="تفعيل أو إيقاف إشعارات التذكير اليومي لتسجيل الإنتاج لهذا الموديل"
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-extrabold border transition ${
                canEdit ? 'cursor-pointer' : 'opacity-60 cursor-not-allowed'
              } ${
                reminderEnabled
                  ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800/60 hover:bg-amber-100 dark:hover:bg-amber-900/40'
                  : 'bg-slate-100 dark:bg-[#28292c] text-slate-600 dark:text-[#9aa0a6] border-slate-200 dark:border-[#3c4043] hover:bg-slate-200 dark:hover:bg-[#323438]'
              }`}
            >
              {togglingReminder ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : reminderEnabled ? (
                <Bell className="w-3.5 h-3.5" />
              ) : (
                <BellOff className="w-3.5 h-3.5" />
              )}
              <span>{reminderEnabled ? 'التذكير اليومي مفعّل' : 'التذكير اليومي متوقف'}</span>
            </button>

            {/* Live Auto-Save Status Pill */}
            {canEdit && (
              <div>
                {saveStatus === 'saving' && (
                  <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-extrabold bg-indigo-50 dark:bg-[#28292c] text-indigo-700 dark:text-[#8ab4f8] border border-indigo-200 dark:border-[#3c4043]">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>جاري الحفظ...</span>
                  </span>
                )}
                {saveStatus === 'dirty' && (
                  <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-extrabold bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60">
                    <span>⏳ جاري الحفظ...</span>
                  </span>
                )}
                {(saveStatus === 'saved' || saveStatus === 'idle') && !loading && (
                  <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-extrabold bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60">
                    <Check className="w-3.5 h-3.5" />
                    <span>محفوظ تلقائياً</span>
                  </span>
                )}
                {saveStatus === 'error' && (
                  <button
                    type="button"
                    onClick={() => {
                      void flushAllPendingSaves();
                    }}
                    title={saveErrorText || 'اضغط لإعادة المحاولة'}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-extrabold bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60 hover:bg-rose-100 dark:hover:bg-rose-900/50 transition cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>تعذر الحفظ - إعادة المحاولة</span>
                  </button>
                )}
              </div>
            )}

            <button
              type="button"
              onClick={() => {
                void handleClose();
              }}
              className="w-8 h-8 rounded-full bg-slate-100 dark:bg-[#28292c] text-slate-500 dark:text-[#9aa0a6] hover:bg-slate-200 dark:hover:bg-[#323438] hover:text-slate-700 dark:hover:text-[#e3e3e3] flex items-center justify-center cursor-pointer transition"
              aria-label="إغلاق"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Day-Sheets Navigator Bar */}
        <div className="px-4 py-3 bg-slate-50 dark:bg-[#131314] border-b border-slate-200 dark:border-[#3c4043] space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 text-xs font-black text-slate-700 dark:text-[#e3e3e3]">
              <FileSpreadsheet className="w-4 h-4 text-indigo-600 dark:text-[#8ab4f8]" />
              <span>{stageCopy.daysHeading} ({toLatinDigits(availableDates.length)} يوم)</span>
              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-black bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60 tabular-nums">
                إجمالي اليوم: {toLatinDigits(activeDayTotalPieces.toLocaleString('en-US'))} قطعة
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={!canGoPrevDay}
                onClick={() => canGoPrevDay && handleSelectDate(availableDates[selectedDateIndex - 1])}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-white dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] text-slate-700 dark:text-[#e3e3e3] hover:bg-slate-100 dark:hover:bg-[#323438] disabled:opacity-40 disabled:cursor-not-allowed text-[11px] font-extrabold transition cursor-pointer"
              >
                <ChevronRight className="w-3.5 h-3.5" />
                <span>اليوم السابق</span>
              </button>
              <button
                type="button"
                disabled={!canGoNextDay}
                onClick={() => canGoNextDay && handleSelectDate(availableDates[selectedDateIndex + 1])}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-white dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] text-slate-700 dark:text-[#e3e3e3] hover:bg-slate-100 dark:hover:bg-[#323438] disabled:opacity-40 disabled:cursor-not-allowed text-[11px] font-extrabold transition cursor-pointer"
              >
                <span>اليوم التالي</span>
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div
            ref={daysNavRef}
            className="flex items-center gap-2 overflow-x-auto pb-1 scrollbar-thin"
          >
            {availableDates.map((iso) => {
              const isSelected = iso === selectedDate;
              const dayRows = daysMap[iso] || [];
              const filledCount = dayRows.filter((r) => r.worker_name.trim().length > 0).length;
              const isToday = iso === todayIso;
              const isYesterday = iso === yesterdayIso;
              const weekday = getArabicWeekday(iso);

              return (
                <button
                  key={iso}
                  ref={(el) => {
                    if (isSelected) activeTabBtnRef.current = el;
                  }}
                  type="button"
                  onClick={() => handleSelectDate(iso)}
                  className={`shrink-0 px-3 py-2 rounded-xl border text-start transition cursor-pointer flex items-center gap-2.5 ${
                    isSelected
                      ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm'
                      : 'bg-white dark:bg-[#1e1f20] text-slate-800 dark:text-[#e3e3e3] border-slate-200 dark:border-[#3c4043] hover:border-indigo-300 dark:hover:border-[#8ab4f8]/60 hover:bg-slate-50 dark:hover:bg-[#28292c]'
                  }`}
                >
                  <FileSpreadsheet
                    className={`w-4 h-4 shrink-0 ${
                      isSelected ? 'text-white' : 'text-slate-400 dark:text-[#9aa0a6]'
                    }`}
                  />
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-black whitespace-nowrap">{weekday}</span>
                      {isToday && (
                        <span
                          className={`px-1.5 py-0.2 rounded-md text-[10px] font-black ${
                            isSelected
                              ? 'bg-white/20 text-white'
                              : 'bg-indigo-50 dark:bg-[#28292c] text-indigo-700 dark:text-[#8ab4f8]'
                          }`}
                        >
                          اليوم
                        </span>
                      )}
                      {isYesterday && (
                        <span
                          className={`px-1.5 py-0.2 rounded-md text-[10px] font-black ${
                            isSelected
                              ? 'bg-white/20 text-white'
                              : 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300'
                          }`}
                        >
                          أمس
                        </span>
                      )}
                    </div>
                    <div
                      className={`text-[11px] font-mono font-bold tabular-nums ${
                        isSelected ? 'text-white/90' : 'text-slate-500 dark:text-[#9aa0a6]'
                      }`}
                    >
                      {toLatinDigits(iso)}
                    </div>
                  </div>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[11px] font-black tabular-nums ${
                      filledCount > 0
                        ? isSelected
                          ? 'bg-white text-indigo-700'
                          : 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60'
                        : isSelected
                          ? 'bg-white/15 text-white/80'
                          : 'bg-slate-100 dark:bg-[#28292c] text-slate-400 dark:text-[#9aa0a6]'
                    }`}
                  >
                    {toLatinDigits(filledCount)}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Main Body: Worker Production Rows */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 bg-slate-50/50 dark:bg-[#131314] space-y-3">
          {loading ? (
            <div className="py-16 flex flex-col items-center justify-center gap-3 text-slate-500 dark:text-[#9aa0a6]">
              <Loader2 className="w-7 h-7 animate-spin text-indigo-600 dark:text-[#8ab4f8]" />
              <span className="text-xs font-bold">جاري تحميل سجل الإنتاج اليومي وقائمة العمال...</span>
            </div>
          ) : loadError ? (
            <div className="py-12 flex flex-col items-center justify-center gap-3 text-center">
              <AlertCircle className="w-8 h-8 text-rose-600 dark:text-rose-400" />
              <p className="text-xs font-bold text-rose-700 dark:text-rose-300">{loadError}</p>
              <button
                type="button"
                onClick={loadInitialData}
                className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold cursor-pointer transition"
              >
                إعادة المحاولة
              </button>
            </div>
          ) : activeRows.length === 0 ? (
            <div className="rounded-2xl border-2 border-dashed border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] p-10 text-center space-y-3">
              <div className="w-12 h-12 rounded-2xl bg-indigo-50 dark:bg-[#28292c] text-indigo-600 dark:text-[#8ab4f8] flex items-center justify-center mx-auto">
                <Users className="w-6 h-6" />
              </div>
              <div>
                <h4 className="text-sm font-black text-slate-900 dark:text-[#e3e3e3]">
                  لا يوجد عمال مسجلون في ورقة يوم {getArabicWeekday(selectedDate)} ({toLatinDigits(selectedDate)})
                </h4>
                <p className="text-xs font-semibold text-slate-500 dark:text-[#9aa0a6] mt-1">
                  {stageCopy.emptySubtitle}
                </p>
              </div>
              {canEdit && (
                <button
                  type="button"
                  onClick={addRow}
                  className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black shadow-sm transition cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>إضافة عامل</span>
                </button>
              )}
            </div>
          ) : (
            <>
              {/* Desktop Column Header Guide (6 Fields: Worker, Color, Size, Quantity, Task, Notes) */}
              <div className="hidden lg:grid lg:grid-cols-12 gap-2 px-3 text-[11px] font-black text-slate-500 dark:text-[#9aa0a6]">
                <div className="col-span-3 flex items-center gap-1">
                  <Search className="w-3 h-3" />
                  <span>اسم العامل *</span>
                </div>
                <div className="col-span-2">اللون</div>
                <div className="col-span-1">المقاس</div>
                <div className="col-span-2 text-center">العدد (تلقائي / يدوي)</div>
                <div className="col-span-2">المرحلة</div>
                <div className="col-span-2">الملاحظات</div>
              </div>

              <div className="space-y-2.5">
                {activeRows.map((row, idx) => {
                  const autoVal = resolveAutoQuantityFromMatrix(
                    colorSizeMatrix,
                    row.color_name,
                    row.size_name
                  );
                  return (
                  <div
                    key={row.localKey}
                    className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] p-3 shadow-2xs transition hover:border-indigo-300 dark:hover:border-[#8ab4f8]/50"
                  >
                    <div className="flex items-center justify-between gap-2 mb-2 lg:hidden">
                      <span className="inline-flex items-center gap-1.5 text-[11px] font-black text-slate-700 dark:text-[#e3e3e3]">
                        <span className="w-5 h-5 rounded-full bg-indigo-50 dark:bg-[#28292c] text-indigo-700 dark:text-[#8ab4f8] flex items-center justify-center text-[10px] font-black tabular-nums">
                          {toLatinDigits(idx + 1)}
                        </span>
                        <span>بيانات العامل</span>
                      </span>
                      {canEdit && (
                        <button
                          type="button"
                          onClick={() => deleteRow(row.localKey)}
                          className="p-1.5 rounded-lg text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition cursor-pointer"
                          title="حذف الصف"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-2 items-center">
                      {/* 1. اسم العامل (HR Picker + Free-hand) */}
                      <div className="lg:col-span-3 flex items-center gap-2">
                        <span className="hidden lg:flex w-6 h-6 rounded-lg bg-slate-100 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] border border-slate-200 dark:border-[#3c4043] items-center justify-center text-[11px] font-black shrink-0 tabular-nums">
                          {toLatinDigits(idx + 1)}
                        </span>
                        <div className="flex-1 min-w-0">
                          <label className="block lg:hidden text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6] mb-1">
                            اسم العامل *
                          </label>
                          <CustomSearchCombobox
                            inputRef={(el) => {
                              if (el) workerInputRefs.current.set(row.localKey, el);
                              else workerInputRefs.current.delete(row.localKey);
                            }}
                            value={row.worker_name}
                            onChange={(val, matched) =>
                              updateRow(row.localKey, {
                                worker_name: val,
                                employee_id: matched?.employeeId ?? null
                              })
                            }
                            options={workerOptions}
                            placeholder="ابحث أو اكتب اسم العامل..."
                            disabled={!canEdit}
                            freeTextPrefix="تسجيل الاسم يدوياً:"
                            emptyOptionsText="اكتب الاسم لتسجيله يدوياً"
                            isWorkerMatched={Boolean(row.employee_id)}
                          />
                        </div>
                      </div>

                      {/* 2. اللون (Model Colors Combobox + كل الألوان + Free-hand) */}
                      <div className="lg:col-span-2">
                        <label className="block lg:hidden text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6] mb-1">
                          اللون
                        </label>
                        <CustomSearchCombobox
                          value={row.color_name}
                          onChange={(val) => updateRow(row.localKey, { color_name: val })}
                          options={colorOptions}
                          placeholder="اختر أو اكتب اللون"
                          disabled={!canEdit}
                          freeTextPrefix="اعتماد اللون:"
                          emptyOptionsText="لا توجد ألوان مسجلة — اكتب يدوياً"
                        />
                      </div>

                      {/* 3. المقاس (Model Sizes Combobox + كل المقاسات + Free-hand) */}
                      <div className="lg:col-span-1">
                        <label className="block lg:hidden text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6] mb-1">
                          المقاس
                        </label>
                        <CustomSearchCombobox
                          value={row.size_name}
                          onChange={(val) => updateRow(row.localKey, { size_name: val })}
                          options={sizeOptions}
                          placeholder="المقاس"
                          disabled={!canEdit}
                          freeTextPrefix="اعتماد:"
                          emptyOptionsText="اكتب يدوياً"
                        />
                      </div>

                      {/* 4. العدد (Auto-calculated from Color × Size Matrix + Editable + 1-click ↺ reset) */}
                      <div className="lg:col-span-2">
                        <label className="block lg:hidden text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6] mb-1">
                          العدد ({row.is_quantity_manual ? 'يدوي' : 'تلقائي'})
                        </label>
                        <div className="flex items-center gap-1">
                          <div className="relative flex-1 min-w-0">
                            <input
                              type="number"
                              min={0}
                              disabled={!canEdit}
                              value={row.quantity === 0 && !row.is_quantity_manual ? '' : row.quantity}
                              placeholder="0"
                              onChange={(e) => {
                                const rawStr = toLatinDigits(e.target.value).trim();
                                const parsed = rawStr === '' ? 0 : Math.max(0, parseInt(rawStr, 10) || 0);
                                updateRow(row.localKey, {
                                  quantity: parsed,
                                  is_quantity_manual: true
                                });
                              }}
                              className="w-full ps-2 pe-12 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#9aa0a6] text-xs font-black text-center tabular-nums outline-none focus:border-indigo-500 dark:focus:border-[#8ab4f8] focus:ring-2 focus:ring-indigo-500/20 dark:focus:ring-[#8ab4f8]/20 disabled:opacity-60"
                            />
                            <span
                              className={`pointer-events-none absolute end-1.5 top-1/2 -translate-y-1/2 px-1.5 py-0.5 rounded-md text-[9px] font-black border ${
                                row.is_quantity_manual
                                  ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800/60'
                                  : 'bg-indigo-50 dark:bg-[#1e1f20] text-indigo-700 dark:text-[#8ab4f8] border-indigo-200 dark:border-[#3c4043]'
                              }`}
                            >
                              {row.is_quantity_manual ? 'يدوي' : 'تلقائي'}
                            </span>
                          </div>
                          {canEdit && row.is_quantity_manual && (
                            <button
                              type="button"
                              onClick={() => resetRowQuantityToAuto(row.localKey)}
                              title={`إرجاع العدد التلقائي (${toLatinDigits(autoVal)})`}
                              className="p-2 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-indigo-50 dark:hover:bg-[#323438] text-slate-600 dark:text-[#c4c7c5] hover:text-indigo-700 dark:hover:text-[#8ab4f8] border border-slate-200 dark:border-[#3c4043] transition cursor-pointer shrink-0"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>

                      {/* 5. المرحلة (Manual Text Input) */}
                      <div className="lg:col-span-2">
                        <label className="block lg:hidden text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6] mb-1">
                          المرحلة
                        </label>
                        <input
                          type="text"
                          disabled={!canEdit}
                          value={row.stage_task}
                          onChange={(e) =>
                            updateRow(row.localKey, { stage_task: e.target.value })
                          }
                          placeholder={stageCopy.taskPlaceholder}
                          className="w-full px-2.5 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#9aa0a6] text-xs font-bold outline-none focus:border-indigo-500 dark:focus:border-[#8ab4f8] focus:ring-2 focus:ring-indigo-500/20 dark:focus:ring-[#8ab4f8]/20 disabled:opacity-60"
                        />
                      </div>

                      {/* 6. الملاحظات + Delete Button */}
                      <div className="lg:col-span-2 flex items-center gap-1.5">
                        <div className="flex-1 min-w-0">
                          <label className="block lg:hidden text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6] mb-1">
                            الملاحظات
                          </label>
                          <input
                            type="text"
                            disabled={!canEdit}
                            value={row.notes}
                            onChange={(e) => updateRow(row.localKey, { notes: e.target.value })}
                            placeholder="ملاحظات..."
                            className="w-full px-2.5 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#9aa0a6] text-xs font-semibold outline-none focus:border-indigo-500 dark:focus:border-[#8ab4f8] focus:ring-2 focus:ring-indigo-500/20 dark:focus:ring-[#8ab4f8]/20 disabled:opacity-60"
                          />
                        </div>
                        {canEdit && (
                          <button
                            type="button"
                            onClick={() => deleteRow(row.localKey)}
                            className="hidden lg:flex p-2 rounded-xl text-rose-600 dark:text-rose-400 bg-rose-50/70 dark:bg-rose-950/30 hover:bg-rose-100 dark:hover:bg-rose-950/60 border border-rose-200 dark:border-rose-800/60 transition cursor-pointer shrink-0"
                            title="حذف صف العامل"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                  );
                })}
              </div>

              {canEdit && (
                <div className="pt-1">
                  <button
                    type="button"
                    onClick={addRow}
                    className="w-full py-2.5 px-4 rounded-xl border-2 border-dashed border-indigo-300 dark:border-[#8ab4f8]/50 bg-indigo-50/50 dark:bg-[#28292c]/60 hover:bg-indigo-50 dark:hover:bg-[#323438] text-indigo-700 dark:text-[#8ab4f8] text-xs font-black transition flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Plus className="w-4 h-4" />
                    <span>إضافة عامل آخر</span>
                  </button>
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="p-4 border-t border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 text-xs font-bold text-slate-600 dark:text-[#c4c7c5]">
            <span className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] tabular-nums">
              عمال هذا اليوم: <strong className="text-slate-900 dark:text-[#e3e3e3]">{toLatinDigits(activeDayFilledCount)}</strong>
            </span>
            <span className="px-2.5 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 text-emerald-700 dark:text-emerald-300 tabular-nums">
              إجمالي اليوم: <strong>{toLatinDigits(activeDayTotalPieces.toLocaleString('en-US'))} قطعة</strong>
            </span>
            <span className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] tabular-nums">
              إجمالي الأيام المسجلة: <strong className="text-indigo-700 dark:text-[#8ab4f8]">{toLatinDigits(loggedDaysTotal)}</strong>
            </span>
          </div>

          <button
            type="button"
            disabled={closingAndSaving}
            onClick={() => {
              void handleClose();
            }}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white text-xs font-black shadow-sm transition cursor-pointer"
          >
            {closingAndSaving ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Save className="w-4 h-4" />
            )}
            <span>{canEdit ? (closingAndSaving ? 'جاري الحفظ...' : 'حفظ وإغلاق') : 'إغلاق'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};

export const StageDailyProductionModal = FinishingDailyProductionModal;
export default FinishingDailyProductionModal;
