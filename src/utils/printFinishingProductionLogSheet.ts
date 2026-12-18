/**
 * ورقة «استمارة تسجيل إنتاج عمال التشطيب» الجاهزة للطباعة (صفحة A4 بالطول — Portrait — صفحة واحدة):
 *  - خلفية بيضاء صريحة (#ffffff) وحبر وحدود سوداء صريحة (#000000) معزولة تماماً عن الوضع الداكن.
 *  - أرقام إنجليزية لاتينية (0123456789) و QR Code محلي SVG بدون أي اتصال خارجي.
 *  - شريط علوي مضغوط: صورة مصغرة للموديل (64×64) + QR Code + كود الموديل + القطعة + النوع + المقاسات + العدد المسلم للتشطيب.
 *  - جدول فارغ كامل الصفحة بـ 22 صفاً مرقّماً (1..22) بارتفاع مريح للكتابة اليدوية (بدون عمود كمية بتصميم المصنع).
 *  - تذييل سفلي أسفل الجدول: التاريخ + «توقيع المشرف» و «توقيع مدير الإنتاج».
 */

import { toLatinDigits } from './latinDigits';
import { buildModelQrUrl, generateQrSvgMarkup } from './qrCode';
import {
  SubBrandPrintIdentity,
  escapeHtml,
  logClientPrintAction,
  openUnifiedPrintWindow,
  renderLogoHtml,
  resolvePrintIdentity,
  safeImageSrc
} from './printShared';

export type WorkOrderStageKind = 'finishing' | 'ironing' | 'packing';

export interface FinishingProductionLogSheetOptions {
  stageKind?: WorkOrderStageKind;
  siteName?: string;
  logo?: string;
  subBrand?: SubBrandPrintIdentity | null;
  modelId?: string | number;
  modelCode: string;
  pieceLabel?: string;
  modelType?: string;
  sizes?: string[];
  piecesCount?: number;
  finishingWorkshopName?: string;
  imageUrl?: string;
  rowsCount?: number;
}

const LOG_SHEET_STAGE_TITLES: Record<WorkOrderStageKind, { title: string; shortTitle: string }> = {
  finishing: {
    title: 'استمارة تسجيل إنتاج عمال التشطيب',
    shortTitle: 'استمارة إنتاج عمال التشطيب'
  },
  ironing: {
    title: 'استمارة تسجيل إنتاج عمال المكواة',
    shortTitle: 'استمارة إنتاج عمال المكواة'
  },
  packing: {
    title: 'استمارة تسجيل إنتاج عمال التعبئة والتغليف',
    shortTitle: 'استمارة إنتاج عمال التعبئة والتغليف'
  }
};

const fmtInt = (value: number): string =>
  Math.round(Number.isFinite(value) ? value : 0).toLocaleString('en-US');

