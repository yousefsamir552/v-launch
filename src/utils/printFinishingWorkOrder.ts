/**
 * ورقة «أمر تشغيل ورشة تشطيب» الرسمية الجاهزة للطباعة (صفحة A4 بالطول — Portrait — صفحة واحدة لكل قطعة):
 *  - خلفية بيضاء صريحة (#ffffff) وحبر وحدود سوداء صريحة (#000000) معزولة تماماً عن الوضع الداكن.
 *  - أرقام إنجليزية لاتينية (0123456789) في كامل الورقة و QR Code محلي SVG بدون أي اتصال خارجي.
 *  - صورة الموديل الأصلية كاملة الجودة مع دعم القص المؤقت (ImageCropRegion).
 *  - شبكة البيانات الأساسية وتشمل «اسم ورشة المكن / الخياطة» أسفل المقاسات مباشرة.
 *  - جدول «التصاليح والعواجز» بنفس اتجاه ورقة الفرز والكنترول (الألوان صفوفاً على اليمين،
 *    المقاسات أعمدة بالأعلى، وعمود إجمالي اللون على اليسار، بصف واحد مريح للكتابة لكل لون).
 *  - بدون جدول إكسسوارات أو تعليمات خياطة أو ملاحظات تصميم.
 *  - صندوق ملاحظات مسطّر مدمج + شريط التوقيعات (مسؤول ورشة التشطيب / مسؤول الفرز والكنترول / مدير الإنتاج).
 */

import type {
  FinishingDefectsMatrix,
  ImageCropRegion,
  PackagingExpectedBreakdown,
  PackagingVarianceCell,
  PackagingVarianceMatrix
} from '../types';
import { toLatinDigits } from './latinDigits';
import { buildModelQrUrl } from './qrCode';
import {
  SubBrandPrintIdentity,
  escapeHtml,
  logClientPrintAction,
  openUnifiedPrintWindow,
  renderSignatureBar,
  renderUnifiedPrintHeader,
  safeImageSrc
} from './printShared';

export type StageWorkOrderKind = 'finishing' | 'ironing' | 'packing';

export interface FinishingWorkOrderOptions {
  stageKind?: StageWorkOrderKind;
  siteName?: string;
  logo?: string;
  subBrand?: SubBrandPrintIdentity | null;
  modelId?: string | number;
  modelCode: string;
  modelType?: string;
  pieceLabel?: string;
  sizeCategoryName?: string;
  piecesCount?: number;
  finishingWorkshopName?: string;
  entryDate?: string;
  expectedExitDate?: string;
  sizes?: string[];
  /** اسم الجهة السابقة (ورشة المكن / التشطيب / المكواة). */
  sewingWorkshopName?: string;
  /** ألوان الموديل/القطعة (في حال عدم توفر ألوان تُطبع 4 صفوف فارغة للكتابة اليدوية). */
  colors?: string[];
  /** شريط حالة المتطلبات الثانوية (للتعبئة والتغليف: التصوير / الباركود / الكروت). */
  secondaryStatusItems?: Array<{ label: string; statusLabel: string }>;
  /** بيانات التصاليح والهوالك والعواجز المسجلة رقمياً (اختياري — يُطبع فارغاً إن لم توجد بيانات). */
  defectsMatrix?: FinishingDefectsMatrix | null;
  /** بيانات المتوقع (الأطقم والبواقي المتوقعة لكل لون × مقاس) لورقة التعبئة والتغليف. */
  packagingExpected?: PackagingExpectedBreakdown | null;
  /** بيانات الفروق والبواقي الفعلية المسجلة رقمياً لورقة التعبئة والتغليف. */
  packagingVarianceMatrix?: PackagingVarianceMatrix | null;
  imageUrl?: string;
  imageCrop?: ImageCropRegion | null;
}

const WORK_ORDER_STAGE_COPY: Record<
  StageWorkOrderKind,
  {
    title: string;
    deptSubtitle: string;
    entityFieldLabel: string;
    prevEntityFieldLabel: string;
    signatures: [string, string, string];
  }
> = {
  finishing: {
    title: 'أمر تشغيل ورشة تشطيب',
    deptSubtitle: 'قسم التشطيب',
    entityFieldLabel: 'ورشة / جهة التشطيب',
    prevEntityFieldLabel: 'اسم ورشة المكن / الخياطة',
    signatures: ['مسؤول ورشة التشطيب', 'مسؤول الفرز والكنترول', 'مدير الإنتاج']
  },
  ironing: {
    title: 'أمر تشغيل قسم المكواة',
    deptSubtitle: 'قسم المكواة',
    entityFieldLabel: 'جهة / ورشة المكواة',
    prevEntityFieldLabel: 'جهة التشطيب / المكن السابقة',
    signatures: ['مسؤول قسم المكواة', 'مسؤول الفرز والكنترول', 'مدير الإنتاج']
  },
  packing: {
    title: 'أمر تشغيل التعبئة والتغليف',
    deptSubtitle: 'قسم التعبئة والتغليف',
    entityFieldLabel: 'جهة / ورشة التعبئة والتغليف',
    prevEntityFieldLabel: 'جهة المكواة / التشطيب السابقة',
    signatures: ['مسؤول التعبئة والتغليف', 'مسؤول الفرز والكنترول', 'مدير الإنتاج']
  }
};

const fmtInt = (value: number): string =>
  Math.round(Number.isFinite(value) ? value : 0).toLocaleString('en-US');

const formatSizeHeader = (sizeLabel: string): string => {
  const clean = toLatinDigits(sizeLabel).trim();
  if (!clean) return 'مقاس';
  return clean.includes('مقاس') ? clean : `مقاس ${clean}`;
};

