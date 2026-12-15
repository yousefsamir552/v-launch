import { GarmentPart, ImageCropRegion, getPartLabel } from '../types';
import { toLatinDigits } from './latinDigits';
import { buildModelQrUrl } from './qrCode';
import {
  SubBrandPrintIdentity,
  escapeHtml,
  formatCleanLatinDate,
  logClientPrintAction,
  openUnifiedPrintWindow,
  renderSignatureBar,
  safeImageSrc
} from './printShared';

export interface ManualCountSheetPart {
  key: GarmentPart;
  colors: string[];
}

export interface ManualCountSheetOptions {
  siteName?: string;
  /** شعار المصنع من الإعدادات (رابط / Base64 / رمز) — يُعرض في رأس الورقة. */
  logo?: string;
  /** هوية المصنع التابع / البراند المرتبط بالموديل (اختياري). */
  subBrand?: SubBrandPrintIdentity | null;
  /** صورة الموديل — تُعرض كبيرة جداً في النصف العلوي من ورقة A4. */
  imageUrl?: string;
  /** منطقة قص مؤقتة للصورة (لا تُحفظ، للطباعة فقط). */
  imageCrop?: ImageCropRegion | null;
  /** معرّف الموديل لإنشاء QR Code مباشر لقسم الفرز. */
  modelId?: string | number;
  modelCode: string;
  modelType?: string;
  stageLabel: string;
  sizes: string[];
  parts: ManualCountSheetPart[];
  inspectorName?: string;
  notes?: string;
  /** اسم المطبعة (لورقة العد بعد الطباعة). */
  printshopName?: string;
  /** اسم ورشة المكن (لورقة العد بعد المكن). */
  sewingWorkshopName?: string;
  /** تسمية وقيمة الجهة/الورشة الموحّدة (اختياري). */
  facilityLabel?: string;
  facilityName?: string;
}

export interface QCWorkerMatrixPart {
  key: GarmentPart;
  colors: string[];
  /** خريطة `${color}___${size}` -> { good, defect } */
  matrix: Record<string, { good: number; defect: number }>;
}

export interface QCWorkerMatrixSheetOptions {
  siteName?: string;
  logo?: string;
  subBrand?: SubBrandPrintIdentity | null;
  imageUrl?: string;
  imageCrop?: ImageCropRegion | null;
  modelId?: string | number;
  modelCode: string;
  modelType?: string;
  stageLabel: string;
  sizes: string[];
  parts: QCWorkerMatrixPart[];
  notes?: string;
  printshopName?: string;
  sewingWorkshopName?: string;
  facilityLabel?: string;
  facilityName?: string;
}

/**
 * توحيد مسمى المرحلة للعرض البارز بأعلى ورقة الفرز:
 * «عد قبل الطباعة» / «عد بعد الطباعة» / «عد بعد المكن».
 */
export const normalizeQcBannerStageLabel = (rawLabel: string): string => {
  const clean = String(rawLabel || '').trim();
  if (!clean) return 'عد وفرز';
  if (clean.includes('قبل الطباعة')) return 'عد قبل الطباعة';
  if (clean.includes('بعد الطباعة')) return 'عد بعد الطباعة';
  if (clean.includes('بعد المكن')) return 'عد بعد المكن';
  return clean;
};

/**
 * شريط عنوان المرحلة الكبير والواضح جداً بأعلى كل ورقة فرز (عالي التباين بالأسود الصريح)
 * بحيث يميّز عامل الفرز نوع الورقة بنظرة واحدة دون أي لبس.
 */
export const renderQcStageBannerHtml = (stageLabel: string): string => {
  const prominentLabel = normalizeQcBannerStageLabel(stageLabel);
  return `
    <div class="qc-stage-banner" role="banner">
      <span class="qc-stage-banner-tag">مرحلة الفرز والعد</span>
      <span class="qc-stage-banner-title">${escapeHtml(prominentLabel)}</span>
    </div>
  `;
};

