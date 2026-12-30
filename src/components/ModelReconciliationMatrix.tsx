import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Filter,
  Printer,
  Table2
} from 'lucide-react';
import type {
  AssemblyStageRecord,
  CuttingRecord,
  DesignModel,
  FinishingRecord,
  QCRecord
} from '../types';
import { toLatinDigits } from '../utils/latinDigits';
import {
  ReconciliationCellGroup,
  ReconciliationUnitDef,
  buildModelReconciliationMatrix
} from '../utils/modelReconciliation';
import {
  SubBrandPrintIdentity,
  escapeHtml,
  logClientPrintAction,
  openUnifiedPrintWindow
} from '../utils/printShared';
import { buildModelQrUrl } from '../utils/qrCode';

export interface ModelReconciliationMatrixProps {
  model: DesignModel;
  cuttingRecords: CuttingRecord[];
  qcRecords: QCRecord[];
  finishingRecords: FinishingRecord[];
  assemblyStageRecords: AssemblyStageRecord[];
  sizes?: string[];
  colors?: string[];
  siteName?: string;
  logo?: string;
  subBrand?: SubBrandPrintIdentity | null;
}

const fmtInt = (val: number): string =>
  toLatinDigits(Math.round(Number.isFinite(val) ? val : 0).toLocaleString('en-US'));

const fmtSigned = (val: number): string => {
  const n = Math.round(Number.isFinite(val) ? val : 0);
  if (n > 0) return `+${fmtInt(n)}`;
  if (n < 0) return `-${fmtInt(Math.abs(n))}`;
  return '0';
};

const PART_TONE_BADGE: Record<ReconciliationUnitDef['colorTone'], string> = {
  blue: 'bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-[#8ab4f8] border-blue-200 dark:border-blue-800/60',
  emerald:
    'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60',
  amber:
    'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800/60',
  violet:
    'bg-violet-50 dark:bg-violet-950/40 text-violet-700 dark:text-violet-300 border-violet-200 dark:border-violet-800/60',
  rose: 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800/60',
  teal: 'bg-teal-50 dark:bg-teal-950/40 text-teal-700 dark:text-teal-300 border-teal-200 dark:border-teal-800/60'
};

const PART_DOT_CLASS: Record<ReconciliationUnitDef['colorTone'], string> = {
  blue: 'bg-blue-500',
  emerald: 'bg-emerald-500',
  amber: 'bg-amber-500',
  violet: 'bg-violet-500',
  rose: 'bg-rose-500',
  teal: 'bg-teal-500'
};