const renderHeroImage = (options: FinishingWorkOrderOptions): string => {
  const imageSrc = safeImageSrc(options.imageUrl);
  if (!imageSrc) {
    return '<div class="fin-noimg">لا توجد صورة للموديل</div>';
  }

  const crop = options.imageCrop;
  if (!crop || crop.natW <= 0 || crop.natH <= 0 || crop.w <= 0 || crop.h <= 0) {
    return `<img src="${escapeHtml(imageSrc)}" alt="${escapeHtml(
      toLatinDigits(options.modelCode)
    )}" onerror="this.style.display='none'" />`;
  }

  // أبعاد حاوية الصورة العلوية داخل عرض A4 بعد ضبط الارتفاع لإتاحة خانات أكبر للجدول في صفحة واحدة
  const MAX_W = 680;
  const MAX_H = 228;
  const scale = Math.min(MAX_W / crop.w, MAX_H / crop.h);
  const boxW = Math.max(1, Math.round(crop.w * scale));
  const boxH = Math.max(1, Math.round(crop.h * scale));

  return `<div class="fin-cropbox" style="width:${boxW}px;height:${boxH}px;">
      <img src="${escapeHtml(imageSrc)}" alt="${escapeHtml(toLatinDigits(options.modelCode))}"
        style="position:absolute;width:${Math.round(crop.natW * scale)}px;height:${Math.round(
    crop.natH * scale
  )}px;left:${Math.round(-crop.x * scale)}px;top:${Math.round(
    -crop.y * scale
  )}px;max-width:none;max-height:none;object-fit:fill;" />
    </div>`;
};

const safeNonNegInt = (raw: unknown): number => {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n);
};