export const printFinishingProductionLogSheet = (
  options: FinishingProductionLogSheetOptions
): void => {
  const stageKind: WorkOrderStageKind = options.stageKind || 'finishing';
  const stageTitles = LOG_SHEET_STAGE_TITLES[stageKind] || LOG_SHEET_STAGE_TITLES.finishing;
  const modelCode = toLatinDigits(options.modelCode || '');
  const pieceLabel = toLatinDigits(options.pieceLabel || (stageKind === 'packing' ? 'الموديل بالكامل' : 'القطعة'));
  const modelType = toLatinDigits(options.modelType || '—');
  const piecesCount = Number(options.piecesCount) || 0;
  const sizesList = Array.isArray(options.sizes)
    ? options.sizes.map((s) => toLatinDigits(String(s || '').trim())).filter(Boolean)
    : [];
  const sizesText = sizesList.length > 0 ? sizesList.join(' - ') : '—';
  const workshopText = toLatinDigits(String(options.finishingWorkshopName || '').trim());
  const rowsCount = Math.max(12, Math.min(26, Number(options.rowsCount) || 22));

  logClientPrintAction(
    'الأسمبلي والأمبالاج',
    `طباعة ${stageTitles.title} للموديل ${modelCode} [${pieceLabel}]`,
    modelCode
  );

  const identity = resolvePrintIdentity({
    siteName: options.siteName,
    logo: options.logo,
    subBrand: options.subBrand
  });
  const logoHtml = renderLogoHtml(identity.logo, identity.name, 30);
  const qrUrl = buildModelQrUrl(options.modelId || options.modelCode, 'assembly_packaging');
  const qrSvg = generateQrSvgMarkup(qrUrl, 58);
  const imgSrc = safeImageSrc(options.imageUrl);

  const thumbHtml = imgSrc
    ? `<img src="${escapeHtml(imgSrc)}" alt="${escapeHtml(modelCode)}" onerror="this.style.display='none'" />`
    : '<span class="fpl-no-thumb">بدون صورة</span>';

  const rowsHtml = Array.from({ length: rowsCount }, (_, idx) => {
    const num = idx + 1;
    return `<tr>
      <td class="fpl-c-num num">${num}</td>
      <td class="fpl-c-worker"></td>
      <td class="fpl-c-color"></td>
      <td class="fpl-c-size"></td>
      <td class="fpl-c-qty"></td>
      <td class="fpl-c-stage"></td>
      <td class="fpl-c-notes"></td>
    </tr>`;
  }).join('');

  const bodyHtml = `
    <div class="fpl-top-strip">
      <div class="fpl-thumb-box">${thumbHtml}</div>

      <div class="fpl-top-center">
        <div class="fpl-brand-row">
          <div class="fpl-brand-left">
            <span class="fpl-logo">${logoHtml}</span>
            <span class="fpl-factory-name">${escapeHtml(identity.name)}</span>
          </div>
          <div class="fpl-doc-title">${escapeHtml(stageTitles.title)}</div>
        </div>

        <div class="fpl-meta-strip">
          <div class="fpl-meta-cell"><span class="fpl-k">كود الموديل:</span><span class="fpl-v num">${escapeHtml(modelCode)}</span></div>
          <div class="fpl-meta-cell"><span class="fpl-k">القطعة:</span><span class="fpl-v">${escapeHtml(pieceLabel)}</span></div>
          <div class="fpl-meta-cell"><span class="fpl-k">النوع:</span><span class="fpl-v">${escapeHtml(modelType)}</span></div>
          <div class="fpl-meta-cell"><span class="fpl-k">العدد المسلم:</span><span class="fpl-v num">${fmtInt(piecesCount)} قطعة</span></div>
          <div class="fpl-meta-cell fpl-meta-sizes"><span class="fpl-k">المقاسات:</span><span class="fpl-v num">${escapeHtml(sizesText)}</span></div>
          ${
            workshopText
              ? `<div class="fpl-meta-cell"><span class="fpl-k">الجهة:</span><span class="fpl-v">${escapeHtml(workshopText)}</span></div>`
              : ''
          }
        </div>
      </div>

      <div class="fpl-qr-box">
        ${qrSvg}
        <div class="fpl-qr-cap num">${escapeHtml(modelCode)}</div>
      </div>
    </div>

    <table class="fpl-table">
      <colgroup>
        <col style="width:5%;" />
        <col style="width:24%;" />
        <col style="width:13%;" />
        <col style="width:9%;" />
        <col style="width:9%;" />
        <col style="width:18%;" />
        <col style="width:22%;" />
      </colgroup>
      <thead>
        <tr>
          <th>م</th>
          <th>اسم الموظف / العامل</th>
          <th>اللون</th>
          <th>المقاس</th>
          <th>العدد</th>
          <th>المرحلة</th>
          <th>ملاحظات</th>
        </tr>
      </thead>
      <tbody>
        ${rowsHtml}
      </tbody>
    </table>

    <div class="fpl-footer">
      <div class="fpl-date-line">
        <span class="fpl-foot-k">التاريخ:</span>
        <span class="fpl-date-blank num" dir="ltr">____ / ____ / 202__</span>
      </div>
      <div class="fpl-sigs">
        <div class="fpl-sig-box">
          <div class="fpl-sig-title">توقيع المشرف</div>
          <div class="fpl-sig-line"></div>
        </div>
        <div class="fpl-sig-box">
          <div class="fpl-sig-title">توقيع مدير الإنتاج</div>
          <div class="fpl-sig-line"></div>
        </div>
      </div>
    </div>
  `;

  openUnifiedPrintWindow({
    documentTitle: `${stageTitles.shortTitle} - ${modelCode}`,
    mode: 'fit-single-page',
    orientation: 'portrait',
    bodyHtml,
    extraCss: `
      html, body, .sheet, .print-root {
        background: #ffffff !important;
        color: #000000 !important;
      }
      .num, .mono {
        font-variant-numeric: tabular-nums;
        direction: ltr;
        unicode-bidi: isolate;
        color: #000000 !important;
      }

      .fpl-top-strip {
        display: flex;
        align-items: stretch;
        justify-content: space-between;
        gap: 8px;
        border: 1.8px solid #000000;
        border-radius: 6px;
        padding: 5px 7px;
        margin-bottom: 6px;
        background: #ffffff;
        break-inside: avoid;
        page-break-inside: avoid;
      }
      .fpl-thumb-box {
        width: 64px;
        height: 64px;
        min-width: 64px;
        border: 1.5px solid #000000;
        border-radius: 4px;
        background: #ffffff;
        display: flex;
        align-items: center;
        justify-content: center;
        overflow: hidden;
        padding: 2px;
      }
      .fpl-thumb-box img {
        width: 100%;
        height: 100%;
        object-fit: contain;
        background: #ffffff;
        display: block;
      }
      .fpl-no-thumb {
        font-size: 9px;
        font-weight: 800;
        color: #000000;
        text-align: center;
      }

      .fpl-top-center {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
        justify-content: space-between;
        gap: 4px;
      }
      .fpl-brand-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        border-bottom: 1.5px solid #000000;
        padding-bottom: 3px;
      }
      .fpl-brand-left {
        display: flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
      }
      .fpl-logo img {
        max-height: 26px;
        max-width: 82px;
        object-fit: contain;
        display: block;
      }
      .fpl-factory-name {
        font-size: 12px;
        font-weight: 900;
        color: #000000;
        white-space: nowrap;
      }
      .fpl-doc-title {
        font-size: 14.5px;
        font-weight: 900;
        color: #000000;
        text-align: left;
      }

      .fpl-meta-strip {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 3px 12px;
        font-size: 10px;
        color: #000000;
      }
      .fpl-meta-cell {
        display: inline-flex;
        align-items: baseline;
        gap: 4px;
        white-space: nowrap;
      }
      .fpl-meta-sizes {
        white-space: normal;
      }
      .fpl-k {
        font-weight: 900;
        color: #000000;
      }
      .fpl-v {
        font-weight: 700;
        color: #000000;
      }

      .fpl-qr-box {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        border: 1.2px solid #000000;
        border-radius: 4px;
        padding: 2px 3px;
        background: #ffffff;
        min-width: 64px;
      }
      .fpl-qr-cap {
        font-size: 8.5px;
        font-weight: 900;
        color: #000000;
        margin-top: 1px;
        line-height: 1;
      }

      table.fpl-table {
        width: 100%;
        border-collapse: collapse !important;
        table-layout: fixed;
        background: #ffffff !important;
        color: #000000 !important;
        border: 1.8px solid #000000 !important;
        margin-bottom: 8px;
      }
      table.fpl-table th,
      table.fpl-table td {
        border: 1.3px solid #000000 !important;
        background: #ffffff !important;
        color: #000000 !important;
        text-align: center;
        vertical-align: middle;
        padding: 3px 5px;
      }
      table.fpl-table th {
        font-size: 11px;
        font-weight: 900;
        height: 28px;
        border-bottom: 2px solid #000000 !important;
      }
      table.fpl-table td {
        height: 33px;
        font-size: 10.5px;
      }
      table.fpl-table td.fpl-c-num {
        font-weight: 900;
        font-size: 10.5px;
      }

      .fpl-footer {
        display: flex;
        flex-direction: column;
        gap: 8px;
        break-inside: avoid;
        page-break-inside: avoid;
      }
      .fpl-date-line {
        display: flex;
        align-items: center;
        justify-content: flex-start;
        gap: 8px;
        font-size: 11px;
        font-weight: 900;
        color: #000000;
      }
      .fpl-date-blank {
        font-size: 11.5px;
        font-weight: 800;
        letter-spacing: 0.5px;
        color: #000000;
      }
      .fpl-sigs {
        display: grid;
        grid-template-columns: repeat(2, 1fr);
        gap: 18px;
      }
      .fpl-sig-box {
        border: 1.5px solid #000000;
        border-radius: 6px;
        padding: 6px 12px 10px;
        min-height: 62px;
        display: flex;
        flex-direction: column;
        justify-content: space-between;
        background: #ffffff;
      }
      .fpl-sig-title {
        font-size: 11px;
        font-weight: 900;
        color: #000000;
        text-align: center;
      }
      .fpl-sig-line {
        border-top: 1.3px dashed #000000;
        margin-top: 26px;
      }
    `,
    popupBlockedMessage:
      'يرجى السماح بالنوافذ المنبثقة (Pop-ups) لطباعة استمارة تسجيل إنتاج عمال التشطيب.'
  });
};