export const QC_STAGE_BANNER_CSS = `
  .qc-stage-banner {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 12px;
    background: #ffffff;
    color: #000000;
    border: 2px solid #000000;
    border-radius: 8px;
    padding: 6px 14px;
    margin: 0 0 6px 0;
    text-align: center;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .qc-stage-banner-tag {
    font-size: 11px;
    font-weight: 800;
    background: #ffffff;
    color: #000000;
    border: 1.5px solid #000000;
    padding: 2px 10px;
    border-radius: 999px;
    letter-spacing: 0.2px;
    white-space: nowrap;
  }
  .qc-stage-banner-title {
    font-size: 20px;
    font-weight: 900;
    color: #000000;
    line-height: 1.15;
    letter-spacing: 0.3px;
  }
`;

/**
 * رسم صورة الموديل بحجم كبير يملأ النصف العلوي من صفحة A4 (بنفس أسلوب ورقة المكن)
 * مع دعم كامل لمنطقة القص المؤقتة (ImageCropRegion).
 */
export const renderQcHeroImageHtml = (
  imageUrl: string | undefined,
  imageCrop: ImageCropRegion | null | undefined,
  modelCode: string
): string => {
  const imageSrc = safeImageSrc(imageUrl);
  if (!imageSrc) {
    return '<div class="qc-hero-box"><span class="qc-noimg">لا توجد صورة للموديل</span></div>';
  }

  if (
    !imageCrop ||
    imageCrop.natW <= 0 ||
    imageCrop.natH <= 0 ||
    imageCrop.w <= 0 ||
    imageCrop.h <= 0
  ) {
    return `<div class="qc-hero-box">
      <img src="${escapeHtml(imageSrc)}" alt="${escapeHtml(toLatinDigits(modelCode))}" onerror="this.style.display='none'" />
    </div>`;
  }

  // أبعاد حاوية الصورة الكبيرة داخل عرض A4 (196mm ≈ 740px) وارتفاع 114mm (≈ 430px)
  const MAX_W = 690;
  const MAX_H = 408;
  const scale = Math.min(MAX_W / imageCrop.w, MAX_H / imageCrop.h);
  const boxW = Math.max(1, Math.round(imageCrop.w * scale));
  const boxH = Math.max(1, Math.round(imageCrop.h * scale));

  return `<div class="qc-hero-box">
    <div class="qc-cropbox" style="width:${boxW}px;height:${boxH}px;">
      <img src="${escapeHtml(imageSrc)}" alt="${escapeHtml(toLatinDigits(modelCode))}"
        style="position:absolute;width:${Math.round(imageCrop.natW * scale)}px;height:${Math.round(
    imageCrop.natH * scale
  )}px;left:${Math.round(-imageCrop.x * scale)}px;top:${Math.round(
    -imageCrop.y * scale
  )}px;max-width:none;max-height:none;object-fit:fill;" />
    </div>
  </div>`;
};

/**
 * للتوافق الخلفي مع أي استدعاء قديم.
 */
export const renderQcModelImageHtml = (
  imageUrl: string | undefined,
  imageCrop: ImageCropRegion | null | undefined,
  modelCode: string,
  _boxSizePx?: number
): string => renderQcHeroImageHtml(imageUrl, imageCrop, modelCode);