const renderRepairsDefectsTable = (
  colorsInput: string[],
  sizesInput: string[],
  defectsMatrix?: FinishingDefectsMatrix | null,
  stageKind: StageWorkOrderKind = 'finishing'
): string => {
  const isFinishingOnly = stageKind === 'finishing';
  const rawCells = defectsMatrix?.cells && typeof defectsMatrix.cells === 'object'
    ? defectsMatrix.cells
    : {};
  const rawShortages = defectsMatrix?.shortages && typeof defectsMatrix.shortages === 'object'
    ? defectsMatrix.shortages
    : {};

  // دمج الألوان والمقاسات المسجلة في المصفوفة إن وُجدت بحيث لا تسقط أي قيمة مسجلة
  const mergedSizesSet = new Set<string>(
    (sizesInput.length > 0 ? sizesInput : ['S', 'M', 'L', 'XL']).map((s) =>
      toLatinDigits(String(s || '').trim())
    ).filter(Boolean)
  );
  if (Array.isArray(defectsMatrix?.sizes)) {
    defectsMatrix.sizes.forEach((s) => {
      const clean = toLatinDigits(String(s || '').trim());
      if (clean) mergedSizesSet.add(clean);
    });
  }
  Object.keys(rawShortages).forEach((s) => {
    const clean = toLatinDigits(String(s || '').trim());
    if (clean && safeNonNegInt(rawShortages[s]) > 0) mergedSizesSet.add(clean);
  });
  Object.values(rawCells).forEach((sizeMap) => {
    if (sizeMap && typeof sizeMap === 'object') {
      Object.entries(sizeMap).forEach(([sz, val]) => {
        const clean = toLatinDigits(String(sz || '').trim());
        const hasVal = isFinishingOnly
          ? safeNonNegInt(val?.repairs) > 0
          : safeNonNegInt(val?.repairs) > 0 || safeNonNegInt(val?.scrap) > 0;
        if (clean && hasVal) {
          mergedSizesSet.add(clean);
        }
      });
    }
  });
  const sizes = Array.from(mergedSizesSet);

  const mergedColorsSet = new Set<string>(
    colorsInput.map((c) => toLatinDigits(String(c || '').trim())).filter(Boolean)
  );
  Object.entries(rawCells).forEach(([col, sizeMap]) => {
    const clean = toLatinDigits(String(col || '').trim());
    if (!clean || !sizeMap || typeof sizeMap !== 'object') return;
    const hasVal = Object.values(sizeMap).some((v) =>
      isFinishingOnly
        ? safeNonNegInt(v?.repairs) > 0
        : safeNonNegInt(v?.repairs) > 0 || safeNonNegInt(v?.scrap) > 0
    );
    if (hasVal) mergedColorsSet.add(clean);
  });
  const cleanedColors = Array.from(mergedColorsSet);

  const colorRows: Array<{ label: string; isBlank: boolean }> =
    cleanedColors.length > 0
      ? cleanedColors.map((label) => ({ label, isBlank: false }))
      : [
          { label: '', isBlank: true },
          { label: '', isBlank: true },
          { label: '', isBlank: true },
          { label: '', isBlank: true }
        ];

  // قراءة القيم المسجلة إن وُجدت (مع مطابقة ذكية للأرقام الإنجليزية)
  const getCell = (colorLabel: string, sizeLabel: string): { repairs: number; scrap: number } => {
    const byColor =
      rawCells[colorLabel] ||
      Object.entries(rawCells).find(([k]) => toLatinDigits(k).trim() === colorLabel)?.[1];
    if (!byColor || typeof byColor !== 'object') return { repairs: 0, scrap: 0 };
    const cell =
      byColor[sizeLabel] ||
      Object.entries(byColor).find(([k]) => toLatinDigits(k).trim() === sizeLabel)?.[1];
    return {
      repairs: safeNonNegInt(cell?.repairs),
      scrap: safeNonNegInt(cell?.scrap)
    };
  };

  const getShortage = (sizeLabel: string): number => {
    if (sizeLabel in rawShortages) return safeNonNegInt(rawShortages[sizeLabel]);
    const match = Object.entries(rawShortages).find(([k]) => toLatinDigits(k).trim() === sizeLabel);
    return match ? safeNonNegInt(match[1]) : 0;
  };

  const sizeRepairsTotals: Record<string, number> = {};
  const sizeScrapTotals: Record<string, number> = {};
  const sizeShortageTotals: Record<string, number> = {};
  sizes.forEach((sz) => {
    sizeRepairsTotals[sz] = 0;
    sizeScrapTotals[sz] = 0;
    sizeShortageTotals[sz] = getShortage(sz);
  });

  let grandRepairs = 0;
  let grandScrap = 0;
  const grandShortages = sizes.reduce((sum, sz) => sum + sizeShortageTotals[sz], 0);

  const computedRows = colorRows.map((cRow) => {
    let colorRepairs = 0;
    let colorScrap = 0;
    const cells = sizes.map((sz) => {
      const val = cRow.isBlank ? { repairs: 0, scrap: 0 } : getCell(cRow.label, sz);
      colorRepairs += val.repairs;
      colorScrap += val.scrap;
      sizeRepairsTotals[sz] += val.repairs;
      sizeScrapTotals[sz] += val.scrap;
      return val;
    });
    grandRepairs += colorRepairs;
    grandScrap += colorScrap;
    return { ...cRow, cells, colorRepairs, colorScrap };
  });

  const headSizeCells = sizes
    .map((sz) => `<th class="num">${escapeHtml(formatSizeHeader(sz))}</th>`)
    .join('');

  if (isFinishingOnly) {
    const hasDigitalData = grandRepairs > 0 || grandShortages > 0;
    // صف واحد لكل لون بارتفاع يعادل مربعين معاً لراحة الكتابة اليدوية مع البقاء في صفحة A4 واحدة
    const rowHeightPx =
      colorRows.length <= 3 ? 68 : colorRows.length <= 5 ? 54 : colorRows.length <= 7 ? 44 : 36;

    const bodyRowsHtml = computedRows
      .map((cRow, idx) => {
        const repairsCellsHtml = cRow.cells
          .map(
            (val) =>
              `<td class="fin-cell num fin-val-cell">${
                hasDigitalData && val.repairs > 0 ? fmtInt(val.repairs) : ''
              }</td>`
          )
          .join('');
        return `
        <tr class="fin-row-repairs ${idx > 0 ? 'fin-color-sep' : ''}">
          <td class="fin-col-color">${
            cRow.isBlank ? '&nbsp;' : escapeHtml(cRow.label)
          }</td>
          ${repairsCellsHtml}
          <td class="fin-cell fin-col-total num">${
            hasDigitalData ? fmtInt(cRow.colorRepairs) : ''
          }</td>
        </tr>`;
      })
      .join('');

    const footerRepairsCells = sizes
      .map(
        (sz) =>
          `<td class="fin-cell num">${hasDigitalData ? fmtInt(sizeRepairsTotals[sz]) : ''}</td>`
      )
      .join('');
    const footerShortageCells = sizes
      .map(
        (sz) =>
          `<td class="fin-cell num">${hasDigitalData ? fmtInt(sizeShortageTotals[sz]) : ''}</td>`
      )
      .join('');

    return `
      <div class="fin-sec-head">
        <span>جدول التصاليح والعواجز</span>
        <span class="num">${toLatinDigits(colorRows.length)} ${colorRows.length === 1 ? 'لون' : 'ألوان'} × ${toLatinDigits(sizes.length)} مقاس</span>
      </div>
      <table class="fin-matrix fin-repairs-only-matrix" style="--fin-row-h:${rowHeightPx}px;">
        <thead>
          <tr>
            <th class="fin-col-color" style="width:18%;">اللون</th>
            ${headSizeCells}
            <th class="fin-col-total" style="width:14%;">إجمالي اللون</th>
          </tr>
        </thead>
        <tbody>
          ${bodyRowsHtml}
        </tbody>
        <tfoot>
          <tr class="fin-foot-row">
            <td class="fin-foot-label">إجمالي المقاس — تصاليح</td>
            ${footerRepairsCells}
            <td class="fin-cell num">${hasDigitalData ? fmtInt(grandRepairs) : ''}</td>
          </tr>
          <tr class="fin-foot-grand">
            <td class="fin-foot-label">إجمالي العواجز</td>
            ${footerShortageCells}
            <td class="fin-cell num">${hasDigitalData ? fmtInt(grandShortages) : ''}</td>
          </tr>
        </tfoot>
      </table>
    `;
  }

  const hasDigitalData = grandRepairs > 0 || grandScrap > 0 || grandShortages > 0;

  // تكبير ارتفاع الخانات (1.5x إلى 2x) لتكون مريحة للكتابة اليدوية مع الحفاظ على صفحة A4 واحدة
  const rowHeightPx =
    colorRows.length <= 3 ? 36 : colorRows.length <= 5 ? 30 : colorRows.length <= 7 ? 24 : 20;

  const bodyRowsHtml = computedRows
    .map((cRow, idx) => {
      const repairsCellsHtml = cRow.cells
        .map(
          (val) =>
            `<td class="fin-cell num fin-val-cell">${
              hasDigitalData && val.repairs > 0 ? fmtInt(val.repairs) : ''
            }</td>`
        )
        .join('');
      const scrapCellsHtml = cRow.cells
        .map(
          (val) =>
            `<td class="fin-cell num fin-val-cell">${
              hasDigitalData && val.scrap > 0 ? fmtInt(val.scrap) : ''
            }</td>`
        )
        .join('');
      return `
      <tr class="fin-row-repairs ${idx > 0 ? 'fin-color-sep' : ''}">
        <td class="fin-col-color" rowspan="2">${
          cRow.isBlank ? '&nbsp;' : escapeHtml(cRow.label)
        }</td>
        <td class="fin-col-kind">تصاليح</td>
        ${repairsCellsHtml}
        <td class="fin-cell fin-col-total num">${
          hasDigitalData ? fmtInt(cRow.colorRepairs) : ''
        }</td>
      </tr>
      <tr class="fin-row-defect">
        <td class="fin-col-kind">هالك</td>
        ${scrapCellsHtml}
        <td class="fin-cell fin-col-total num">${
          hasDigitalData ? fmtInt(cRow.colorScrap) : ''
        }</td>
      </tr>`;
    })
    .join('');

  const footerRepairsCells = sizes
    .map(
      (sz) =>
        `<td class="fin-cell num">${hasDigitalData ? fmtInt(sizeRepairsTotals[sz]) : ''}</td>`
    )
    .join('');
  const footerScrapCells = sizes
    .map(
      (sz) =>
        `<td class="fin-cell num">${hasDigitalData ? fmtInt(sizeScrapTotals[sz]) : ''}</td>`
    )
    .join('');
  const footerShortageCells = sizes
    .map(
      (sz) =>
        `<td class="fin-cell num">${hasDigitalData ? fmtInt(sizeShortageTotals[sz]) : ''}</td>`
    )
    .join('');

  return `
    <div class="fin-sec-head">
      <span>جدول التصاليح والهوالك والعواجز</span>
      <span class="num">${toLatinDigits(colorRows.length)} ${colorRows.length === 1 ? 'لون' : 'ألوان'} × ${toLatinDigits(sizes.length)} مقاس</span>
    </div>
    <table class="fin-matrix" style="--fin-row-h:${rowHeightPx}px;">
      <thead>
        <tr>
          <th class="fin-col-color" style="width:16%;">اللون</th>
          <th class="fin-col-kind" style="width:10%;">النوع</th>
          ${headSizeCells}
          <th class="fin-col-total" style="width:13%;">إجمالي اللون</th>
        </tr>
      </thead>
      <tbody>
        ${bodyRowsHtml}
      </tbody>
      <tfoot>
        <tr class="fin-foot-row">
          <td colspan="2" class="fin-foot-label">إجمالي المقاس — تصاليح</td>
          ${footerRepairsCells}
          <td class="fin-cell num">${hasDigitalData ? fmtInt(grandRepairs) : ''}</td>
        </tr>
        <tr class="fin-foot-row">
          <td colspan="2" class="fin-foot-label">إجمالي المقاس — هالك</td>
          ${footerScrapCells}
          <td class="fin-cell num">${hasDigitalData ? fmtInt(grandScrap) : ''}</td>
        </tr>
        <tr class="fin-foot-grand">
          <td colspan="2" class="fin-foot-label">إجمالي العواجز</td>
          ${footerShortageCells}
          <td class="fin-cell num">${hasDigitalData ? fmtInt(grandShortages) : ''}</td>
        </tr>
      </tfoot>
    </table>
  `;
};

