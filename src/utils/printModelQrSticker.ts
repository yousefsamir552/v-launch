import { buildModelQrUrl, generateQrSvgMarkup } from './qrCode';
import { toLatinDigits } from './latinDigits';
import {
  SubBrandPrintIdentity,
  escapeHtml,
  formatCleanLatinDate,
  logClientPrintAction,
  openUnifiedPrintWindow,
  renderLogoHtml,
  resolvePrintIdentity
} from './printShared';

export interface PrintModelQrStickerOptions {
  modelId: string | number;
  modelCode: string;
  modelName?: string;
  brandName?: string;
  subBrand?: SubBrandPrintIdentity | null;
  sizeCategoryName?: string;
  siteName?: string;
  logo?: string;
}

const QR_STICKER_CSS = `
  body, .print-root, .sheet {
    background: #ffffff !important;
    color: #000000 !important;
  }
  .qr-sticker-wrap {
    width: 100%;
    display: flex;
    justify-content: center;
    padding: 8mm 0;
  }
  .qr-sticker-card {
    width: 105mm;
    border: 2px solid #000000;
    border-radius: 10px;
    background: #ffffff;
    color: #000000;
    padding: 12px 14px;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    text-align: center;
  }
  .qr-sticker-brand {
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding-bottom: 7px;
    border-bottom: 1.5px solid #000000;
  }
  .qr-sticker-brand-name {
    font-size: 13px;
    font-weight: 900;
    color: #000000;
    line-height: 1.25;
  }
  .qr-sticker-brand-sub {
    font-size: 9px;
    font-weight: 700;
    color: #000000;
  }
  .qr-sticker-svg {
    padding: 6px;
    border: 1.5px solid #000000;
    border-radius: 8px;
    background: #ffffff;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .qr-sticker-code {
    font-size: 22px;
    font-weight: 900;
    color: #000000;
    letter-spacing: 0.5px;
    line-height: 1.15;
    font-variant-numeric: tabular-nums;
  }
  .qr-sticker-grid {
    width: 100%;
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 5px;
    text-align: right;
  }
  .qr-sticker-cell {
    border: 1px solid #000000;
    border-radius: 5px;
    padding: 4px 7px;
    background: #ffffff;
  }
  .qr-sticker-cell.full {
    grid-column: 1 / -1;
  }
  .qr-sticker-k {
    display: block;
    font-size: 8.5px;
    font-weight: 800;
    color: #000000;
  }
  .qr-sticker-v {
    display: block;
    font-size: 11px;
    font-weight: 900;
    color: #000000;
    margin-top: 1px;
  }
  .qr-sticker-hint {
    width: 100%;
    border-top: 1px dashed #000000;
    padding-top: 5px;
    font-size: 9px;
    font-weight: 800;
    color: #000000;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
  }
  .qr-sticker-contact {
    width: 100%;
    font-size: 8.5px;
    font-weight: 700;
    color: #000000;
    line-height: 1.35;
  }
`;

/**
 * Opens an ink-saving pure black-on-white printable QR sticker/card for a garment model.
 */
export const printModelQrSticker = (options: PrintModelQrStickerOptions): void => {
  const identity = resolvePrintIdentity({
    siteName: options.siteName,
    logo: options.logo,
    subBrand: options.subBrand
  });
  const factoryName = identity.name;
  const factoryLogo = identity.logo;
  const factorySubtitle = identity.subtitle;
  const contactLine = identity.contactLine;

  const cleanCode = toLatinDigits(options.modelCode || '—');
  const qrUrl = buildModelQrUrl(options.modelId, 'unified_cards');
  const qrSvg = generateQrSvgMarkup(qrUrl, 176);
  const printedDate = formatCleanLatinDate(new Date());

  const sheetHtml = `
    <div class="qr-sticker-wrap">
      <div class="qr-sticker-card">
        <div class="qr-sticker-brand">
          ${factoryLogo ? renderLogoHtml(factoryLogo, factoryName, 30) : ''}
          <div>
            <div class="qr-sticker-brand-name">${escapeHtml(factoryName)}</div>
            ${factorySubtitle ? `<div class="qr-sticker-brand-sub">${escapeHtml(factorySubtitle)}</div>` : ''}
          </div>
        </div>

        <div class="qr-sticker-svg">${qrSvg}</div>

        <div class="qr-sticker-code" dir="ltr">${escapeHtml(cleanCode)}</div>

        <div class="qr-sticker-grid">
          <div class="qr-sticker-cell full">
            <span class="qr-sticker-k">اسم / نوع الموديل</span>
            <span class="qr-sticker-v">${escapeHtml(options.modelName || '—')}</span>
          </div>
          <div class="qr-sticker-cell">
            <span class="qr-sticker-k">المصنع / البراند</span>
            <span class="qr-sticker-v">${escapeHtml(options.brandName || '—')}</span>
          </div>
          <div class="qr-sticker-cell">
            <span class="qr-sticker-k">فئة المقاسات</span>
            <span class="qr-sticker-v">${escapeHtml(options.sizeCategoryName || '—')}</span>
          </div>
        </div>

        <div class="qr-sticker-hint">
          <span>امسح QR لفتح بطاقة الموديل</span>
          <span dir="ltr">${escapeHtml(printedDate)}</span>
        </div>
        ${contactLine ? `<div class="qr-sticker-contact">${escapeHtml(toLatinDigits(contactLine))}</div>` : ''}
      </div>
    </div>
  `;

  logClientPrintAction(
    'حركة الموديلات',
    `طباعة بطاقة QR للموديل ${cleanCode}`,
    cleanCode
  );

  openUnifiedPrintWindow({
    documentTitle: `QR الموديل - ${cleanCode}`,
    mode: 'fit-single-page',
    orientation: 'portrait',
    sheetsHtml: [sheetHtml],
    extraCss: QR_STICKER_CSS,
    popupBlockedMessage: 'يرجى السماح بالنوافذ المنبثقة (Pop-ups) لطباعة بطاقة QR الموديل.'
  });
};
