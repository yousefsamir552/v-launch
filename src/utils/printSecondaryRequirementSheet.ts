/**
 * أوراق استلام وتسليم المتطلبات الثانوية للموديل — مقاس A3 Portrait صارم (صفحة واحدة فقط):
 *  1) photography : استمارة تسليم عينات التصوير (بدون إظهار عدد إنتاج الموديل نهائياً)
 *  2) barcode     : استمارة تسليم واستلام باركود الموديل
 *  3) cards       : استمارة تجهيز ولصق كروت الموديل (عمال)
 *
 * قواعد صارمة:
 *  - عزل كامل أبيض وأسود نقي (#ffffff / #000000) غير متأثر نهائياً بالوضع الداكن.
 *  - أرقام لاتينية (0123456789) في كل مكان عبر toLatinDigits.
 *  - صورة الموديل الأصلية غير المضغوطة (model.image) + QR محلي SVG.
 *  - بدون طباعة تاريخ/وقت تلقائي؛ جميع خانات الاستلام اليدوي (الاسم/الإمضاء/التاريخ/الساعة/الملاحظات) فارغة للكتابة بالقلم.
 */

import { buildModelQrUrl, generateQrSvgMarkup } from './qrCode';
import { toLatinDigits } from './latinDigits';
import {
  SubBrandPrintIdentity,
  escapeHtml,
  logClientPrintAction,
  renderLogoHtml,
  resolvePrintIdentity,
  safeImageSrc
} from './printShared';

export type SecondaryRequirementSheetType = 'photography' | 'barcode' | 'cards';

export interface SecondaryRequirementSheetOptions {
  type: SecondaryRequirementSheetType;
  siteName?: string | null;
  logo?: string | null;
  subBrand?: SubBrandPrintIdentity | null;
  modelId: string | number;
  modelCode: string;
  modelType?: string | null;
  sizes?: string[];
  sizeCategoryName?: string | null;
  /** رابط الصورة الأصلية غير المضغوطة (model.image) */
  imageUrl?: string | null;
  /** العدد الفعلي للموديل (يُستخدم لورقة الكروت وكبديل لورقة الباركود — ولا يُعرض أبداً في ورقة التصوير) */
  effectiveModelQty?: number;
  /** التصوير */
  photoStudioName?: string | null;
  photoNotes?: string | null;
  /** الباركود */
  barcodeRequestedQty?: number;
  barcodeNotes?: string | null;
  /** الكروت */
  cardsEmployeeName?: string | null;
  cardsNotes?: string | null;
  /** معاينة بدون إطلاق طباعة تلقائية (للاختبار إن لزم) */
  autoPrint?: boolean;
}

const SHEET_META: Record<
  SecondaryRequirementSheetType,
  {
    title: string;
    subtitle: string;
    docPrefix: string;
    auditLabel: string;
    receiverLabel: string;
    signatureLabel: string;
    dateLabel: string;
    notesLabel: string;
    systemNoteTitle: string;
  }
> = {
  photography: {
    title: 'استمارة تسليم عينات التصوير',
    subtitle: 'المتطلبات الثانوية للموديلات — قسم التصوير (A3)',
    docPrefix: 'ورقة التصوير',
    auditLabel: 'طباعة ورقة التصوير (A3)',
    receiverLabel: 'اسم المستلم',
    signatureLabel: 'إمضاء المستلم',
    dateLabel: 'تاريخ الاستلام',
    notesLabel: 'ملاحظات الاستلام / النواقص (كتابة يدوية)',
    systemNoteTitle: 'ملاحظات التصوير'
  },
  barcode: {
    title: 'استمارة تسليم واستلام باركود الموديل',
    subtitle: 'المتطلبات الثانوية للموديلات — قسم الباركود (A3)',
    docPrefix: 'ورقة الباركود',
    auditLabel: 'طباعة ورقة الباركود (A3)',
    receiverLabel: 'اسم المستلم',
    signatureLabel: 'إمضاء المستلم',
    dateLabel: 'تاريخ الاستلام',
    notesLabel: 'ملاحظات الاستلام / النواقص (كتابة يدوية)',
    systemNoteTitle: 'ملاحظات الباركود'
  },
  cards: {
    title: 'استمارة تجهيز ولصق كروت الموديل',
    subtitle: 'المتطلبات الثانوية للموديلات — قسم الكروت (A3)',
    docPrefix: 'ورقة الكروت',
    auditLabel: 'طباعة ورقة الكروت (A3)',
    receiverLabel: 'اسم الموظف / المستلم',
    signatureLabel: 'إمضاء الموظف / المستلم',
    dateLabel: 'تاريخ الاستلام',
    notesLabel: 'ملاحظات الاستلام / النواقص (كتابة يدوية)',
    systemNoteTitle: 'ملاحظات الكروت'
  }
};