const formatLeftoversSummary = (
  leftovers: Record<string, number> | undefined,
  partLabelMap: Record<string, string>,
  fallbackSingleLeftover = 0
): string => {
  const parts: string[] = [];
  if (leftovers && typeof leftovers === 'object') {
    Object.entries(leftovers).forEach(([k, v]) => {
      const n = safeNonNegInt(v);
      if (n > 0) {
        const lbl = toLatinDigits(partLabelMap[k] || k);
        parts.push(`+${fmtInt(n)} ${lbl}`);
      }
    });
  }
  if (parts.length === 0 && fallbackSingleLeftover > 0) {
    parts.push(`+${fmtInt(fallbackSingleLeftover)} باقي`);
  }
  return parts.join('، ');
};

const renderPackagingVarianceTable = (
  colorsInput: string[],
  sizesInput: string[],
  expected?: PackagingExpectedBreakdown | null,
  varianceMatrix?: PackagingVarianceMatrix | null
): string => {
  const isMultiPart = expected ? Boolean(expected.is_multi_part) : true;
  const unitWord = isMultiPart ? 'طقم' : 'قطعة';

  const partLabelMap: Record<string, string> = {};
  (expected?.parts || []).forEach((p) => {
    if (p?.key) partLabelMap[p.key] = toLatinDigits(p.label || p.key);
  });
  (varianceMatrix?.parts || []).forEach((p) => {
    if (p?.key && !partLabelMap[p.key]) partLabelMap[p.key] = toLatinDigits(p.label || p.key);
  });

  const expCells = expected?.cells && typeof expected.cells === 'object' ? expected.cells : {};
  const varCells =
    varianceMatrix?.cells && typeof varianceMatrix.cells === 'object' ? varianceMatrix.cells : {};

  // دمج المقاسات (مع الحفاظ على ترتيب فئة المقاسات من الباك إند)
  const mergedSizesSet = new Set<string>();
  const baseSizes =
    (expected?.sizes && expected.sizes.length > 0
      ? expected.sizes
      : sizesInput.length > 0
        ? sizesInput
        : ['S', 'M', 'L', 'XL']);
  baseSizes.forEach((s) => {
    const clean = toLatinDigits(String(s || '').trim());
    if (clean) mergedSizesSet.add(clean);
  });
  (varianceMatrix?.sizes || []).forEach((s) => {
    const clean = toLatinDigits(String(s || '').trim());
    if (clean) mergedSizesSet.add(clean);
  });
  Object.values(varCells).forEach((sMap) => {
    if (sMap && typeof sMap === 'object') {
      Object.keys(sMap).forEach((sz) => {
        const clean = toLatinDigits(String(sz || '').trim());
        if (clean) mergedSizesSet.add(clean);
      });
    }
  });
  const sizes = Array.from(mergedSizesSet);

  // دمج الألوان
  const mergedColorsSet = new Set<string>();
  const baseColors =
    expected?.colors && expected.colors.length > 0 ? expected.colors : colorsInput;
  baseColors.forEach((c) => {
    const clean = toLatinDigits(String(c || '').trim());
    if (clean) mergedColorsSet.add(clean);
  });
  (varianceMatrix?.colors || []).forEach((c) => {
    const clean = toLatinDigits(String(c || '').trim());
    if (clean) mergedColorsSet.add(clean);
  });
  Object.keys(varCells).forEach((col) => {
    const clean = toLatinDigits(String(col || '').trim());
    if (clean) mergedColorsSet.add(clean);
  });
  const cleanedColors = Array.from(mergedColorsSet);

  const colorRows: Array<{ label: string; isBlank: boolean }> =
    cleanedColors.length > 0
      ? cleanedColors.map((label) => ({ label, isBlank: false }))
      : [
          { label: '', isBlank: true },
          { label: '', isBlank: true },
          { label: '', isBlank: true }
        ];

  const getExpCell = (colorLabel: string, sizeLabel: string) => {
    const byColor =
      expCells[colorLabel] ||
      Object.entries(expCells).find(
        ([k]) => toLatinDigits(k).trim().toLowerCase() === colorLabel.toLowerCase()
      )?.[1];
    if (!byColor || typeof byColor !== 'object') return null;
    return (
      byColor[sizeLabel] ||
      Object.entries(byColor).find(
        ([k]) => toLatinDigits(k).trim().toLowerCase() === sizeLabel.toLowerCase()
      )?.[1] ||
      null
    );
  };

  const getVarCell = (colorLabel: string, sizeLabel: string): PackagingVarianceCell | null => {
    const byColor =
      varCells[colorLabel] ||
      Object.entries(varCells).find(
        ([k]) => toLatinDigits(k).trim().toLowerCase() === colorLabel.toLowerCase()
      )?.[1];
    if (!byColor || typeof byColor !== 'object') return null;
    return (
      byColor[sizeLabel] ||
      Object.entries(byColor).find(
        ([k]) => toLatinDigits(k).trim().toLowerCase() === sizeLabel.toLowerCase()
      )?.[1] ||
      null
    );
  };

  const sizeExpSets: Record<string, number> = {};
  const sizeExpLeftovers: Record<string, number> = {};
  const sizeActPacked: Record<string, number> = {};
  const sizeActLeftovers: Record<string, number> = {};
  const sizeActDiff: Record<string, number> = {};
  sizes.forEach((sz) => {
    sizeExpSets[sz] = 0;
    sizeExpLeftovers[sz] = 0;
    sizeActPacked[sz] = 0;
    sizeActLeftovers[sz] = 0;
    sizeActDiff[sz] = 0;
  });

  let grandExpSets = 0;
  let grandExpLeftovers = 0;
  let grandActPacked = 0;
  let grandActLeftovers = 0;
  let grandActDiff = 0;
  let hasAnyExpected = false;
  let hasAnyActual = false;

  const computedRows = colorRows.map((cRow) => {
    let colExpSets = 0;
    let colExpLeftByPart: Record<string, number> = {};
    let colActPacked = 0;
    let colActLeftByPart: Record<string, number> = {};
    let colActLeftFallback = 0;
    let colActDiff = 0;
    let colHasActual = false;

    const cells = sizes.map((sz) => {
      const expC = cRow.isBlank ? null : getExpCell(cRow.label, sz);
      const varC = cRow.isBlank ? null : getVarCell(cRow.label, sz);

      const expSets = safeNonNegInt(expC?.expected_sets);
      const expLeftMap = expC?.expected_leftovers || {};
      const expLeftSum = safeNonNegInt(expC?.total_expected_leftover);
      if (expSets > 0 || expLeftSum > 0) hasAnyExpected = true;

      colExpSets += expSets;
      sizeExpSets[sz] += expSets;
      sizeExpLeftovers[sz] += expLeftSum;
      Object.entries(expLeftMap).forEach(([pk, val]) => {
        const n = safeNonNegInt(val);
        if (n > 0) colExpLeftByPart[pk] = (colExpLeftByPart[pk] || 0) + n;
      });

      const hasPacked =
        varC !== null && varC.packed_sets !== undefined && varC.packed_sets !== null;
      const actPacked = hasPacked ? safeNonNegInt(varC?.packed_sets) : null;
      const actLeftMap = varC?.leftovers || {};
      let actLeftSum = Object.values(actLeftMap).reduce((a, b) => a + safeNonNegInt(b), 0);
      const actFallbackLeft = actLeftSum === 0 ? safeNonNegInt(varC?.actual_leftover) : 0;
      if (actFallbackLeft > 0) {
        actLeftSum = actFallbackLeft;
        colActLeftFallback += actFallbackLeft;
      }
      Object.entries(actLeftMap).forEach(([pk, val]) => {
        const n = safeNonNegInt(val);
        if (n > 0) colActLeftByPart[pk] = (colActLeftByPart[pk] || 0) + n;
      });

      const diff = actPacked !== null ? actPacked - expSets : null;
      if (actPacked !== null || actLeftSum > 0) {
        hasAnyActual = true;
        colHasActual = true;
      }
      if (actPacked !== null) {
        colActPacked += actPacked;
        sizeActPacked[sz] += actPacked;
      }
      if (actLeftSum > 0) {
        sizeActLeftovers[sz] += actLeftSum;
      }
      if (diff !== null) {
        colActDiff += diff;
        sizeActDiff[sz] += diff;
      }

      return {
        expSets,
        expLeftMap,
        expLeftSum,
        actPacked,
        actLeftMap,
        actLeftSum,
        actFallbackLeft,
        diff
      };
    });

    grandExpSets += colExpSets;
    grandExpLeftovers += Object.values(colExpLeftByPart).reduce((a, b) => a + b, 0);
    grandActPacked += colActPacked;
    grandActLeftovers +=
      Object.values(colActLeftByPart).reduce((a, b) => a + b, 0) + colActLeftFallback;
    grandActDiff += colActDiff;

    return {
      ...cRow,
      cells,
      colExpSets,
      colExpLeftByPart,
      colActPacked,
      colActLeftByPart,
      colActLeftFallback,
      colActDiff,
      colHasActual
    };
  });

  // ارتفاع مريح للكتابة اليدوية (1.5x–2x) مع الحفاظ على صفحة A4 واحدة
  const writeRowHeightPx =
    colorRows.length <= 2 ? 32 : colorRows.length <= 3 ? 27 : colorRows.length <= 5 ? 22 : 18;
  const expRowHeightPx =
    colorRows.length <= 2 ? 25 : colorRows.length <= 3 ? 22 : colorRows.length <= 5 ? 19 : 16;

  const formatExpectedText = (
    sets: number,
    leftMap: Record<string, number>
  ): string => {
    const leftText = formatLeftoversSummary(leftMap, partLabelMap);
    if (!hasAnyExpected && sets === 0 && !leftText) return '';
    if (sets === 0 && !leftText) return '—';
    const base = `${fmtInt(sets)} ${unitWord}`;
    return leftText ? `${base} | ${leftText}` : base;
  };

  const formatActualLeftDiffText = (
    leftMap: Record<string, number>,
    fallbackLeft: number,
    diff: number | null
  ): string => {
    const parts: string[] = [];
    const leftText = formatLeftoversSummary(leftMap, partLabelMap, fallbackLeft);
    if (leftText) parts.push(leftText);
    if (diff !== null && diff !== 0) {
      parts.push(`فرق ${diff > 0 ? `+${fmtInt(diff)}` : `-${fmtInt(Math.abs(diff))}`}`);
    }
    return parts.join(' | ');
  };

  const headSizeCells = sizes
    .map((sz) => `<th class="num">${escapeHtml(formatSizeHeader(sz))}</th>`)
    .join('');

  const bodyRowsHtml = computedRows
    .map((cRow, idx) => {
      const expCellsHtml = cRow.cells
        .map((val) => {
          const txt = cRow.isBlank ? '' : formatExpectedText(val.expSets, val.expLeftMap);
          return `<td class="fin-cell fin-pack-exp-cell num">${escapeHtml(txt)}</td>`;
        })
        .join('');

      const packedCellsHtml = cRow.cells
        .map((val) => {
          const txt = hasAnyActual && val.actPacked !== null ? fmtInt(val.actPacked) : '';
          return `<td class="fin-cell fin-pack-write-cell num">${escapeHtml(txt)}</td>`;
        })
        .join('');

      const leftDiffCellsHtml = cRow.cells
        .map((val) => {
          const txt =
            hasAnyActual && (val.actLeftSum > 0 || (val.diff !== null && val.diff !== 0))
              ? formatActualLeftDiffText(val.actLeftMap, val.actFallbackLeft, val.diff)
              : '';
          return `<td class="fin-cell fin-pack-write-cell fin-pack-small num">${escapeHtml(txt)}</td>`;
        })
        .join('');

      const colExpSummary = cRow.isBlank
        ? ''
        : formatExpectedText(cRow.colExpSets, cRow.colExpLeftByPart);
      const colActPackedText = cRow.colHasActual ? fmtInt(cRow.colActPacked) : '';
      const colActLeftDiffText = cRow.colHasActual
        ? formatActualLeftDiffText(cRow.colActLeftByPart, cRow.colActLeftFallback, cRow.colActDiff)
        : '';

      return `
      <tr class="fin-pack-exp-row ${idx > 0 ? 'fin-color-sep' : ''}">
        <td class="fin-col-color" rowspan="3">${
          cRow.isBlank ? '&nbsp;' : escapeHtml(cRow.label)
        }</td>
        <td class="fin-col-kind fin-pack-kind-exp">المتوقع</td>
        ${expCellsHtml}
        <td class="fin-cell fin-pack-exp-cell fin-col-total num">${escapeHtml(colExpSummary)}</td>
      </tr>
      <tr class="fin-pack-actual-row">
        <td class="fin-col-kind">المعبّأ الفعلي</td>
        ${packedCellsHtml}
        <td class="fin-cell fin-pack-write-cell fin-col-total num">${escapeHtml(colActPackedText)}</td>
      </tr>
      <tr class="fin-pack-left-row">
        <td class="fin-col-kind">البواقي / الفروق</td>
        ${leftDiffCellsHtml}
        <td class="fin-cell fin-pack-write-cell fin-pack-small fin-col-total num">${escapeHtml(
          colActLeftDiffText
        )}</td>
      </tr>`;
    })
    .join('');

  const footerExpCells = sizes
    .map((sz) => {
      if (!hasAnyExpected) return '<td class="fin-cell num"></td>';
      const setsTxt = fmtInt(sizeExpSets[sz]);
      const leftTxt = sizeExpLeftovers[sz] > 0 ? ` (+${fmtInt(sizeExpLeftovers[sz])})` : '';
      return `<td class="fin-cell num">${escapeHtml(`${setsTxt}${leftTxt}`)}</td>`;
    })
    .join('');

  const footerPackedCells = sizes
    .map(
      (sz) =>
        `<td class="fin-cell num">${hasAnyActual ? fmtInt(sizeActPacked[sz]) : ''}</td>`
    )
    .join('');

  const footerLeftDiffCells = sizes
    .map((sz) => {
      if (!hasAnyActual) return '<td class="fin-cell num"></td>';
      const parts: string[] = [];
      if (sizeActLeftovers[sz] > 0) parts.push(`+${fmtInt(sizeActLeftovers[sz])}`);
      if (sizeActDiff[sz] !== 0) {
        parts.push(
          sizeActDiff[sz] > 0
            ? `فرق +${fmtInt(sizeActDiff[sz])}`
            : `فرق -${fmtInt(Math.abs(sizeActDiff[sz]))}`
        );
      }
      return `<td class="fin-cell fin-pack-small num">${escapeHtml(parts.join(' | ') || '0')}</td>`;
    })
    .join('');

  const grandExpText = hasAnyExpected
    ? `${fmtInt(grandExpSets)} ${unitWord}${
        grandExpLeftovers > 0 ? ` | +${fmtInt(grandExpLeftovers)} باقي` : ''
      }`
    : '';
  const grandActLeftDiffText = hasAnyActual
    ? [
        grandActLeftovers > 0 ? `+${fmtInt(grandActLeftovers)} باقي` : '',
        grandActDiff !== 0
          ? `فرق ${grandActDiff > 0 ? `+${fmtInt(grandActDiff)}` : `-${fmtInt(Math.abs(grandActDiff))}`}`
          : 'فرق 0'
      ]
        .filter(Boolean)
        .join(' | ')
    : '';

  return `
    <div class="fin-sec-head">
      <span>جدول الفروق والبواقي (المتوقع مقابل الفعلي)</span>
      <span class="num">${colorRows.length} ${colorRows.length === 1 ? 'لون' : 'ألوان'} × ${sizes.length} مقاس</span>
    </div>
    <table class="fin-matrix fin-pack-matrix" style="--fin-write-h:${writeRowHeightPx}px;--fin-exp-h:${expRowHeightPx}px;">
      <thead>
        <tr>
          <th class="fin-col-color" style="width:14%;">اللون</th>
          <th class="fin-col-kind" style="width:13%;">البيان</th>
          ${headSizeCells}
          <th class="fin-col-total" style="width:16%;">إجمالي اللون</th>
        </tr>
      </thead>
      <tbody>
        ${bodyRowsHtml}
      </tbody>
      <tfoot>
        <tr class="fin-foot-row">
          <td colspan="2" class="fin-foot-label">إجمالي الأطقم المتوقعة</td>
          ${footerExpCells}
          <td class="fin-cell fin-pack-small num">${escapeHtml(grandExpText)}</td>
        </tr>
        <tr class="fin-foot-row">
          <td colspan="2" class="fin-foot-label">إجمالي الأطقم المعبأة فعلياً</td>
          ${footerPackedCells}
          <td class="fin-cell num">${hasAnyActual ? `${fmtInt(grandActPacked)} ${unitWord}` : ''}</td>
        </tr>
        <tr class="fin-foot-grand">
          <td colspan="2" class="fin-foot-label">إجمالي البواقي / الفروق</td>
          ${footerLeftDiffCells}
          <td class="fin-cell fin-pack-small num">${escapeHtml(grandActLeftDiffText)}</td>
        </tr>
      </tfoot>
    </table>
  `;
};

