import React, { useMemo } from 'react';
import { AlertTriangle, Wrench, PackageX } from 'lucide-react';
import type { FinishingDefectsMatrix } from '../types';
import { toLatinDigits } from '../utils/latinDigits';

interface FinishingDefectsMatrixTableProps {
  colors: string[];
  sizes: string[];
  piecesCount: number;
  value: FinishingDefectsMatrix;
  onChange: (next: FinishingDefectsMatrix) => void;
  readOnly?: boolean;
}

const toNonNegInt = (raw: unknown): number => {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.floor(n);
};

const fmtInt = (val: number): string =>
  toLatinDigits(Math.max(0, Math.round(val)).toLocaleString('en-US'));

const fmtPct = (num: number, denom: number): string => {
  if (!denom || denom <= 0) return '0.0%';
  return toLatinDigits(`${((num / denom) * 100).toFixed(2)}%`);
};

export const FinishingDefectsMatrixTable: React.FC<FinishingDefectsMatrixTableProps> = ({
  colors,
  sizes,
  piecesCount,
  value,
  onChange,
  readOnly = false
}) => {
  const rawCells = value?.cells && typeof value.cells === 'object' ? value.cells : {};
  const rawShortages =
    value?.shortages && typeof value.shortages === 'object' ? value.shortages : {};

  // دمج الألوان والمقاسات بحيث تظهر كل ألوان ومقاسات الموديل بالإضافة لأي قيم مسجلة مسبقاً
  const effectiveSizes = useMemo(() => {
    const set = new Set<string>();
    (sizes.length > 0 ? sizes : ['S', 'M', 'L', 'XL']).forEach((s) => {
      const clean = toLatinDigits(String(s || '').trim());
      if (clean) set.add(clean);
    });
    if (Array.isArray(value?.sizes)) {
      value.sizes.forEach((s) => {
        const clean = toLatinDigits(String(s || '').trim());
        if (clean) set.add(clean);
      });
    }
    Object.keys(rawShortages).forEach((s) => {
      const clean = toLatinDigits(String(s || '').trim());
      if (clean && toNonNegInt(rawShortages[s]) > 0) set.add(clean);
    });
    Object.values(rawCells).forEach((sizeMap) => {
      if (!sizeMap || typeof sizeMap !== 'object') return;
      Object.entries(sizeMap).forEach(([sz, entry]) => {
        const clean = toLatinDigits(String(sz || '').trim());
        if (clean && (toNonNegInt(entry?.repairs) > 0 || toNonNegInt(entry?.scrap) > 0)) {
          set.add(clean);
        }
      });
    });
    return Array.from(set);
  }, [sizes, value?.sizes, rawShortages, rawCells]);

  const effectiveColors = useMemo(() => {
    const set = new Set<string>();
    colors.forEach((c) => {
      const clean = toLatinDigits(String(c || '').trim());
      if (clean) set.add(clean);
    });
    if (Array.isArray(value?.colors)) {
      value.colors.forEach((c) => {
        const clean = toLatinDigits(String(c || '').trim());
        if (clean) set.add(clean);
      });
    }
    Object.entries(rawCells).forEach(([col, sizeMap]) => {
      const clean = toLatinDigits(String(col || '').trim());
      if (!clean || !sizeMap || typeof sizeMap !== 'object') return;
      const hasVal = Object.values(sizeMap).some(
        (entry) => toNonNegInt(entry?.repairs) > 0 || toNonNegInt(entry?.scrap) > 0
      );
      if (hasVal) set.add(clean);
    });
    const list = Array.from(set);
    return list.length > 0 ? list : ['اللون الافتراضي'];
  }, [colors, value?.colors, rawCells]);

  const getCellVal = (color: string, size: string, kind: 'repairs' | 'scrap'): number => {
    const byColor =
      rawCells[color] ||
      Object.entries(rawCells).find(([k]) => toLatinDigits(k).trim() === color)?.[1];
    if (!byColor || typeof byColor !== 'object') return 0;
    const entry =
      byColor[size] ||
      Object.entries(byColor).find(([k]) => toLatinDigits(k).trim() === size)?.[1];
    return toNonNegInt(entry?.[kind]);
  };

  const getShortageVal = (size: string): number => {
    if (size in rawShortages) return toNonNegInt(rawShortages[size]);
    const match = Object.entries(rawShortages).find(([k]) => toLatinDigits(k).trim() === size);
    return match ? toNonNegInt(match[1]) : 0;
  };

  const updateCell = (color: string, size: string, kind: 'repairs' | 'scrap', rawStr: string) => {
    if (readOnly) return;
    const num = toNonNegInt(toLatinDigits(rawStr));
    const nextCells: Record<string, Record<string, { repairs: number; scrap: number }>> = {};

    // نسخ الخلايا الحالية مع توحيد المفاتيح
    Object.entries(rawCells).forEach(([cKey, sizeMap]) => {
      if (!sizeMap || typeof sizeMap !== 'object') return;
      const cleanC = toLatinDigits(cKey).trim();
      if (!cleanC) return;
      nextCells[cleanC] = {};
      Object.entries(sizeMap).forEach(([sKey, entry]) => {
        const cleanS = toLatinDigits(sKey).trim();
        if (!cleanS || !entry) return;
        const rep = toNonNegInt(entry.repairs);
        const scr = toNonNegInt(entry.scrap);
        if (rep > 0 || scr > 0) {
          nextCells[cleanC][cleanS] = { repairs: rep, scrap: scr };
        }
      });
    });

    if (!nextCells[color]) nextCells[color] = {};
    const cur = nextCells[color][size] || { repairs: 0, scrap: 0 };
    const updatedEntry = {
      repairs: kind === 'repairs' ? num : cur.repairs,
      scrap: kind === 'scrap' ? num : cur.scrap
    };
    if (updatedEntry.repairs === 0 && updatedEntry.scrap === 0) {
      delete nextCells[color][size];
      if (Object.keys(nextCells[color]).length === 0) {
        delete nextCells[color];
      }
    } else {
      nextCells[color][size] = updatedEntry;
    }

    onChange({
      colors: effectiveColors,
      sizes: effectiveSizes,
      cells: nextCells,
      shortages: { ...rawShortages }
    });
  };

  const updateShortage = (size: string, rawStr: string) => {
    if (readOnly) return;
    const num = toNonNegInt(toLatinDigits(rawStr));
    const nextShortages: Record<string, number> = {};
    Object.entries(rawShortages).forEach(([sKey, val]) => {
      const cleanS = toLatinDigits(sKey).trim();
      const cnt = toNonNegInt(val);
      if (cleanS && cnt > 0) nextShortages[cleanS] = cnt;
    });
    if (num > 0) {
      nextShortages[size] = num;
    } else {
      delete nextShortages[size];
    }

    onChange({
      colors: effectiveColors,
      sizes: effectiveSizes,
      cells: { ...rawCells },
      shortages: nextShortages
    });
  };

  const totals = useMemo(() => {
    const colorRepairs: Record<string, number> = {};
    const colorScrap: Record<string, number> = {};
    const sizeRepairs: Record<string, number> = {};
    const sizeScrap: Record<string, number> = {};
    const sizeShortages: Record<string, number> = {};

    effectiveSizes.forEach((sz) => {
      sizeRepairs[sz] = 0;
      sizeScrap[sz] = 0;
      sizeShortages[sz] = getShortageVal(sz);
    });

    let totalRepairs = 0;
    let totalScrap = 0;
    effectiveColors.forEach((col) => {
      let cRep = 0;
      let cScr = 0;
      effectiveSizes.forEach((sz) => {
        const r = getCellVal(col, sz, 'repairs');
        const s = getCellVal(col, sz, 'scrap');
        cRep += r;
        cScr += s;
        sizeRepairs[sz] += r;
        sizeScrap[sz] += s;
      });
      colorRepairs[col] = cRep;
      colorScrap[col] = cScr;
      totalRepairs += cRep;
      totalScrap += cScr;
    });

    const totalShortages = effectiveSizes.reduce((acc, sz) => acc + sizeShortages[sz], 0);
    const repairsRate = piecesCount > 0 ? (totalRepairs / piecesCount) * 100 : 0;
    const scrapRate = piecesCount > 0 ? (totalScrap / piecesCount) * 100 : 0;

    return {
      colorRepairs,
      colorScrap,
      sizeRepairs,
      sizeScrap,
      sizeShortages,
      totalRepairs,
      totalScrap,
      totalShortages,
      repairsRate,
      scrapRate
    };
  }, [effectiveColors, effectiveSizes, rawCells, rawShortages, piecesCount]);

  return (
    <div className="space-y-3">
      {/* Live KPI Summary Strip */}
      <div className="grid grid-cols-3 gap-2">
        <div
          className={`rounded-xl border px-3 py-2 flex items-center justify-between gap-2 ${
            totals.repairsRate > 10
              ? 'bg-rose-50/70 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800/60'
              : totals.repairsRate > 2
                ? 'bg-amber-50/70 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800/60'
                : 'bg-slate-50 dark:bg-[#28292c] border-slate-200 dark:border-[#3c4043]'
          }`}
        >
          <div className="min-w-0">
            <div className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6] flex items-center gap-1">
              <Wrench className="w-3 h-3 text-amber-600 dark:text-amber-400 shrink-0" />
              <span>التصاليح</span>
            </div>
            <div className="text-sm font-black text-slate-900 dark:text-[#e3e3e3] tabular-nums mt-0.5">
              {fmtInt(totals.totalRepairs)}
            </div>
          </div>
          <span
            className={`px-2 py-0.5 rounded-full text-[10px] font-mono font-black tabular-nums ${
              totals.repairsRate > 10
                ? 'bg-rose-100 dark:bg-rose-900/60 text-rose-700 dark:text-rose-300'
                : totals.repairsRate > 2
                  ? 'bg-amber-100 dark:bg-amber-900/60 text-amber-800 dark:text-amber-200'
                  : 'bg-emerald-100 dark:bg-emerald-900/50 text-emerald-700 dark:text-emerald-300'
            }`}
          >
            {fmtPct(totals.totalRepairs, piecesCount)}
          </span>
        </div>

        <div
          className={`rounded-xl border px-3 py-2 flex items-center justify-between gap-2 ${
            totals.scrapRate > 3
              ? 'bg-rose-50/70 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800/60'
              : totals.scrapRate > 0.5
                ? 'bg-amber-50/70 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800/60'
                : 'bg-slate-50 dark:bg-[#28292c] border-slate-200 dark:border-[#3c4043]'
          }`}
        >
          <div className="min-w-0">
            <div className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6] flex items-center gap-1">
              <AlertTriangle className="w-3 h-3 text-rose-600 dark:text-rose-400 shrink-0" />
              <span>الهالك</span>
            </div>
            <div className="text-sm font-black text-slate-900 dark:text-[#e3e3e3] tabular-nums mt-0.5">
              {fmtInt(totals.totalScrap)}
            </div>
          </div>
          <span
            className={`px-2 py-0.5 rounded-full text-[10px] font-mono font-black tabular-nums ${
              totals.scrapRate > 3
                ? 'bg-rose-100 dark:bg-rose-900/60 text-rose-700 dark:text-rose-300'
                : totals.scrapRate > 0.5
                  ? 'bg-amber-100 dark:bg-amber-900/60 text-amber-800 dark:text-amber-200'
                  : 'bg-emerald-100 dark:bg-emerald-900/50 text-emerald-700 dark:text-emerald-300'
            }`}
          >
            {fmtPct(totals.totalScrap, piecesCount)}
          </span>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] px-3 py-2 flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6] flex items-center gap-1">
              <PackageX className="w-3 h-3 text-purple-600 dark:text-purple-400 shrink-0" />
              <span>العواجز</span>
            </div>
            <div className="text-sm font-black text-slate-900 dark:text-[#e3e3e3] tabular-nums mt-0.5">
              {fmtInt(totals.totalShortages)}
            </div>
          </div>
          <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold tabular-nums bg-purple-50 dark:bg-purple-950/50 text-purple-700 dark:text-purple-300">
            {fmtPct(totals.totalShortages, piecesCount)}
          </span>
        </div>
      </div>

      {/* Interactive Matrix Table */}
      <div className="rounded-xl border border-slate-200 dark:border-[#3c4043] overflow-hidden bg-white dark:bg-[#1e1f20]">
        <div className="px-3 py-2 bg-slate-50 dark:bg-[#28292c] border-b border-slate-200 dark:border-[#3c4043] flex items-center justify-between gap-2">
          <span className="text-xs font-black text-slate-800 dark:text-[#e3e3e3]">
            جدول التصاليح والهوالك والعواجز
          </span>
          <span className="text-[10px] font-mono font-bold text-slate-500 dark:text-[#9aa0a6] tabular-nums">
            {toLatinDigits(effectiveColors.length)} ألوان × {toLatinDigits(effectiveSizes.length)}{' '}
            مقاسات
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs text-center border-collapse">
            <thead>
              <tr className="bg-slate-50/70 dark:bg-[#28292c]/80 text-slate-600 dark:text-[#c4c7c5] font-bold">
                <th className="px-2.5 py-2 border border-slate-200 dark:border-[#3c4043] min-w-[96px]">
                  اللون
                </th>
                <th className="px-2 py-2 border border-slate-200 dark:border-[#3c4043] min-w-[64px]">
                  النوع
                </th>
                {effectiveSizes.map((sz) => (
                  <th
                    key={sz}
                    className="px-1.5 py-2 border border-slate-200 dark:border-[#3c4043] min-w-[66px] font-mono tabular-nums"
                  >
                    {sz.includes('مقاس') ? sz : `مقاس ${sz}`}
                  </th>
                ))}
                <th className="px-2.5 py-2 border border-slate-200 dark:border-[#3c4043] min-w-[78px]">
                  إجمالي اللون
                </th>
              </tr>
            </thead>
            <tbody>
              {effectiveColors.map((col, idx) => (
                <React.Fragment key={`${col}-${idx}`}>
                  <tr className={idx > 0 ? 'border-t-2 border-slate-300 dark:border-[#5f6368]' : ''}>
                    <td
                      rowSpan={2}
                      className="px-2.5 py-2 border border-slate-200 dark:border-[#3c4043] font-black text-slate-900 dark:text-[#e3e3e3] bg-slate-50/40 dark:bg-[#28292c]/40"
                    >
                      {col}
                    </td>
                    <td className="px-2 py-1.5 border border-slate-200 dark:border-[#3c4043] font-bold text-amber-700 dark:text-amber-300 bg-amber-50/40 dark:bg-amber-950/20 whitespace-nowrap">
                      تصاليح
                    </td>
                    {effectiveSizes.map((sz) => {
                      const val = getCellVal(col, sz, 'repairs');
                      return (
                        <td
                          key={`rep-${col}-${sz}`}
                          className="p-1 border border-slate-200 dark:border-[#3c4043]"
                        >
                          <input
                            type="number"
                            min={0}
                            step={1}
                            inputMode="numeric"
                            dir="ltr"
                            disabled={readOnly}
                            value={val === 0 ? '' : String(val)}
                            placeholder="0"
                            onChange={(e) => updateCell(col, sz, 'repairs', e.target.value)}
                            className="w-full text-center font-mono font-bold tabular-nums text-xs px-1.5 py-1.5 rounded-lg bg-slate-50/70 dark:bg-[#28292c] border border-slate-200/80 dark:border-[#3c4043] text-slate-900 dark:text-[#e3e3e3] focus:bg-white dark:focus:bg-[#1e1f20] focus:border-amber-500 focus:ring-1 focus:ring-amber-500/40 outline-none disabled:opacity-60"
                          />
                        </td>
                      );
                    })}
                    <td className="px-2 py-1.5 border border-slate-200 dark:border-[#3c4043] font-mono font-black tabular-nums text-amber-700 dark:text-amber-300 bg-amber-50/30 dark:bg-amber-950/20">
                      {fmtInt(totals.colorRepairs[col] || 0)}
                    </td>
                  </tr>

                  <tr>
                    <td className="px-2 py-1.5 border border-slate-200 dark:border-[#3c4043] font-bold text-rose-700 dark:text-rose-300 bg-rose-50/40 dark:bg-rose-950/20 whitespace-nowrap">
                      هالك
                    </td>
                    {effectiveSizes.map((sz) => {
                      const val = getCellVal(col, sz, 'scrap');
                      return (
                        <td
                          key={`scr-${col}-${sz}`}
                          className="p-1 border border-slate-200 dark:border-[#3c4043]"
                        >
                          <input
                            type="number"
                            min={0}
                            step={1}
                            inputMode="numeric"
                            dir="ltr"
                            disabled={readOnly}
                            value={val === 0 ? '' : String(val)}
                            placeholder="0"
                            onChange={(e) => updateCell(col, sz, 'scrap', e.target.value)}
                            className="w-full text-center font-mono font-bold tabular-nums text-xs px-1.5 py-1.5 rounded-lg bg-slate-50/70 dark:bg-[#28292c] border border-slate-200/80 dark:border-[#3c4043] text-slate-900 dark:text-[#e3e3e3] focus:bg-white dark:focus:bg-[#1e1f20] focus:border-rose-500 focus:ring-1 focus:ring-rose-500/40 outline-none disabled:opacity-60"
                          />
                        </td>
                      );
                    })}
                    <td className="px-2 py-1.5 border border-slate-200 dark:border-[#3c4043] font-mono font-black tabular-nums text-rose-700 dark:text-rose-300 bg-rose-50/30 dark:bg-rose-950/20">
                      {fmtInt(totals.colorScrap[col] || 0)}
                    </td>
                  </tr>
                </React.Fragment>
              ))}
            </tbody>
            <tfoot>
              <tr className="bg-amber-50/50 dark:bg-amber-950/25 font-black">
                <td
                  colSpan={2}
                  className="px-2.5 py-2 border border-slate-200 dark:border-[#3c4043] text-right text-amber-900 dark:text-amber-200"
                >
                  إجمالي المقاس — تصاليح
                </td>
                {effectiveSizes.map((sz) => (
                  <td
                    key={`sum-rep-${sz}`}
                    className="px-2 py-2 border border-slate-200 dark:border-[#3c4043] font-mono tabular-nums text-amber-800 dark:text-amber-200"
                  >
                    {fmtInt(totals.sizeRepairs[sz] || 0)}
                  </td>
                ))}
                <td className="px-2 py-2 border border-slate-200 dark:border-[#3c4043] font-mono tabular-nums text-amber-900 dark:text-amber-200">
                  {fmtInt(totals.totalRepairs)}
                </td>
              </tr>

              <tr className="bg-rose-50/50 dark:bg-rose-950/25 font-black">
                <td
                  colSpan={2}
                  className="px-2.5 py-2 border border-slate-200 dark:border-[#3c4043] text-right text-rose-900 dark:text-rose-200"
                >
                  إجمالي المقاس — هالك
                </td>
                {effectiveSizes.map((sz) => (
                  <td
                    key={`sum-scr-${sz}`}
                    className="px-2 py-2 border border-slate-200 dark:border-[#3c4043] font-mono tabular-nums text-rose-800 dark:text-rose-200"
                  >
                    {fmtInt(totals.sizeScrap[sz] || 0)}
                  </td>
                ))}
                <td className="px-2 py-2 border border-slate-200 dark:border-[#3c4043] font-mono tabular-nums text-rose-900 dark:text-rose-200">
                  {fmtInt(totals.totalScrap)}
                </td>
              </tr>

              <tr className="bg-purple-50/50 dark:bg-purple-950/25 font-black">
                <td
                  colSpan={2}
                  className="px-2.5 py-2 border border-slate-200 dark:border-[#3c4043] text-right text-purple-900 dark:text-purple-200"
                >
                  العواجز (حسب المقاس)
                </td>
                {effectiveSizes.map((sz) => {
                  const val = totals.sizeShortages[sz] || 0;
                  return (
                    <td
                      key={`short-${sz}`}
                      className="p-1 border border-slate-200 dark:border-[#3c4043]"
                    >
                      <input
                        type="number"
                        min={0}
                        step={1}
                        inputMode="numeric"
                        dir="ltr"
                        disabled={readOnly}
                        value={val === 0 ? '' : String(val)}
                        placeholder="0"
                        onChange={(e) => updateShortage(sz, e.target.value)}
                        className="w-full text-center font-mono font-black tabular-nums text-xs px-1.5 py-1.5 rounded-lg bg-white dark:bg-[#1e1f20] border border-purple-200 dark:border-purple-800/60 text-purple-900 dark:text-purple-200 focus:border-purple-500 focus:ring-1 focus:ring-purple-500/40 outline-none disabled:opacity-60"
                      />
                    </td>
                  );
                })}
                <td className="px-2 py-2 border border-slate-200 dark:border-[#3c4043] font-mono tabular-nums text-purple-900 dark:text-purple-200">
                  {fmtInt(totals.totalShortages)}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>
    </div>
  );
};
