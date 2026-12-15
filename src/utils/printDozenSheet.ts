import { AfterSewingMatrix } from '../types';
import { toLatinDigits } from './latinDigits';
import { buildModelQrUrl, generateQrSvgMarkup } from './qrCode';
import {
  escapeHtml,
  formatCleanLatinDate,
  formatPrintDateTime,
  getCurrentPrintUserName,
  logClientPrintAction,
  openUnifiedPrintWindow,
  renderLogoHtml,
  resolvePrintIdentity,
  safeImageSrc
} from './printShared';

export interface DozenSheetOptions {
  siteName?: string;
  siteLogo?: string;
  modelId?: string | number;
  modelCode: string;
  modelImage?: string;
  factoryName?: string;
  factoryLogoUrl?: string;
  factorySubtitle?: string;
  factoryPhone?: string;
  factoryAddress?: string;
  modelDescription?: string;
  modelType?: string;
  sizeCategoryName?: string;
  sizes?: string[];
  actualPieces: number;
  expectedDozens: number;
  expectedRemainderPieces: number;
  afterSewingMatrix?: AfterSewingMatrix | null;
  startedAtDisplay?: string;
  notes?: string;
  /** ورشة المكن المسؤولة عن خياطة الموديل (اختياري). */
  sewingWorkshopName?: string;
}

export const formatDozensLabel = (dozens: number, remainder: number): string => {
  const d = Math.max(0, Math.floor(Number(dozens) || 0));
  const r = Math.max(0, Math.floor(Number(remainder) || 0));
  if (r === 0) return toLatinDigits(`${d} دستة`);
  if (d === 0) return toLatinDigits(`${r} قطعة`);
  return toLatinDigits(`${d} دستة و ${r} قطعة`);
};

