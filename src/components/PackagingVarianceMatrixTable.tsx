import React, { useMemo } from 'react';
import { CheckCircle2, Layers, PackageCheck, Scale, Sparkles } from 'lucide-react';
import type {
  PackagingExpectedBreakdown,
  PackagingExpectedPartInfo,
  PackagingVarianceCell,
  PackagingVarianceMatrix
} from '../types';
import { toLatinDigits } from '../utils/latinDigits';

interface PackagingVarianceMatrixTableProps {
  expected: PackagingExpectedBreakdown | null;
  fallbackColors?: string[];
  fallbackSizes?: string[];
  value: PackagingVarianceMatrix;
  onChange: (next: PackagingVarianceMatrix) => void;
  readOnly?: boolean;
}

const toNonNegInt = (raw: unknown): number => {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.floor(n);
};

const toOptionalNonNegInt = (raw: unknown): number | undefined => {
  if (raw === undefined || raw === null) return undefined;
  const clean = toLatinDigits(String(raw)).trim();
  if (clean === '') return undefined;
  const n = Number(clean);
  if (!Number.isFinite(n)) return undefined;
  return Math.max(0, Math.floor(n));
};

const fmtInt = (val: number): string =>
  toLatinDigits(Math.round(Number.isFinite(val) ? val : 0).toLocaleString('en-US'));

const fmtSigned = (val: number): string => {
  const n = Math.round(Number.isFinite(val) ? val : 0);
  if (n > 0) return `+${fmtInt(n)}`;
  if (n < 0) return `-${fmtInt(Math.abs(n))}`;
  return '0';
};