const renderFinishingWorkOrderSheet = (options: FinishingWorkOrderOptions): string => {
  const stageKind: StageWorkOrderKind = options.stageKind || 'finishing';
  const copy = WORK_ORDER_STAGE_COPY[stageKind] || WORK_ORDER_STAGE_COPY.finishing;
  const cleanModelCode = toLatinDigits(options.modelCode || '');
  const pieceLabel = toLatinDigits(
    options.pieceLabel || (stageKind === 'packing' ? 'الموديل بالكامل' : 'القطعة')
  );
  const piecesCount = Number(options.piecesCount) || 0;
  const sizes = Array.isArray(options.sizes) ? options.sizes.filter(Boolean) : [];
  const colors = Array.isArray(options.colors) ? options.colors.filter(Boolean) : [];

  const finishingWorkshop =
    toLatinDigits(String(options.finishingWorkshopName || '').trim()) || '—';
  const sewingWorkshop =
    toLatinDigits(String(options.sewingWorkshopName || '').trim()) || '—';
  const entryDateText = toLatinDigits(options.entryDate || '—');
  const expectedExitText = toLatinDigits(options.expectedExitDate || '—');
  const secItems = Array.isArray(options.secondaryStatusItems) ? options.secondaryStatusItems : [];

  const sizeChips =
    sizes.length > 0
      ? sizes.map((s) => `<span class="fin-chip num">${escapeHtml(toLatinDigits(s))}</span>`).join('')
      : '<span class="fin-muted">غير محددة</span>';

  const secondaryStripHtml =
    secItems.length > 0
      ? `<div class="fin-sec-req-strip">${secItems
          .map(
            (it) =>
              `<div class="fin-sec-req-cell"><span class="fin-k">${escapeHtml(it.label)}:</span> <span class="fin-v">${escapeHtml(it.statusLabel)}</span></div>`
          )
          .join('')}</div>`
      : '';

  const headerHtml = renderUnifiedPrintHeader({
    siteName: options.siteName,
    logo: options.logo,
    subBrand: options.subBrand,
    title: copy.title,
    subtitle: `${copy.deptSubtitle} — ورقة ${pieceLabel}`,
    metaItems: [
      `الموديل: ${cleanModelCode}`,
      ...(finishingWorkshop !== '—' ? [`${copy.entityFieldLabel}: ${finishingWorkshop}`] : [])
    ],
    compact: true,
    qrCode: {
      url: buildModelQrUrl(options.modelId || options.modelCode, 'assembly_packaging'),
      caption: cleanModelCode,
      sizePx: 58
    }
  });

  return `
    ${headerHtml}

    <div class="fin-hero-box ${stageKind === 'packing' ? 'is-packing' : ''}">
      ${renderHeroImage(options)}
    </div>

    <div class="fin-meta-card">
      <div class="fin-fields">
        <div class="fin-field"><span class="fin-k">كود الموديل</span><span class="fin-v num">${escapeHtml(cleanModelCode)}</span></div>
        <div class="fin-field"><span class="fin-k">نوع الموديل</span><span class="fin-v">${escapeHtml(toLatinDigits(options.modelType || 'غير محدد'))}</span></div>
        <div class="fin-field"><span class="fin-k">القطعة</span><span class="fin-v">${escapeHtml(pieceLabel)}</span></div>
        <div class="fin-field"><span class="fin-k">فئة المقاسات</span><span class="fin-v">${escapeHtml(toLatinDigits(options.sizeCategoryName || '—'))}</span></div>
        <div class="fin-field fin-qty-field"><span class="fin-k">العدد المسلم</span><span class="fin-v num fin-qty-strong">${fmtInt(piecesCount)} قطعة</span></div>
        <div class="fin-field"><span class="fin-k">${escapeHtml(copy.entityFieldLabel)}</span><span class="fin-v">${escapeHtml(finishingWorkshop)}</span></div>
        <div class="fin-field"><span class="fin-k">تاريخ التسليم</span><span class="fin-v num">${escapeHtml(entryDateText)}</span></div>
        <div class="fin-field"><span class="fin-k">تاريخ الاستلام المتوقع</span><span class="fin-v num">${escapeHtml(expectedExitText)}</span></div>
        <div class="fin-field fin-full"><span class="fin-k">المقاسات</span><span class="fin-v fin-chips">${sizeChips}</span></div>
        <div class="fin-field fin-full fin-sewing-row"><span class="fin-k">${escapeHtml(copy.prevEntityFieldLabel)}</span><span class="fin-v fin-sewing-val">${escapeHtml(sewingWorkshop)}</span></div>
      </div>
      ${secondaryStripHtml}
    </div>

    <div class="fin-matrix-wrap">
      ${
        stageKind === 'packing'
          ? renderPackagingVarianceTable(
              colors,
              sizes,
              options.packagingExpected,
              options.packagingVarianceMatrix
            )
          : renderRepairsDefectsTable(colors, sizes, options.defectsMatrix, stageKind)
      }
    </div>

    <div class="fin-notes-box">
      <div class="fin-notes-title">ملاحظات</div>
      <div class="fin-notes-line"></div>
      <div class="fin-notes-line"></div>
    </div>

    ${renderSignatureBar(copy.signatures, true)}
  `;
};