const DOZEN_SHEET_CSS = `
  .dz-sheet {
    width: 100%;
    height: 100%;
    display: flex;
    flex-direction: column;
    gap: 5px;
    color: #000000;
    background: #ffffff;
  }
  .dz-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    border: 1.5px solid #000000;
    border-radius: 6px;
    padding: 5px 10px;
    background: #ffffff;
  }
  .dz-header-brand {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .dz-header-logo {
    width: 34px;
    height: 34px;
    border: 1px solid #000000;
    border-radius: 5px;
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    background: #ffffff;
    flex-shrink: 0;
  }
  .dz-header-logo img {
    width: 100%;
    height: 100%;
    object-fit: contain;
  }
  .dz-header-title {
    font-size: 14px;
    font-weight: 900;
    color: #000000;
    line-height: 1.2;
  }
  .dz-header-sub {
    font-size: 9.5px;
    font-weight: 700;
    color: #000000;
    margin-top: 1px;
  }
  .dz-header-right-pack {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-shrink: 0;
  }
  .dz-header-meta {
    text-align: left;
    font-size: 9px;
    font-weight: 700;
    color: #000000;
    line-height: 1.4;
    white-space: nowrap;
  }
  .dz-header-qr {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    border: 1px solid #000000;
    border-radius: 4px;
    padding: 2px;
    background: #ffffff;
    flex-shrink: 0;
  }
  .dz-header-qr-cap {
    font-size: 7.5px;
    font-weight: 900;
    color: #000000;
    line-height: 1.1;
    margin-top: 1px;
    max-width: 68px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .dz-header-contact {
    font-size: 8px;
    font-weight: 700;
    color: #000000;
    margin-top: 1px;
  }
  .dz-hero-box {
    width: 100%;
    height: 112mm;
    border: 1.5px solid #000000;
    border-radius: 6px;
    background: #ffffff;
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    padding: 3px;
    box-sizing: border-box;
    flex-shrink: 0;
  }
  .dz-hero-box img {
    width: 100%;
    height: 112mm;
    max-height: 100%;
    object-fit: contain;
    background: #ffffff;
    display: block;
  }
  .dz-noimg {
    font-size: 12px;
    font-weight: 800;
    color: #000000;
  }
  .dz-info-card {
    border: 1.5px solid #000000;
    border-radius: 6px;
    padding: 6px 8px;
    background: #ffffff;
  }
  .dz-info-grid {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 5px 8px;
  }
  .dz-info-cell {
    border: 1px solid #000000;
    border-radius: 4px;
    padding: 3px 6px;
    background: #ffffff;
  }
  .dz-info-cell.wide {
    grid-column: span 2;
  }
  .dz-info-cell.full {
    grid-column: 1 / -1;
  }
  .dz-info-label {
    font-size: 8.5px;
    font-weight: 800;
    color: #000000;
    display: block;
    margin-bottom: 1px;
  }
  .dz-info-val {
    font-size: 11px;
    font-weight: 900;
    color: #000000;
    line-height: 1.25;
    word-break: break-word;
  }
  .dz-section-title {
    font-size: 11px;
    font-weight: 900;
    color: #000000;
    border-bottom: 1.5px solid #000000;
    padding-bottom: 2px;
    margin: 2px 0 4px 0;
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .dz-matrix-table {
    width: 100%;
    border-collapse: collapse;
    table-layout: auto;
    font-size: 10px;
    background: #ffffff;
  }
  .dz-matrix-table th,
  .dz-matrix-table td {
    border: 1px solid #000000;
    padding: 3px 4px;
    text-align: center;
    color: #000000;
    background: #ffffff;
    font-weight: 700;
  }
  .dz-matrix-table th {
    font-weight: 900;
    border-bottom: 1.5px solid #000000;
  }
  .dz-matrix-table td.color-col {
    text-align: right;
    font-weight: 900;
    white-space: nowrap;
  }
  .dz-matrix-table tr.total-row td {
    font-weight: 900;
    border-top: 1.5px solid #000000;
  }
  .dz-matrix-table td.total-col,
  .dz-matrix-table th.total-col {
    font-weight: 900;
    border-right: 1.5px solid #000000;
  }
  .dz-notes-box {
    flex: 1;
    min-height: 26mm;
    border: 1.5px solid #000000;
    border-radius: 6px;
    padding: 6px 8px;
    background: #ffffff;
    display: flex;
    flex-direction: column;
  }
  .dz-notes-title {
    font-size: 10.5px;
    font-weight: 900;
    color: #000000;
    border-bottom: 1px dashed #000000;
    padding-bottom: 3px;
    margin-bottom: 4px;
  }
  .dz-notes-lines {
    flex: 1;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    gap: 5px;
    padding-top: 4px;
  }
  .dz-note-line {
    border-bottom: 1px dotted #000000;
    min-height: 14px;
    font-size: 9.5px;
    color: #000000;
  }
`;

const renderMatrixTableHtml = (
  matrix: AfterSewingMatrix | null | undefined,
  fallbackSizes: string[]
): string => {
  const sizes = (matrix?.sizes && matrix.sizes.length ? matrix.sizes : fallbackSizes) || [];
  const colors = matrix?.colors || [];

  if (!colors.length || !sizes.length) {
    return `
      <div style="border:1px dashed #000;border-radius:5px;padding:8px;text-align:center;font-size:10px;font-weight:700;">
        لم تُسجَّل مصفوفة تفصيلية للألوان والمقاسات في العد بعد المكن لهذا الموديل بعد.
      </div>
    `;
  }

  const headCols = sizes
    .map((sz) => `<th dir="ltr">${escapeHtml(toLatinDigits(sz))}</th>`)
    .join('');

  const bodyRows = colors
    .map((color) => {
      const cells = sizes
        .map((sz) => {
          const val = Number(matrix?.cells?.[color]?.[sz] || 0);
          return `<td dir="ltr">${val > 0 ? toLatinDigits(val.toLocaleString('en-US')) : '0'}</td>`;
        })
        .join('');
      const rowTotal = Number(matrix?.row_totals?.[color] || 0);
      return `
        <tr>
          <td class="color-col">${escapeHtml(color)}</td>
          ${cells}
          <td class="total-col" dir="ltr">${toLatinDigits(rowTotal.toLocaleString('en-US'))}</td>
        </tr>
      `;
    })
    .join('');

  const colTotalsCells = sizes
    .map((sz) => {
      const val = Number(matrix?.col_totals?.[sz] || 0);
      return `<td dir="ltr">${toLatinDigits(val.toLocaleString('en-US'))}</td>`;
    })
    .join('');

  const grandTotal = Number(matrix?.grand_total || 0);

  return `
    <table class="dz-matrix-table">
      <thead>
        <tr>
          <th style="text-align:right;">اللون \\ المقاس</th>
          ${headCols}
          <th class="total-col">إجمالي اللون</th>
        </tr>
      </thead>
      <tbody>
        ${bodyRows}
        <tr class="total-row">
          <td class="color-col">إجمالي المقاس</td>
          ${colTotalsCells}
          <td class="total-col" dir="ltr">${toLatinDigits(grandTotal.toLocaleString('en-US'))}</td>
        </tr>
      </tbody>
    </table>
  `;
};

