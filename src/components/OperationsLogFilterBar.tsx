import React from 'react';
import { Building2, Clock, Layers, RotateCcw, Search, Wrench, X } from 'lucide-react';
import { FactoryBrand } from '../types';
import { toLatinDigits } from '../utils/latinDigits';
import { normalizeArabicSearch } from './PermissionsMatrixEditor';

export type OperationsDurationFilter = 'all' | '3' | '7' | '14';

export interface OperationsLogFilterState {
  search: string;
  facility: string;
  piece: string;
  duration: OperationsDurationFilter;
  factoryId: string;
}

export const EMPTY_OPERATIONS_LOG_FILTER: OperationsLogFilterState = {
  search: '',
  facility: 'all',
  piece: 'all',
  duration: 'all',
  factoryId: 'all'
};

export interface OperationsFacilityOption {
  name: string;
  count: number;
}

export interface OperationsPieceOption {
  value: string;
  label: string;
}

/** Computes whole days elapsed since a date string (YYYY-MM-DD, ISO, or localized timestamp). */
export function computeOperationAgeDays(rawDate?: string | null): number {
  const raw = toLatinDigits(String(rawDate || '')).trim();
  if (!raw) return 0;
  let parsedMs = NaN;
  const isoMatch = raw.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (isoMatch) {
    const y = Number(isoMatch[1]);
    const m = Number(isoMatch[2]) - 1;
    const d = Number(isoMatch[3]);
    parsedMs = new Date(y, m, d).getTime();
  } else {
    const dmyMatch = raw.match(/(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
    if (dmyMatch) {
      const d = Number(dmyMatch[1]);
      const m = Number(dmyMatch[2]) - 1;
      const y = Number(dmyMatch[3]);
      parsedMs = new Date(y, m, d).getTime();
    } else {
      parsedMs = Date.parse(raw);
    }
  }
  if (!Number.isFinite(parsedMs)) return 0;
  const diffMs = Date.now() - parsedMs;
  return diffMs > 0 ? Math.floor(diffMs / 86_400_000) : 0;
}

/** Shared client-side filter matcher for Active Operations Log rows. */
export function matchesOperationsLogFilter(
  filter: OperationsLogFilterState,
  item: {
    searchTexts: (string | undefined | null)[];
    facilityName?: string | null;
    pieceValues?: (string | undefined | null)[];
    startDate?: string | null;
    factoryId?: string | null;
  }
): boolean {
  const q = normalizeArabicSearch(filter.search || '');
  if (q) {
    const hay = normalizeArabicSearch(item.searchTexts.filter(Boolean).join(' '));
    if (!hay.includes(q)) return false;
  }

  if (filter.facility && filter.facility !== 'all') {
    const cleanFac = String(item.facilityName || '').trim().toLowerCase();
    if (cleanFac !== filter.facility.trim().toLowerCase()) return false;
  }

  if (filter.piece && filter.piece !== 'all') {
    const targetPiece = normalizeArabicSearch(filter.piece);
    const values = (item.pieceValues || []).map((v) => normalizeArabicSearch(String(v || ''))).filter(Boolean);
    const matched = values.some((v) => {
      if (v === targetPiece) return true;
      if (targetPiece === 'shirt' && (v.includes('تيشرت') || v.includes('تيشيرت') || v === 'shirt')) return true;
      if (targetPiece === 'pants' && (v.includes('بنطلون') || v.includes('بنطال') || v === 'pants')) return true;
      if (targetPiece === 'jacket' && (v.includes('جاكيت') || v === 'jacket')) return true;
      return v.includes(targetPiece);
    });
    if (!matched) return false;
  }

  if (filter.duration && filter.duration !== 'all') {
    const minDays = Number(filter.duration);
    const age = computeOperationAgeDays(item.startDate);
    if (age < minDays) return false;
  }

  if (filter.factoryId && filter.factoryId !== 'all') {
    if (String(item.factoryId || '') !== filter.factoryId) return false;
  }

  return true;
}

/** Builds deduplicated facility dropdown options with active row counts. */
export function buildFacilityOptionsWithCounts(
  names: (string | undefined | null)[]
): OperationsFacilityOption[] {
  const counts = new Map<string, { name: string; count: number }>();
  for (const raw of names) {
    const clean = String(raw || '').trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    const existing = counts.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      counts.set(key, { name: clean, count: 1 });
    }
  }
  return Array.from(counts.values()).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'ar'));
}

/** Builds piece options starting with تيشيرت / بنطلون + any dynamic routing piece/group labels present. */
export function buildPieceFilterOptions(
  dynamicLabels: (string | undefined | null)[]
): OperationsPieceOption[] {
  const base: OperationsPieceOption[] = [
    { value: 'shirt', label: 'تيشيرت' },
    { value: 'pants', label: 'بنطلون' }
  ];
  const seen = new Set<string>(['shirt', 'pants', 'تيشرت', 'تيشيرت', 'بنطلون', 'بنطال']);
  for (const raw of dynamicLabels) {
    const clean = String(raw || '').trim();
    if (!clean) continue;
    const norm = normalizeArabicSearch(clean);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    base.push({ value: clean, label: clean });
  }
  return base;
}

interface OperationsLogFilterBarProps {
  value: OperationsLogFilterState;
  onChange: (next: OperationsLogFilterState) => void;
  totalCount: number;
  filteredCount: number;
  facilityMode: 'workshop' | 'printshop';
  facilityOptions: OperationsFacilityOption[];
  pieceOptions: OperationsPieceOption[];
  factories: FactoryBrand[];
  placeholder?: string;
}

