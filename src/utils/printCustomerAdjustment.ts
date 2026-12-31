import { AccountingCustomerAdjustment } from '../types';
import { toLatinDigits } from './latinDigits';
import {
  escapeHtml,
  formatPrintDateTime,
  getCachedBranding,
  getCurrentPrintUserName,
  logClientPrintAction,
  openUnifiedPrintWindow,
  renderLogoHtml
} from './printShared';

export interface PrintCustomerAdjustmentOptions {
  adjustment: AccountingCustomerAdjustment;
  siteName?: string;
  siteLogo?: string;
}

const fmtMoney = (val: number | string | null | undefined): string =>
  toLatinDigits(
    Number(val || 0).toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    })
  );

const fmtInt = (val: number | string | null | undefined): string =>
  toLatinDigits(Number(val || 0).toLocaleString('en-US'));

const fmtPercent = (val: number | string | null | undefined): string =>
  toLatinDigits(
    `${Number(val || 0).toLocaleString('en-US', {
      minimumFractionDigits: 0,
      maximumFractionDigits: 2
    })}%`
  );

const ADJUSTMENT_PRINT_CSS = `
  .adj-sheet {
    width: 100%;
    display: flex;
    flex-direction: column;
    gap: 11px;
    color: #000000;
    background: #ffffff;
    font-family: 'Cairo', 'Tajawal', 'Segoe UI', Tahoma, Arial, sans-serif;
  }
  .adj-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 14px;
    border: 1.5px solid #000000;
    border-radius: 8px;
    padding: 10px 14px;
    background: #ffffff;
  }
  .adj-header-right {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }
  .adj-title {
    font-size: 18px;
    font-weight: 900;
    color: #000000;
    line-height: 1.25;
  }
  .adj-subtitle {
    font-size: 11.5px;
    font-weight: 800;
    color: #000000;
  }
  .adj-cancelled-banner {
    border: 2px dashed #000000;
    border-radius: 8px;
    padding: 7px 12px;
    text-align: center;
    font-size: 12px;
    font-weight: 900;
    color: #000000;
    background: #ffffff;
  }
  .adj-brand-left {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 4px;
    flex-shrink: 0;
    text-align: center;
  }
  .adj-logo-box {
    width: 56px;
    height: 56px;
    border: 1.5px solid #000000;
    border-radius: 8px;
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    background: #ffffff;
    padding: 3px;
    box-sizing: border-box;
  }
  .adj-logo-box img {
    width: 100%;
    height: 100%;
    object-fit: contain;
  }
  .adj-site-name {
    font-size: 10.5px;
    font-weight: 900;
    color: #000000;
    max-width: 160px;
    line-height: 1.25;
  }
  .adj-meta-grid {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 7px;
    border: 1.5px solid #000000;
    border-radius: 8px;
    padding: 8px 10px;
    background: #ffffff;
  }
  .adj-meta-cell {
    border: 1px solid #000000;
    border-radius: 5px;
    padding: 5px 8px;
    background: #ffffff;
  }
  .adj-meta-cell.wide {
    grid-column: span 2;
  }
  .adj-meta-label {
    display: block;
    font-size: 9px;
    font-weight: 800;
    color: #000000;
    margin-bottom: 2px;
  }
  .adj-meta-val {
    font-size: 11.5px;
    font-weight: 900;
    color: #000000;
    word-break: break-word;
  }
  .adj-amount-box {
    border: 2px solid #000000;
    border-radius: 8px;
    padding: 10px 14px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    background: #ffffff;
  }
  .adj-amount-label {
    font-size: 12px;
    font-weight: 900;
    color: #000000;
  }
  .adj-amount-sub {
    font-size: 10px;
    font-weight: 700;
    color: #000000;
    margin-top: 2px;
  }
  .adj-amount-val {
    font-size: 20px;
    font-weight: 900;
    color: #000000;
    white-space: nowrap;
  }
  .adj-section-title {
    font-size: 12px;
    font-weight: 900;
    color: #000000;
    margin: 4px 0 2px;
  }
  table.adj-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 10.5px;
    background: #ffffff;
  }
  table.adj-table th,
  table.adj-table td {
    border: 1px solid #000000 !important;
    padding: 5px 6px !important;
    color: #000000 !important;
    background: #ffffff !important;
    text-align: center;
    font-weight: 700;
  }
  table.adj-table th {
    font-weight: 900;
    border-bottom: 2px solid #000000 !important;
  }
  table.adj-table td.text-right {
    text-align: right;
  }
  table.adj-table tr.adj-total-row td {
    font-weight: 900 !important;
    border-top: 2px solid #000000 !important;
  }
  .adj-notes-box {
    border: 1px solid #000000;
    border-radius: 6px;
    padding: 8px 10px;
    font-size: 11px;
    font-weight: 700;
    background: #ffffff;
  }
  .adj-signatures {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 16px;
    margin-top: 18px;
    text-align: center;
    font-size: 10.5px;
    font-weight: 800;
  }
  .adj-sig-line {
    border-top: 1px solid #000000;
    margin-top: 28px;
    padding-top: 4px;
  }
  .adj-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    border-top: 1px solid #000000;
    padding-top: 6px;
    margin-top: 10px;
    font-size: 9.5px;
    font-weight: 700;
    color: #000000;
  }
`;

