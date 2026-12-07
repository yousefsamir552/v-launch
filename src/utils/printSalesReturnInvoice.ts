import { AccountingSalesReturn } from '../types';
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

export interface PrintSalesReturnOptions {
  salesReturn: AccountingSalesReturn;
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

const RETURN_PRINT_CSS = `
  .ret-sheet {
    width: 100%;
    display: flex;
    flex-direction: column;
    gap: 10px;
    color: #000000;
    background: #ffffff;
    font-family: 'Cairo', 'Tajawal', 'Segoe UI', Tahoma, Arial, sans-serif;
  }
  .ret-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 14px;
    border: 1.5px solid #000000;
    border-radius: 8px;
    padding: 10px 14px;
    background: #ffffff;
  }
  .ret-header-right {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }
  .ret-doc-title {
    font-size: 18px;
    font-weight: 900;
    color: #000000;
    line-height: 1.25;
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .ret-num-badge {
    display: inline-block;
    border: 1.5px solid #000000;
    border-radius: 6px;
    padding: 1px 10px;
    font-size: 16px;
    font-weight: 900;
    background: #ffffff;
    color: #000000;
  }
  .ret-cancelled-badge {
    display: inline-block;
    border: 1.5px dashed #000000;
    border-radius: 6px;
    padding: 1px 8px;
    font-size: 12px;
    font-weight: 900;
    background: #ffffff;
    color: #000000;
  }
  .ret-brand-left {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 4px;
    flex-shrink: 0;
    text-align: center;
  }
  .ret-logo-box {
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
  .ret-logo-box img {
    width: 100%;
    height: 100%;
    object-fit: contain;
  }
  .ret-factory-name {
    font-size: 11px;
    font-weight: 900;
    color: #000000;
    max-width: 150px;
    line-height: 1.25;
  }
  .ret-meta-grid {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 8px;
    border: 1.5px solid #000000;
    border-radius: 8px;
    padding: 8px 10px;
    background: #ffffff;
  }
  .ret-meta-cell {
    border: 1px solid #000000;
    border-radius: 5px;
    padding: 5px 8px;
    background: #ffffff;
  }
  .ret-meta-cell.wide {
    grid-column: span 2;
  }
  .ret-meta-label {
    display: block;
    font-size: 9px;
    font-weight: 800;
    color: #000000;
    margin-bottom: 2px;
  }
  .ret-meta-val {
    font-size: 12px;
    font-weight: 900;
    color: #000000;
    word-break: break-word;
  }
  table.ret-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 11.5px;
    background: #ffffff;
  }
  table.ret-table th,
  table.ret-table td {
    border: 1px solid #000000 !important;
    padding: 6px 7px !important;
    color: #000000 !important;
    background: #ffffff !important;
    text-align: center;
    font-weight: 700;
  }
  table.ret-table th {
    font-weight: 900;
    font-size: 11.5px;
    border-bottom: 2px solid #000000 !important;
  }
  table.ret-table td.desc-col {
    text-align: right;
    font-weight: 800;
  }
  table.ret-table td.code-col,
  table.ret-table td.money-col {
    font-weight: 900;
    white-space: nowrap;
  }
  .ret-summary-wrap {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 12px;
    margin-top: 4px;
  }
  .ret-counts-box {
    flex: 1;
    border: 1.5px solid #000000;
    border-radius: 8px;
    padding: 8px 12px;
    background: #ffffff;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .ret-totals-box {
    min-width: 260px;
    border: 1.5px solid #000000;
    border-radius: 8px;
    padding: 8px 12px;
    background: #ffffff;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .ret-sum-row {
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
  .ret-sum-row:last-child {
    border-bottom: none;
    padding-bottom: 0;
  }
  .ret-sum-row.grand {
    border-top: 1.5px solid #000000;
    border-bottom: none;
    padding-top: 6px;
    margin-top: 2px;
    font-size: 14px;
    font-weight: 900;
  }
  .ret-notes-box {
    border: 1px solid #000000;
    border-radius: 6px;
    padding: 6px 10px;
    font-size: 10.5px;
    font-weight: 700;
    color: #000000;
    background: #ffffff;
  }
  .ret-footer {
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

export const printSalesReturnInvoice = (options: PrintSalesReturnOptions): void => {
  const { salesReturn, siteName: rawSiteName, siteLogo: rawSiteLogo, subBrand } = options;
  const resolvedSub: SubBrandPrintIdentity | null =
    subBrand ||
    (salesReturn.factory_name || salesReturn.factory_logo_url
      ? {
          name: salesReturn.factory_name,
          logoUrl: salesReturn.factory_logo_url,
          subtitle: salesReturn.factory_subtitle,
          phone: salesReturn.factory_phone,
          address: salesReturn.factory_address,
          invoiceNote: salesReturn.factory_invoice_note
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

  const retNumberText = toLatinDigits(String(salesReturn.return_number));
  const retDateText = toLatinDigits(salesReturn.return_date || formatCleanLatinDate());
  const printedAt = formatPrintDateTime(new Date());
  const printedBy = getCurrentPrintUserName();

  const logoHtml = renderLogoHtml(identity.logo, factoryName, 56);

  const hasDiscount = Number(salesReturn.discount_percentage || 0) > 0;
  const discountPctLabel = toLatinDigits(
    `${Number(salesReturn.discount_percentage || 0).toLocaleString('en-US', {
      minimumFractionDigits: 0,
      maximumFractionDigits: 2
    })}%`
  );

  const itemsRowsHtml = (salesReturn.items || [])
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
      <div class="ret-sum-row">
        <span>إجمالي المرتجع قبل الخصم</span>
        <span dir="ltr">${fmtMoney(salesReturn.subtotal)}</span>
      </div>
      <div class="ret-sum-row">
        <span>نسبة الخصم (${escapeHtml(discountPctLabel)})</span>
        <span dir="ltr">- ${fmtMoney(salesReturn.discount_amount)}</span>
      </div>
      <div class="ret-sum-row grand">
        <span>صافي قيمة المرتجع (يُخصم من الحساب)</span>
        <span dir="ltr">${fmtMoney(salesReturn.total_amount)}</span>
      </div>
    `
    : `
      <div class="ret-sum-row grand" style="border-top:none;padding-top:0;margin-top:0;">
        <span>صافي قيمة المرتجع (يُخصم من الحساب)</span>
        <span dir="ltr">${fmtMoney(salesReturn.total_amount)}</span>
      </div>
    `;