export const printDozenSheet = (options: DozenSheetOptions): void => {
  const {
    siteName: rawSiteName,
    siteLogo: rawSiteLogo,
    modelId,
    modelCode,
    modelImage,
    factoryName = '',
    factoryLogoUrl = '',
    factorySubtitle = '',
    factoryPhone = '',
    factoryAddress = '',
    modelDescription = '',
    modelType = '',
    sizeCategoryName = '',
    sizes = [],
    actualPieces = 0,
    expectedDozens = 0,
    expectedRemainderPieces = 0,
    afterSewingMatrix = null,
    startedAtDisplay = '',
    notes = '',
    sewingWorkshopName = ''
  } = options;

  const identity = resolvePrintIdentity({
    siteName: rawSiteName,
    logo: rawSiteLogo,
    subBrand:
      factoryName || factoryLogoUrl
        ? {
            name: factoryName,
            logoUrl: factoryLogoUrl,
            subtitle: factorySubtitle,
            phone: factoryPhone,
            address: factoryAddress
          }
        : null
  });
  const siteName = identity.name;
  const contactLine = identity.contactLine;

  const printedAt = formatPrintDateTime(new Date());
  const printedBy = getCurrentPrintUserName();
  const cleanCode = toLatinDigits(modelCode || '—');
  const qrUrl = buildModelQrUrl(modelId || modelCode, 'dozens');
  const qrSvgHtml = generateQrSvgMarkup(qrUrl, 62);
  const expectedText = formatDozensLabel(expectedDozens, expectedRemainderPieces);
  const actualText = toLatinDigits(`${Number(actualPieces || 0).toLocaleString('en-US')} قطعة`);
  const effectiveSizes =
    sizes.length > 0 ? sizes : afterSewingMatrix?.sizes || [];
  const sizesText = effectiveSizes.length
    ? toLatinDigits(effectiveSizes.join(' - '))
    : '—';
  const effectiveCategory =
    sizeCategoryName || afterSewingMatrix?.size_category_name || '—';
  const descriptionText = modelDescription || modelType || '—';

  const imgSrc = safeImageSrc(modelImage);
  const headerLogoHtml = renderLogoHtml(identity.logo, siteName, 30);

  const sheetHtml = `
    <div class="dz-sheet">
      <div class="dz-header">
        <div class="dz-header-brand">
          <div class="dz-header-logo">${headerLogoHtml}</div>
          <div>
            <div class="dz-header-title">ورقة تشغيل وتقفيل الدَست — موديل ${escapeHtml(cleanCode)}</div>
            <div class="dz-header-sub">
              ${escapeHtml(siteName)}${factoryName ? ` • المصنع / البراند: ${escapeHtml(factoryName)}` : ''}
            </div>
            ${contactLine ? `<div class="dz-header-contact">${escapeHtml(contactLine)}</div>` : ''}
          </div>
        </div>
        <div class="dz-header-right-pack">
          <div class="dz-header-meta">
            <div>التاريخ: <span dir="ltr">${escapeHtml(formatCleanLatinDate())}</span></div>
            <div>وقت الطباعة: <span dir="ltr">${escapeHtml(printedAt)}</span></div>
            <div>المستخدم: ${escapeHtml(printedBy)}</div>
          </div>
          <div class="dz-header-qr">
            <div>${qrSvgHtml}</div>
            <div class="dz-header-qr-cap" dir="ltr">${escapeHtml(cleanCode)}</div>
          </div>
        </div>
      </div>

      <div class="dz-hero-box">
        ${
          imgSrc
            ? `<img src="${escapeHtml(imgSrc)}" alt="${escapeHtml(cleanCode)}" onerror="this.style.display='none'" />`
            : '<span class="dz-noimg">لا توجد صورة للموديل</span>'
        }
      </div>

      <div class="dz-info-card">
        <div class="dz-info-grid">
          <div class="dz-info-cell">
            <span class="dz-info-label">كود الموديل</span>
            <span class="dz-info-val" dir="ltr">${escapeHtml(cleanCode)}</span>
          </div>
          <div class="dz-info-cell">
            <span class="dz-info-label">المصنع / البراند</span>
            <span class="dz-info-val">${escapeHtml(factoryName || '—')}</span>
          </div>
          <div class="dz-info-cell wide">
            <span class="dz-info-label">الوصف / النوع</span>
            <span class="dz-info-val">${escapeHtml(descriptionText)}</span>
          </div>
          <div class="dz-info-cell">
            <span class="dz-info-label">فئة المقاس</span>
            <span class="dz-info-val">${escapeHtml(effectiveCategory)}</span>
          </div>
          <div class="dz-info-cell">
            <span class="dz-info-label">المقاسات المعتمدة</span>
            <span class="dz-info-val" dir="ltr">${escapeHtml(sizesText)}</span>
          </div>
          <div class="dz-info-cell">
            <span class="dz-info-label">العدد الفعلي (بعد المكن)</span>
            <span class="dz-info-val">${escapeHtml(actualText)}</span>
          </div>
          <div class="dz-info-cell">
            <span class="dz-info-label">الدست المتوقعة</span>
            <span class="dz-info-val">${escapeHtml(expectedText)}</span>
          </div>
          ${
            String(sewingWorkshopName || '').trim()
              ? `<div class="dz-info-cell full">
                  <span class="dz-info-label">ورشة المكن</span>
                  <span class="dz-info-val">${escapeHtml(toLatinDigits(sewingWorkshopName))}</span>
                </div>`
              : ''
          }
        </div>
      </div>

      <div>
        <div class="dz-section-title">
          <span>جدول أعداد العد بعد المكن (الألوان × المقاسات)</span>
          ${
            startedAtDisplay
              ? `<span style="font-size:9px;font-weight:700;">تاريخ الدخول: <span dir="ltr">${escapeHtml(toLatinDigits(startedAtDisplay))}</span></span>`
              : ''
          }
        </div>
        ${renderMatrixTableHtml(afterSewingMatrix, effectiveSizes)}
      </div>

      <div class="dz-notes-box">
        <div class="dz-notes-title">ملاحظات / رصّة الدست (للكتابة اليدوية)</div>
        <div class="dz-notes-lines">
          <div class="dz-note-line">${notes ? escapeHtml(notes) : '&nbsp;'}</div>
          <div class="dz-note-line">&nbsp;</div>
          <div class="dz-note-line">&nbsp;</div>
          <div class="dz-note-line">&nbsp;</div>
        </div>
      </div>
    </div>
  `;

  logClientPrintAction(
    'قسم الدست',
    `طباعة ورقة الدست للموديل ${cleanCode} (${actualText} / ${expectedText})`,
    cleanCode
  );

  openUnifiedPrintWindow({
    documentTitle: `ورقة الدست - ${cleanCode}`,
    mode: 'fit-single-page',
    orientation: 'portrait',
    sheetsHtml: [sheetHtml],
    extraCss: DOZEN_SHEET_CSS
  });
};
