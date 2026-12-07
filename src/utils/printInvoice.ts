import { AccountingInvoice } from '../types';
import { toLatinDigits } from './latinDigits';
import {
  SubBrandPrintIdentity,
  escapeHtml,
  formatCleanLatinDate,
  formatPrintDateTime,
  getCurrentPrintUserName,
  logClientPrintAction,
  openUnifiedPrintWindow,
  renderLogoHtml,
  resolvePrintIdentity
} from './printShared';

export interface PrintInvoiceOptions {
  invoice: AccountingInvoice;
  siteName?: string;
  siteLogo?: string;
  subBrand?: SubBrandPrintIdentity | null;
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

const INVOICE_PRINT_CSS = `
  .inv-sheet {
    width: 100%;
    display: flex;
    flex-direction: column;
    gap: 10px;
    color: #000000;
    background: #ffffff;
    font-family: 'Cairo', 'Tajawal', 'Segoe UI', Tahoma, Arial, sans-serif;
  }
  .inv-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 14px;
    border: 1.5px solid #000000;
    border-radius: 8px;
    padding: 10px 14px;
    background: #ffffff;
  }
  .inv-header-right {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }
  .inv-doc-title {
    font-size: 18px;
    font-weight: 900;
    color: #000000;
    line-height: 1.25;
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .inv-num-badge {
    display: inline-block;
    border: 1.5px solid #000000;
    border-radius: 6px;
    padding: 1px 10px;
    font-size: 16px;
    font-weight: 900;
    background: #ffffff;
    color: #000000;
  }
  .inv-cancelled-badge {
    display: inline-block;
    border: 1.5px dashed #000000;
    border-radius: 6px;
    padding: 1px 8px;
    font-size: 12px;
    font-weight: 900;
    background: #ffffff;
    color: #000000;
  }
  .inv-brand-left {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 4px;
    flex-shrink: 0;
    text-align: center;
  }
  .inv-logo-box {
    width: 64px;
    height: 64px;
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
  .inv-logo-box img {
    width: 100%;
    height: 100%;
    object-fit: contain;
  }
  .inv-factory-name {
    font-size: 11px;
    font-weight: 900;
    color: #000000;
    max-width: 150px;
    line-height: 1.25;
  }
  .inv-meta-grid {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 8px;
    border: 1.5px solid #000000;
    border-radius: 8px;
    padding: 8px 10px;
    background: #ffffff;
  }
  .inv-meta-cell {
    border: 1px solid #000000;
    border-radius: 5px;
    padding: 5px 8px;
    background: #ffffff;
  }
  .inv-meta-cell.wide {
    grid-column: span 2;
  }
  .inv-meta-label {
    display: block;
    font-size: 9px;
    font-weight: 800;
    color: #000000;
    margin-bottom: 2px;
  }
  .inv-meta-val {
    font-size: 12px;
    font-weight: 900;
    color: #000000;
    word-break: break-word;
  }
  .inv-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 11.5px;
    background: #ffffff;
  }
  .inv-table th,
  .inv-table td {
    border: 1px solid #000000;
    padding: 6px 7px;
    color: #000000;
    background: #ffffff;
    text-align: center;
    font-weight: 700;
  }
  .inv-table th {
    font-weight: 900;
    font-size: 11.5px;
    border-bottom: 2px solid #000000;
  }
  .inv-table td.desc-col {
    text-align: right;
    font-weight: 800;
  }
  .inv-table td.code-col {
    font-weight: 900;
    white-space: nowrap;
  }
  .inv-table td.money-col {
    font-weight: 900;
    white-space: nowrap;
  }
  .inv-summary-wrap {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 12px;
    margin-top: 4px;
  }
  .inv-counts-box {
    flex: 1;
    border: 1.5px solid #000000;
    border-radius: 8px;
    padding: 8px 12px;
    background: #ffffff;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .inv-totals-box {
    min-width: 260px;
    border: 1.5px solid #000000;
    border-radius: 8px;
    padding: 8px 12px;
    background: #ffffff;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .inv-sum-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    font-size: 12px;
    font-weight: 800;
    color: #000000;
    border-bottom: 1px dotted #000000;
    padding-bottom: 4px;
  }
  .inv-sum-row:last-child {
    border-bottom: none;
    padding-bottom: 0;
  }
  .inv-sum-row.grand {
    border-top: 1.5px solid #000000;
    border-bottom: none;
    padding-top: 6px;
    margin-top: 2px;
    font-size: 14px;
    font-weight: 900;
  }
  .inv-notes-box {
    border: 1px solid #000000;
    border-radius: 6px;
    padding: 6px 10px;
    font-size: 10.5px;
    font-weight: 700;
    color: #000000;
    background: #ffffff;
  }
  .inv-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    border-top: 1px solid #000000;
    padding-top: 6px;
    margin-top: 8px;
    font-size: 9.5px;
    font-weight: 700;
    color: #000000;
  }
`;

export const printInvoice = (options: PrintInvoiceOptions): void => {
  const { invoice, siteName: rawSiteName, siteLogo: rawSiteLogo, subBrand } = options;
  const resolvedSub: SubBrandPrintIdentity | null =
    subBrand ||
    (invoice.factory_name || invoice.factory_logo_url
      ? {
          name: invoice.factory_name,
          logoUrl: invoice.factory_logo_url,
          subtitle: invoice.factory_subtitle,
          phone: invoice.factory_phone,
          address: invoice.factory_address,
          invoiceNote: invoice.factory_invoice_note
        }
      : null);

  const identity = resolvePrintIdentity({
    siteName: rawSiteName,
    logo: rawSiteLogo,
    subBrand: resolvedSub
  });
  const factoryName = identity.name;
  const companyContactLine = identity.contactLine;
  const brandInvoiceNote = identity.invoiceNote;

  const invNumberText = toLatinDigits(String(invoice.invoice_number));
  const invDateText = toLatinDigits(invoice.invoice_date || formatCleanLatinDate());
  const printedAt = formatPrintDateTime(new Date());
  const printedBy = getCurrentPrintUserName();

  const logoHtml = renderLogoHtml(identity.logo, factoryName, 56);

  const hasDiscount = Number(invoice.discount_percentage || 0) > 0;
  const discountPctLabel = toLatinDigits(
    `${Number(invoice.discount_percentage || 0).toLocaleString('en-US', {
      minimumFractionDigits: 0,
      maximumFractionDigits: 2
    })}%`
  );

  const itemsRowsHtml = (invoice.items || [])
    .map(
      (item, index) => `
        <tr>
          <td dir="ltr">${fmtInt(item.line_number || index + 1)}</td>
          <td class="code-col" dir="ltr">${escapeHtml(toLatinDigits(item.model_code))}</td>
          <td dir="ltr">${fmtInt(item.quantity_pieces)}</td>
          <td class="desc-col">${escapeHtml(item.description || '—')}</td>
          <td class="money-col" dir="ltr">${fmtMoney(item.unit_price)}</td>
          <td class="money-col" dir="ltr">${fmtMoney(item.line_total)}</td>
        </tr>
      `
    )
    .join('');

  const totalsRowsHtml = hasDiscount
    ? `
      <div class="inv-sum-row">
        <span>إجمالي السعر</span>
        <span dir="ltr">${fmtMoney(invoice.subtotal)}</span>
      </div>
      <div class="inv-sum-row">
        <span>نسبة الخصم (${escapeHtml(discountPctLabel)})</span>
        <span dir="ltr">- ${fmtMoney(invoice.discount_amount)}</span>
      </div>
      <div class="inv-sum-row grand">
        <span>إجمالي السعر بعد الخصم</span>
        <span dir="ltr">${fmtMoney(invoice.total_amount)}</span>
      </div>
    `
    : `
      <div class="inv-sum-row grand" style="border-top:none;padding-top:0;margin-top:0;">
        <span>إجمالي السعر</span>
        <span dir="ltr">${fmtMoney(invoice.total_amount)}</span>
      </div>
    `;

  const sheetHtml = `
    <div class="inv-sheet">
      <div class="inv-header">
        <div class="inv-header-right">
          <div class="inv-doc-title">
            <span>فاتورة مبيعات</span>
            <span class="inv-num-badge" dir="ltr">#${escapeHtml(invNumberText)}</span>
            ${
              invoice.status === 'cancelled'
                ? '<span class="inv-cancelled-badge">فاتورة ملغاة</span>'
                : ''
            }
          </div>
          <div style="font-size:11px;font-weight:800;">
            العميل: ${escapeHtml(invoice.customer_name || '—')}
          </div>
          <div style="font-size:10.5px;font-weight:700;">
            تاريخ الفاتورة: <span dir="ltr">${escapeHtml(invDateText)}</span>
          </div>
        </div>

        <div class="inv-brand-left">
          <div class="inv-logo-box">${logoHtml}</div>
          <div class="inv-factory-name">${escapeHtml(factoryName)}</div>
        </div>
      </div>

      <div class="inv-meta-grid">
        <div class="inv-meta-cell wide">
          <span class="inv-meta-label">اسم العميل</span>
          <span class="inv-meta-val">${escapeHtml(invoice.customer_name || '—')}</span>
        </div>
        <div class="inv-meta-cell">
          <span class="inv-meta-label">رقم الفاتورة</span>
          <span class="inv-meta-val" dir="ltr">#${escapeHtml(invNumberText)}</span>
        </div>
        <div class="inv-meta-cell">
          <span class="inv-meta-label">التاريخ</span>
          <span class="inv-meta-val" dir="ltr">${escapeHtml(invDateText)}</span>
        </div>
        ${
          invoice.customer_phone || invoice.customer_address
            ? `
              <div class="inv-meta-cell">
                <span class="inv-meta-label">رقم الهاتف</span>
                <span class="inv-meta-val" dir="ltr">${escapeHtml(toLatinDigits(invoice.customer_phone || '—'))}</span>
              </div>
              <div class="inv-meta-cell" style="grid-column: span 3;">
                <span class="inv-meta-label">العنوان</span>
                <span class="inv-meta-val">${escapeHtml(invoice.customer_address || '—')}</span>
              </div>
            `
            : ''
        }
      </div>

      <table class="inv-table">
        <thead>
          <tr>
            <th style="width:36px;">م</th>
            <th style="width:110px;">كود الموديل</th>
            <th style="width:85px;">الكمية</th>
            <th>الوصف</th>
            <th style="width:105px;">سعر القطعة</th>
            <th style="width:120px;">الإجمالي</th>
          </tr>
        </thead>
        <tbody>
          ${itemsRowsHtml}
        </tbody>
      </table>

      <div class="inv-summary-wrap">
        <div class="inv-counts-box">
          <div class="inv-sum-row">
            <span>إجمالي الأصناف</span>
            <span dir="ltr">${fmtInt(invoice.total_items_count)}</span>
          </div>
          <div class="inv-sum-row">
            <span>إجمالي عدد القطع</span>
            <span dir="ltr">${fmtInt(invoice.total_pieces_count)} قطعة</span>
          </div>
          ${
            invoice.status === 'cancelled'
              ? `
                <div class="inv-sum-row">
                  <span>حالة الفاتورة</span>
                  <span>ملغاة${invoice.cancel_reason ? ` — ${escapeHtml(invoice.cancel_reason)}` : ''}</span>
                </div>
              `
              : ''
          }
        </div>

        <div class="inv-totals-box">
          ${totalsRowsHtml}
        </div>
      </div>

      ${
        invoice.notes
          ? `<div class="inv-notes-box">ملاحظات: ${escapeHtml(invoice.notes)}</div>`
          : ''
      }
      ${
        brandInvoiceNote
          ? `<div class="inv-notes-box">${escapeHtml(brandInvoiceNote)}</div>`
          : ''
      }

      <div class="inv-footer">
        <div>طُبعت بواسطة: ${escapeHtml(printedBy)}</div>
        ${companyContactLine ? `<div>${escapeHtml(companyContactLine)}</div>` : ''}
        <div>وقت الطباعة: <span dir="ltr">${escapeHtml(printedAt)}</span></div>
      </div>
    </div>
  `;

  // تسجيل الطباعة بقسم accounting حتى تخضع للتشويش الإجباري في AuditLog لغير المخولين
  logClientPrintAction(
    'accounting',
    `طباعة فاتورة رقم #${invNumberText} للعميل ${invoice.customer_name} بإجمالي ${fmtMoney(invoice.total_amount)}`,
    `فاتورة #${invNumberText}`
  );

  openUnifiedPrintWindow({
    documentTitle: `فاتورة #${invNumberText} - ${invoice.customer_name || ''}`,
    mode: 'fit-single-page',
    orientation: 'portrait',
    sheetsHtml: [sheetHtml],
    extraCss: INVOICE_PRINT_CSS
  });
};