const QC_SHARED_PRINT_CSS = `
  body, .sheet, .print-root {
    color: #000000 !important;
  }
  .print-header.is-compact {
    border-bottom: 2px solid #000000 !important;
    padding-bottom: 4px;
    margin-bottom: 5px;
  }
  .print-header .ph-factory-name,
  .print-header .ph-title,
  .print-header .ph-subtitle,
  .print-header .ph-factory-tag,
  .print-header .ph-meta,
  .print-header .ph-k {
    color: #000000 !important;
  }
  ${QC_STAGE_BANNER_CSS}
  .qc-hero-box {
    width: 100%;
    height: 114mm;
    display: flex;
    align-items: center;
    justify-content: center;
    border: 1.8px solid #000000;
    border-radius: 6px;
    background: #ffffff;
    padding: 2.5mm;
    margin-bottom: 6px;
    overflow: hidden;
    break-inside: avoid;
    page-break-inside: avoid;
  }
  .qc-hero-box > img {
    width: 100%;
    height: 100%;
    object-fit: contain;
    background: #ffffff;
    display: block;
  }
  .qc-cropbox {
    position: relative;
    overflow: hidden;
    background: #ffffff;
  }
  .qc-noimg {
    font-size: 13px;
    font-weight: 800;
    color: #000000;
  }
  .qc-meta-card {
    border: 1.6px solid #000000;
    border-radius: 6px;
    padding: 5px 10px;
    margin-bottom: 6px;
    background: #ffffff;
    break-inside: avoid;
    page-break-inside: avoid;
  }
  .qc-meta-grid {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 4px 10px;
    font-size: 11px;
    color: #000000;
  }
  .qc-meta-item {
    display: flex;
    align-items: baseline;
    gap: 5px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .qc-meta-item.qc-meta-full {
    grid-column: 1 / -1;
    border-top: 1px dashed #000000;
    padding-top: 3px;
    margin-top: 1px;
    white-space: normal;
  }
  .qc-meta-k {
    font-weight: 900;
    color: #000000;
  }
  .qc-meta-v {
    font-weight: 700;
    color: #000000;
  }
  .num, .mono {
    font-variant-numeric: tabular-nums;
    direction: ltr;
    unicode-bidi: isolate;
    color: #000000 !important;
  }
  .part-sec {
    margin-bottom: 7px;
    break-inside: avoid;
    page-break-inside: avoid;
  }
  .part-sec-title {
    background: #ffffff;
    border: 1.6px solid #000000;
    border-bottom: none;
    padding: 4px 8px;
    font-size: 12px;
    font-weight: 900;
    color: #000000;
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  table.qc-grid {
    width: 100%;
    border-collapse: collapse !important;
    table-layout: fixed;
    font-size: 11.5px;
    margin-bottom: 0;
    color: #000000 !important;
    background: #ffffff !important;
  }
  table.qc-grid th,
  table.qc-grid td {
    border: 1.5px solid #000000 !important;
    padding: 4px 4px;
    text-align: center;
    color: #000000 !important;
    background: #ffffff !important;
    vertical-align: middle;
  }
  table.qc-grid th {
    background: #ffffff !important;
    font-size: 11.5px;
    font-weight: 900 !important;
    color: #000000 !important;
  }
  table.qc-grid td.c-color,
  table.qc-grid th.c-color,
  table.qc-grid td.c-size,
  table.qc-grid th.c-size {
    text-align: center;
    font-weight: 900;
    font-size: 12px;
    background: #ffffff !important;
    color: #000000 !important;
  }
  table.qc-grid td.cell {
    height: var(--cell-h, 28px);
    background: #ffffff !important;
    font-weight: 800;
  }
  table.qc-grid td.c-color-total,
  table.qc-grid td.c-size-total {
    background: #ffffff !important;
    font-weight: 900;
  }
  table.qc-grid tr.row-size-total td,
  table.qc-grid tr.row-color-total td {
    background: #ffffff !important;
    font-weight: 900 !important;
    font-size: 12px;
    height: 30px;
    border-top: 2px solid #000000 !important;
  }
  table.qc-grid tr.row-grand-total td {
    background: #ffffff !important;
    font-weight: 900 !important;
    font-size: 13.5px;
    height: 34px;
    border-top: 2.2px solid #000000 !important;
    color: #000000 !important;
  }
  .qc-grand-total-box {
    border: 2px solid #000000;
    background: #ffffff;
    border-radius: 6px;
    padding: 6px 12px;
    margin-bottom: 6px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 14px;
    font-weight: 900;
    color: #000000;
    break-inside: avoid;
    page-break-inside: avoid;
  }
  .qc-grand-total-field {
    min-width: 140px;
    min-height: 26px;
    border: 1.8px solid #000000;
    background: #ffffff;
    border-radius: 4px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 2px 12px;
    font-size: 15px;
    font-weight: 900;
    color: #000000;
  }
  .p-note-box {
    border: 1.5px solid #000000 !important;
    color: #000000 !important;
    margin-bottom: 5px;
  }
  .p-note-title, .p-note-body {
    color: #000000 !important;
  }
  .print-signatures.is-compact {
    margin-top: 6px;
    gap: 8px;
  }
  .print-signatures.is-compact .print-sig-box {
    border: 1.5px solid #000000 !important;
    min-height: 62px;
    padding: 5px 8px 6px;
  }
  .print-signatures.is-compact .print-sig-label {
    color: #000000 !important;
    font-size: 10.5px;
    font-weight: 900;
  }
  .print-signatures.is-compact .print-sig-space {
    min-height: 30px;
  }
  .print-signatures.is-compact .print-sig-line {
    border-top: 1.2px dashed #000000 !important;
  }
  .th-sub {
    font-size: 9px;
    font-weight: 700;
    color: #000000;
    margin-top: 1px;
  }
`;