export const ModelReconciliationMatrix: React.FC<ModelReconciliationMatrixProps> = ({
  model,
  cuttingRecords,
  qcRecords,
  finishingRecords,
  assemblyStageRecords,
  sizes = [],
  colors = [],
  siteName,
  logo,
  subBrand = null
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [selectedColor, setSelectedColor] = useState<string>('all');
  const [varianceOnly, setVarianceOnly] = useState(false);

  const reconciliation = useMemo(
    () =>
      buildModelReconciliationMatrix({
        model,
        cuttingRecords,
        qcRecords,
        finishingRecords,
        assemblyStageRecords,
        sizes,
        colors
      }),
    [model, cuttingRecords, qcRecords, finishingRecords, assemblyStageRecords, sizes, colors]
  );

  const { isMultiPart, units, colors: matrixColors, groups, totals } = reconciliation;
  const unitLabelMap = useMemo(() => {
    const map: Record<string, string> = {};
    units.forEach((u) => {
      map[u.key] = u.label;
    });
    return map;
  }, [units]);

  const visibleGroups = useMemo(() => {
    return groups.filter((g) => {
      if (selectedColor !== 'all' && g.color !== selectedColor) return false;
      if (varianceOnly && !g.hasVariance) return false;
      return true;
    });
  }, [groups, selectedColor, varianceOnly]);

  const visibleTotals = useMemo(() => {
    const isFiltered = selectedColor !== 'all' || varianceOnly;
    if (!isFiltered) return totals;

    let cut = 0;
    let bpGood = 0;
    let bpDef = 0;
    let hasBp = false;
    let apGood = 0;
    let apDef = 0;
    let hasAp = false;
    let asGood = 0;
    let asDef = 0;
    let hasAs = false;
    let finScrap = 0;
    let finShort = 0;
    let finRepairs = 0;
    let expectedNet = 0;
    let diffFromCutAcc = 0;
    let hasDiff = false;
    let expectedSets = 0;
    let expectedLeftovers = 0;
    let actualPackedSets = 0;
    let actualLeftovers = 0;
    let packagingDiff = 0;
    let hasActualPack = false;
    let varCount = 0;

    visibleGroups.forEach((g) => {
      if (g.hasVariance) varCount += 1;
      expectedSets += g.expectedSets;
      expectedLeftovers += g.totalExpectedLeftover;
      if (g.actualPackedSets !== null) {
        hasActualPack = true;
        actualPackedSets += g.actualPackedSets;
        packagingDiff += g.packagingDiff || 0;
      }
      if (g.totalActualLeftover > 0) {
        hasActualPack = true;
        actualLeftovers += g.totalActualLeftover;
      }
      g.parts.forEach((p) => {
        cut += p.cut;
        if (p.beforePrint.good !== null) {
          hasBp = true;
          bpGood += p.beforePrint.good;
        }
        bpDef += p.beforePrint.defect;
        if (p.afterPrint.good !== null) {
          hasAp = true;
          apGood += p.afterPrint.good;
        }
        apDef += p.afterPrint.defect;
        if (p.afterSewing.good !== null) {
          hasAs = true;
          asGood += p.afterSewing.good;
        }
        asDef += p.afterSewing.defect;
        finScrap += p.finishingScrap;
        finShort += p.finishingShortages;
        finRepairs += p.finishingRepairs;
        expectedNet += p.expectedNet;
        if (p.diffFromCut !== null) {
          hasDiff = true;
          diffFromCutAcc += p.diffFromCut;
        }
      });
    });

    return {
      ...totals,
      planned: null,
      cut,
      beforePrintGood: bpGood,
      beforePrintDefect: bpDef,
      hasBeforePrint: hasBp,
      afterPrintGood: apGood,
      afterPrintDefect: apDef,
      hasAfterPrint: hasAp,
      afterSewingGood: asGood,
      afterSewingDefect: asDef,
      hasAfterSewing: hasAs,
      finishingScrap: finScrap,
      finishingShortages: finShort,
      finishingLoss: finScrap + finShort,
      finishingRepairs: finRepairs,
      expectedNet,
      diffFromCut: hasDiff ? diffFromCutAcc : null,
      expectedSets,
      expectedLeftovers,
      actualPackedSets,
      actualLeftovers,
      packagingDiff,
      hasActualPackagingData: hasActualPack,
      varianceCellsCount: varCount
    };
  }, [selectedColor, varianceOnly, totals, visibleGroups]);

  const unitWord = isMultiPart ? 'طقم' : 'قطعة';

  const formatLeftoversList = (map: Record<string, number>): string =>
    Object.entries(map)
      .filter(([, v]) => v > 0)
      .map(([k, v]) => `+${fmtInt(v)} ${unitLabelMap[k] || k}`)
      .join('، ');

  const handlePrintMatrix = () => {
    const cleanCode = toLatinDigits(model.model_code || '');
    const filterNotes: string[] = [];
    if (selectedColor !== 'all') filterNotes.push(`اللون: ${selectedColor}`);
    if (varianceOnly) filterNotes.push('صفوف الفروق فقط');

    logClientPrintAction(
      'بطاقة الموديل الشاملة',
      `طباعة مصفوفة المطابقة الشاملة للموديل ${cleanCode}${
        filterNotes.length ? ` (${filterNotes.join(' • ')})` : ''
      }`,
      cleanCode
    );

    const fmtStageHtml = (good: number | null, defect: number): string => {
      if (good === null && defect <= 0) return '—';
      const base = good !== null ? fmtInt(good) : '0';
      return defect > 0
        ? `<div class="num">${base}</div><div class="rec-sub num">هالك ${fmtInt(defect)}</div>`
        : `<span class="num">${base}</span>`;
    };

    const renderGroupRowsHtml = (g: ReconciliationCellGroup, gIdx: number): string => {
      const span = g.parts.length;
      const expLeftTxt = formatLeftoversList(g.expectedLeftovers);
      const actLeftTxt = formatLeftoversList(g.actualLeftovers);
      const packLines: string[] = [
        `<strong>متوقع: ${fmtInt(g.expectedSets)} ${unitWord}</strong>`
      ];
      if (expLeftTxt) packLines.push(`بواقي متوقعة: ${escapeHtml(expLeftTxt)}`);
      if (g.actualPackedSets !== null) {
        packLines.push(`معبّأ فعلي: ${fmtInt(g.actualPackedSets)} ${unitWord}`);
      }
      if (actLeftTxt) packLines.push(`بواقي فعلية: ${escapeHtml(actLeftTxt)}`);
      if (g.packagingDiff !== null) {
        packLines.push(`الفرق: ${fmtSigned(g.packagingDiff)}`);
      }
      const packSummaryHtml = `<div class="rec-pack-cell">${packLines
        .map((line) => `<div>${line}</div>`)
        .join('')}</div>`;

      return g.parts
        .map((p, pIdx) => {
          const finLossHtml =
            p.finishingLoss > 0 || p.finishingRepairs > 0
              ? `<div class="num">${p.finishingLoss > 0 ? fmtInt(p.finishingLoss) : '0'}</div>${
                  p.finishingRepairs > 0
                    ? `<div class="rec-sub num">تصاليح ${fmtInt(p.finishingRepairs)}</div>`
                    : ''
                }`
              : '0';
          const diffHtml =
            p.diffFromCut === null
              ? '—'
              : `<span class="num ${p.diffFromCut !== 0 ? 'rec-strong' : ''}">${fmtSigned(
                  p.diffFromCut
                )}</span>`;
          return `<tr class="${pIdx === 0 && gIdx > 0 ? 'rec-group-sep' : ''}">
            ${
              pIdx === 0
                ? `<td rowspan="${span}" class="rec-col-key"><div>${escapeHtml(
                    g.color
                  )}</div><div class="rec-sub num">مقاس ${escapeHtml(g.size)}</div></td>`
                : ''
            }
            <td class="rec-col-part">${escapeHtml(p.unitLabel)}</td>
            <td class="num">${p.planned !== null ? fmtInt(p.planned) : '—'}</td>
            <td class="num rec-strong">${fmtInt(p.cut)}</td>
            <td>${fmtStageHtml(p.beforePrint.good, p.beforePrint.defect)}</td>
            <td>${fmtStageHtml(p.afterPrint.good, p.afterPrint.defect)}</td>
            <td>${fmtStageHtml(p.afterSewing.good, p.afterSewing.defect)}</td>
            <td>${finLossHtml}</td>
            <td class="num rec-strong">${fmtInt(p.expectedNet)}</td>
            <td>${diffHtml}</td>
            ${pIdx === 0 ? `<td rowspan="${span}">${packSummaryHtml}</td>` : ''}
          </tr>`;
        })
        .join('');
    };

    const bodyRowsHtml =
      visibleGroups.length > 0
        ? visibleGroups.map((g, idx) => renderGroupRowsHtml(g, idx)).join('')
        : `<tr><td colspan="11" style="padding:16px;font-weight:800;">لا توجد صفوف مطابقة لمعايير التصفية الحالية.</td></tr>`;

    const packFootParts: string[] = [
      `متوقع: ${fmtInt(visibleTotals.expectedSets)} ${unitWord}`
    ];
    if (visibleTotals.expectedLeftovers > 0) {
      packFootParts.push(`بواقي: +${fmtInt(visibleTotals.expectedLeftovers)}`);
    }
    if (visibleTotals.hasActualPackagingData) {
      packFootParts.push(`معبّأ: ${fmtInt(visibleTotals.actualPackedSets)} ${unitWord}`);
      packFootParts.push(`فرق: ${fmtSigned(visibleTotals.packagingDiff)}`);
    }

    const tableHtml = `
      <div class="rec-kpi-bar">
        <div class="rec-kpi"><span class="k">إجمالي المقصوص:</span> <span class="v num">${fmtInt(visibleTotals.cut)} قطعة</span></div>
        <div class="rec-kpi"><span class="k">هالك/عجز التشطيب:</span> <span class="v num">${fmtInt(visibleTotals.finishingLoss)} قطعة</span></div>
        <div class="rec-kpi"><span class="k">المتوقع للتعبئة:</span> <span class="v num">${fmtInt(visibleTotals.expectedSets)} ${unitWord}</span></div>
        ${
          visibleTotals.hasActualPackagingData
            ? `<div class="rec-kpi"><span class="k">المعبّأ الفعلي:</span> <span class="v num">${fmtInt(visibleTotals.actualPackedSets)} ${unitWord} (${fmtSigned(visibleTotals.packagingDiff)})</span></div>`
            : ''
        }
        <div class="rec-kpi"><span class="k">خانات بها فروق:</span> <span class="v num">${fmtInt(visibleTotals.varianceCellsCount)}</span></div>
      </div>

      <table class="rec-table">
        <thead>
          <tr>
            <th style="width:12%;">اللون / المقاس</th>
            <th style="width:9%;">القطعة</th>
            <th style="width:6%;">المخطط</th>
            <th style="width:7%;">المقصوص</th>
            <th style="width:8%;">قبل الطباعة</th>
            <th style="width:8%;">بعد الطباعة</th>
            <th style="width:8%;">بعد المكن</th>
            <th style="width:9%;">هالك/عجز التشطيب</th>
            <th style="width:8%;">الصافي للتعبئة</th>
            <th style="width:8%;">الفرق عن القص</th>
            <th style="width:17%;">ملخص الطقم والتعبئة</th>
          </tr>
        </thead>
        <tbody>
          ${bodyRowsHtml}
        </tbody>
        <tfoot>
          <tr class="rec-foot">
            <td colspan="2" style="text-align:right;padding-right:8px;">الإجمالي الكلي</td>
            <td class="num">${visibleTotals.planned !== null ? fmtInt(visibleTotals.planned) : '—'}</td>
            <td class="num">${fmtInt(visibleTotals.cut)}</td>
            <td class="num">${visibleTotals.hasBeforePrint ? fmtInt(visibleTotals.beforePrintGood) : '—'}</td>
            <td class="num">${visibleTotals.hasAfterPrint ? fmtInt(visibleTotals.afterPrintGood) : '—'}</td>
            <td class="num">${visibleTotals.hasAfterSewing ? fmtInt(visibleTotals.afterSewingGood) : '—'}</td>
            <td class="num">${fmtInt(visibleTotals.finishingLoss)}</td>
            <td class="num">${fmtInt(visibleTotals.expectedNet)}</td>
            <td class="num">${visibleTotals.diffFromCut !== null ? fmtSigned(visibleTotals.diffFromCut) : '—'}</td>
            <td class="num">${escapeHtml(packFootParts.join(' | '))}</td>
          </tr>
        </tfoot>
      </table>
    `;

    openUnifiedPrintWindow({
      documentTitle: `مصفوفة المطابقة الشاملة - ${cleanCode}`,
      mode: 'multi-page-table',
      orientation: 'landscape',
      header: {
        siteName,
        logo,
        subBrand,
        title: `مصفوفة المطابقة الشاملة (لون × مقاس × مرحلة)`,
        subtitle: `موديل ${cleanCode}${model.model_type ? ` — ${model.model_type}` : ''}${
          filterNotes.length ? ` (${filterNotes.join(' • ')})` : ''
        }`,
        metaItems: [
          `الموديل: ${cleanCode}`,
          `الألوان: ${fmtInt(matrixColors.length)}`,
          `الصفوف: ${fmtInt(visibleGroups.length)}`
        ],
        compact: true,
        qrCode: {
          url: buildModelQrUrl(model.id || cleanCode, 'unified_model_cards'),
          caption: cleanCode,
          sizePx: 50
        }
      },
      bodyHtml: tableHtml,
      extraCss: `
        html, body, .sheet, .print-root {
          background: #ffffff !important;
          color: #000000 !important;
        }
        .num {
          font-variant-numeric: tabular-nums;
          direction: ltr;
          unicode-bidi: isolate;
        }
        .rec-kpi-bar {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          border: 1.5px solid #000000;
          border-radius: 5px;
          padding: 5px 10px;
          margin-bottom: 8px;
          font-size: 10px;
          background: #ffffff;
        }
        .rec-kpi .k { font-weight: 900; color: #000000; }
        .rec-kpi .v { font-weight: 800; color: #000000; }
        table.rec-table {
          width: 100%;
          border-collapse: collapse !important;
          table-layout: fixed;
          font-size: 9.5px;
          background: #ffffff !important;
          color: #000000 !important;
        }
        table.rec-table th,
        table.rec-table td {
          border: 1.2px solid #000000 !important;
          padding: 4px 4px;
          text-align: center;
          vertical-align: middle;
          background: #ffffff !important;
          color: #000000 !important;
          word-wrap: break-word;
        }
        table.rec-table th {
          font-weight: 900;
          font-size: 9.5px;
          border-bottom: 2px solid #000000 !important;
        }
        table.rec-table tr.rec-group-sep td {
          border-top: 2px solid #000000 !important;
        }
        table.rec-table td.rec-col-key,
        table.rec-table td.rec-col-part {
          font-weight: 900;
        }
        .rec-strong {
          font-weight: 900;
        }
        .rec-sub {
          font-size: 8.5px;
          font-weight: 700;
          margin-top: 1px;
        }
        .rec-pack-cell {
          font-size: 8.8px;
          line-height: 1.3;
          text-align: right;
          padding: 0 3px;
        }
        table.rec-table tr.rec-foot td {
          border-top: 2px solid #000000 !important;
          font-weight: 900;
          font-size: 9.5px;
          padding: 5px 4px;
        }
      `,
      popupBlockedMessage:
        'يرجى السماح بالنوافذ المنبثقة (Pop-ups) لطباعة مصفوفة المطابقة الشاملة.'
    });
  };

  const hasVarianceAlert = totals.varianceCellsCount > 0;

  return (
    <section className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] shadow-sm overflow-hidden">
      {/* Collapsible Header Bar (Collapsed by default, shows full KPI summary pills) */}
      <button
        type="button"
        onClick={() => setIsOpen((prev) => !prev)}
        aria-expanded={isOpen}
        className="w-full p-4 text-start flex flex-col gap-3 hover:bg-slate-50/70 dark:hover:bg-[#28292c]/60 transition cursor-pointer"
      >
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-indigo-50 dark:bg-[#28292c] border border-indigo-200 dark:border-[#3c4043] text-indigo-600 dark:text-[#8ab4f8] flex items-center justify-center shrink-0">
              <Table2 className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-black text-slate-900 dark:text-[#e3e3e3] truncate">
                مصفوفة المطابقة الشاملة (لون × مقاس × مرحلة)
              </h3>
              <p className="text-[11px] font-semibold text-slate-500 dark:text-[#9aa0a6]">
                {isOpen
                  ? 'مقارنة تفصيلية لكل لون ومقاس وقطعة من القص حتى التعبئة والتغليف'
                  : 'اضغط للفتح واستعراض التتبع التفصيلي والفروق لكل لون ومقاس وقطعة'}
              </p>
            </div>
          </div>

          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-slate-100 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] text-[11px] font-black text-slate-700 dark:text-[#e3e3e3] shrink-0">
            <span>{isOpen ? 'طي الجدول' : 'فتح المصفوفة'}</span>
            {isOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </span>
        </div>

        {/* Always-visible KPI Summary Pills (Latin digits) */}
        <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-black">
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-blue-50 dark:bg-[#28292c] text-blue-800 dark:text-[#8ab4f8] border border-blue-200 dark:border-[#3c4043] tabular-nums">
            <span>إجمالي المقصوص:</span>
            <span>{fmtInt(totals.cut)} قطعة</span>
          </span>

          <span
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full border tabular-nums ${
              totals.finishingLoss > 0
                ? 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800/60'
                : 'bg-slate-100 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] border-slate-200 dark:border-[#3c4043]'
            }`}
          >
            <span>هالك/عجز التشطيب:</span>
            <span>{fmtInt(totals.finishingLoss)}</span>
          </span>

          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-indigo-50 dark:bg-[#28292c] text-indigo-800 dark:text-[#8ab4f8] border border-indigo-200 dark:border-[#3c4043] tabular-nums">
            <span>{isMultiPart ? 'الأطقم المتوقعة للتعبئة:' : 'الصافي للتعبئة:'}</span>
            <span>
              {fmtInt(totals.expectedSets)} {unitWord}
            </span>
            {isMultiPart && totals.expectedLeftovers > 0 && (
              <span className="text-amber-700 dark:text-amber-300">
                (+{fmtInt(totals.expectedLeftovers)} بواقي)
              </span>
            )}
          </span>

          {totals.hasActualPackagingData && (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60 tabular-nums">
              <span>المعبّأ الفعلي:</span>
              <span>
                {fmtInt(totals.actualPackedSets)} {unitWord}
              </span>
              {totals.packagingDiff !== 0 && (
                <span
                  dir="ltr"
                  className={
                    totals.packagingDiff < 0
                      ? 'text-rose-700 dark:text-rose-300'
                      : 'text-amber-700 dark:text-amber-300'
                  }
                >
                  ({fmtSigned(totals.packagingDiff)})
                </span>
              )}
            </span>
          )}

          <span
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full border tabular-nums ${
              !hasVarianceAlert
                ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                : totals.diffFromCut !== null && totals.diffFromCut < 0
                  ? 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800/60'
                  : 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800/60'
            }`}
          >
            {!hasVarianceAlert ? (
              <>
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                <span>الفروق/العواجز: مطابق تماماً (0)</span>
              </>
            ) : (
              <>
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span>الفروق/العواجز: {fmtInt(totals.varianceCellsCount)} خانة</span>
              </>
            )}
          </span>
        </div>
      </button>

      {/* Expanded Body */}
      {isOpen && (
        <div className="border-t border-slate-200 dark:border-[#3c4043] p-4 space-y-3 bg-white dark:bg-[#1e1f20]">
          {/* Toolbar: Color filter pills + Variance Only toggle + Print Matrix */}
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-500 dark:text-[#9aa0a6] me-1">
                <Filter className="w-3.5 h-3.5" />
                <span>اللون:</span>
              </span>
              <button
                type="button"
                onClick={() => setSelectedColor('all')}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-extrabold border transition cursor-pointer ${
                  selectedColor === 'all'
                    ? 'bg-indigo-600 text-white border-indigo-600'
                    : 'bg-slate-50 dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] border-slate-200 dark:border-[#3c4043] hover:bg-slate-100 dark:hover:bg-[#323438]'
                }`}
              >
                الكل ({fmtInt(matrixColors.length)})
              </button>
              {matrixColors.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setSelectedColor(c)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-extrabold border transition cursor-pointer ${
                    selectedColor === c
                      ? 'bg-indigo-600 text-white border-indigo-600'
                      : 'bg-slate-50 dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] border-slate-200 dark:border-[#3c4043] hover:bg-slate-100 dark:hover:bg-[#323438]'
                  }`}
                >
                  {c}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setVarianceOnly((v) => !v)}
                className={`px-3 py-1.5 rounded-xl text-xs font-extrabold border transition inline-flex items-center gap-1.5 cursor-pointer ${
                  varianceOnly
                    ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-200 border-amber-300 dark:border-amber-700'
                    : 'bg-white dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] border-slate-300 dark:border-[#3c4043] hover:bg-slate-50 dark:hover:bg-[#323438]'
                }`}
              >
                <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                <span>إظهار صفوف الفروق فقط ({fmtInt(totals.varianceCellsCount)})</span>
              </button>

              <button
                type="button"
                onClick={handlePrintMatrix}
                className="px-3 py-1.5 rounded-xl text-xs font-extrabold bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-800 dark:text-[#e3e3e3] hover:bg-slate-50 dark:hover:bg-[#323438] transition inline-flex items-center gap-1.5 cursor-pointer"
                title="طباعة مصفوفة المطابقة الشاملة على ورقة A4 بالعرض"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>طباعة المصفوفة</span>
              </button>
            </div>
          </div>

          {/* Reconciliation Table with Horizontal Scroll & Sticky First Column */}
          <div className="rounded-xl border border-slate-200 dark:border-[#3c4043] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-center border-collapse min-w-[980px]">
                <thead>
                  <tr className="bg-slate-50 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] font-black border-b border-slate-200 dark:border-[#3c4043]">
                    <th className="sticky right-0 z-20 bg-slate-50 dark:bg-[#28292c] px-3 py-2.5 border-e border-slate-200 dark:border-[#3c4043] min-w-[120px] text-right shadow-[-2px_0_4px_-2px_rgba(0,0,0,0.08)]">
                      اللون / المقاس
                    </th>
                    <th className="px-2.5 py-2.5 border-e border-slate-200 dark:border-[#3c4043] min-w-[92px]">
                      القطعة
                    </th>
                    <th className="px-2 py-2.5 border-e border-slate-200 dark:border-[#3c4043] min-w-[66px]">
                      المخطط
                    </th>
                    <th className="px-2 py-2.5 border-e border-slate-200 dark:border-[#3c4043] min-w-[74px]">
                      المقصوص
                    </th>
                    <th className="px-2 py-2.5 border-e border-slate-200 dark:border-[#3c4043] min-w-[82px]">
                      قبل الطباعة
                    </th>
                    <th className="px-2 py-2.5 border-e border-slate-200 dark:border-[#3c4043] min-w-[82px]">
                      بعد الطباعة
                    </th>
                    <th className="px-2 py-2.5 border-e border-slate-200 dark:border-[#3c4043] min-w-[82px]">
                      بعد المكن
                    </th>
                    <th className="px-2 py-2.5 border-e border-slate-200 dark:border-[#3c4043] min-w-[96px]">
                      هالك/عجز التشطيب
                    </th>
                    <th className="px-2 py-2.5 border-e border-slate-200 dark:border-[#3c4043] min-w-[84px]">
                      الصافي للتعبئة
                    </th>
                    <th className="px-2 py-2.5 border-e border-slate-200 dark:border-[#3c4043] min-w-[86px]">
                      الفرق عن القص
                    </th>
                    <th className="px-3 py-2.5 min-w-[175px]">ملخص الطقم والتعبئة</th>
                  </tr>
                </thead>

                <tbody>
                  {visibleGroups.length === 0 ? (
                    <tr>
                      <td
                        colSpan={11}
                        className="px-4 py-8 text-center text-slate-500 dark:text-[#9aa0a6] font-bold"
                      >
                        {varianceOnly
                          ? 'لا توجد أي صفوف بها فروق أو عواجز ضمن التصفية الحالية ✅'
                          : 'لا توجد بيانات قص أو فرز مسجّلة على مستوى (اللون × المقاس) لهذا الموديل بعد.'}
                      </td>
                    </tr>
                  ) : (
                    visibleGroups.map((group, gIdx) => {
                      const span = group.parts.length;
                      const expLeftEntries = Object.entries(group.expectedLeftovers).filter(
                        ([, v]) => v > 0
                      );
                      const actLeftEntries = Object.entries(group.actualLeftovers).filter(
                        ([, v]) => v > 0
                      );

                      const packBgClass =
                        group.packagingDiff !== null && group.packagingDiff < 0
                          ? 'bg-rose-50/60 dark:bg-rose-950/25'
                          : (group.packagingDiff !== null && group.packagingDiff > 0) ||
                              group.totalExpectedLeftover > 0
                            ? 'bg-amber-50/50 dark:bg-amber-950/20'
                            : group.packagingDiff === 0 || (!group.hasVariance && group.expectedSets > 0)
                              ? 'bg-emerald-50/50 dark:bg-emerald-950/20'
                              : 'bg-white dark:bg-[#1e1f20]';

                      return (
                        <React.Fragment key={group.key}>
                          {group.parts.map((part, pIdx) => {
                            const isFirstInGroup = pIdx === 0;
                            const sepBorder =
                              isFirstInGroup && gIdx > 0
                                ? 'border-t-2 border-slate-300 dark:border-[#5f6368]'
                                : 'border-t border-slate-100 dark:border-[#3c4043]/70';

                            const diffCellClass =
                              part.diffFromCut === null
                                ? 'text-slate-400 dark:text-[#9aa0a6]'
                                : part.diffFromCut === 0
                                  ? 'bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 font-black'
                                  : part.diffFromCut < 0
                                    ? 'bg-rose-50/70 dark:bg-rose-950/30 text-rose-700 dark:text-rose-300 font-black'
                                    : 'bg-amber-50/70 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300 font-black';

                            const finLossClass =
                              part.finishingLoss > 0
                                ? 'bg-rose-50/60 dark:bg-rose-950/25 text-rose-700 dark:text-rose-300 font-black'
                                : 'text-slate-500 dark:text-[#9aa0a6]';

                            return (
                              <tr
                                key={`${group.key}-${part.unitKey}`}
                                className={`${sepBorder} hover:bg-slate-50/60 dark:hover:bg-[#28292c]/40 transition`}
                              >
                                {isFirstInGroup && (
                                  <td
                                    rowSpan={span}
                                    className="sticky right-0 z-10 bg-white dark:bg-[#1e1f20] px-3 py-2 border-e border-slate-200 dark:border-[#3c4043] text-right shadow-[-2px_0_4px_-2px_rgba(0,0,0,0.08)] align-middle"
                                  >
                                    <div className="font-black text-slate-900 dark:text-[#e3e3e3] leading-snug">
                                      {group.color}
                                    </div>
                                    <span className="inline-block mt-0.5 px-1.5 py-0.5 rounded-md bg-slate-100 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] text-[10px] font-mono font-black text-slate-700 dark:text-[#c4c7c5] tabular-nums">
                                      مقاس {group.size}
                                    </span>
                                  </td>
                                )}

                                {/* القطعة */}
                                <td className="px-2 py-2 border-e border-slate-200 dark:border-[#3c4043] whitespace-nowrap">
                                  <span
                                    className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10.5px] font-black border ${
                                      PART_TONE_BADGE[part.colorTone]
                                    }`}
                                  >
                                    <span
                                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                        PART_DOT_CLASS[part.colorTone]
                                      }`}
                                    />
                                    <span>{part.unitLabel}</span>
                                  </span>
                                </td>

                                {/* المخطط */}
                                <td className="px-2 py-2 border-e border-slate-200 dark:border-[#3c4043] font-mono tabular-nums text-slate-500 dark:text-[#9aa0a6]">
                                  {part.planned !== null ? fmtInt(part.planned) : '—'}
                                </td>

                                {/* المقصوص */}
                                <td className="px-2 py-2 border-e border-slate-200 dark:border-[#3c4043] font-mono font-black tabular-nums text-slate-900 dark:text-[#e3e3e3]">
                                  {fmtInt(part.cut)}
                                </td>

                                {/* قبل الطباعة */}
                                <td className="px-2 py-2 border-e border-slate-200 dark:border-[#3c4043] font-mono tabular-nums">
                                  {part.beforePrint.good !== null ? (
                                    <div>
                                      <span className="font-bold text-slate-800 dark:text-[#e3e3e3]">
                                        {fmtInt(part.beforePrint.good)}
                                      </span>
                                      {part.beforePrint.defect > 0 && (
                                        <span className="block text-[9.5px] font-bold text-rose-600 dark:text-rose-400">
                                          هالك {fmtInt(part.beforePrint.defect)}
                                        </span>
                                      )}
                                    </div>
                                  ) : (
                                    <span className="text-slate-400 dark:text-[#9aa0a6]">—</span>
                                  )}
                                </td>

                                {/* بعد الطباعة */}
                                <td className="px-2 py-2 border-e border-slate-200 dark:border-[#3c4043] font-mono tabular-nums">
                                  {part.afterPrint.good !== null ? (
                                    <div>
                                      <span className="font-bold text-slate-800 dark:text-[#e3e3e3]">
                                        {fmtInt(part.afterPrint.good)}
                                      </span>
                                      {part.afterPrint.defect > 0 && (
                                        <span className="block text-[9.5px] font-bold text-rose-600 dark:text-rose-400">
                                          هالك {fmtInt(part.afterPrint.defect)}
                                        </span>
                                      )}
                                    </div>
                                  ) : (
                                    <span className="text-slate-400 dark:text-[#9aa0a6]">—</span>
                                  )}
                                </td>

                                {/* بعد المكن */}
                                <td className="px-2 py-2 border-e border-slate-200 dark:border-[#3c4043] font-mono tabular-nums">
                                  {part.afterSewing.good !== null ? (
                                    <div>
                                      <span className="font-bold text-slate-800 dark:text-[#e3e3e3]">
                                        {fmtInt(part.afterSewing.good)}
                                      </span>
                                      {part.afterSewing.defect > 0 && (
                                        <span className="block text-[9.5px] font-bold text-rose-600 dark:text-rose-400">
                                          هالك {fmtInt(part.afterSewing.defect)}
                                        </span>
                                      )}
                                    </div>
                                  ) : (
                                    <span className="text-slate-400 dark:text-[#9aa0a6]">—</span>
                                  )}
                                </td>

                                {/* هالك/عجز التشطيب (+ تصاليح تلميح/فرعي) */}
                                <td
                                  className={`px-2 py-2 border-e border-slate-200 dark:border-[#3c4043] font-mono tabular-nums ${finLossClass}`}
                                  title={
                                    part.finishingLoss > 0 || part.finishingRepairs > 0
                                      ? `هالك: ${fmtInt(part.finishingScrap)} • عجز: ${fmtInt(
                                          part.finishingShortages
                                        )} • تصاليح: ${fmtInt(part.finishingRepairs)}`
                                      : undefined
                                  }
                                >
                                  <div>{fmtInt(part.finishingLoss)}</div>
                                  {part.finishingRepairs > 0 && (
                                    <span className="block text-[9.5px] font-bold text-amber-700 dark:text-amber-300">
                                      تصاليح {fmtInt(part.finishingRepairs)}
                                    </span>
                                  )}
                                </td>

                                {/* الصافي للتعبئة */}
                                <td className="px-2 py-2 border-e border-slate-200 dark:border-[#3c4043] font-mono font-black tabular-nums text-indigo-800 dark:text-[#8ab4f8]">
                                  <div>{fmtInt(part.expectedNet)}</div>
                                  {isMultiPart && part.expectedLeftover > 0 && (
                                    <span className="inline-block mt-0.5 px-1.5 py-0.2 rounded-full text-[9.5px] font-black bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300">
                                      +{fmtInt(part.expectedLeftover)} باقي
                                    </span>
                                  )}
                                </td>

                                {/* الفرق عن القص */}
                                <td
                                  dir="ltr"
                                  className={`px-2 py-2 border-e border-slate-200 dark:border-[#3c4043] font-mono tabular-nums ${diffCellClass}`}
                                >
                                  {part.diffFromCut !== null ? fmtSigned(part.diffFromCut) : '—'}
                                </td>

                                {/* ملخص الطقم والتعبئة (مدمج لصفوف القطع لنفس اللون × المقاس) */}
                                {isFirstInGroup && (
                                  <td
                                    rowSpan={span}
                                    className={`px-2.5 py-2 text-right align-middle space-y-1 ${packBgClass}`}
                                  >
                                    <div className="flex items-center justify-between gap-2 text-[11px]">
                                      <span className="font-bold text-slate-600 dark:text-[#c4c7c5]">
                                        المتوقع:
                                      </span>
                                      <span className="font-mono font-black text-slate-900 dark:text-[#e3e3e3] tabular-nums">
                                        {fmtInt(group.expectedSets)} {unitWord}
                                      </span>
                                    </div>

                                    {expLeftEntries.length > 0 && (
                                      <div className="flex flex-wrap gap-1">
                                        {expLeftEntries.map(([pk, v]) => (
                                          <span
                                            key={`el-${pk}`}
                                            className="px-1.5 py-0.5 rounded-full text-[9.5px] font-black tabular-nums bg-amber-100/90 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60"
                                          >
                                            +{fmtInt(v)} {unitLabelMap[pk] || pk}
                                          </span>
                                        ))}
                                      </div>
                                    )}

                                    {group.actualPackedSets !== null && (
                                      <div className="pt-1 border-t border-slate-200/80 dark:border-[#3c4043] flex items-center justify-between gap-2 text-[11px]">
                                        <span className="font-bold text-emerald-700 dark:text-emerald-300">
                                          المعبّأ الفعلي:
                                        </span>
                                        <span className="font-mono font-black text-emerald-800 dark:text-emerald-200 tabular-nums">
                                          {fmtInt(group.actualPackedSets)} {unitWord}
                                        </span>
                                      </div>
                                    )}

                                    {actLeftEntries.length > 0 && (
                                      <div className="flex flex-wrap gap-1">
                                        {actLeftEntries.map(([pk, v]) => (
                                          <span
                                            key={`al-${pk}`}
                                            className="px-1.5 py-0.5 rounded-full text-[9.5px] font-bold tabular-nums bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#c4c7c5] border border-slate-200 dark:border-[#3c4043]"
                                          >
                                            باقي فعلي: +{fmtInt(v)} {unitLabelMap[pk] || pk}
                                          </span>
                                        ))}
                                      </div>
                                    )}

                                    {group.packagingDiff !== null && (
                                      <div className="flex items-center justify-between gap-2 text-[10.5px]">
                                        <span className="font-bold text-slate-500 dark:text-[#9aa0a6]">
                                          فرق التعبئة:
                                        </span>
                                        <span
                                          dir="ltr"
                                          className={`px-1.5 py-0.2 rounded-full font-mono font-black tabular-nums ${
                                            group.packagingDiff === 0
                                              ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                                              : group.packagingDiff < 0
                                                ? 'bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300'
                                                : 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300'
                                          }`}
                                        >
                                          {group.packagingDiff === 0
                                            ? '✓ 0'
                                            : fmtSigned(group.packagingDiff)}
                                        </span>
                                      </div>
                                    )}
                                  </td>
                                )}
                              </tr>
                            );
                          })}
                        </React.Fragment>
                      );
                    })
                  )}
                </tbody>

                <tfoot>
                  <tr className="bg-slate-100 dark:bg-[#28292c] border-t-2 border-slate-300 dark:border-[#5f6368] font-black text-slate-900 dark:text-[#e3e3e3]">
                    <td
                      colSpan={2}
                      className="sticky right-0 z-10 bg-slate-100 dark:bg-[#28292c] px-3 py-2.5 border-e border-slate-200 dark:border-[#3c4043] text-right shadow-[-2px_0_4px_-2px_rgba(0,0,0,0.08)]"
                    >
                      {selectedColor !== 'all' || varianceOnly
                        ? 'إجمالي الصفوف المعروضة'
                        : 'الإجمالي الكلي'}
                    </td>
                    <td className="px-2 py-2.5 border-e border-slate-200 dark:border-[#3c4043] font-mono tabular-nums text-slate-600 dark:text-[#c4c7c5]">
                      {visibleTotals.planned !== null ? fmtInt(visibleTotals.planned) : '—'}
                    </td>
                    <td className="px-2 py-2.5 border-e border-slate-200 dark:border-[#3c4043] font-mono tabular-nums">
                      {fmtInt(visibleTotals.cut)}
                    </td>
                    <td className="px-2 py-2.5 border-e border-slate-200 dark:border-[#3c4043] font-mono tabular-nums">
                      {visibleTotals.hasBeforePrint ? (
                        <div>
                          <span>{fmtInt(visibleTotals.beforePrintGood)}</span>
                          {visibleTotals.beforePrintDefect > 0 && (
                            <span className="block text-[9.5px] font-bold text-rose-600 dark:text-rose-400">
                              هالك {fmtInt(visibleTotals.beforePrintDefect)}
                            </span>
                          )}
                        </div>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="px-2 py-2.5 border-e border-slate-200 dark:border-[#3c4043] font-mono tabular-nums">
                      {visibleTotals.hasAfterPrint ? (
                        <div>
                          <span>{fmtInt(visibleTotals.afterPrintGood)}</span>
                          {visibleTotals.afterPrintDefect > 0 && (
                            <span className="block text-[9.5px] font-bold text-rose-600 dark:text-rose-400">
                              هالك {fmtInt(visibleTotals.afterPrintDefect)}
                            </span>
                          )}
                        </div>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="px-2 py-2.5 border-e border-slate-200 dark:border-[#3c4043] font-mono tabular-nums">
                      {visibleTotals.hasAfterSewing ? (
                        <div>
                          <span>{fmtInt(visibleTotals.afterSewingGood)}</span>
                          {visibleTotals.afterSewingDefect > 0 && (
                            <span className="block text-[9.5px] font-bold text-rose-600 dark:text-rose-400">
                              هالك {fmtInt(visibleTotals.afterSewingDefect)}
                            </span>
                          )}
                        </div>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="px-2 py-2.5 border-e border-slate-200 dark:border-[#3c4043] font-mono tabular-nums text-rose-700 dark:text-rose-300">
                      <div>{fmtInt(visibleTotals.finishingLoss)}</div>
                      {visibleTotals.finishingRepairs > 0 && (
                        <span className="block text-[9.5px] font-bold text-amber-700 dark:text-amber-300">
                          تصاليح {fmtInt(visibleTotals.finishingRepairs)}
                        </span>
                      )}
                    </td>
                    <td className="px-2 py-2.5 border-e border-slate-200 dark:border-[#3c4043] font-mono tabular-nums text-indigo-800 dark:text-[#8ab4f8]">
                      {fmtInt(visibleTotals.expectedNet)}
                    </td>
                    <td
                      dir="ltr"
                      className={`px-2 py-2.5 border-e border-slate-200 dark:border-[#3c4043] font-mono tabular-nums ${
                        visibleTotals.diffFromCut === null
                          ? 'text-slate-400 dark:text-[#9aa0a6]'
                          : visibleTotals.diffFromCut === 0
                            ? 'text-emerald-700 dark:text-emerald-300'
                            : visibleTotals.diffFromCut < 0
                              ? 'text-rose-700 dark:text-rose-300'
                              : 'text-amber-800 dark:text-amber-300'
                      }`}
                    >
                      {visibleTotals.diffFromCut !== null
                        ? fmtSigned(visibleTotals.diffFromCut)
                        : '—'}
                    </td>
                    <td className="px-2.5 py-2.5 text-right text-[11px] space-y-0.5">
                      <div className="tabular-nums">
                        المتوقع:{' '}
                        <strong className="font-mono">
                          {fmtInt(visibleTotals.expectedSets)} {unitWord}
                        </strong>
                        {visibleTotals.expectedLeftovers > 0 && (
                          <span className="text-amber-700 dark:text-amber-300 ms-1">
                            (+{fmtInt(visibleTotals.expectedLeftovers)} بواقي)
                          </span>
                        )}
                      </div>
                      {visibleTotals.hasActualPackagingData && (
                        <div className="tabular-nums">
                          المعبّأ:{' '}
                          <strong className="font-mono text-emerald-700 dark:text-emerald-300">
                            {fmtInt(visibleTotals.actualPackedSets)} {unitWord}
                          </strong>
                          <span
                            dir="ltr"
                            className={`ms-1.5 font-mono ${
                              visibleTotals.packagingDiff === 0
                                ? 'text-emerald-700 dark:text-emerald-300'
                                : visibleTotals.packagingDiff < 0
                                  ? 'text-rose-700 dark:text-rose-300'
                                  : 'text-amber-800 dark:text-amber-300'
                            }`}
                          >
                            ({fmtSigned(visibleTotals.packagingDiff)})
                          </span>
                        </div>
                      )}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