export const OperationsLogFilterBar: React.FC<OperationsLogFilterBarProps> = ({
  value,
  onChange,
  totalCount,
  filteredCount,
  facilityMode,
  facilityOptions,
  pieceOptions,
  factories,
  placeholder = 'بحث بكود الموديل أو الاسم أو الملاحظات...'
}) => {
  const activeFactories = React.useMemo(
    () => (factories || []).filter((f) => f.is_active !== false),
    [factories]
  );

  const hasActiveFilter =
    value.search.trim() !== '' ||
    value.facility !== 'all' ||
    value.piece !== 'all' ||
    value.duration !== 'all' ||
    value.factoryId !== 'all';

  const allFacilityLabel = facilityMode === 'printshop' ? 'كل المطابع' : 'كل الورش';

  return (
    <div className="rounded-xl bg-slate-50/90 dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] p-2.5 sm:p-3 space-y-2.5 min-w-0 overflow-hidden">
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-2 items-center min-w-0">
        {/* Search */}
        <div className="relative lg:col-span-3 min-w-0">
          <Search className="w-3.5 h-3.5 text-slate-400 dark:text-[#9aa0a6] absolute start-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={value.search}
            onChange={(e) => onChange({ ...value, search: e.target.value })}
            placeholder={placeholder}
            className="w-full min-w-0 max-w-full ps-8 pe-7 py-1.5 rounded-lg bg-white dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] text-xs font-bold text-slate-800 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#9aa0a6] outline-none focus:border-indigo-500 dark:focus:border-[#8ab4f8]"
          />
          {value.search && (
            <button
              type="button"
              onClick={() => onChange({ ...value, search: '' })}
              className="absolute end-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-[#e3e3e3] cursor-pointer"
              title="مسح البحث"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {/* Facility Dropdown */}
        <div className="relative lg:col-span-3 min-w-0">
          <Wrench className="w-3.5 h-3.5 text-slate-400 dark:text-[#9aa0a6] absolute start-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <select
            value={value.facility}
            onChange={(e) => onChange({ ...value, facility: e.target.value })}
            className="w-full min-w-0 max-w-full ps-8 pe-2.5 py-1.5 rounded-lg bg-white dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] text-xs font-bold text-slate-800 dark:text-[#e3e3e3] outline-none focus:border-indigo-500 dark:focus:border-[#8ab4f8] cursor-pointer truncate"
          >
            <option value="all">{allFacilityLabel}</option>
            {facilityOptions.map((opt) => (
              <option key={opt.name} value={opt.name}>
                {opt.name} ({toLatinDigits(opt.count)})
              </option>
            ))}
          </select>
        </div>

        {/* Piece / Part Dropdown */}
        <div className="relative lg:col-span-2 min-w-0">
          <Layers className="w-3.5 h-3.5 text-slate-400 dark:text-[#9aa0a6] absolute start-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <select
            value={value.piece}
            onChange={(e) => onChange({ ...value, piece: e.target.value })}
            className="w-full min-w-0 max-w-full ps-8 pe-2.5 py-1.5 rounded-lg bg-white dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] text-xs font-bold text-slate-800 dark:text-[#e3e3e3] outline-none focus:border-indigo-500 dark:focus:border-[#8ab4f8] cursor-pointer truncate"
          >
            <option value="all">كل القطع</option>
            {pieceOptions.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        {/* Duration / Delay Filter */}
        <div className="relative lg:col-span-2 min-w-0">
          <Clock className="w-3.5 h-3.5 text-slate-400 dark:text-[#9aa0a6] absolute start-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <select
            value={value.duration}
            onChange={(e) =>
              onChange({ ...value, duration: e.target.value as OperationsDurationFilter })
            }
            className="w-full min-w-0 max-w-full ps-8 pe-2.5 py-1.5 rounded-lg bg-white dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] text-xs font-bold text-slate-800 dark:text-[#e3e3e3] outline-none focus:border-indigo-500 dark:focus:border-[#8ab4f8] cursor-pointer truncate"
          >
            <option value="all">كل المدد</option>
            <option value="3">أكثر من 3 أيام</option>
            <option value="7">أكثر من 7 أيام</option>
            <option value="14">أكثر من 14 يوم</option>
          </select>
        </div>

        {/* Factory / Brand Filter */}
        <div className="relative lg:col-span-2 min-w-0">
          <Building2 className="w-3.5 h-3.5 text-slate-400 dark:text-[#9aa0a6] absolute start-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <select
            value={value.factoryId}
            onChange={(e) => onChange({ ...value, factoryId: e.target.value })}
            className="w-full min-w-0 max-w-full ps-8 pe-2.5 py-1.5 rounded-lg bg-white dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] text-xs font-bold text-slate-800 dark:text-[#e3e3e3] outline-none focus:border-indigo-500 dark:focus:border-[#8ab4f8] cursor-pointer truncate"
          >
            <option value="all">كل المصانع</option>
            {activeFactories.map((fac) => (
              <option key={fac.id} value={fac.id}>
                {fac.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Live Counter & Reset Row */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-white dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] font-black text-slate-700 dark:text-[#e3e3e3] tabular-nums">
          <span>
            عرض {toLatinDigits(filteredCount)} من {toLatinDigits(totalCount)}
          </span>
        </span>
        {hasActiveFilter && (
          <button
            type="button"
            onClick={() => onChange(EMPTY_OPERATIONS_LOG_FILTER)}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 dark:hover:bg-rose-900/50 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60 font-black transition cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" />
            <span>إعادة ضبط</span>
          </button>
        )}
      </div>
    </div>
  );
};
