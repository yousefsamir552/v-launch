import { AccountingPaymentCollectionBatch } from '../types';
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

export interface PrintPaymentCollectionBatchOptions {
  batch: AccountingPaymentCollectionBatch;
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

const BATCH_PRINT_CSS = `
  .batch-sheet {
    width: 100%;
    display: flex;
    flex-direction: column;
    gap: 10px;
    color: #000000;
    background: #ffffff;
    font-family: 'Cairo', 'Tajawal', 'Segoe UI', Tahoma, Arial, sans-serif;
  }
  .batch-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 14px;
    border: 1.5px solid #000000;
    border-radius: 8px;
    padding: 10px 14px;
    background: #ffffff;
  }
  .batch-header-right {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }
  .batch-title {
    font-size: 18px;
    font-weight: 900;
    color: #000000;
    line-height: 1.25;
  }
  .batch-subtitle {
    font-size: 11px;
    font-weight: 800;
    color: #000000;
  }
  .batch-brand-left {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 4px;
    flex-shrink: 0;
    text-align: center;
  }
  .batch-logo-box {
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
  .batch-logo-box img {
    width: 100%;
    height: 100%;
    object-fit: contain;
  }
  .batch-site-name {
    font-size: 10.5px;
    font-weight: 900;
    color: #000000;
    max-width: 160px;
    line-height: 1.25;
  }
  .batch-meta-grid {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 7px;
    border: 1.5px solid #000000;
    border-radius: 8px;
    padding: 8px 10px;
    background: #ffffff;
  }
  .batch-meta-cell {
    border: 1px solid #000000;
    border-radius: 5px;
    padding: 5px 8px;
    background: #ffffff;
  }
  .batch-meta-cell.wide {
    grid-column: span 2;
  }
  .batch-meta-label {
    display: block;
    font-size: 9px;
    font-weight: 800;
    color: #000000;
    margin-bottom: 2px;
  }
  .batch-meta-val {
    font-size: 11.5px;
    font-weight: 900;
    color: #000000;
    word-break: break-word;
  }
  .batch-summary-grid {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    gap: 7px;
  }
  .batch-sum-box {
    border: 1.5px solid #000000;
    border-radius: 7px;
    padding: 7px 8px;
    background: #ffffff;
    text-align: center;
  }
  .batch-sum-box.grand {
    border-width: 2.2px;
    background: #f3f3f3;
  }
  .batch-sum-label {
    display: block;
    font-size: 9.5px;
    font-weight: 800;
    color: #000000;
    margin-bottom: 3px;
  }
  .batch-sum-val {
    display: block;
    font-size: 13.5px;
    font-weight: 900;
    color: #000000;
    font-variant-numeric: tabular-nums;
  }
  .batch-sum-note {
    display: block;
    font-size: 8.5px;
    font-weight: 700;
    color: #000000;
    margin-top: 2px;
  }
  .batch-table {
    width: 100%;
    border-collapse: collapse;
    border: 1.5px solid #000000;
    font-size: 10.5px;
    background: #ffffff;
  }
  .batch-table th {
    background: #ececec;
    color: #000000;
    font-weight: 900;
    text-align: center;
    padding: 6px 5px;
    border: 1px solid #000000;
    white-space: nowrap;
  }
  .batch-table td {
    color: #000000;
    font-weight: 700;
    padding: 5.5px 6px;
    border: 1px solid #000000;
    vertical-align: middle;
  }
  .batch-table td.num-col {
    text-align: center;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .batch-table td.money-col {
    text-align: center;
    font-weight: 900;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .batch-table tr.cancelled-row td {
    text-decoration: line-through;
    color: #444444;
    background: #fafafa;
  }
  .batch-total-row td {
    background: #ececec !important;
    font-weight: 900 !important;
    font-size: 11.5px !important;
    border-top: 2px solid #000000 !important;
  }
  .batch-cheque-meta {
    display: block;
    font-size: 9px;
    font-weight: 700;
    margin-top: 2px;
  }
  .batch-signatures {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 12px;
    margin-top: 8px;
    page-break-inside: avoid;
  }
  .batch-sig-box {
    border: 1px solid #000000;
    border-radius: 6px;
    padding: 8px 10px 26px;
    text-align: center;
    font-size: 10px;
    font-weight: 900;
  }
  .batch-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    border-top: 1px solid #000000;
    padding-top: 6px;
    font-size: 9.5px;
    font-weight: 800;
    color: #000000;
  }
`;

export const printPaymentCollectionBatch = ({
  batch,
  siteName,
  siteLogo
}: PrintPaymentCollectionBatchOptions): void => {
  const cached = getCachedBranding();
  const resolvedSiteName = siteName || cached.company_name || 'المصنع';
  const resolvedLogo =
    cached.company_logo_light_url || cached.company_logo_url || siteLogo || '';
  const printedBy = getCurrentPrintUserName();
  const printedAt = toLatinDigits(formatPrintDateTime(new Date()));
  const payments = Array.isArray(batch.payments) ? batch.payments : [];

  const cashTotal = batch.method_totals?.cash ?? batch.cash_total ?? 0;
  const bankTotal = batch.method_totals?.bank_transfer ?? batch.bank_transfer_total ?? 0;
  const chequeTotal = batch.method_totals?.cheque ?? batch.cheque_total ?? 0;
  const otherTotal = batch.method_totals?.other ?? batch.other_total ?? 0;
  const effectiveGrandTotal =
    batch.cancelled_count && batch.cancelled_count > 0
      ? batch.active_total_amount
      : batch.total_amount;

  const rowsHtml =
    payments.length > 0
      ? payments
          .map((p, idx) => {
            const isCancelled = p.status === 'cancelled';
            const refParts: string[] = [];
            if (p.cheque_number || p.reference_number) {
              refParts.push(toLatinDigits(p.cheque_number || p.reference_number));
            }
            const extraChequeParts: string[] = [];
            if (p.cheque_drawer_name) extraChequeParts.push(`الساحب: ${p.cheque_drawer_name}`);
            if (p.cheque_bank_name) extraChequeParts.push(`البنك: ${p.cheque_bank_name}`);
            if (p.cheque_due_date) {
              extraChequeParts.push(`استحقاق: ${toLatinDigits(p.cheque_due_date)}`);
            }

            return `
              <tr class="${isCancelled ? 'cancelled-row' : ''}">
                <td class="num-col">${fmtInt(idx + 1)}</td>
                <td class="num-col" dir="ltr">#${fmtInt(p.payment_number)}</td>
                <td>
                  <strong>${escapeHtml(p.customer_name || '—')}</strong>
                  ${isCancelled ? '<span class="batch-cheque-meta">[ملغاة]</span>' : ''}
                </td>
                <td class="num-col">${escapeHtml(p.payment_method_label || p.payment_method)}</td>
                <td>
                  ${refParts.length > 0 ? `<span dir="ltr">${escapeHtml(refParts.join(' / '))}</span>` : '—'}
                  ${
                    extraChequeParts.length > 0
                      ? `<span class="batch-cheque-meta">${escapeHtml(extraChequeParts.join(' • '))}</span>`
                      : ''
                  }
                </td>
                <td>${escapeHtml(toLatinDigits(p.notes || '—'))}</td>
                <td class="money-col" dir="ltr">${fmtMoney(p.amount)}</td>
              </tr>
            `;
          })
          .join('')
      : `
        <tr>
          <td colspan="7" style="text-align:center;padding:16px;">لا توجد دفعات مسجلة في هذا الكشف</td>
        </tr>
      `;

  const logoHtml = renderLogoHtml(resolvedLogo, resolvedSiteName, 50);

  const bodyHtml = `
    <div class="batch-sheet" dir="rtl">
      <div class="batch-header">
        <div class="batch-header-right">
          <div class="batch-title">كشف تحصيل دفعات جماعي #${fmtInt(batch.batch_number)}</div>
          <div class="batch-subtitle">
            الموسم المالي: ${escapeHtml(toLatinDigits(batch.season_name || '—'))}
            ${batch.collector_name ? ` • المحصّل: ${escapeHtml(batch.collector_name)}` : ''}
          </div>
        </div>
        <div class="batch-brand-left">
          ${logoHtml ? `<div class="batch-logo-box">${logoHtml}</div>` : ''}
          <div class="batch-site-name">${escapeHtml(resolvedSiteName)}</div>
        </div>
      </div>

      <div class="batch-meta-grid">
        <div class="batch-meta-cell">
          <span class="batch-meta-label">رقم الكشف</span>
          <span class="batch-meta-val" dir="ltr">#${fmtInt(batch.batch_number)}</span>
        </div>
        <div class="batch-meta-cell">
          <span class="batch-meta-label">تاريخ التحصيل</span>
          <span class="batch-meta-val" dir="ltr">${escapeHtml(toLatinDigits(batch.collection_date || '—'))}</span>
        </div>
        <div class="batch-meta-cell">
          <span class="batch-meta-label">اسم المحصّل</span>
          <span class="batch-meta-val">${escapeHtml(batch.collector_name || 'غير محدد')}</span>
        </div>
        <div class="batch-meta-cell">
          <span class="batch-meta-label">سُجّل بواسطة</span>
          <span class="batch-meta-val">${escapeHtml(batch.created_by_name || 'النظام')}</span>
        </div>
        ${
          batch.notes
            ? `
              <div class="batch-meta-cell" style="grid-column: span 4;">
                <span class="batch-meta-label">ملاحظة الكشف</span>
                <span class="batch-meta-val">${escapeHtml(toLatinDigits(batch.notes))}</span>
              </div>
            `
            : ''
        }
      </div>

      <div class="batch-summary-grid">
        <div class="batch-sum-box">
          <span class="batch-sum-label">إجمالي النقدي</span>
          <span class="batch-sum-val" dir="ltr">${fmtMoney(cashTotal)}</span>
          <span class="batch-sum-note">${fmtInt(batch.method_counts?.cash || 0)} دفعة</span>
        </div>
        <div class="batch-sum-box">
          <span class="batch-sum-label">إجمالي التحويلات</span>
          <span class="batch-sum-val" dir="ltr">${fmtMoney(bankTotal)}</span>
          <span class="batch-sum-note">${fmtInt(batch.method_counts?.bank_transfer || 0)} دفعة</span>
        </div>
        <div class="batch-sum-box">
          <span class="batch-sum-label">إجمالي الشيكات</span>
          <span class="batch-sum-val" dir="ltr">${fmtMoney(chequeTotal)}</span>
          <span class="batch-sum-note">${fmtInt(batch.method_counts?.cheque || 0)} شيك</span>
        </div>
        <div class="batch-sum-box">
          <span class="batch-sum-label">طرق أخرى</span>
          <span class="batch-sum-val" dir="ltr">${fmtMoney(otherTotal)}</span>
          <span class="batch-sum-note">${fmtInt(batch.method_counts?.other || 0)} دفعة</span>
        </div>
        <div class="batch-sum-box grand">
          <span class="batch-sum-label">الإجمالي الكلي للكشف</span>
          <span class="batch-sum-val" dir="ltr">${fmtMoney(effectiveGrandTotal)}</span>
          <span class="batch-sum-note">${fmtInt(batch.active_count)} دفعة فعّالة</span>
        </div>
      </div>

      <table class="batch-table">
        <thead>
          <tr>
            <th style="width:28px;">#</th>
            <th style="width:68px;">رقم الإيصال</th>
            <th>اسم العميل</th>
            <th style="width:82px;">طريقة الدفع</th>
            <th style="width:165px;">المرجع / تفاصيل الشيك</th>
            <th>ملاحظات</th>
            <th style="width:94px;">المبلغ</th>
          </tr>
        </thead>
        <tbody>
          ${rowsHtml}
          <tr class="batch-total-row">
            <td colspan="6" style="text-align:right;padding-right:10px !important;">
              الإجمالي الكلي الفعّال (${fmtInt(batch.active_count)} دفعة${batch.cancelled_count > 0 ? ` — منها ${fmtInt(batch.cancelled_count)} ملغاة` : ''})
            </td>
            <td class="money-col" dir="ltr">${fmtMoney(effectiveGrandTotal)}</td>
          </tr>
        </tbody>
      </table>

      <div class="batch-signatures">
        <div class="batch-sig-box">توقيع المحصّل</div>
        <div class="batch-sig-box">توقيع أمين الخزينة / المحاسب</div>
        <div class="batch-sig-box">اعتماد الإدارة</div>
      </div>

      <div class="batch-footer">
        <div>طُبع بواسطة: ${escapeHtml(printedBy)}</div>
        <div>وقت الطباعة: <span dir="ltr">${escapeHtml(printedAt)}</span></div>
      </div>
    </div>
  `;

  logClientPrintAction(
    'accounting',
    `طباعة كشف تحصيل جماعي #${fmtInt(batch.batch_number)} — الإجمالي: ${fmtMoney(effectiveGrandTotal)}`,
    `كشف تحصيل #${fmtInt(batch.batch_number)}`
  );

  openUnifiedPrintWindow({
    documentTitle: `كشف تحصيل جماعي #${fmtInt(batch.batch_number)}`,
    mode: 'multi-page-table',
    orientation: 'portrait',
    bodyHtml,
    extraCss: BATCH_PRINT_CSS
  });
};
