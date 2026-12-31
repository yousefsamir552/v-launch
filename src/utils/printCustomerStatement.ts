import { AccountingCustomerStatement } from '../types';
import { toLatinDigits } from './latinDigits';
import {
  escapeHtml,
  formatCleanLatinDate,
  formatPrintDateTime,
  getCachedBranding,
  getCurrentPrintUserName,
  logClientPrintAction,
  openUnifiedPrintWindow,
  renderLogoHtml
} from './printShared';

export interface PrintCustomerStatementOptions {
  statement: AccountingCustomerStatement;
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

const STATEMENT_PRINT_CSS = `
  .stmt-sheet {
    width: 100%;
    display: flex;
    flex-direction: column;
    gap: 10px;
    color: #000000;
    background: #ffffff;
    font-family: 'Cairo', 'Tajawal', 'Segoe UI', Tahoma, Arial, sans-serif;
  }
  .stmt-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 14px;
    border: 1.5px solid #000000;
    border-radius: 8px;
    padding: 10px 14px;
    background: #ffffff;
  }
  .stmt-header-right {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }
  .stmt-title {
    font-size: 18px;
    font-weight: 900;
    color: #000000;
    line-height: 1.25;
  }
  .stmt-subtitle {
    font-size: 11px;
    font-weight: 800;
    color: #000000;
  }
  .stmt-brand-left {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 4px;
    flex-shrink: 0;
    text-align: center;
  }
  .stmt-logo-box {
    width: 58px;
    height: 58px;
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
  .stmt-logo-box img {
    width: 100%;
    height: 100%;
    object-fit: contain;
  }
  .stmt-site-name {
    font-size: 10.5px;
    font-weight: 900;
    color: #000000;
    max-width: 160px;
    line-height: 1.25;
  }
  .stmt-meta-grid {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 7px;
    border: 1.5px solid #000000;
    border-radius: 8px;
    padding: 8px 10px;
    background: #ffffff;
  }
  .stmt-meta-cell {
    border: 1px solid #000000;
    border-radius: 5px;
    padding: 5px 8px;
    background: #ffffff;
  }
  .stmt-meta-cell.wide {
    grid-column: span 2;
  }
  .stmt-meta-label {
    display: block;
    font-size: 9px;
    font-weight: 800;
    color: #000000;
    margin-bottom: 2px;
  }
  .stmt-meta-val {
    font-size: 11.5px;
    font-weight: 900;
    color: #000000;
    word-break: break-word;
  }
  .stmt-summary-grid {
    display: grid;
    grid-template-columns: repeat(6, minmax(0, 1fr));
    gap: 6px;
  }
  .stmt-sum-box {
    border: 1.5px solid #000000;
    border-radius: 7px;
    padding: 7px 10px;
    background: #ffffff;
    text-align: center;
  }
  .stmt-sum-box.balance {
    border: 2px solid #000000;
  }
  .stmt-sum-label {
    display: block;
    font-size: 9.5px;
    font-weight: 800;
    color: #000000;
    margin-bottom: 3px;
  }
  .stmt-sum-val {
    font-size: 14px;
    font-weight: 900;
    color: #000000;
  }
  .stmt-sum-note {
    display: block;
    font-size: 9px;
    font-weight: 700;
    color: #000000;
    margin-top: 2px;
  }
  table.stmt-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 10.5px;
    background: #ffffff;
  }
  table.stmt-table th,
  table.stmt-table td {
    border: 1px solid #000000 !important;
    padding: 5px 6px !important;
    color: #000000 !important;
    background: #ffffff !important;
    text-align: center;
    font-weight: 700;
  }
  table.stmt-table th {
    font-weight: 900;
    font-size: 10.5px;
    border-bottom: 2px solid #000000 !important;
  }
  table.stmt-table td.desc-col {
    text-align: right;
    font-weight: 700;
  }
  table.stmt-table td.money-col {
    font-weight: 900;
    white-space: nowrap;
  }
  table.stmt-table tr.stmt-total-row td {
    font-weight: 900 !important;
    border-top: 2px solid #000000 !important;
    background: #ffffff !important;
  }
  .stmt-footer {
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

export const printCustomerStatement = (options: PrintCustomerStatementOptions): void => {
  const cachedBranding = getCachedBranding();
  const { statement, siteName: rawSiteName, siteLogo: rawSiteLogo } = options;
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
  const { customer, summary, entries, season, opening_balance_detail } = statement;

  const printedAt = formatPrintDateTime(new Date());
  const printedDate = formatCleanLatinDate(new Date());
  const printedBy = getCurrentPrintUserName();
  const logoHtml = renderLogoHtml(siteLogo, siteName, 50);

  const balanceStatusText =
    summary.current_balance > 0
      ? 'مدين (مستحق على العميل)'
      : summary.current_balance < 0
      ? 'دائن (رصيد لصالح العميل)'
      : 'خالص (لا يوجد رصيد)';

  const totalDebit =
    Number(opening_balance_detail?.debit || 0) +
    entries.reduce((acc, e) => acc + Number(e.debit || 0), 0);
  const totalCredit =
    Number(opening_balance_detail?.credit || 0) +
    entries.reduce((acc, e) => acc + Number(e.credit || 0), 0);

  const openingRowHtml = opening_balance_detail
    ? `
      <tr>
        <td dir="ltr">—</td>
        <td dir="ltr" style="white-space:nowrap;">${escapeHtml(toLatinDigits(opening_balance_detail.date || '—'))}</td>
        <td style="white-space:nowrap;font-weight:900;">رصيد أول المدة</td>
        <td dir="ltr">—</td>
        <td class="desc-col">${escapeHtml(
          toLatinDigits(
            (opening_balance_detail.carried_from_season_name
              ? `مرحّل من موسم ${opening_balance_detail.carried_from_season_name}`
              : opening_balance_detail.notes || 'رصيد افتتاحي للموسم') +
              ` (${opening_balance_detail.balance_status_label})`
          )
        )}</td>
        <td class="money-col" dir="ltr">${opening_balance_detail.debit > 0 ? fmtMoney(opening_balance_detail.debit) : '—'}</td>
        <td class="money-col" dir="ltr">${opening_balance_detail.credit > 0 ? fmtMoney(opening_balance_detail.credit) : '—'}</td>
        <td class="money-col" dir="ltr">${fmtMoney(opening_balance_detail.amount)}</td>
      </tr>
    `
    : '';

  const rowsHtml =
    entries.length > 0 || openingRowHtml
      ? openingRowHtml +
        entries
          .map(
            (entry, idx) => `
              <tr>
                <td dir="ltr">${fmtInt(idx + 1)}</td>
                <td dir="ltr" style="white-space:nowrap;">${escapeHtml(toLatinDigits(entry.date || '—'))}</td>
                <td style="white-space:nowrap;font-weight:900;">${escapeHtml(entry.entry_type_label)}</td>
                <td dir="ltr" style="white-space:nowrap;font-weight:900;">${escapeHtml(toLatinDigits(entry.document_label))}</td>
                <td class="desc-col">${escapeHtml(toLatinDigits(entry.description || '—'))}</td>
                <td class="money-col" dir="ltr">${entry.debit > 0 ? fmtMoney(entry.debit) : '—'}</td>
                <td class="money-col" dir="ltr">${entry.credit > 0 ? fmtMoney(entry.credit) : '—'}</td>
                <td class="money-col" dir="ltr">${fmtMoney(entry.running_balance)}</td>
              </tr>
            `
          )
          .join('')
      : `
          <tr>
            <td colspan="8" style="padding:18px;text-align:center;font-weight:800;">
              لا توجد حركات مالية مسجّلة على حساب هذا العميل حتى الآن
            </td>
          </tr>
        `;

  const bodyHtml = `
    <div class="stmt-sheet">
      <div class="stmt-header">
        <div class="stmt-header-right">
          <div class="stmt-title">كشف حساب عميل${season?.name ? ` — ${escapeHtml(toLatinDigits(season.name))}` : ''}</div>
          <div class="stmt-subtitle">العميل: ${escapeHtml(customer.name || '—')}</div>
          <div style="font-size:10.5px;font-weight:700;">
            تاريخ إصدار الكشف: <span dir="ltr">${escapeHtml(printedDate)}</span>
          </div>
        </div>
        <div class="stmt-brand-left">
          <div class="stmt-logo-box">${logoHtml}</div>
          <div class="stmt-site-name">${escapeHtml(siteName)}</div>
        </div>
      </div>