const formatIntLatin = (value: number): string => {
  const n = Math.max(0, Math.round(Number.isFinite(value) ? value : 0));
  return toLatinDigits(n.toLocaleString('en-US'));
};

const formatSizesDisplay = (sizes?: string[], sizeCategoryName?: string | null): string => {
  const cleanSizes = Array.isArray(sizes)
    ? sizes.map((s) => toLatinDigits(String(s || '').trim())).filter(Boolean)
    : [];
  const cat = String(sizeCategoryName || '').trim();
  const hasRealCat = Boolean(cat && cat !== 'غير محددة' && cat !== '—');

  if (cleanSizes.length > 0 && hasRealCat) {
    return `${cat} ( ${cleanSizes.join(' - ')} )`;
  }
  if (cleanSizes.length > 0) {
    return cleanSizes.join(' - ');
  }
  if (hasRealCat) {
    return cat;
  }
  return '—';
};

export const buildSecondaryRequirementSheetHtml = (
  options: SecondaryRequirementSheetOptions
): string => {
  const meta = SHEET_META[options.type];
  const identity = resolvePrintIdentity({
    siteName: options.siteName,
    logo: options.logo,
    subBrand: options.subBrand
  });

  const cleanCode = toLatinDigits(String(options.modelCode || '').trim() || '—');
  const modelType = toLatinDigits(String(options.modelType || '').trim() || '—');
  const sizesText = formatSizesDisplay(options.sizes, options.sizeCategoryName);
  const imageSrc = safeImageSrc(options.imageUrl);
  const qrUrl = buildModelQrUrl(
    options.modelId || options.modelCode,
    'model_secondary_requirements'
  );
  const qrSvg = generateQrSvgMarkup(qrUrl, 96);

  const infoRows: Array<{ label: string; value: string; isCode?: boolean; isBlankLine?: boolean }> = [
    { label: 'كود الموديل', value: cleanCode, isCode: true },
    { label: 'النوع (ولادي / بناتي)', value: modelType },
    { label: 'المقاسات', value: sizesText }
  ];

  let systemNote = '';
  let prefilledReceiverName = '';

  if (options.type === 'photography') {
    // قاعدة صارمة: ممنوع نهائياً عرض عدد الموديل أو كمية القص/الإنتاج في ورقة التصوير
    const studioName = String(options.photoStudioName || '').trim();
    if (studioName) {
      infoRows.push({ label: 'المصور / الاستوديو', value: toLatinDigits(studioName) });
    }
    systemNote = String(options.photoNotes || '').trim();
  } else if (options.type === 'barcode') {
    const requested = Math.max(0, Math.floor(Number(options.barcodeRequestedQty) || 0));
    const fallbackQty = Math.max(0, Math.floor(Number(options.effectiveModelQty) || 0));
    const displayQty = requested > 0 ? requested : fallbackQty;
    infoRows.push({
      label: 'العدد',
      value: displayQty > 0 ? `${formatIntLatin(displayQty)} قطعة` : '—',
      isCode: true
    });
    systemNote = String(options.barcodeNotes || '').trim();
  } else if (options.type === 'cards') {
    const modelQty = Math.max(0, Math.floor(Number(options.effectiveModelQty) || 0));
    const empName = String(options.cardsEmployeeName || '').trim();
    infoRows.push({
      label: 'عدد الموديل',
      value: modelQty > 0 ? `${formatIntLatin(modelQty)} قطعة` : '—',
      isCode: true
    });
    infoRows.push({
      label: 'اسم الموظف',
      value: empName ? toLatinDigits(empName) : '........................................',
      isBlankLine: !empName
    });
    prefilledReceiverName = empName ? toLatinDigits(empName) : '';
    systemNote = String(options.cardsNotes || '').trim();
  }

  const infoRowsHtml = infoRows
    .map(
      (row) => `
      <tr>
        <th>${escapeHtml(row.label)}</th>
        <td class="${row.isCode ? 'val-emphasis' : ''}${row.isBlankLine ? ' val-blank' : ''}">
          ${escapeHtml(row.value)}
        </td>
      </tr>`
    )
    .join('');

  const systemNoteHtml = systemNote
    ? `<section class="sys-note-box">
         <div class="sys-note-title">${escapeHtml(meta.systemNoteTitle)}</div>
         <div class="sys-note-body">${escapeHtml(toLatinDigits(systemNote))}</div>
       </section>`
    : '';

  const imageBlockHtml = imageSrc
    ? `<img src="${escapeHtml(imageSrc)}" alt="${escapeHtml(cleanCode)}" class="model-photo" onerror="this.style.display='none'" />`
    : `<div class="model-photo-empty">لا توجد صورة مرفقة للموديل</div>`;

  const receiverValueHtml = prefilledReceiverName
    ? `<span class="handover-prefilled">${escapeHtml(prefilledReceiverName)}</span>`
    : `<span class="handover-dots">........................................................</span>`;

  const runtimeScript =
    options.autoPrint === false
      ? ''
      : `<script>
    (function () {
      var printed = false;
      function waitForImages(timeoutMs) {
        var imgs = Array.prototype.slice.call(document.images || []);
        if (!imgs.length) return Promise.resolve();
        return new Promise(function (resolve) {
          var remaining = imgs.length;
          var done = false;
          function finish() { if (!done) { done = true; resolve(); } }
          var timer = setTimeout(finish, timeoutMs);
          imgs.forEach(function (img) {
            if (img.complete) {
              remaining -= 1;
              if (remaining <= 0) { clearTimeout(timer); finish(); }
              return;
            }
            var onEnd = function () {
              remaining -= 1;
              if (remaining <= 0) { clearTimeout(timer); finish(); }
            };
            img.addEventListener('load', onEnd, { once: true });
            img.addEventListener('error', onEnd, { once: true });
          });
        });
      }
      function waitForFonts(timeoutMs) {
        if (!document.fonts || !document.fonts.ready) return Promise.resolve();
        return Promise.race([
          document.fonts.ready.catch(function () {}),
          new Promise(function (resolve) { setTimeout(resolve, timeoutMs); })
        ]);
      }
      function fitSingleA3Page() {
        var ruler = document.createElement('div');
        ruler.style.cssText = 'position:fixed;top:-9999px;left:-9999px;height:100mm;width:100mm;visibility:hidden;pointer-events:none;';
        document.body.appendChild(ruler);
        var pxPerMm = (ruler.getBoundingClientRect().height || 377.95) / 100;
        document.body.removeChild(ruler);

        // A3 Portrait (297mm x 420mm) minus 2 * 12mm margins and 4mm safety buffer
        var maxH = 392 * pxPerMm;
        var maxW = 271 * pxPerMm;
        var page = document.querySelector('.a3-page');
        var sheet = document.querySelector('.a3-sheet');
        if (!page || !sheet) return;
        sheet.style.transform = '';
        page.style.height = '';
        page.style.overflow = '';

        var h = sheet.scrollHeight;
        var w = sheet.scrollWidth;
        if (h > maxH || w > maxW) {
          var scale = Math.min(h > maxH ? maxH / h : 1, w > maxW ? maxW / w : 1) * 0.99;
          if (scale < 0.6) scale = 0.6;
          sheet.style.transformOrigin = 'top center';
          sheet.style.transform = 'scale(' + scale.toFixed(4) + ')';
          page.style.height = Math.floor(h * scale) + 'px';
          page.style.maxHeight = Math.floor(maxH) + 'px';
          page.style.overflow = 'hidden';
        }
      }
      function triggerPrint() {
        if (printed) return;
        printed = true;
        fitSingleA3Page();
        requestAnimationFrame(function () {
          requestAnimationFrame(function () {
            window.focus();
            window.print();
          });
        });
      }
      window.addEventListener('load', function () {
        Promise.all([waitForImages(2200), waitForFonts(800)]).then(triggerPrint);
      });
    })();
  </script>`;

  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(`${meta.docPrefix} - ${cleanCode}`)}</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Cairo:wght@600;700;800;900&display=swap" rel="stylesheet" />
  <style>
    @page {
      size: A3 portrait;
      margin: 12mm;
    }

    * {
      box-sizing: border-box;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
      color-scheme: light !important;
    }

    html, body {
      margin: 0;
      padding: 0;
      background: #ffffff !important;
      color: #000000 !important;
      font-family: 'Cairo', 'Tahoma', -apple-system, BlinkMacSystemFont, 'Segoe UI', Arial, sans-serif;
      direction: rtl;
      -webkit-font-smoothing: antialiased;
    }

    .a3-page {
      width: 100%;
      background: #ffffff;
      color: #000000;
    }

    .a3-sheet {
      width: 100%;
      background: #ffffff;
      color: #000000;
      display: flex;
      flex-direction: column;
      gap: 6mm;
    }

    /* Header — Pure B&W, NO print date/time */
    .sheet-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6mm;
      border-bottom: 2.5px solid #000000;
      padding-bottom: 4.5mm;
      break-inside: avoid;
      page-break-inside: avoid;
    }

    .hdr-brand {
      display: flex;
      align-items: center;
      gap: 4mm;
      flex: 0 1 32%;
      min-width: 0;
    }

    .hdr-logo {
      flex: 0 0 auto;
      display: flex;
      align-items: center;
      justify-content: center;
    }

    .hdr-logo img {
      object-fit: contain;
      display: block;
    }

    .hdr-factory-name {
      font-size: 18px;
      font-weight: 900;
      color: #000000;
      line-height: 1.2;
    }

    .hdr-factory-sub {
      font-size: 12px;
      font-weight: 700;
      color: #000000;
      margin-top: 2px;
    }

    .hdr-factory-contact {
      font-size: 11px;
      font-weight: 700;
      color: #000000;
      margin-top: 2px;
    }

    .hdr-center {
      flex: 1 1 44%;
      text-align: center;
      min-width: 0;
    }

    .hdr-title {
      margin: 0;
      font-size: 26px;
      font-weight: 900;
      color: #000000;
      line-height: 1.25;
    }

    .hdr-subtitle {
      margin-top: 3px;
      font-size: 14px;
      font-weight: 800;
      color: #000000;
    }

    .hdr-qr {
      flex: 0 0 auto;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      border: 2px solid #000000;
      border-radius: 6px;
      padding: 4px;
      background: #ffffff;
    }

    .hdr-qr-svg {
      display: block;
      line-height: 0;
      background: #ffffff;
    }

    .hdr-qr-code {
      font-size: 12px;
      font-weight: 900;
      color: #000000;
      margin-top: 2px;
      font-variant-numeric: tabular-nums;
      letter-spacing: 0.4px;
    }

    /* Large High-Resolution Original Model Image Box */
    .photo-box {
      width: 100%;
      height: 158mm;
      border: 2.5px solid #000000;
      border-radius: 8px;
      background: #ffffff;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 4mm;
      overflow: hidden;
      break-inside: avoid;
      page-break-inside: avoid;
    }

    .model-photo {
      max-width: 100%;
      max-height: 100%;
      width: 100%;
      height: 100%;
      object-fit: contain;
      display: block;
      background: #ffffff;
    }

    .model-photo-empty {
      font-size: 18px;
      font-weight: 800;
      color: #000000;
      border: 1.5px dashed #000000;
      padding: 16px 32px;
      border-radius: 6px;
    }

    /* Model Info Table — Pure B&W */
    .info-table {
      width: 100%;
      border-collapse: collapse;
      border: 2px solid #000000;
      background: #ffffff;
      break-inside: avoid;
      page-break-inside: avoid;
    }

    .info-table th,
    .info-table td {
      border: 1.5px solid #000000;
      padding: 3.5mm 5mm;
      background: #ffffff;
      color: #000000;
      vertical-align: middle;
    }

    .info-table th {
      width: 28%;
      text-align: right;
      font-size: 16px;
      font-weight: 900;
      border-left: 2px solid #000000;
    }

    .info-table td {
      text-align: right;
      font-size: 17px;
      font-weight: 800;
      font-variant-numeric: tabular-nums;
    }

    .info-table td.val-emphasis {
      font-size: 24px;
      font-weight: 900;
      letter-spacing: 0.4px;
    }

    .info-table td.val-blank {
      font-size: 18px;
      font-weight: 700;
      letter-spacing: 1px;
    }

    /* Optional System Notes Box */
    .sys-note-box {
      border: 2px solid #000000;
      border-radius: 6px;
      padding: 3.5mm 5mm;
      background: #ffffff;
      break-inside: avoid;
      page-break-inside: avoid;
    }

    .sys-note-title {
      font-size: 14px;
      font-weight: 900;
      color: #000000;
      margin-bottom: 2mm;
      border-bottom: 1px solid #000000;
      padding-bottom: 1.5mm;
    }

    .sys-note-body {
      font-size: 15px;
      font-weight: 700;
      color: #000000;
      white-space: pre-wrap;
      line-height: 1.5;
    }

    /* Bottom Manual Handover & Receipt Box — Completely Blank Pen Fields */
    .handover-box {
      border: 2.5px solid #000000;
      border-radius: 8px;
      padding: 5mm 6mm 6mm;
      background: #ffffff;
      color: #000000;
      break-inside: avoid;
      page-break-inside: avoid;
    }

    .handover-title {
      font-size: 18px;
      font-weight: 900;
      color: #000000;
      border-bottom: 2px solid #000000;
      padding-bottom: 2.5mm;
      margin-bottom: 5mm;
      text-align: center;
    }

    .handover-top-grid {
      display: grid;
      grid-template-columns: 1.35fr 1fr;
      gap: 6mm;
      align-items: stretch;
      margin-bottom: 5mm;
    }

    .handover-fields-col {
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      gap: 5mm;
    }

    .handover-line-item {
      display: flex;
      align-items: baseline;
      gap: 3mm;
      font-size: 17px;
      font-weight: 900;
      color: #000000;
      min-height: 11mm;
    }

    .handover-label {
      white-space: nowrap;
      flex: 0 0 auto;
    }

    .handover-prefilled {
      font-size: 19px;
      font-weight: 900;
      color: #000000;
      border-bottom: 1.5px solid #000000;
      padding: 0 4mm 1mm;
      flex: 1 1 auto;
    }

    .handover-dots {
      font-size: 17px;
      font-weight: 700;
      color: #000000;
      letter-spacing: 1px;
      overflow: hidden;
      white-space: nowrap;
      flex: 1 1 auto;
    }

    .handover-datetime-row {
      display: grid;
      grid-template-columns: 1.2fr 0.8fr;
      gap: 5mm;
    }

    .handover-blank-val {
      font-family: ui-monospace, 'Courier New', monospace;
      font-size: 18px;
      font-weight: 900;
      color: #000000;
      letter-spacing: 1px;
      direction: ltr;
      unicode-bidi: isolate;
      white-space: nowrap;
    }

    .signature-box {
      border: 2px solid #000000;
      border-radius: 6px;
      padding: 3mm 4mm;
      min-height: 30mm;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      align-items: center;
      background: #ffffff;
    }

    .signature-label {
      font-size: 16px;
      font-weight: 900;
      color: #000000;
    }

    .signature-line {
      width: 86%;
      border-top: 1.5px dashed #000000;
      margin-bottom: 2mm;
    }

    .manual-notes-wrap {
      margin-top: 3mm;
      padding-top: 3mm;
      border-top: 1.5px solid #000000;
    }

    .manual-notes-label {
      font-size: 15px;
      font-weight: 900;
      color: #000000;
      margin-bottom: 3mm;
    }

    .ruled-line {
      height: 11mm;
      border-bottom: 1.5px dotted #000000;
      width: 100%;
    }

    @media screen {
      body {
        background: #ffffff !important;
        padding: 16px;
      }
      .a3-page {
        max-width: 297mm;
        margin: 0 auto;
        padding: 12mm;
        border: 2px solid #000000;
      }
    }

    @media print {
      html, body {
        background: #ffffff !important;
        color: #000000 !important;
        padding: 0 !important;
        margin: 0 !important;
      }
      .a3-page {
        max-width: none !important;
        width: 100% !important;
        margin: 0 !important;
        padding: 0 !important;
        border: none !important;
      }
    }
  </style>