export const PackagingVarianceMatrixTable: React.FC<PackagingVarianceMatrixTableProps> = ({
  expected,
  fallbackColors = [],
  fallbackSizes = [],
  value,
  onChange,
  readOnly = false
}) => {
  const rawCells = value?.cells && typeof value.cells === 'object' ? value.cells : {};
  const expCells = expected?.cells && typeof expected.cells === 'object' ? expected.cells : {};

  const parts: PackagingExpectedPartInfo[] = useMemo(() => {
    if (Array.isArray(expected?.parts) && expected.parts.length > 0) {
      return expected.parts;
    }
    if (Array.isArray(value?.parts) && value.parts.length > 0) {
      return value.parts;
    }
    return [{ key: 'single', label: 'القطعة' }];
  }, [expected?.parts, value?.parts]);

  const isMultiPart = expected ? Boolean(expected.is_multi_part) : parts.length > 1;
  const unitWord = isMultiPart ? 'طقم' : 'قطعة';

  const partLabelMap = useMemo(() => {
    const map: Record<string, string> = {};
    parts.forEach((p) => {
      map[p.key] = toLatinDigits(p.label || p.key);
    });
    return map;
  }, [parts]);

  const effectiveSizes = useMemo(() => {
    const set = new Set<string>();
    const seed =
      expected?.sizes && expected.sizes.length > 0
        ? expected.sizes
        : fallbackSizes.length > 0
          ? fallbackSizes
          : ['S', 'M', 'L', 'XL'];
    seed.forEach((s) => {
      const clean = toLatinDigits(String(s || '').trim());
      if (clean) set.add(clean);
    });
    (value?.sizes || []).forEach((s) => {
      const clean = toLatinDigits(String(s || '').trim());
      if (clean) set.add(clean);
    });
    Object.values(rawCells).forEach((sMap) => {
      if (!sMap || typeof sMap !== 'object') return;
      Object.keys(sMap).forEach((sz) => {
        const clean = toLatinDigits(String(sz || '').trim());
        if (clean) set.add(clean);
      });
    });
    return Array.from(set);
  }, [expected?.sizes, fallbackSizes, value?.sizes, rawCells]);

  const effectiveColors = useMemo(() => {
    const set = new Set<string>();
    const seed =
      expected?.colors && expected.colors.length > 0 ? expected.colors : fallbackColors;
    seed.forEach((c) => {
      const clean = toLatinDigits(String(c || '').trim());
      if (clean) set.add(clean);
    });
    (value?.colors || []).forEach((c) => {
      const clean = toLatinDigits(String(c || '').trim());
      if (clean) set.add(clean);
    });
    Object.keys(rawCells).forEach((col) => {
      const clean = toLatinDigits(String(col || '').trim());
      if (clean) set.add(clean);
    });
    const list = Array.from(set);
    return list.length > 0 ? list : ['اللون الافتراضي'];
  }, [expected?.colors, fallbackColors, value?.colors, rawCells]);

  const getExpCell = (color: string, size: string) => {
    const byC =
      expCells[color] ||
      Object.entries(expCells).find(
        ([k]) => toLatinDigits(k).trim().toLowerCase() === color.toLowerCase()
      )?.[1];
    if (!byC || typeof byC !== 'object') return null;
    return (
      byC[size] ||
      Object.entries(byC).find(
        ([k]) => toLatinDigits(k).trim().toLowerCase() === size.toLowerCase()
      )?.[1] ||
      null
    );
  };

  const getVarCell = (color: string, size: string): PackagingVarianceCell | null => {
    const byC =
      rawCells[color] ||
      Object.entries(rawCells).find(
        ([k]) => toLatinDigits(k).trim().toLowerCase() === color.toLowerCase()
      )?.[1];
    if (!byC || typeof byC !== 'object') return null;
    return (
      byC[size] ||
      Object.entries(byC).find(
        ([k]) => toLatinDigits(k).trim().toLowerCase() === size.toLowerCase()
      )?.[1] ||
      null
    );
  };

  const cloneCleanCells = (): Record<string, Record<string, PackagingVarianceCell>> => {
    const next: Record<string, Record<string, PackagingVarianceCell>> = {};
    Object.entries(rawCells).forEach(([cKey, sMap]) => {
      if (!sMap || typeof sMap !== 'object') return;
      const cleanC = toLatinDigits(cKey).trim();
      if (!cleanC) return;
      next[cleanC] = {};
      Object.entries(sMap).forEach(([sKey, entry]) => {
        const cleanS = toLatinDigits(sKey).trim();
        if (!cleanS || !entry || typeof entry !== 'object') return;
        const cloned: PackagingVarianceCell = {};
        if (entry.packed_sets !== undefined && entry.packed_sets !== null) {
          cloned.packed_sets = toNonNegInt(entry.packed_sets);
        }
        if (entry.leftovers && typeof entry.leftovers === 'object') {
          const cleanL: Record<string, number> = {};
          Object.entries(entry.leftovers).forEach(([pk, v]) => {
            const n = toNonNegInt(v);
            if (n > 0) cleanL[pk] = n;
          });
          if (Object.keys(cleanL).length > 0) cloned.leftovers = cleanL;
        }
        if (!cloned.leftovers && toNonNegInt(entry.actual_leftover) > 0) {
          cloned.actual_leftover = toNonNegInt(entry.actual_leftover);
        }
        if (entry.expected_sets !== undefined) {
          cloned.expected_sets = toNonNegInt(entry.expected_sets);
        }
        if (
          cloned.packed_sets !== undefined ||
          (cloned.leftovers && Object.keys(cloned.leftovers).length > 0) ||
          toNonNegInt(cloned.actual_leftover) > 0
        ) {
          next[cleanC][cleanS] = cloned;
        }
      });
      if (Object.keys(next[cleanC]).length === 0) {
        delete next[cleanC];
      }
    });
    return next;
  };

  const commitCells = (nextCells: Record<string, Record<string, PackagingVarianceCell>>) => {
    onChange({
      colors: effectiveColors,
      sizes: effectiveSizes,
      parts,
      cells: nextCells
    });
  };

  const updatePackedSets = (color: string, size: string, rawStr: string) => {
    if (readOnly) return;
    const parsed = toOptionalNonNegInt(rawStr);
    const expSets = toNonNegInt(getExpCell(color, size)?.expected_sets);
    const nextCells = cloneCleanCells();
    if (!nextCells[color]) nextCells[color] = {};
    const cur: PackagingVarianceCell = { ...(nextCells[color][size] || {}) };
    if (parsed === undefined) {
      delete cur.packed_sets;
    } else {
      cur.packed_sets = parsed;
      cur.expected_sets = expSets;
    }

    const hasLeft =
      (cur.leftovers && Object.keys(cur.leftovers).length > 0) ||
      toNonNegInt(cur.actual_leftover) > 0;
    if (cur.packed_sets === undefined && !hasLeft) {
      delete nextCells[color][size];
      if (Object.keys(nextCells[color]).length === 0) delete nextCells[color];
    } else {
      nextCells[color][size] = cur;
    }
    commitCells(nextCells);
  };

  const updateLeftover = (color: string, size: string, partKey: string, rawStr: string) => {
    if (readOnly) return;
    const num = toNonNegInt(toLatinDigits(rawStr));
    const expSets = toNonNegInt(getExpCell(color, size)?.expected_sets);
    const nextCells = cloneCleanCells();
    if (!nextCells[color]) nextCells[color] = {};
    const cur: PackagingVarianceCell = { ...(nextCells[color][size] || {}) };
    const nextLeftovers: Record<string, number> = { ...(cur.leftovers || {}) };
    if (num > 0) {
      nextLeftovers[partKey] = num;
    } else {
      delete nextLeftovers[partKey];
    }
    delete cur.actual_leftover;
    if (Object.keys(nextLeftovers).length > 0) {
      cur.leftovers = nextLeftovers;
      if (expSets > 0 && cur.expected_sets === undefined) cur.expected_sets = expSets;
    } else {
      delete cur.leftovers;
    }

    const hasLeft = Boolean(cur.leftovers && Object.keys(cur.leftovers).length > 0);
    if (cur.packed_sets === undefined && !hasLeft) {
      delete nextCells[color][size];
      if (Object.keys(nextCells[color]).length === 0) delete nextCells[color];
    } else {
      nextCells[color][size] = cur;
    }
    commitCells(nextCells);
  };

  const handleAutoFillFromExpected = () => {
    if (readOnly || !expected) return;
    const nextCells: Record<string, Record<string, PackagingVarianceCell>> = {};
    effectiveColors.forEach((col) => {
      effectiveSizes.forEach((sz) => {
        const expC = getExpCell(col, sz);
        const expSets = toNonNegInt(expC?.expected_sets);
        const expLeftMap: Record<string, number> = {};
        if (expC?.expected_leftovers) {
          Object.entries(expC.expected_leftovers).forEach(([pk, v]) => {
            const n = toNonNegInt(v);
            if (n > 0) expLeftMap[pk] = n;
          });
        }
        if (expSets > 0 || Object.keys(expLeftMap).length > 0) {
          if (!nextCells[col]) nextCells[col] = {};
          nextCells[col][sz] = {
            packed_sets: expSets,
            expected_sets: expSets,
            ...(Object.keys(expLeftMap).length > 0 ? { leftovers: expLeftMap } : {})
          };
        }
      });
    });
    commitCells(nextCells);
  };

  const totals = useMemo(() => {
    const colorExpSets: Record<string, number> = {};
    const colorExpLeft: Record<string, number> = {};
    const colorActPacked: Record<string, number> = {};
    const colorActLeft: Record<string, number> = {};
    const colorDiff: Record<string, number> = {};
    const colorHasActual: Record<string, boolean> = {};

    const sizeExpSets: Record<string, number> = {};
    const sizeExpLeft: Record<string, number> = {};
    const sizeActPacked: Record<string, number> = {};
    const sizeActLeft: Record<string, number> = {};
    const sizeDiff: Record<string, number> = {};
    const sizeHasActual: Record<string, boolean> = {};

    effectiveSizes.forEach((sz) => {
      sizeExpSets[sz] = 0;
      sizeExpLeft[sz] = 0;
      sizeActPacked[sz] = 0;
      sizeActLeft[sz] = 0;
      sizeDiff[sz] = 0;
      sizeHasActual[sz] = false;
    });

    let totalExpSets = 0;
    let totalExpLeft = 0;
    let totalActPacked = 0;
    let totalActLeft = 0;
    let totalDiff = 0;
    let anyActualEntered = false;
    const actLeftByPart: Record<string, number> = {};
    const expLeftByPart: Record<string, number> = {};
    parts.forEach((p) => {
      actLeftByPart[p.key] = 0;
      expLeftByPart[p.key] = 0;
    });

    effectiveColors.forEach((col) => {
      let cExpS = 0;
      let cExpL = 0;
      let cActP = 0;
      let cActL = 0;
      let cDiff = 0;
      let cHasAct = false;

      effectiveSizes.forEach((sz) => {
        const expC = getExpCell(col, sz);
        const varC = getVarCell(col, sz);

        const eSets = toNonNegInt(expC?.expected_sets);
        const eLeftSum = toNonNegInt(expC?.total_expected_leftover);
        cExpS += eSets;
        cExpL += eLeftSum;
        sizeExpSets[sz] += eSets;
        sizeExpLeft[sz] += eLeftSum;
        if (expC?.expected_leftovers) {
          Object.entries(expC.expected_leftovers).forEach(([pk, v]) => {
            expLeftByPart[pk] = (expLeftByPart[pk] || 0) + toNonNegInt(v);
          });
        }

        const hasP = varC !== null && varC.packed_sets !== undefined && varC.packed_sets !== null;
        const aPacked = hasP ? toNonNegInt(varC?.packed_sets) : null;
        let aLeftSum = 0;
        if (varC?.leftovers) {
          Object.entries(varC.leftovers).forEach(([pk, v]) => {
            const n = toNonNegInt(v);
            if (n > 0) {
              aLeftSum += n;
              actLeftByPart[pk] = (actLeftByPart[pk] || 0) + n;
            }
          });
        }
        if (aLeftSum === 0 && toNonNegInt(varC?.actual_leftover) > 0) {
          aLeftSum = toNonNegInt(varC?.actual_leftover);
        }

        if (aPacked !== null) {
          anyActualEntered = true;
          cHasAct = true;
          sizeHasActual[sz] = true;
          cActP += aPacked;
          sizeActPacked[sz] += aPacked;
          const cellDiff = aPacked - eSets;
          cDiff += cellDiff;
          sizeDiff[sz] += cellDiff;
        }
        if (aLeftSum > 0) {
          anyActualEntered = true;
          cHasAct = true;
          sizeHasActual[sz] = true;
          cActL += aLeftSum;
          sizeActLeft[sz] += aLeftSum;
        }
      });

      colorExpSets[col] = cExpS;
      colorExpLeft[col] = cExpL;
      colorActPacked[col] = cActP;
      colorActLeft[col] = cActL;
      colorDiff[col] = cDiff;
      colorHasActual[col] = cHasAct;

      totalExpSets += cExpS;
      totalExpLeft += cExpL;
      totalActPacked += cActP;
      totalActLeft += cActL;
      totalDiff += cDiff;
    });

    return {
      colorExpSets,
      colorExpLeft,
      colorActPacked,
      colorActLeft,
      colorDiff,
      colorHasActual,
      sizeExpSets,
      sizeExpLeft,
      sizeActPacked,
      sizeActLeft,
      sizeDiff,
      sizeHasActual,
      totalExpSets,
      totalExpLeft,
      totalActPacked,
      totalActLeft,
      totalDiff,
      anyActualEntered,
      actLeftByPart,
      expLeftByPart
    };
  }, [effectiveColors, effectiveSizes, expCells, rawCells, parts]);

  const diffToneClasses = (diff: number, entered: boolean): string => {
    if (!entered) {
      return 'bg-slate-50 dark:bg-[#28292c] border-slate-200 dark:border-[#3c4043] text-slate-600 dark:text-[#9aa0a6]';
    }
    if (diff === 0) {
      return 'bg-emerald-50/80 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800/60 text-emerald-700 dark:text-emerald-300';
    }
    if (diff < 0) {
      return 'bg-rose-50/80 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800/60 text-rose-700 dark:text-rose-300';
    }
    return 'bg-amber-50/80 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800/60 text-amber-800 dark:text-amber-200';
  };

  return (
    <div className="space-y-3">
      {/* Live KPI Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
        <div className="rounded-xl border border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] px-3 py-2">
          <div className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6] flex items-center gap-1">
            <Layers className="w-3 h-3 text-indigo-600 dark:text-[#8ab4f8] shrink-0" />
            <span>إجمالي المتوقع</span>
          </div>
          <div className="text-sm font-black text-slate-900 dark:text-[#e3e3e3] tabular-nums mt-0.5">
            {fmtInt(totals.totalExpSets)} <span className="text-[10px] font-bold">{unitWord}</span>
          </div>
          {expected && (expected.total_finishing_scrap > 0 || expected.total_finishing_shortages > 0) && (
            <div className="text-[9.5px] font-semibold text-slate-500 dark:text-[#9aa0a6] tabular-nums mt-0.5">
              بعد خصم هالك {fmtInt(expected.total_finishing_scrap)} وعجز{' '}
              {fmtInt(expected.total_finishing_shortages)}
            </div>
          )}
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] px-3 py-2">
          <div className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6] flex items-center gap-1">
            <PackageCheck className="w-3 h-3 text-emerald-600 dark:text-emerald-400 shrink-0" />
            <span>إجمالي المعبّأ الفعلي</span>
          </div>
          <div className="text-sm font-black text-slate-900 dark:text-[#e3e3e3] tabular-nums mt-0.5">
            {fmtInt(totals.totalActPacked)} <span className="text-[10px] font-bold">{unitWord}</span>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] px-3 py-2">
          <div className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6] flex items-center gap-1">
            <Scale className="w-3 h-3 text-amber-600 dark:text-amber-400 shrink-0" />
            <span>البواقي (المتوقع / الفعلي)</span>
          </div>
          <div className="text-sm font-black text-slate-900 dark:text-[#e3e3e3] tabular-nums mt-0.5 flex items-baseline gap-1.5">
            <span>{fmtInt(totals.totalExpLeft)}</span>
            <span className="text-[10px] text-slate-400">/</span>
            <span className="text-amber-700 dark:text-amber-300">{fmtInt(totals.totalActLeft)}</span>
          </div>
          {isMultiPart && totals.totalExpLeft > 0 && (
            <div className="flex flex-wrap gap-1 mt-0.5">
              {parts.map((p) =>
                (totals.expLeftByPart[p.key] || 0) > 0 ? (
                  <span
                    key={p.key}
                    className="text-[9.5px] font-bold text-amber-700 dark:text-amber-300 tabular-nums"
                  >
                    +{fmtInt(totals.expLeftByPart[p.key])} {p.label}
                  </span>
                ) : null
              )}
            </div>
          )}
        </div>

        <div
          className={`rounded-xl border px-3 py-2 flex items-center justify-between gap-2 ${diffToneClasses(
            totals.totalDiff,
            totals.anyActualEntered
          )}`}
        >
          <div className="min-w-0">
            <div className="text-[10px] font-bold opacity-85 flex items-center gap-1">
              <CheckCircle2 className="w-3 h-3 shrink-0" />
              <span>صافي الفرق (الفعلي − المتوقع)</span>
            </div>
            <div className="text-sm font-black tabular-nums mt-0.5" dir="ltr">
              {totals.anyActualEntered ? fmtSigned(totals.totalDiff) : '—'}
            </div>
          </div>
          {totals.anyActualEntered && (
            <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-white/70 dark:bg-black/20">
              {totals.totalDiff === 0 ? 'مطابق' : totals.totalDiff < 0 ? 'عجز' : 'زيادة'}
            </span>
          )}
        </div>
      </div>

      {/* Interactive Variance Matrix Table */}
      <div className="rounded-xl border border-slate-200 dark:border-[#3c4043] overflow-hidden bg-white dark:bg-[#1e1f20]">
        <div className="px-3 py-2 bg-slate-50 dark:bg-[#28292c] border-b border-slate-200 dark:border-[#3c4043] flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-xs font-black text-slate-800 dark:text-[#e3e3e3]">
              جدول فروق وبواقي التعبئة والتغليف (المتوقع مقابل الفعلي)
            </span>
            <span className="text-[10px] font-mono font-bold text-slate-500 dark:text-[#9aa0a6] tabular-nums">
              {toLatinDigits(effectiveColors.length)} ألوان × {toLatinDigits(effectiveSizes.length)}{' '}
              مقاسات
            </span>
          </div>

          {!readOnly && expected && totals.totalExpSets > 0 && (
            <button
              type="button"
              onClick={handleAutoFillFromExpected}
              className="px-2.5 py-1 rounded-lg text-[11px] font-extrabold bg-indigo-50 dark:bg-[#1e1f20] text-indigo-700 dark:text-[#8ab4f8] border border-indigo-200 dark:border-[#3c4043] hover:bg-indigo-100 dark:hover:bg-[#323438] transition inline-flex items-center gap-1 cursor-pointer"
              title="ملء الخانات الفعلية بنفس القيم المتوقعة ثم تعديل الفروق فقط"
            >
              <Sparkles className="w-3 h-3" />
              <span>تعبئة المطابق للمتوقع</span>
            </button>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs text-center border-collapse">
            <thead>
              <tr className="bg-slate-50/70 dark:bg-[#28292c]/80 text-slate-600 dark:text-[#c4c7c5] font-bold">
                <th className="px-2.5 py-2 border border-slate-200 dark:border-[#3c4043] min-w-[90px]">
                  اللون
                </th>
                <th className="px-2 py-2 border border-slate-200 dark:border-[#3c4043] min-w-[82px]">
                  البيان
                </th>
                {effectiveSizes.map((sz) => (
                  <th
                    key={sz}
                    className="px-1.5 py-2 border border-slate-200 dark:border-[#3c4043] min-w-[92px] font-mono tabular-nums"
                  >
                    {sz.includes('مقاس') ? sz : `مقاس ${sz}`}
                  </th>
                ))}
                <th className="px-2.5 py-2 border border-slate-200 dark:border-[#3c4043] min-w-[92px]">
                  إجمالي اللون
                </th>
              </tr>
            </thead>
            <tbody>
              {effectiveColors.map((col, idx) => (
                <React.Fragment key={`${col}-${idx}`}>
                  {/* Row 1: Expected (System) */}
                  <tr className={idx > 0 ? 'border-t-2 border-slate-300 dark:border-[#5f6368]' : ''}>
                    <td
                      rowSpan={3}
                      className="px-2.5 py-2 border border-slate-200 dark:border-[#3c4043] font-black text-slate-900 dark:text-[#e3e3e3] bg-slate-50/40 dark:bg-[#28292c]/40"
                    >
                      {col}
                    </td>
                    <td className="px-2 py-1.5 border border-slate-200 dark:border-[#3c4043] font-bold text-indigo-700 dark:text-[#8ab4f8] bg-indigo-50/40 dark:bg-[#28292c]/60 whitespace-nowrap">
                      المتوقع
                    </td>
                    {effectiveSizes.map((sz) => {
                      const expC = getExpCell(col, sz);
                      const expSets = toNonNegInt(expC?.expected_sets);
                      const expLeftovers = expC?.expected_leftovers || {};
                      const posLefts = Object.entries(expLeftovers).filter(
                        ([, v]) => toNonNegInt(v) > 0
                      );
                      return (
                        <td
                          key={`exp-${col}-${sz}`}
                          className="px-1.5 py-1.5 border border-slate-200 dark:border-[#3c4043] bg-indigo-50/20 dark:bg-[#28292c]/30"
                        >
                          <div className="font-mono font-black tabular-nums text-slate-900 dark:text-[#e3e3e3]">
                            {fmtInt(expSets)}{' '}
                            <span className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                              {unitWord}
                            </span>
                          </div>
                          {posLefts.length > 0 && (
                            <div className="mt-0.5 flex flex-wrap justify-center gap-1">
                              {posLefts.map(([pk, v]) => (
                                <span
                                  key={pk}
                                  className="px-1.5 py-0.2 rounded-full text-[9.5px] font-black tabular-nums bg-amber-100/90 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60"
                                >
                                  +{fmtInt(toNonNegInt(v))} {partLabelMap[pk] || pk}
                                </span>
                              ))}
                            </div>
                          )}
                        </td>
                      );
                    })}
                    <td className="px-2 py-1.5 border border-slate-200 dark:border-[#3c4043] font-mono font-black tabular-nums text-indigo-800 dark:text-[#8ab4f8] bg-indigo-50/30 dark:bg-[#28292c]/50">
                      <div>{fmtInt(totals.colorExpSets[col] || 0)}</div>
                      {(totals.colorExpLeft[col] || 0) > 0 && (
                        <div className="text-[9.5px] font-bold text-amber-700 dark:text-amber-300">
                          +{fmtInt(totals.colorExpLeft[col])} باقي
                        </div>
                      )}
                    </td>
                  </tr>

                  {/* Row 2: Actual Packed Sets + Instant Diff Badge */}
                  <tr>
                    <td className="px-2 py-1.5 border border-slate-200 dark:border-[#3c4043] font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-50/40 dark:bg-emerald-950/20 whitespace-nowrap">
                      المعبّأ الفعلي
                    </td>
                    {effectiveSizes.map((sz) => {
                      const expSets = toNonNegInt(getExpCell(col, sz)?.expected_sets);
                      const varC = getVarCell(col, sz);
                      const hasPacked =
                        varC !== null &&
                        varC.packed_sets !== undefined &&
                        varC.packed_sets !== null;
                      const packedVal = hasPacked ? toNonNegInt(varC?.packed_sets) : undefined;
                      const cellDiff = packedVal !== undefined ? packedVal - expSets : null;
                      return (
                        <td
                          key={`act-${col}-${sz}`}
                          className="p-1 border border-slate-200 dark:border-[#3c4043]"
                        >
                          <div className="space-y-1">
                            <input
                              type="number"
                              min={0}
                              step={1}
                              inputMode="numeric"
                              dir="ltr"
                              disabled={readOnly}
                              value={packedVal === undefined ? '' : String(packedVal)}
                              placeholder={expSets > 0 ? String(expSets) : '0'}
                              onChange={(e) => updatePackedSets(col, sz, e.target.value)}
                              className="w-full text-center font-mono font-bold tabular-nums text-xs px-1.5 py-1.5 rounded-lg bg-slate-50/70 dark:bg-[#28292c] border border-slate-200/80 dark:border-[#3c4043] text-slate-900 dark:text-[#e3e3e3] focus:bg-white dark:focus:bg-[#1e1f20] focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500/40 outline-none disabled:opacity-60"
                            />
                            {cellDiff !== null && (
                              <div
                                dir="ltr"
                                className={`inline-block px-1.5 py-0.2 rounded-full text-[9.5px] font-mono font-black tabular-nums ${
                                  cellDiff === 0
                                    ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300'
                                    : cellDiff < 0
                                      ? 'bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300'
                                      : 'bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300'
                                }`}
                              >
                                {cellDiff === 0 ? '✓ 0' : fmtSigned(cellDiff)}
                              </div>
                            )}
                          </div>
                        </td>
                      );
                    })}
                    <td className="px-2 py-1.5 border border-slate-200 dark:border-[#3c4043] font-mono font-black tabular-nums bg-emerald-50/25 dark:bg-emerald-950/15">
                      <div className="text-emerald-700 dark:text-emerald-300">
                        {totals.colorHasActual[col] ? fmtInt(totals.colorActPacked[col] || 0) : '—'}
                      </div>
                      {totals.colorHasActual[col] && (
                        <div
                          dir="ltr"
                          className={`text-[9.5px] font-black ${
                            (totals.colorDiff[col] || 0) === 0
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : (totals.colorDiff[col] || 0) < 0
                                ? 'text-rose-600 dark:text-rose-400'
                                : 'text-amber-700 dark:text-amber-300'
                          }`}
                        >
                          {fmtSigned(totals.colorDiff[col] || 0)}
                        </div>
                      )}
                    </td>
                  </tr>

                  {/* Row 3: Actual Leftovers per part */}
                  <tr>
                    <td className="px-2 py-1.5 border border-slate-200 dark:border-[#3c4043] font-bold text-amber-700 dark:text-amber-300 bg-amber-50/40 dark:bg-amber-950/20 whitespace-nowrap">
                      {isMultiPart ? 'البواقي الفعلية' : 'بواقي / عجز'}
                    </td>
                    {effectiveSizes.map((sz) => {
                      const varC = getVarCell(col, sz);
                      const actLeftMap = varC?.leftovers || {};
                      return (
                        <td
                          key={`left-${col}-${sz}`}
                          className="p-1 border border-slate-200 dark:border-[#3c4043]"
                        >
                          {isMultiPart ? (
                            <div className="space-y-1">
                              {parts.map((p) => {
                                const lv = toNonNegInt(actLeftMap[p.key]);
                                return (
                                  <div
                                    key={p.key}
                                    className="flex items-center gap-1"
                                  >
                                    <span
                                      className="text-[9.5px] font-bold text-slate-500 dark:text-[#9aa0a6] truncate min-w-[36px] text-start"
                                      title={p.label}
                                    >
                                      {p.label}
                                    </span>
                                    <input
                                      type="number"
                                      min={0}
                                      step={1}
                                      inputMode="numeric"
                                      dir="ltr"
                                      disabled={readOnly}
                                      value={lv === 0 ? '' : String(lv)}
                                      placeholder="0"
                                      onChange={(e) =>
                                        updateLeftover(col, sz, p.key, e.target.value)
                                      }
                                      className="w-full min-w-[38px] text-center font-mono font-bold tabular-nums text-[11px] px-1 py-1 rounded-md bg-slate-50/70 dark:bg-[#28292c] border border-slate-200/80 dark:border-[#3c4043] text-slate-900 dark:text-[#e3e3e3] focus:bg-white dark:focus:bg-[#1e1f20] focus:border-amber-500 focus:ring-1 focus:ring-amber-500/40 outline-none disabled:opacity-60"
                                    />
                                  </div>
                                );
                              })}
                            </div>
                          ) : (
                            (() => {
                              const singleKey = parts[0]?.key || 'single';
                              const lv =
                                toNonNegInt(actLeftMap[singleKey]) ||
                                toNonNegInt(varC?.actual_leftover);
                              return (
                                <input
                                  type="number"
                                  min={0}
                                  step={1}
                                  inputMode="numeric"
                                  dir="ltr"
                                  disabled={readOnly}
                                  value={lv === 0 ? '' : String(lv)}
                                  placeholder="0"
                                  onChange={(e) =>
                                    updateLeftover(col, sz, singleKey, e.target.value)
                                  }
                                  className="w-full text-center font-mono font-bold tabular-nums text-xs px-1.5 py-1.5 rounded-lg bg-slate-50/70 dark:bg-[#28292c] border border-slate-200/80 dark:border-[#3c4043] text-slate-900 dark:text-[#e3e3e3] focus:bg-white dark:focus:bg-[#1e1f20] focus:border-amber-500 focus:ring-1 focus:ring-amber-500/40 outline-none disabled:opacity-60"
                                />
                              );
                            })()
                          )}
                        </td>
                      );
                    })}
                    <td className="px-2 py-1.5 border border-slate-200 dark:border-[#3c4043] font-mono font-black tabular-nums text-amber-700 dark:text-amber-300 bg-amber-50/25 dark:bg-amber-950/15">
                      {fmtInt(totals.colorActLeft[col] || 0)}
                    </td>
                  </tr>
                </React.Fragment>
              ))}
            </tbody>
            <tfoot>
              <tr className="bg-indigo-50/40 dark:bg-[#28292c]/80 font-black">
                <td
                  colSpan={2}
                  className="px-2.5 py-2 border border-slate-200 dark:border-[#3c4043] text-right text-indigo-900 dark:text-[#8ab4f8]"
                >
                  إجمالي المتوقع
                </td>
                {effectiveSizes.map((sz) => (
                  <td
                    key={`sum-exp-${sz}`}
                    className="px-2 py-2 border border-slate-200 dark:border-[#3c4043] font-mono tabular-nums text-indigo-800 dark:text-[#8ab4f8]"
                  >
                    {fmtInt(totals.sizeExpSets[sz] || 0)}
                    {(totals.sizeExpLeft[sz] || 0) > 0 && (
                      <span className="block text-[9.5px] font-bold text-amber-700 dark:text-amber-300">
                        +{fmtInt(totals.sizeExpLeft[sz])} باقي
                      </span>
                    )}
                  </td>
                ))}
                <td className="px-2 py-2 border border-slate-200 dark:border-[#3c4043] font-mono tabular-nums text-indigo-900 dark:text-[#8ab4f8]">
                  {fmtInt(totals.totalExpSets)}
                </td>
              </tr>

              <tr className="bg-emerald-50/40 dark:bg-emerald-950/20 font-black">
                <td
                  colSpan={2}
                  className="px-2.5 py-2 border border-slate-200 dark:border-[#3c4043] text-right text-emerald-900 dark:text-emerald-200"
                >
                  إجمالي المعبّأ الفعلي
                </td>
                {effectiveSizes.map((sz) => (
                  <td
                    key={`sum-act-${sz}`}
                    className="px-2 py-2 border border-slate-200 dark:border-[#3c4043] font-mono tabular-nums text-emerald-800 dark:text-emerald-200"
                  >
                    {totals.sizeHasActual[sz] ? fmtInt(totals.sizeActPacked[sz] || 0) : '—'}
                  </td>
                ))}
                <td className="px-2 py-2 border border-slate-200 dark:border-[#3c4043] font-mono tabular-nums text-emerald-900 dark:text-emerald-200">
                  {totals.anyActualEntered ? fmtInt(totals.totalActPacked) : '—'}
                </td>
              </tr>

              <tr className="bg-amber-50/40 dark:bg-amber-950/20 font-black">
                <td
                  colSpan={2}
                  className="px-2.5 py-2 border border-slate-200 dark:border-[#3c4043] text-right text-amber-900 dark:text-amber-200"
                >
                  إجمالي البواقي الفعلية
                </td>
                {effectiveSizes.map((sz) => (
                  <td
                    key={`sum-left-${sz}`}
                    className="px-2 py-2 border border-slate-200 dark:border-[#3c4043] font-mono tabular-nums text-amber-800 dark:text-amber-200"
                  >
                    {fmtInt(totals.sizeActLeft[sz] || 0)}
                  </td>
                ))}
                <td className="px-2 py-2 border border-slate-200 dark:border-[#3c4043] font-mono tabular-nums text-amber-900 dark:text-amber-200">
                  {fmtInt(totals.totalActLeft)}
                </td>
              </tr>

              <tr className="bg-slate-100/80 dark:bg-[#28292c] font-black">
                <td
                  colSpan={2}
                  className="px-2.5 py-2 border border-slate-200 dark:border-[#3c4043] text-right text-slate-900 dark:text-[#e3e3e3]"
                >
                  صافي الفرق (الفعلي − المتوقع)
                </td>
                {effectiveSizes.map((sz) => {
                  const d = totals.sizeDiff[sz] || 0;
                  const entered = totals.sizeHasActual[sz];
                  return (
                    <td
                      key={`sum-diff-${sz}`}
                      dir="ltr"
                      className={`px-2 py-2 border border-slate-200 dark:border-[#3c4043] font-mono tabular-nums ${
                        !entered
                          ? 'text-slate-400 dark:text-[#9aa0a6]'
                          : d === 0
                            ? 'text-emerald-700 dark:text-emerald-300'
                            : d < 0
                              ? 'text-rose-700 dark:text-rose-300'
                              : 'text-amber-800 dark:text-amber-300'
                      }`}
                    >
                      {entered ? fmtSigned(d) : '—'}
                    </td>
                  );
                })}
                <td
                  dir="ltr"
                  className={`px-2 py-2 border border-slate-200 dark:border-[#3c4043] font-mono tabular-nums ${
                    !totals.anyActualEntered
                      ? 'text-slate-400 dark:text-[#9aa0a6]'
                      : totals.totalDiff === 0
                        ? 'text-emerald-700 dark:text-emerald-300'
                        : totals.totalDiff < 0
                          ? 'text-rose-700 dark:text-rose-300'
                          : 'text-amber-800 dark:text-amber-300'
                  }`}
                >
                  {totals.anyActualEntered ? fmtSigned(totals.totalDiff) : '—'}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>
    </div>
  );
};