      <div class="stmt-meta-grid">
        <div class="stmt-meta-cell wide">
          <span class="stmt-meta-label">اسم العميل</span>
          <span class="stmt-meta-val">${escapeHtml(customer.name || '—')}</span>
        </div>
        <div class="stmt-meta-cell">
          <span class="stmt-meta-label">نسبة الخصم %</span>
          <span class="stmt-meta-val" dir="ltr">${escapeHtml(fmtPercent(customer.discount_percentage))}</span>
        </div>
        <div class="stmt-meta-cell">
          <span class="stmt-meta-label">رقم الهاتف</span>
          <span class="stmt-meta-val" dir="ltr">${escapeHtml(toLatinDigits(customer.phone || '—'))}</span>
        </div>
        ${
          customer.address
            ? `
              <div class="stmt-meta-cell" style="grid-column: span 4;">
                <span class="stmt-meta-label">العنوان</span>
                <span class="stmt-meta-val">${escapeHtml(toLatinDigits(customer.address))}</span>
              </div>
            `
            : ''
        }
      </div>

      <div class="stmt-summary-grid">
        <div class="stmt-sum-box">
          <span class="stmt-sum-label">رصيد أول المدة</span>
          <span class="stmt-sum-val" dir="ltr">${fmtMoney(summary.opening_balance ?? 0)}</span>
          <span class="stmt-sum-note">${
            Number(summary.opening_balance || 0) > 0
              ? 'مدين مرحّل'
              : Number(summary.opening_balance || 0) < 0
              ? 'دائن مرحّل'
              : 'لا يوجد رصيد مرحّل'
          }</span>
        </div>
        <div class="stmt-sum-box">
          <span class="stmt-sum-label">إجمالي المبيعات (مدين)</span>
          <span class="stmt-sum-val" dir="ltr">${fmtMoney(summary.total_sales)}</span>
          <span class="stmt-sum-note">${fmtInt(summary.active_invoices_count)} فاتورة بيع</span>
        </div>
        <div class="stmt-sum-box">
          <span class="stmt-sum-label">إجمالي المرتجعات (دائن)</span>
          <span class="stmt-sum-val" dir="ltr">${fmtMoney(summary.total_returns)}</span>
          <span class="stmt-sum-note">${fmtInt(summary.active_returns_count)} فاتورة مرتجع</span>
        </div>
        <div class="stmt-sum-box">
          <span class="stmt-sum-label">إجمالي التحصيلات (دائن)</span>
          <span class="stmt-sum-val" dir="ltr">${fmtMoney(summary.total_payments)}</span>
          <span class="stmt-sum-note">${fmtInt(summary.active_payments_count)} دفعة / تحصيل</span>
        </div>
        <div class="stmt-sum-box">
          <span class="stmt-sum-label">الخصومات والتسويات (دائن)</span>
          <span class="stmt-sum-val" dir="ltr">${fmtMoney(summary.total_adjustments ?? 0)}</span>
          <span class="stmt-sum-note">${fmtInt(summary.active_adjustments_count ?? 0)} إشعار / تسوية</span>
        </div>
        <div class="stmt-sum-box balance">
          <span class="stmt-sum-label">الرصيد المتبقي الحالي</span>
          <span class="stmt-sum-val" dir="ltr">${fmtMoney(summary.current_balance)}</span>
          <span class="stmt-sum-note">${escapeHtml(balanceStatusText)}</span>
        </div>
      </div>

