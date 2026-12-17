import React from 'react';
import {
  Building2,
  Filter,
  Layers,
  PackageCheck,
  RotateCcw,
  Tag,
  Wrench
} from 'lucide-react';
import { FactoryBrand, Model } from '../types';
import { toLatinDigits } from '../utils/latinDigits';
import { normalizeArabicSearch } from './PermissionsMatrixEditor';

export type AccessoriesReadinessFilterValue =
  | 'all'
  | 'ready'
  | 'pending'
  | 'overridden';

export interface AdvancedFunnelFilterState {
  facility: string;
  piece: string;
  factoryId: string;
  modelType: string;
  accessoriesReadiness: AccessoriesReadinessFilterValue;
}

export const EMPTY_ADVANCED_FUNNEL_STATE: AdvancedFunnelFilterState = {
  facility: 'all',
  piece: 'all',
  factoryId: 'all',
  modelType: 'all',
  accessoriesReadiness: 'all'
};

export function countActiveAdvancedFilters(state: AdvancedFunnelFilterState): number {
  let count = 0;
  if (state.facility && state.facility !== 'all') count += 1;
  if (state.piece && state.piece !== 'all') count += 1;
  if (state.factoryId && state.factoryId !== 'all') count += 1;
  if (state.modelType && state.modelType !== 'all') count += 1;
  if (state.accessoriesReadiness && state.accessoriesReadiness !== 'all') count += 1;
  return count;
}

export function matchesAccessoriesReadinessFilter(
  model: Pick<
    Model,
    'accessories_ready_for_sewing' | 'entered_sewing_without_accessories_confirmation'
  > | null | undefined,
  filterVal: AccessoriesReadinessFilterValue
): boolean {
  if (!filterVal || filterVal === 'all') return true;
  if (!model) return false;
  const ready = Boolean(model.accessories_ready_for_sewing);
  const overridden = Boolean(model.entered_sewing_without_accessories_confirmation) && !ready;
  if (filterVal === 'ready') return ready;
  if (filterVal === 'overridden') return overridden;
  if (filterVal === 'pending') return !ready;
  return true;
}

export function matchesAdvancedFunnelFilter(
  state: AdvancedFunnelFilterState,
  item: {
    model?: Model | null;
    facilityNames?: (string | undefined | null)[];
    pieceValues?: (string | undefined | null)[];
    factoryId?: string | null;
    modelType?: string | null;
  }
): boolean {
  if (state.facility && state.facility !== 'all') {
    const target = state.facility.trim().toLowerCase();
    const facs = (item.facilityNames || []).map((f) => String(f || '').trim().toLowerCase()).filter(Boolean);
    if (!facs.includes(target)) return false;
  }

  if (state.piece && state.piece !== 'all') {
    const target = normalizeArabicSearch(state.piece);
    const vals = (item.pieceValues || []).map((p) => normalizeArabicSearch(String(p || ''))).filter(Boolean);
    const matched = vals.some((v) => {
      if (v === target) return true;
      if (target === 'shirt' && (v.includes('تيشرت') || v.includes('تيشيرت') || v === 'shirt')) return true;
      if (target === 'pants' && (v.includes('بنطلون') || v.includes('بنطال') || v === 'pants')) return true;
      if (target === 'jacket' && (v.includes('جاكيت') || v === 'jacket')) return true;
      return v.includes(target);
    });
    if (!matched) return false;
  }

  if (state.factoryId && state.factoryId !== 'all') {
    const facId = String(item.factoryId ?? item.model?.factory_id ?? item.model?.factory ?? '');
    if (facId !== state.factoryId) return false;
  }

  if (state.modelType && state.modelType !== 'all') {
    const mType = normalizeArabicSearch(String(item.modelType ?? item.model?.model_type ?? ''));
    const targetType = normalizeArabicSearch(state.modelType);
    if (!mType.includes(targetType)) return false;
  }

  if (state.accessoriesReadiness && state.accessoriesReadiness !== 'all') {
    if (!matchesAccessoriesReadinessFilter(item.model, state.accessoriesReadiness)) {
      return false;
    }
  }

  return true;
}

interface AdvancedFilterFunnelButtonProps {
  open: boolean;
  onToggle: () => void;
  activeCount: number;
}