export const printCustomerAdjustment = (options: PrintCustomerAdjustmentOptions): void => {
  const cachedBranding = getCachedBranding();
  const { adjustment, siteName: rawSiteName, siteLogo: rawSiteLogo } = options;
  const siteName =
    (rawSiteName && rawSiteName !== 'نظام إدارة المصنع' ? rawSiteName : '') ||
    cachedBranding.company_name ||
    rawSiteName ||
    'Joneer';
  const siteLogo =
    cachedBranding.company_logo_light_url ||
    cachedBranding.company_logo_url ||
    rawSiteLogo ||
    '🏭';
  const companyContactLine = [
    cachedBranding.company_phone ? `هاتف: ${toLatinDigits(cachedBranding.company_phone)}` : '',
    cachedBranding.company_address ? toLatinDigits(cachedBranding.company_address) : ''
  ]
    .filter(Boolean)
    .join(' • ');

  const printedAt = formatPrintDateTime(new Date());
  const printedBy = getCurrentPrintUserName();
  const logoHtml = renderLogoHtml(siteLogo, siteName, 48);

  const items = Array.isArray(adjustment.items_breakdown) ? adjustment.items_breakdown : [];
  const relatedInvoices = Array.isArray(adjustment.related_invoices)
    ? adjustment.related_invoices
    : [];

  const totalPieces = items.reduce((acc, it) => acc + Number(it.quantity_pieces || 0), 0);
  const totalGross = items.reduce(
    (acc, it) => acc + Number(it.quantity_pieces || 0) * Number(it.unit_price || 0),
    0
  );
  const totalLineDisc = items.reduce((acc, it) => acc + Number(it.line_discount_amount || 0), 0);

  const relatedInvoicesHtml =
    relatedInvoices.length > 0
      ? `
        <div>
          <div class="adj-section-title">الفواتير المشمولة بالإشعار (بقيت سليمة تماماً دون أي تعديل)</div>
          <table class="adj-table">
            <thead>
              <tr>
                <th style="width:32px;">م</th>
                <th>رقم الفاتورة</th>
                <th>تاريخ الفاتورة</th>
                <th>قبل الخصم</th>
                <th>الخصم الأصلي %</th>
                <th>قيمة الخصم الأصلي</th>
                <th>الصافي الأصلي</th>
              </tr>
            </thead>
            <tbody>
              ${relatedInvoices
                .map(
                  (inv, idx) => `
                    <tr>
                      <td dir="ltr">${fmtInt(idx + 1)}</td>
                      <td dir="ltr" style="font-weight:900;">#${fmtInt(inv.invoice_number)}</td>
                      <td dir="ltr">${escapeHtml(toLatinDigits(inv.invoice_date || '—'))}</td>
                      <td dir="ltr">${fmtMoney(inv.subtotal)}</td>
                      <td dir="ltr">${escapeHtml(fmtPercent(inv.discount_percentage))}</td>
                      <td dir="ltr">${fmtMoney(inv.discount_amount)}</td>
                      <td dir="ltr" style="font-weight:900;">${fmtMoney(inv.total_amount)}</td>
                    </tr>
                  `
                )
                .join('')}
            </tbody>
          </table>
        </div>
      `
      : '';

  const itemsBreakdownHtml =
    items.length > 0
      ? `
        <div>
          <div class="adj-section-title">${
            adjustment.adjustment_type === 'clearance_break'
              ? 'تفاصيل جرد بضاعة العميل وكسر الموسم حسب الموديل'
              : 'تفاصيل الموديلات المشمولة بالتسوية'
          }</div>
          <table class="adj-table">
            <thead>
              <tr>
                <th style="width:28px;">م</th>
                <th style="width:80px;">كود الموديل</th>
                <th>الوصف</th>
                <th style="width:58px;">الكمية</th>
                <th style="width:72px;">سعر القطعة</th>
                <th style="width:82px;">إجمالي السعر</th>
                <th style="width:66px;">الخصم الأصلي</th>
                <th style="width:68px;">نسبة التسوية</th>
                <th style="width:84px;">قيمة الخصم</th>
              </tr>
            </thead>
            <tbody>
              ${items
                .map((it, idx) => {
                  const gross = Number(it.quantity_pieces || 0) * Number(it.unit_price || 0);
                  return `
                    <tr>
                      <td dir="ltr">${fmtInt(idx + 1)}</td>
                      <td dir="ltr" style="font-weight:900;">${escapeHtml(toLatinDigits(it.model_code || '—'))}</td>
                      <td class="text-right">${escapeHtml(toLatinDigits(it.description || '—'))}</td>
                      <td dir="ltr" style="font-weight:900;">${fmtInt(it.quantity_pieces)}</td>
                      <td dir="ltr">${fmtMoney(it.unit_price)}</td>
                      <td dir="ltr">${fmtMoney(gross)}</td>
                      <td dir="ltr">${escapeHtml(fmtPercent(it.original_discount_pct))}</td>
                      <td dir="ltr" style="font-weight:900;">${escapeHtml(fmtPercent(it.applied_discount_pct))}</td>
                      <td dir="ltr" style="font-weight:900;">${fmtMoney(it.line_discount_amount)}</td>
                    </tr>
                  `;
                })
                .join('')}
              <tr class="adj-total-row">
                <td colspan="3" class="text-right" style="padding-right:10px !important;">الإجمالي (${fmtInt(items.length)} بند)</td>
                <td dir="ltr">${fmtInt(totalPieces)}</td>
                <td>—</td>
                <td dir="ltr">${fmtMoney(totalGross)}</td>
                <td colspan="2">—</td>
                <td dir="ltr">${fmtMoney(totalLineDisc)}</td>
              </tr>
            </tbody>
          </table>
        </div>
      `
      : '';

  const discountChangeMeta =
    adjustment.old_discount_percentage !== null &&
    adjustment.old_discount_percentage !== undefined &&
    adjustment.new_discount_percentage !== null &&
    adjustment.new_discount_percentage !== undefined
      ? `
        <div class="adj-meta-cell">
          <span class="adj-meta-label">نسبة الخصم (قبل ← بعد)</span>
          <span class="adj-meta-val" dir="ltr">${escapeHtml(fmtPercent(adjustment.old_discount_percentage))} → ${escapeHtml(fmtPercent(adjustment.new_discount_percentage))}</span>
        </div>
      `
      : `
        <div class="adj-meta-cell">
          <span class="adj-meta-label">المبلغ الأساسي</span>
          <span class="adj-meta-val" dir="ltr">${fmtMoney(adjustment.base_amount)}</span>
        </div>
      `;

  const bodyHtml = `
    <div class="adj-sheet">
      <div class="adj-header">
        <div class="adj-header-right">
          <div class="adj-title">إشعار خصم وتسوية دائن — <span dir="ltr">#${fmtInt(adjustment.adjustment_number)}</span></div>
          <div class="adj-subtitle">نوع الإشعار: ${escapeHtml(adjustment.adjustment_type_label || '—')}</div>
          <div style="font-size:10.5px;font-weight:700;">
            الموسم المالي: ${escapeHtml(toLatinDigits(adjustment.season_name || '—'))} • التاريخ: <span dir="ltr">${escapeHtml(toLatinDigits(adjustment.adjustment_date || '—'))}</span>
          </div>
        </div>
        <div class="adj-brand-left">
          <div class="adj-logo-box">${logoHtml}</div>
          <div class="adj-site-name">${escapeHtml(siteName)}</div>
        </div>
      </div>

      ${
        adjustment.status === 'cancelled'
          ? `
            <div class="adj-cancelled-banner">
              ⚠️ هذا الإشعار ملغي ولا يدخل في حساب رصيد العميل${
                adjustment.cancel_reason ? ` — سبب الإلغاء: ${escapeHtml(toLatinDigits(adjustment.cancel_reason))}` : ''
              }
            </div>
          `
          : ''
      }

      <div class="adj-meta-grid">
        <div class="adj-meta-cell wide">
          <span class="adj-meta-label">اسم العميل</span>
          <span class="adj-meta-val">${escapeHtml(adjustment.customer_name || '—')}</span>
        </div>
        <div class="adj-meta-cell">
          <span class="adj-meta-label">رقم الهاتف</span>
          <span class="adj-meta-val" dir="ltr">${escapeHtml(toLatinDigits(adjustment.customer_phone || '—'))}</span>
        </div>
        ${discountChangeMeta}
      </div>

      <div class="adj-amount-box">
        <div>
          <div class="adj-amount-label">صافي مبلغ الإشعار الدائن (يُطرح من رصيد العميل)</div>
          <div class="adj-amount-sub">
            الحالة: ${escapeHtml(adjustment.status_label || 'فعّال')} • أُنشئ بواسطة: ${escapeHtml(adjustment.created_by_name || 'النظام')}
          </div>
        </div>
        <div class="adj-amount-val" dir="ltr">${fmtMoney(adjustment.amount)} ج.م</div>
      </div>

      ${relatedInvoicesHtml}
      ${itemsBreakdownHtml}

      ${
        adjustment.notes
          ? `
            <div class="adj-notes-box">
              <strong>ملاحظات:</strong> ${escapeHtml(toLatinDigits(adjustment.notes))}
            </div>
          `
          : ''
      }

      <div class="adj-signatures">
        <div><div class="adj-sig-line">توقيع المحاسب</div></div>
        <div><div class="adj-sig-line">اعتماد الإدارة</div></div>
        <div><div class="adj-sig-line">توقيع العميل بالاستلام</div></div>
      </div>

      <div class="adj-footer">
        <div>طُبع بواسطة: ${escapeHtml(printedBy)}</div>
        ${companyContactLine ? `<div>${escapeHtml(companyContactLine)}</div>` : ''}
        <div>وقت الطباعة: <span dir="ltr">${escapeHtml(printedAt)}</span></div>
      </div>
    </div>
  `;

  logClientPrintAction(
    'accounting',
    `طباعة إشعار تسوية رقم #${adjustment.adjustment_number} (${adjustment.adjustment_type_label}) للعميل ${adjustment.customer_name} بمبلغ ${fmtMoney(adjustment.amount)}`,
    `إشعار تسوية #${adjustment.adjustment_number} — ${adjustment.customer_name}`
  );

  openUnifiedPrintWindow({
    documentTitle: `إشعار تسوية #${adjustment.adjustment_number} - ${adjustment.customer_name || ''}`,
    mode: 'multi-page-table',
    orientation: 'portrait',
    bodyHtml,
    extraCss: ADJUSTMENT_PRINT_CSS
  });
};