</head>
<body>
  <div class="a3-page">
    <div class="a3-sheet">
      <!-- Header -->
      <header class="sheet-header">
        <div class="hdr-brand">
          <div class="hdr-logo">${renderLogoHtml(identity.logo, identity.name, 54)}</div>
          <div>
            <div class="hdr-factory-name">${escapeHtml(identity.name)}</div>
            <div class="hdr-factory-sub">${escapeHtml(identity.subtitle || 'نظام إدارة الإنتاج والمصنع')}</div>
            ${identity.contactLine ? `<div class="hdr-factory-contact">${escapeHtml(toLatinDigits(identity.contactLine))}</div>` : ''}
          </div>
        </div>
        <div class="hdr-center">
          <h1 class="hdr-title">${escapeHtml(meta.title)}</h1>
          <div class="hdr-subtitle">${escapeHtml(meta.subtitle)}</div>
        </div>
        <div class="hdr-qr">
          <div class="hdr-qr-svg">${qrSvg}</div>
          <div class="hdr-qr-code" dir="ltr">${escapeHtml(cleanCode)}</div>
        </div>
      </header>

      <!-- Large Original Model Photo -->
      <section class="photo-box">
        ${imageBlockHtml}
      </section>

      <!-- Model Information Table -->
      <table class="info-table">
        <tbody>
          ${infoRowsHtml}
        </tbody>
      </table>

      ${systemNoteHtml}

      <!-- Bottom Blank Manual Handover & Receipt Box -->
      <section class="handover-box">
        <div class="handover-title">إقرار الاستلام والتسليم اليدوي (يُملأ بالقلم وقت الاستلام الفعلي)</div>
        <div class="handover-top-grid">
          <div class="handover-fields-col">
            <div class="handover-line-item">
              <span class="handover-label">${escapeHtml(meta.receiverLabel)}:</span>
              ${receiverValueHtml}
            </div>
            <div class="handover-datetime-row">
              <div class="handover-line-item">
                <span class="handover-label">${escapeHtml(meta.dateLabel)}:</span>
                <span class="handover-blank-val">____ / ____ / 202__</span>
              </div>
              <div class="handover-line-item">
                <span class="handover-label">الساعة:</span>
                <span class="handover-blank-val">____ : ____</span>
              </div>
            </div>
          </div>
          <div class="signature-box">
            <div class="signature-label">${escapeHtml(meta.signatureLabel)}</div>
            <div class="signature-line"></div>
          </div>
        </div>

        <div class="manual-notes-wrap">
          <div class="manual-notes-label">${escapeHtml(meta.notesLabel)}:</div>
          <div class="ruled-line"></div>
          <div class="ruled-line"></div>
          <div class="ruled-line"></div>
        </div>
      </section>
    </div>
  </div>
  ${runtimeScript}
</body>
</html>`;
};

export const printSecondaryRequirementSheet = (
  options: SecondaryRequirementSheetOptions
): boolean => {
  const meta = SHEET_META[options.type];
  const cleanCode = toLatinDigits(String(options.modelCode || '').trim() || '—');

  logClientPrintAction(
    'المتطلبات الثانوية للموديلات',
    `${meta.auditLabel} للموديل ${cleanCode}`,
    cleanCode
  );

  const win = window.open('', '_blank', 'width=1020,height=1120');
  if (!win) {
    alert('يرجى السماح بالنوافذ المنبثقة (Pop-ups) لطباعة استمارة المتطلبات الثانوية (A3).');
    return false;
  }

  const html = buildSecondaryRequirementSheetHtml(options);
  win.document.open();
  win.document.write(html);
  win.document.close();
  return true;
};