  const sheetHtml = `
    <div class="ret-sheet">
      <div class="ret-header">
        <div class="ret-header-right">
          <div class="ret-doc-title">
            <span>فاتورة مرتجع مبيعات</span>
            <span class="ret-num-badge" dir="ltr">#${escapeHtml(retNumberText)}</span>
            ${
              salesReturn.status === 'cancelled'
                ? '<span class="ret-cancelled-badge">مرتجع ملغى</span>'
                : ''
            }
          </div>
          <div style="font-size:11px;font-weight:800;">
            العميل: ${escapeHtml(salesReturn.customer_name || '—')}
          </div>
          <div style="font-size:10.5px;font-weight:700;">
            تاريخ المرتجع: <span dir="ltr">${escapeHtml(retDateText)}</span>
          </div>
        </div>

        <div class="ret-brand-left">
          <div class="ret-logo-box">${logoHtml}</div>
          <div class="ret-factory-name">${escapeHtml(factoryName)}</div>
        </div>
      </div>

      <div class="ret-meta-grid">
        <div class="ret-meta-cell wide">
          <span class="ret-meta-label">اسم العميل</span>
          <span class="ret-meta-val">${escapeHtml(salesReturn.customer_name || '—')}</span>
        </div>
        <div class="ret-meta-cell">
          <span class="ret-meta-label">رقم فاتورة المرتجع</span>
          <span class="ret-meta-val" dir="ltr">#${escapeHtml(retNumberText)}</span>
        </div>
        <div class="ret-meta-cell">
          <span class="ret-meta-label">تاريخ المرتجع</span>
          <span class="ret-meta-val" dir="ltr">${escapeHtml(retDateText)}</span>
        </div>
        ${
          salesReturn.customer_phone || salesReturn.customer_address
            ? `
              <div class="ret-meta-cell">
                <span class="ret-meta-label">رقم الهاتف</span>
                <span class="ret-meta-val" dir="ltr">${escapeHtml(toLatinDigits(salesReturn.customer_phone || '—'))}</span>
              </div>
              <div class="ret-meta-cell" style="grid-column: span 3;">
                <span class="ret-meta-label">العنوان</span>
                <span class="ret-meta-val">${escapeHtml(salesReturn.customer_address || '—')}</span>
              </div>
            `
            : ''
        }
      </div>

      <table class="ret-table">
        <thead>
          <tr>
            <th style="width:36px;">م</th>
            <th style="width:110px;">كود الموديل</th>
            <th style="width:95px;">الكمية المرتجعة</th>
            <th>الوصف</th>
            <th style="width:105px;">سعر القطعة</th>
            <th style="width:120px;">الإجمالي</th>
          </tr>
        </thead>
        <tbody>
          ${itemsRowsHtml}
        </tbody>
      </table>

      <div class="ret-summary-wrap">
        <div class="ret-counts-box">
          <div class="ret-sum-row">
            <span>إجمالي الأصناف المرتجعة</span>
            <span dir="ltr">${fmtInt(salesReturn.total_items_count)}</span>
          </div>
          <div class="ret-sum-row">
            <span>إجمالي القطع المرتجعة للمخزن التام</span>
            <span dir="ltr">${fmtInt(salesReturn.total_pieces_count)} قطعة</span>
          </div>
          ${
            salesReturn.status === 'cancelled'
              ? `
                <div class="ret-sum-row">
                  <span>حالة الفاتورة</span>
                  <span>ملغاة${salesReturn.cancel_reason ? ` — ${escapeHtml(salesReturn.cancel_reason)}` : ''}</span>
                </div>
              `
              : ''
          }
        </div>

        <div class="ret-totals-box">
          ${totalsRowsHtml}
        </div>
      </div>

      ${
        salesReturn.reason
          ? `<div class="ret-notes-box">سبب المرتجع: ${escapeHtml(salesReturn.reason)}</div>`
          : ''
      }
      ${
        salesReturn.notes
          ? `<div class="ret-notes-box">ملاحظات: ${escapeHtml(salesReturn.notes)}</div>`
          : ''
      }
      ${
        brandInvoiceNote
          ? `<div class="ret-notes-box">${escapeHtml(brandInvoiceNote)}</div>`
          : ''
      }

      <div class="ret-footer">
        <div>طُبعت بواسطة: ${escapeHtml(printedBy)}</div>
        ${companyContactLine ? `<div>${escapeHtml(companyContactLine)}</div>` : ''}
        <div>وقت الطباعة: <span dir="ltr">${escapeHtml(printedAt)}</span></div>
      </div>
    </div>
  `;

  logClientPrintAction(
    'accounting',
    `طباعة فاتورة مرتجع مبيعات رقم #${retNumberText} للعميل ${salesReturn.customer_name} بقيمة ${fmtMoney(salesReturn.total_amount)}`,
    `فاتورة مرتجع #${retNumberText}`
  );

  openUnifiedPrintWindow({
    documentTitle: `فاتورة مرتجع مبيعات #${retNumberText} - ${salesReturn.customer_name || ''}`,
    mode: 'fit-single-page',
    orientation: 'portrait',
    sheetsHtml: [sheetHtml],
    extraCss: RETURN_PRINT_CSS
  });
};