const computeColorRowHeightPx = (colorsCount: number, partsCount: number): number => {
  const safeRows = Math.max(1, colorsCount * Math.max(1, partsCount));
  const availablePx = 310; // النصف السفلي لصفحة A4 بالطول بعد الصورة الكبيرة (114mm) والبيانات
  const overheadPerPart = 92;
  const usable = Math.max(120, availablePx - partsCount * overheadPerPart);
  const ideal = Math.floor(usable / safeRows);
  return Math.max(22, Math.min(38, ideal));
};

const formatSizeColumnHeader = (sizeLabel: string): string => {
  const clean = toLatinDigits(sizeLabel).trim();
  if (!clean) return 'مقاس';
  return clean.includes('مقاس') ? clean : `مقاس ${clean}`;
};

/**
 * Opens a print-ready single-page A4 manual counting sheet (portrait, hero model photo in top half,
 * colors × sizes table in bottom half matching the on-screen QC Matrix: Colors as rows on the right,
 * Sizes as columns across the top, «إجمالي اللون» and «الهالك» columns on the left, «إجمالي المقاس»
 * summary row at the bottom, and prominent «الإجمالي الكلي للموديل» row/box) in pure #fff/#000 with Latin digits.
 */
export const printManualCountSheet = (options: ManualCountSheetOptions): void => {
  const bannerLabel = normalizeQcBannerStageLabel(options.stageLabel);
  const modelCodeText = toLatinDigits(options.modelCode);
  logClientPrintAction(
    'العد والجودة',
    `طباعة ورقة جرد يدوي (${bannerLabel}) للموديل ${modelCodeText}${
      options.imageCrop ? ' (مع قص الصورة)' : ''
    }`,
    modelCodeText
  );

  const sizes = (options.sizes.length > 0 ? options.sizes : ['S', 'M', 'L', 'XL']).map((s) =>
    toLatinDigits(s)
  );
  const parts: ManualCountSheetPart[] =
    options.parts.length > 0
      ? options.parts
      : [{ key: 'shirt' as GarmentPart, colors: [] }];

  const normalizedParts = parts.map((p) => ({
    key: p.key,
    colors: p.colors.length > 0 ? p.colors : ['لون 1', 'لون 2', 'لون 3']
  }));

  const maxColorsPerPart = Math.max(
    1,
    ...normalizedParts.map((p) => p.colors.length)
  );
  const cellHeightPx = computeColorRowHeightPx(maxColorsPerPart, normalizedParts.length);
  const today = formatCleanLatinDate(new Date());

  const partSections = normalizedParts
    .map((part) => {
      const colorRows = part.colors;
      const headSizeCells = sizes
        .map((sz) => `<th class="num">${escapeHtml(formatSizeColumnHeader(sz))}</th>`)
        .join('');

      const bodyRows = colorRows
        .map((color) => {
          const sizeCells = sizes.map(() => '<td class="cell"></td>').join('');
          return `<tr>
            <td class="c-color">${escapeHtml(toLatinDigits(color))}</td>
            ${sizeCells}
            <td class="cell c-color-total"></td>
            <td class="cell c-color-total"></td>
          </tr>`;
        })
        .join('');

      const sizeTotalCells = sizes.map(() => '<td class="num"></td>').join('');
      const totalColsCount = sizes.length + 3;

      return `
        <section class="part-sec">
          <div class="part-sec-title">
            <span>القطعة: ${escapeHtml(getPartLabel(part.key))}</span>
            <span class="num">${colorRows.length} لون × ${sizes.length} مقاس</span>
          </div>
          <table class="qc-grid" style="--cell-h: ${cellHeightPx}px">
            <thead>
              <tr>
                <th class="c-color" style="width:16%">اللون / المقاس</th>
                ${headSizeCells}
                <th style="width:13%">إجمالي اللون</th>
                <th style="width:10%">الهالك</th>
              </tr>
            </thead>
            <tbody>${bodyRows}</tbody>
            <tfoot>
              <tr class="row-size-total">
                <td>إجمالي المقاس</td>
                ${sizeTotalCells}
                <td></td>
                <td></td>
              </tr>
              ${
                normalizedParts.length === 1
                  ? `<tr class="row-grand-total">
                      <td colspan="${Math.max(1, totalColsCount - 2)}" style="text-align:right;padding-right:10px;">
                        الإجمالي الكلي للموديل (مجموع الألوان / المقاسات)
                      </td>
                      <td colspan="2"></td>
                    </tr>`
                  : `<tr class="row-grand-total">
                      <td colspan="${Math.max(1, totalColsCount - 2)}" style="text-align:right;padding-right:10px;">
                        الإجمالي الكلي لقطعة ${escapeHtml(getPartLabel(part.key))}
                      </td>
                      <td colspan="2"></td>
                    </tr>`
              }
            </tfoot>
          </table>
        </section>`;
    })
    .join('');

  const multiPartGrandTotalBox =
    normalizedParts.length > 1
      ? `<div class="qc-grand-total-box">
          <span>الإجمالي الكلي للموديل (${escapeHtml(modelCodeText)}) — المجموع النهائي</span>
          <span class="qc-grand-total-field"></span>
        </div>`
      : '';

  const notesBlock =
    options.notes && String(options.notes).trim()
      ? `<div class="p-note-box">
           <div class="p-note-title">ملاحظات الفرز</div>
           <div class="p-note-body">${escapeHtml(toLatinDigits(options.notes))}</div>
         </div>`
      : '';

  const resolvedFacility = (() => {
    const directName = String(options.facilityName || '').trim();
    if (directName) {
      return {
        label: String(options.facilityLabel || '').trim() || 'الورشة / المطبعة',
        name: toLatinDigits(directName)
      };
    }
    const ps = String(options.printshopName || '').trim();
    if (ps) return { label: 'المطبعة', name: toLatinDigits(ps) };
    const sw = String(options.sewingWorkshopName || '').trim();
    if (sw) return { label: 'ورشة المكن', name: toLatinDigits(sw) };
    return null;
  })();

  const facilityMetaRowHtml = resolvedFacility
    ? `<div class="qc-meta-item qc-meta-full"><span class="qc-meta-k">${escapeHtml(resolvedFacility.label)}:</span><span class="qc-meta-v">${escapeHtml(resolvedFacility.name)}</span></div>`
    : '';

  const bodyHtml = `
    ${renderQcStageBannerHtml(options.stageLabel)}
    ${renderQcHeroImageHtml(options.imageUrl, options.imageCrop, options.modelCode)}

    <div class="qc-meta-card">
      <div class="qc-meta-grid">
        <div class="qc-meta-item"><span class="qc-meta-k">كود الموديل:</span><span class="qc-meta-v num">${escapeHtml(modelCodeText)}</span></div>
        <div class="qc-meta-item"><span class="qc-meta-k">النوع:</span><span class="qc-meta-v">${escapeHtml(options.modelType || '—')}</span></div>
        <div class="qc-meta-item"><span class="qc-meta-k">المرحلة:</span><span class="qc-meta-v">${escapeHtml(bannerLabel)}</span></div>
        <div class="qc-meta-item"><span class="qc-meta-k">التاريخ:</span><span class="qc-meta-v num"><span dir="ltr" style="unicode-bidi: isolate;">${escapeHtml(today)}</span></span></div>
        ${facilityMetaRowHtml}
      </div>
    </div>

    ${partSections}
    ${multiPartGrandTotalBox}
    ${notesBlock}

    ${renderSignatureBar(
      [
        `العامل / المفتش${options.inspectorName ? ` (${options.inspectorName})` : ''}`,
        'اعتماد مشرف الجودة',
        'مسؤول الكنترول'
      ],
      true
    )}
  `;

  openUnifiedPrintWindow({
    documentTitle: `ورقة عد يدوي (${bannerLabel}) - ${modelCodeText}`,
    mode: 'fit-single-page',
    orientation: 'portrait',
    header: {
      siteName: options.siteName,
      logo: options.logo,
      subBrand: options.subBrand,
      title: 'ورقة العد والفرز اليدوي',
      subtitle: `قسم الفرز والجودة — ${bannerLabel}`,
      metaItems: [
        `الموديل: ${modelCodeText}`,
        ...(resolvedFacility ? [`${resolvedFacility.label}: ${resolvedFacility.name}`] : [])
      ],
      compact: true,
      qrCode: {
        url: buildModelQrUrl(options.modelId || options.modelCode, 'qc'),
        caption: modelCodeText,
        sizePx: 62
      }
    },
    bodyHtml,
    extraCss: QC_SHARED_PRINT_CSS,
    popupBlockedMessage: 'يرجى السماح بالنوافذ المنبثقة (Pop-ups) لطباعة ورقة الجرد اليدوي.'
  });
};