      <table class="stmt-table">
        <thead>
          <tr>
            <th style="width:28px;">م</th>
            <th style="width:76px;">التاريخ</th>
            <th style="width:92px;">نوع الحركة</th>
            <th style="width:64px;">المستند</th>
            <th>التفاصيل / طريقة الدفع</th>
            <th style="width:82px;">مدين (+)</th>
            <th style="width:82px;">دائن (−)</th>
            <th style="width:90px;">الرصيد التراكمي</th>
          </tr>
        </thead>
        <tbody>
          ${rowsHtml}
          ${
            entries.length > 0 || openingRowHtml
              ? `
                <tr class="stmt-total-row">
                  <td colspan="5" style="text-align:right;padding-right:10px !important;">
                    الإجمالي والرصيد النهائي (${fmtInt(entries.length)} حركة${openingRowHtml ? ' + رصيد أول المدة' : ''})
                  </td>
                  <td class="money-col" dir="ltr">${fmtMoney(totalDebit)}</td>
                  <td class="money-col" dir="ltr">${fmtMoney(totalCredit)}</td>
                  <td class="money-col" dir="ltr">${fmtMoney(summary.current_balance)}</td>
                </tr>
              `
              : ''
          }
        </tbody>
      </table>

      <div class="stmt-footer">
        <div>طُبع بواسطة: ${escapeHtml(printedBy)}</div>
        ${companyContactLine ? `<div>${escapeHtml(companyContactLine)}</div>` : ''}
        <div>وقت الطباعة: <span dir="ltr">${escapeHtml(printedAt)}</span></div>
      </div>
    </div>
  `;

  logClientPrintAction(
    'accounting',
    `طباعة كشف حساب العميل ${customer.name} — الرصيد الحالي: ${fmtMoney(summary.current_balance)}`,
    `كشف حساب — ${customer.name}`
  );

  openUnifiedPrintWindow({
    documentTitle: `كشف حساب عميل - ${customer.name || ''}`,
    mode: 'multi-page-table',
    orientation: 'portrait',
    bodyHtml,
    extraCss: STATEMENT_PRINT_CSS
  });
};