const FINISHING_WORK_ORDER_CSS = `
  html, body, .sheet, .print-root {
    background: #ffffff !important;
    color: #000000 !important;
  }
  .print-header.is-compact {
    border-bottom: 2px solid #000000 !important;
    padding-bottom: 4px;
    margin-bottom: 5px;
    background: #ffffff !important;
    color: #000000 !important;
  }
  .print-header * {
    color: #000000 !important;
  }
  .fin-hero-box {
    width: 100%;
    height: 64mm;
    display: flex;
    align-items: center;
    justify-content: center;
    border: 1.6px solid #000000;
    border-radius: 6px;
    background: #ffffff;
    padding: 2mm;
    margin-bottom: 5px;
    overflow: hidden;
    break-inside: avoid;
    page-break-inside: avoid;
  }
  .fin-hero-box.is-packing {
    height: 52mm;
  }
  .fin-hero-box > img {
    width: 100%;
    height: 100%;
    object-fit: contain;
    background: #ffffff;
    display: block;
  }
  .fin-cropbox {
    position: relative;
    overflow: hidden;
    background: #ffffff;
  }
  .fin-noimg {
    font-size: 12px;
    font-weight: 800;
    color: #000000;
  }

  .fin-meta-card {
    border: 1.5px solid #000000;
    border-radius: 6px;
    padding: 4px 9px;
    margin-bottom: 5px;
    background: #ffffff;
    break-inside: avoid;
    page-break-inside: avoid;
  }
  .fin-fields {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 1px 14px;
    font-size: 10px;
    color: #000000;
  }
  .fin-field {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 6px;
    border-bottom: 1px dotted #000000;
    padding: 2px 2px;
  }
  .fin-field.fin-full {
    grid-column: 1 / -1;
  }
  .fin-field.fin-sewing-row {
    border-bottom: none;
    padding-top: 3px;
  }
  .fin-k {
    font-weight: 900;
    color: #000000;
    white-space: nowrap;
  }
  .fin-v {
    font-weight: 700;
    color: #000000;
    text-align: left;
  }
  .fin-qty-strong {
    font-size: 11.5px;
    font-weight: 900;
    color: #000000;
  }
  .fin-sewing-val {
    font-size: 11px;
    font-weight: 900;
    color: #000000;
  }
  .fin-sec-req-strip {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-top: 4px;
    padding-top: 4px;
    border-top: 1.2px solid #000000;
    font-size: 9.5px;
  }
  .fin-sec-req-cell {
    display: inline-flex;
    align-items: baseline;
    gap: 4px;
  }
  .fin-chips {
    display: inline-flex;
    flex-wrap: wrap;
    gap: 3px;
    justify-content: flex-end;
  }
  .fin-chip {
    border: 1.2px solid #000000;
    border-radius: 3px;
    padding: 0 5px;
    font-size: 9.5px;
    font-weight: 900;
    color: #000000;
    background: #ffffff;
  }
  .fin-muted {
    font-weight: 700;
    color: #000000;
  }
  .num, .mono {
    font-variant-numeric: tabular-nums;
    direction: ltr;
    unicode-bidi: isolate;
    color: #000000 !important;
  }

  .fin-matrix-wrap {
    margin-bottom: 5px;
    break-inside: avoid;
    page-break-inside: avoid;
  }
  .fin-sec-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    border: 1.6px solid #000000;
    border-bottom: none;
    background: #ffffff;
    color: #000000;
    padding: 3px 8px;
    font-size: 11px;
    font-weight: 900;
  }
  table.fin-matrix {
    width: 100%;
    border-collapse: collapse !important;
    table-layout: fixed;
    font-size: 10px;
    background: #ffffff !important;
    color: #000000 !important;
  }
  table.fin-matrix th,
  table.fin-matrix td {
    border: 1.3px solid #000000 !important;
    padding: 2px 4px;
    text-align: center;
    vertical-align: middle;
    background: #ffffff !important;
    color: #000000 !important;
  }
  table.fin-matrix th {
    font-weight: 900;
    font-size: 10px;
    padding: 3px 3px;
  }
  table.fin-matrix td.fin-col-color {
    font-weight: 900;
    font-size: 10.5px;
  }
  table.fin-matrix td.fin-col-kind {
    font-weight: 800;
    font-size: 9.5px;
    white-space: nowrap;
  }
  table.fin-matrix tbody td.fin-cell {
    height: var(--fin-row-h, 30px);
    font-weight: 800;
    font-size: 11px;
  }
  table.fin-repairs-only-matrix tbody td.fin-cell {
    font-size: 12.5px;
  }
  table.fin-matrix tr.fin-color-sep td {
    border-top: 1.8px solid #000000 !important;
  }
  table.fin-matrix tfoot tr.fin-foot-row td {
    border-top: 1.6px solid #000000 !important;
    font-weight: 900;
    height: 24px;
  }
  table.fin-matrix tfoot tr.fin-foot-grand td {
    border-top: 2px solid #000000 !important;
    font-weight: 900;
    font-size: 10.5px;
    height: 26px;
  }
  table.fin-matrix td.fin-foot-label {
    text-align: right;
    padding-right: 7px;
    font-weight: 900;
  }
  table.fin-pack-matrix td.fin-pack-exp-cell {
    height: var(--fin-exp-h, 22px);
    font-size: 9px;
    font-weight: 900;
    line-height: 1.25;
    padding: 2px 3px;
  }
  table.fin-pack-matrix td.fin-pack-write-cell {
    height: var(--fin-write-h, 27px);
    font-size: 10.5px;
    font-weight: 800;
  }
  table.fin-pack-matrix td.fin-pack-small {
    font-size: 8.8px;
    line-height: 1.2;
  }
  table.fin-pack-matrix td.fin-pack-kind-exp {
    font-weight: 900;
  }

  .fin-notes-box {
    border: 1.5px solid #000000;
    border-radius: 6px;
    padding: 4px 8px 6px;
    margin-bottom: 5px;
    background: #ffffff;
    break-inside: avoid;
    page-break-inside: avoid;
  }
  .fin-notes-title {
    font-size: 10px;
    font-weight: 900;
    color: #000000;
    margin-bottom: 3px;
  }
  .fin-notes-line {
    border-bottom: 1px dashed #000000;
    height: 16px;
  }

  .print-signatures.is-compact {
    margin-top: 4px;
    gap: 8px;
  }
  .print-signatures.is-compact .print-sig-box {
    border: 1.5px solid #000000 !important;
    background: #ffffff !important;
    min-height: 54px;
    padding: 4px 8px 5px;
  }
  .print-signatures.is-compact .print-sig-label {
    color: #000000 !important;
    font-size: 10px;
    font-weight: 900;
  }
  .print-signatures.is-compact .print-sig-space {
    min-height: 24px;
  }
  .print-signatures.is-compact .print-sig-line {
    border-top: 1.2px dashed #000000 !important;
  }
`;