export const AdvancedFilterFunnelButton: React.FC<AdvancedFilterFunnelButtonProps> = ({
  open,
  onToggle,
  activeCount
}) => (
  <button
    type="button"
    onClick={onToggle}
    aria-expanded={open}
    className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-extrabold transition cursor-pointer shrink-0 ${
      open || activeCount > 0
        ? 'bg-indigo-50 dark:bg-[#28292c] text-indigo-700 dark:text-[#8ab4f8] border-indigo-300 dark:border-[#8ab4f8]/60 shadow-xs'
        : 'bg-white dark:bg-[#1e1f20] text-slate-700 dark:text-[#e3e3e3] border-slate-200 dark:border-[#3c4043] hover:bg-slate-50 dark:hover:bg-[#28292c]'
    }`}
  >
    <Filter className="w-3.5 h-3.5" />
    <span>تصفية متقدمة</span>
    {activeCount > 0 && (
      <span className="px-1.5 py-0.5 rounded-full bg-indigo-600 dark:bg-[#8ab4f8] text-white dark:text-[#131314] text-[10px] font-black leading-none tabular-nums">
        {toLatinDigits(activeCount)}
      </span>
    )}
  </button>
);

interface AdvancedFilterFunnelPanelProps {
  open: boolean;
  value: AdvancedFunnelFilterState;
  onChange: (next: AdvancedFunnelFilterState) => void;
  facilityLabel?: string;
  facilityOptions: string[];
  pieceOptions: { value: string; label: string }[];
  factories: FactoryBrand[];
  modelTypes?: string[];
  hideModelType?: boolean;
  hideFacilityFilter?: boolean;
  disableFacilityFilter?: boolean;
  facilityDisabledHint?: string;
}

const DEFAULT_MODEL_TYPES = ['أولادي', 'بناتي', 'بيبي', 'رجالي', 'حريمي'];

export const AdvancedFilterFunnelPanel: React.FC<AdvancedFilterFunnelPanelProps> = ({
  open,
  value,
  onChange,
  facilityLabel = 'الورشة / المطبعة',
  facilityOptions,
  pieceOptions,
  factories,
  modelTypes,
  hideModelType = false,
  hideFacilityFilter = false,
  disableFacilityFilter = false,
  facilityDisabledHint = 'فلتر الورشة متاح في (قيد التشغيل) و(تم الانتهاء)'
}) => {
  if (!open) return null;

  const activeCount = countActiveAdvancedFilters(value);
  const activeFactories = (factories || []).filter((f) => f.is_active !== false);
  const mergedModelTypes = Array.from(
    new Set([
      ...DEFAULT_MODEL_TYPES,
      ...(modelTypes || []).map((t) => String(t || '').trim()).filter(Boolean)
    ])
  );

  return (
    <div className="rounded-2xl bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] p-3.5 shadow-sm space-y-3 min-w-0 overflow-hidden animate-in fade-in slide-in-from-top-1 duration-150">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100 dark:border-[#3c4043]">
        <div className="flex items-center gap-2 text-xs font-black text-slate-800 dark:text-[#e3e3e3]">
          <Filter className="w-4 h-4 text-indigo-600 dark:text-[#8ab4f8]" />
          <span>خيارات التصفية المتقدمة</span>
          {activeCount > 0 && (
            <span className="px-2 py-0.5 rounded-full bg-indigo-100 dark:bg-[#28292c] text-indigo-700 dark:text-[#8ab4f8] border border-indigo-200 dark:border-[#8ab4f8]/40 text-[10px] font-black tabular-nums">
              {toLatinDigits(activeCount)} نشط
            </span>
          )}
        </div>
        {activeCount > 0 && (
          <button
            type="button"
            onClick={() => onChange(EMPTY_ADVANCED_FUNNEL_STATE)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 dark:hover:bg-rose-900/50 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60 text-[11px] font-black transition cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" />
            <span>مسح الفلاتر المتقدمة</span>
          </button>
        )}
      </div>

      <div
        className={`grid grid-cols-1 sm:grid-cols-2 ${
          hideFacilityFilter || hideModelType ? 'lg:grid-cols-4' : 'lg:grid-cols-5'
        } gap-2.5 min-w-0`}
      >
        {/* Workshop / Printshop */}
        {!hideFacilityFilter && (
          <div className="space-y-1 min-w-0">
            <label className="text-[11px] font-extrabold text-slate-600 dark:text-[#9aa0a6] flex items-center gap-1">
              <Wrench className="w-3 h-3 shrink-0" />
              <span className="truncate">{facilityLabel}</span>
            </label>
            <select
              value={disableFacilityFilter ? 'all' : value.facility || 'all'}
              disabled={disableFacilityFilter}
              onChange={(e) => onChange({ ...value, facility: e.target.value })}
              className={`w-full min-w-0 max-w-full px-2.5 py-2 rounded-xl border text-xs font-bold outline-none truncate ${
                disableFacilityFilter
                  ? 'bg-slate-100 dark:bg-[#28292c]/60 border-slate-200 dark:border-[#3c4043] text-slate-400 dark:text-[#8e918f] cursor-not-allowed opacity-75'
                  : 'bg-slate-50 dark:bg-[#28292c] border-slate-200 dark:border-[#3c4043] text-slate-800 dark:text-[#e3e3e3] focus:border-indigo-500 dark:focus:border-[#8ab4f8] cursor-pointer'
              }`}
            >
              <option value="all">الكل</option>
              {!disableFacilityFilter &&
                facilityOptions.map((fac) => (
                  <option key={fac} value={fac}>
                    {fac}
                  </option>
                ))}
            </select>
            {disableFacilityFilter && facilityDisabledHint && (
              <p className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6] leading-snug">
                {facilityDisabledHint}
              </p>
            )}
          </div>
        )}

        {/* Piece / Part */}
        <div className="space-y-1 min-w-0">
          <label className="text-[11px] font-extrabold text-slate-600 dark:text-[#9aa0a6] flex items-center gap-1">
            <Layers className="w-3 h-3 shrink-0" />
            <span>القطعة</span>
          </label>
          <select
            value={value.piece}
            onChange={(e) => onChange({ ...value, piece: e.target.value })}
            className="w-full min-w-0 max-w-full px-2.5 py-2 rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] text-xs font-bold text-slate-800 dark:text-[#e3e3e3] outline-none focus:border-indigo-500 dark:focus:border-[#8ab4f8] cursor-pointer truncate"
          >
            <option value="all">الكل</option>
            {pieceOptions.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        {/* Factory / Brand */}
        <div className="space-y-1 min-w-0">
          <label className="text-[11px] font-extrabold text-slate-600 dark:text-[#9aa0a6] flex items-center gap-1">
            <Building2 className="w-3 h-3 shrink-0" />
            <span>المصنع / البراند</span>
          </label>
          <select
            value={value.factoryId}
            onChange={(e) => onChange({ ...value, factoryId: e.target.value })}
            className="w-full min-w-0 max-w-full px-2.5 py-2 rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] text-xs font-bold text-slate-800 dark:text-[#e3e3e3] outline-none focus:border-indigo-500 dark:focus:border-[#8ab4f8] cursor-pointer truncate"
          >
            <option value="all">كل المصانع</option>
            {activeFactories.map((fac) => (
              <option key={fac.id} value={fac.id}>
                {fac.name}
              </option>
            ))}
          </select>
        </div>

        {/* Model Type / Category */}
        {!hideModelType && (
          <div className="space-y-1 min-w-0">
            <label className="text-[11px] font-extrabold text-slate-600 dark:text-[#9aa0a6] flex items-center gap-1">
              <Tag className="w-3 h-3 shrink-0" />
              <span>نوع الموديل / الفئة</span>
            </label>
            <select
              value={value.modelType}
              onChange={(e) => onChange({ ...value, modelType: e.target.value })}
              className="w-full min-w-0 max-w-full px-2.5 py-2 rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] text-xs font-bold text-slate-800 dark:text-[#e3e3e3] outline-none focus:border-indigo-500 dark:focus:border-[#8ab4f8] cursor-pointer truncate"
            >
              <option value="all">كل الأنواع</option>
              {mergedModelTypes.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </div>
        )}

        {/* Accessories Readiness Status */}
        <div className="space-y-1 min-w-0">
          <label className="text-[11px] font-extrabold text-slate-600 dark:text-[#9aa0a6] flex items-center gap-1">
            <PackageCheck className="w-3 h-3 shrink-0" />
            <span className="truncate">حالة جاهزية الإكسسوارات</span>
          </label>
          <select
            value={value.accessoriesReadiness}
            onChange={(e) =>
              onChange({
                ...value,
                accessoriesReadiness: e.target.value as AccessoriesReadinessFilterValue
              })
            }
            className="w-full min-w-0 max-w-full px-2.5 py-2 rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] text-xs font-bold text-slate-800 dark:text-[#e3e3e3] outline-none focus:border-indigo-500 dark:focus:border-[#8ab4f8] cursor-pointer truncate"
          >
            <option value="all">الكل</option>
            <option value="ready">إكسسوارات جاهزة للمكن</option>
            <option value="pending">بانتظار تأكيد الإكسسوارات</option>
            <option value="overridden">دخل المكن بدون تأكيد الإكسسوارات</option>
          </select>
        </div>
      </div>
    </div>
  );
};
