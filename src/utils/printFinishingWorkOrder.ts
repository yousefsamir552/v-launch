/**
 * ورقة «أمر تشغيل ورشة تشطيب» الرسمية الجاهزة للطباعة (صفحة A4 بالطول — Portrait — صفحة واحدة لكل قطعة):
 *  - خلفية بيضاء صريحة (#ffffff) وحبر وحدود سوداء صريحة (#000000) معزولة تماماً عن الوضع الداكن.
 *  - أرقام إنجليزية لاتينية (0123456789) في كامل الورقة و QR Code محلي SVG بدون أي اتصال خارجي.
 *  - صورة الموديل الأصلية كاملة الجودة مع دعم القص المؤقت (ImageCropRegion).
 *  - شبكة البيانات الأساسية وتشمل «اسم ورشة المكن / الخياطة» أسفل المقاسات مباشرة.
 *  - جدول «التصاليح والهوالك والعواجز» بنفس اتجاه ورقة الفرز والكنترول (الألوان صفوفاً على اليمين،
 *    المقاسات أعمدة بالأعلى، وعمود إجمالي اللون على اليسار، بصفَّين فرعيين لكل لون: تصاليح / هالك).
 *  - بدون جدول إكسسوارات أو تعليمات خياطة أو ملاحظات تصميم.
 *  - صندوق ملاحظات مسطّر مدمج + شريط التوقيعات (مسؤول ورشة التشطيب / مسؤول الفرز والكنترول / مدير الإنتاج).
 */

import type { ImageCropRegion } from '../types';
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

  // أبعاد حاوية الصورة الكبيرة داخل عرض A4 (196mm ≈ 740px) وارتفاع 96mm (≈ 362px)
  const MAX_W = 680;
  const MAX_H = 345;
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

const renderRepairsDefectsTable = (colorsInput: string[], sizesInput: string[]): string => {
  const sizes = (sizesInput.length > 0 ? sizesInput : ['S', 'M', 'L', 'XL']).map((s) =>
    toLatinDigits(s)
  );
  const cleanedColors = colorsInput
    .map((c) => toLatinDigits(String(c || '').trim()))
    .filter(Boolean);
  const colorRows: Array<{ label: string; isBlank: boolean }> =
    cleanedColors.length > 0
      ? cleanedColors.map((label) => ({ label, isBlank: false }))
      : [
          { label: '', isBlank: true },
          { label: '', isBlank: true },
          { label: '', isBlank: true },
          { label: '', isBlank: true }
        ];

  // تعديل ارتفاع الخانة تلقائياً حسب عدد الألوان لضمان احتواء الصفحة A4 الواحدة
  const rowHeightPx =
    colorRows.length <= 3 ? 21 : colorRows.length <= 5 ? 18 : colorRows.length <= 7 ? 16 : 14;

  const headSizeCells = sizes
    .map((sz) => `<th class="num">${escapeHtml(formatSizeHeader(sz))}</th>`)
    .join('');

  const blankSizeCells = sizes.map(() => '<td class="fin-cell"></td>').join('');

  const bodyRowsHtml = colorRows
    .map(
      (cRow, idx) => `
      <tr class="fin-row-repairs ${idx > 0 ? 'fin-color-sep' : ''}">
        <td class="fin-col-color" rowspan="2">${
          cRow.isBlank ? '&nbsp;' : escapeHtml(cRow.label)
        }</td>
        <td class="fin-col-kind">تصاليح</td>
        ${blankSizeCells}
        <td class="fin-cell fin-col-total"></td>
      </tr>
      <tr class="fin-row-defect">
        <td class="fin-col-kind">هالك</td>
        ${blankSizeCells}
        <td class="fin-cell fin-col-total"></td>
      </tr>`
    )
    .join('');

  const footerSizeCells = sizes.map(() => '<td class="fin-cell"></td>').join('');

  return `
    <div class="fin-sec-head">
      <span>جدول التصاليح والهوالك والعواجز</span>
      <span class="num">${colorRows.length} ${colorRows.length === 1 ? 'لون' : 'ألوان'} × ${sizes.length} مقاس</span>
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
          ${footerSizeCells}
          <td class="fin-cell"></td>
        </tr>
        <tr class="fin-foot-row">
          <td colspan="2" class="fin-foot-label">إجمالي المقاس — هالك</td>
          ${footerSizeCells}
          <td class="fin-cell"></td>
        </tr>
        <tr class="fin-foot-grand">
          <td colspan="2" class="fin-foot-label">إجمالي العواجز</td>
          ${footerSizeCells}
          <td class="fin-cell"></td>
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

    <div class="fin-hero-box">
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
      ${renderRepairsDefectsTable(colors, sizes)}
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
    height: 94mm;
    display: flex;
    align-items: center;
    justify-content: center;
    border: 1.6px solid #000000;
    border-radius: 6px;
    background: #ffffff;
    padding: 2.5mm;
    margin-bottom: 5px;
    overflow: hidden;
    break-inside: avoid;
    page-break-inside: avoid;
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
  table.fin-matrix td.fin-cell {
    height: var(--fin-row-h, 19px);
  }
  table.fin-matrix tr.fin-color-sep td {
    border-top: 1.8px solid #000000 !important;
  }
  table.fin-matrix tr.fin-foot-row td {
    border-top: 1.6px solid #000000 !important;
    font-weight: 900;
    height: 20px;
  }
  table.fin-matrix tr.fin-foot-grand td {
    border-top: 2px solid #000000 !important;
    font-weight: 900;
    font-size: 10.5px;
    height: 22px;
  }
  table.fin-matrix td.fin-foot-label {
    text-align: right;
    padding-right: 7px;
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