export const printFinishingWorkOrders = (sheets: FinishingWorkOrderOptions[]): void => {
  const list = Array.isArray(sheets) ? sheets.filter(Boolean) : [];
  if (list.length === 0) return;
  const stageKind: StageWorkOrderKind = list[0].stageKind || 'finishing';
  const copy = WORK_ORDER_STAGE_COPY[stageKind] || WORK_ORDER_STAGE_COPY.finishing;
  const modelCode = toLatinDigits(list[0].modelCode || '');

  logClientPrintAction(
    'الأسمبلي والأمبالاج',
    `طباعة ${copy.title} (${list.length} ورقة) للموديل ${modelCode}`,
    modelCode
  );

  const title =
    list.length > 1
      ? `${copy.title} - ${modelCode}`
      : `${copy.title} - ${list[0].pieceLabel || modelCode}`;

  openUnifiedPrintWindow({
    documentTitle: title,
    mode: 'fit-single-page',
    orientation: 'portrait',
    sheetsHtml: list.map(renderFinishingWorkOrderSheet),
    extraCss: FINISHING_WORK_ORDER_CSS,
    popupBlockedMessage: `يرجى السماح بالنوافذ المنبثقة (Pop-ups) لطباعة ${copy.title}.`
  });
};

export const printFinishingWorkOrder = (options: FinishingWorkOrderOptions): void => {
  printFinishingWorkOrders([options]);
};