/**
 * طباعة ورقة مصفوفة الفرز للعامل (بالأرقام المسجلة أو الخانات الفارغة) في صفحة A4 بالطول:
 * - صورة الموديل كبيرة جداً في النصف العلوي (114mm).
 * - جدول ألوان × مقاسات مطابق تماماً لمصفوفة الفرز على الشاشة (الألوان صفوفاً على اليمين،
 *   والمقاسات أعمدة بالأعلى، مع عمود «إجمالي اللون» و«الهالك» وصف «إجمالي المقاس» وصف «الإجمالي الكلي للموديل»).
 * - خلفية بيضاء صريحة (#ffffff) وخطوط وحدود سوداء صريحة (#000000) وأرقام إنجليزية (0123456789).
 */
export const printQCWorkerMatrixSheet = (options: QCWorkerMatrixSheetOptions): void => {
  const bannerLabel = normalizeQcBannerStageLabel(options.stageLabel);
  const modelCodeText = toLatinDigits(options.modelCode);
  logClientPrintAction(
    'العد والجودة',
    `طباعة ورقة جرد الفرز (${bannerLabel}) للموديل ${modelCodeText}${
      options.imageCrop ? ' (مع قص الصورة)' : ''
    }`,
    modelCodeText
  );

  const rawSizes = options.sizes.length > 0 ? options.sizes : ['S', 'M', 'L', 'XL'];
  const sizes = rawSizes.map((s) => toLatinDigits(s));
  const parts = options.parts.length > 0 ? options.parts : [];
  const maxColorsPerPart = Math.max(
    1,
    ...parts.map((p) => (p.colors.length > 0 ? p.colors.length : 1))
  );
  const cellHeightPx = computeColorRowHeightPx(maxColorsPerPart, Math.max(1, parts.length));
  const today = formatCleanLatinDate(new Date());

  let grandModelGood = 0;
  let grandModelDef = 0;

  const partTablesHtml = parts
    .map((part) => {
      const colorRows = part.colors.length > 0 ? part.colors : ['—'];
      let partGoodTotal = 0;
      let partDefTotal = 0;

      const sizeTotals = sizes.map(() => ({ good: 0, defect: 0 }));

      const bodyRows = colorRows
        .map((col) => {
          let colorGood = 0;
          let colorDef = 0;
          const sizeCells = sizes
            .map((sz, sIdx) => {
              const rawSz = rawSizes[sIdx];
              const c = part.matrix[`${col}___${rawSz}`] || part.matrix[`${col}___${sz}`];
              const g = Number(c?.good) || 0;
              const d = Number(c?.defect) || 0;
              colorGood += g;
              colorDef += d;
              sizeTotals[sIdx].good += g;
              sizeTotals[sIdx].defect += d;
              if (g > 0 || d > 0) {
                return `<td class="cell num">${g.toLocaleString('en-US')}${
                  d > 0 ? ` / ${d.toLocaleString('en-US')}` : ''
                }</td>`;
              }
              return '<td class="cell"></td>';
            })
            .join('');
          partGoodTotal += colorGood;
          partDefTotal += colorDef;
          return `<tr>
            <td class="c-color">${escapeHtml(toLatinDigits(col))}</td>
            ${sizeCells}
            <td class="cell c-color-total num">${colorGood > 0 ? colorGood.toLocaleString('en-US') : ''}</td>
            <td class="cell c-color-total num">${colorDef > 0 ? colorDef.toLocaleString('en-US') : ''}</td>
          </tr>`;
        })
        .join('');

      grandModelGood += partGoodTotal;
      grandModelDef += partDefTotal;

      const sizeTotalCells = sizeTotals
        .map(
          (st) =>
            `<td class="num">${
              st.good > 0 || st.defect > 0
                ? `${st.good.toLocaleString('en-US')}${st.defect > 0 ? ` / ${st.defect.toLocaleString('en-US')}` : ''}`
                : ''
            }</td>`
        )
        .join('');
      const totalColsCount = sizes.length + 3;

      return `<section class="part-sec">
        <div class="part-sec-title">
          <span>القطعة: ${escapeHtml(getPartLabel(part.key))}</span>
          <span class="num">سليم: ${partGoodTotal.toLocaleString('en-US')} | هالك: ${partDefTotal.toLocaleString('en-US')}</span>
        </div>
        <table class="qc-grid" style="--cell-h: ${cellHeightPx}px">
          <thead>
            <tr>
              <th class="c-color" style="width:16%">اللون / المقاس</th>
              ${sizes
                .map(
                  (sz) =>
                    `<th class="num">${escapeHtml(formatSizeColumnHeader(sz))}<div class="th-sub">سليم / هالك</div></th>`
                )
                .join('')}
              <th style="width:13%">إجمالي اللون</th>
              <th style="width:10%">الهالك</th>
            </tr>
          </thead>
          <tbody>${bodyRows}</tbody>
          <tfoot>
            <tr class="row-size-total">
              <td>إجمالي المقاس</td>
              ${sizeTotalCells}
              <td class="num">${partGoodTotal > 0 ? partGoodTotal.toLocaleString('en-US') : ''}</td>
              <td class="num">${partDefTotal > 0 ? partDefTotal.toLocaleString('en-US') : ''}</td>
            </tr>
            ${
              parts.length === 1
                ? `<tr class="row-grand-total">
                    <td colspan="${Math.max(1, totalColsCount - 2)}" style="text-align:right;padding-right:10px;">
                      الإجمالي الكلي للموديل
                    </td>
                    <td colspan="2" class="num">${
                      partGoodTotal > 0 || partDefTotal > 0
                        ? `سليم: ${partGoodTotal.toLocaleString('en-US')}${
                            partDefTotal > 0 ? ` | هالك: ${partDefTotal.toLocaleString('en-US')}` : ''
                          }`
                        : ''
                    }</td>
                  </tr>`
                : `<tr class="row-grand-total">
                    <td colspan="${Math.max(1, totalColsCount - 2)}" style="text-align:right;padding-right:10px;">
                      الإجمالي الكلي لقطعة ${escapeHtml(getPartLabel(part.key))}
                    </td>
                    <td colspan="2" class="num">${
                      partGoodTotal > 0 ? partGoodTotal.toLocaleString('en-US') : ''
                    }</td>
                  </tr>`
            }
          </tfoot>
        </table>
      </section>`;
    })
    .join('');

  const multiPartGrandTotalBox =
    parts.length > 1
      ? `<div class="qc-grand-total-box">
          <span>الإجمالي الكلي للموديل (${escapeHtml(modelCodeText)})</span>
          <span class="qc-grand-total-field num">${
            grandModelGood > 0 || grandModelDef > 0
              ? `سليم: ${grandModelGood.toLocaleString('en-US')}${
                  grandModelDef > 0 ? ` | هالك: ${grandModelDef.toLocaleString('en-US')}` : ''
                }`
              : ''
          }</span>
        </div>`
      : '';

  const notesBlock =
    options.notes && String(options.notes).trim()
      ? `<div class="p-note-box">
           <div class="p-note-title">ملاحظات الموديل</div>
           <div class="p-note-body">${escapeHtml(toLatinDigits(options.notes))}</div>
         </div>`
      : '';

  const resolvedFacility = (() => {
    const directName = String(options.facilityName || '').trim();
    if (directName) {
      return {
        label: String(options.facilityLabel || '').trim() || 'الورشة / المطبعة',
        name: toLatinDigits(directName)
      };
    }
    const ps = String(options.printshopName || '').trim();
    if (ps) return { label: 'المطبعة', name: toLatinDigits(ps) };
    const sw = String(options.sewingWorkshopName || '').trim();
    if (sw) return { label: 'ورشة المكن', name: toLatinDigits(sw) };
    return null;
  })();

  const facilityMetaRowHtml = resolvedFacility
    ? `<div class="qc-meta-item qc-meta-full"><span class="qc-meta-k">${escapeHtml(resolvedFacility.label)}:</span><span class="qc-meta-v">${escapeHtml(resolvedFacility.name)}</span></div>`
    : '';

  const bodyHtml = `
    ${renderQcStageBannerHtml(options.stageLabel)}
    ${renderQcHeroImageHtml(options.imageUrl, options.imageCrop, options.modelCode)}

    <div class="qc-meta-card">
      <div class="qc-meta-grid">
        <div class="qc-meta-item"><span class="qc-meta-k">كود الموديل:</span><span class="qc-meta-v num">${escapeHtml(modelCodeText)}</span></div>
        <div class="qc-meta-item"><span class="qc-meta-k">النوع:</span><span class="qc-meta-v">${escapeHtml(options.modelType || '—')}</span></div>
        <div class="qc-meta-item"><span class="qc-meta-k">المرحلة:</span><span class="qc-meta-v">${escapeHtml(bannerLabel)}</span></div>
        <div class="qc-meta-item"><span class="qc-meta-k">التاريخ:</span><span class="qc-meta-v num"><span dir="ltr" style="unicode-bidi: isolate;">${escapeHtml(today)}</span></span></div>
        ${facilityMetaRowHtml}
      </div>
    </div>

    ${partTablesHtml}
    ${multiPartGrandTotalBox}
    ${notesBlock}

    ${renderSignatureBar(['توقيع مستلم الفرز', 'اعتماد مشرف الجودة', 'توقيع الكنترول'], true)}
  `;

  openUnifiedPrintWindow({
    documentTitle: `ورقة عد وفرز (${bannerLabel}) - ${modelCodeText}`,
    mode: 'fit-single-page',
    orientation: 'portrait',
    header: {
      siteName: options.siteName,
      logo: options.logo,
      subBrand: options.subBrand,
      title: `مصفوفة الفرز والعد — ${bannerLabel}`,
      subtitle: `قسم الفرز والكنترول والجودة — موديل ${modelCodeText}`,
      metaItems: resolvedFacility ? [`${resolvedFacility.label}: ${resolvedFacility.name}`] : undefined,
      compact: true,
      qrCode: {
        url: buildModelQrUrl(options.modelId || options.modelCode, 'qc'),
        caption: modelCodeText,
        sizePx: 62
      }
    },
    bodyHtml,
    extraCss: QC_SHARED_PRINT_CSS,
    popupBlockedMessage: 'يرجى السماح بالنوافذ المنبثقة (Pop-ups) لطباعة ورقة الفرز.'
  });
};
