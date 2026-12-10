import type { ReportData } from '../../shared/types';
import type { ShiftSummary } from '../../shared/types';

const esc = (value: unknown) => String(value ?? '—').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

function formatCell(report: ReportData, key: string, value: string | number | null, currency: string) {
  if (value == null || value === '') return '—';
  const column = report.columns.find((c) => c.key === key);
  if (column?.format === 'money' && typeof value === 'number')
    return `${(value / 100).toLocaleString('ar-EG-u-nu-latn', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`;
  if (column?.format === 'date') {
    const date = new Date(value);
    if (!Number.isNaN(date.getTime()))
      return String(value).length === 10
        ? date.toLocaleDateString('ar-EG-u-nu-latn')
        : date.toLocaleString('ar-EG-u-nu-latn', { dateStyle: 'medium', timeStyle: 'short' });
  }
  return String(value);
}

export function buildReportHtml(report: ReportData, from: string, to: string, currency: string, cafeName: string, paperWidthMm = 70, thermal = false) {
  const headers = report.columns.map((column) => `<th>${esc(column.label)}</th>`).join('');
  const rows = report.rows.map((row) => `<tr>${report.columns.map((column) =>
    `<td>${esc(formatCell(report, column.key, row[column.key] ?? null, currency))}</td>`).join('')}</tr>`).join('');
  if (thermal) {
    const summary = report.rows[0] ?? {};
    const summaryRows = report.columns.map((column) =>
      `<tr><td>${esc(column.label)}</td><td class="n">${esc(formatCell(report, column.key, summary[column.key] ?? null, currency))}</td></tr>`
    ).join('');
    return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>${esc(cafeName)} - ${esc(report.title)}</title><style>
      @page { size: ${paperWidthMm}mm auto; margin: 0 }
      body { box-sizing: border-box; margin: 0; width: ${paperWidthMm}mm; padding: 2mm; overflow-wrap: anywhere; font: 11px/1.45 Tahoma, "Segoe UI", sans-serif; color: #000 }
      h1 { margin: 0 0 3px; font-size: ${paperWidthMm >= 80 ? 16 : 15}px; text-align: center }
      .meta { text-align: center; font-size: 10px; margin-bottom: 5px }
      hr { border: 0; border-top: 1px dashed #000; margin: 5px 0 }
      table { width: 100%; border-collapse: collapse }
      td { padding: 3px 1px; vertical-align: top }
      .n { text-align: left; white-space: nowrap; direction: ltr; font-weight: bold }
    </style></head><body>
      <h1>${esc(cafeName)}</h1><div class="meta">${esc(report.title)}</div><hr>
      <div class="meta">من ${esc(from)} إلى ${esc(to)}</div><hr>
      <table>${summaryRows}</table><hr>
      <div class="meta">عدد السجلات: ${report.rows.length}</div>
    </body></html>`;
  }

  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>${esc(cafeName)} - ${esc(report.title)}</title><style>
    @page { size: A4 ${report.columns.length > 5 ? 'landscape' : 'portrait'}; margin: 12mm }
    body { font: 12px/1.5 Tahoma, "Segoe UI", sans-serif; color: #22100a }
    h1 { margin: 0 0 4px; font-size: 20px } .meta { margin-bottom: 14px; color: #555 }
    table { width: 100%; border-collapse: collapse; table-layout: auto }
    th, td { border: 1px solid #b9aa8d; padding: 5px 7px; text-align: right; overflow-wrap: anywhere }
    thead { display: table-header-group } th { background: #f3ead8 }
    tr { break-inside: avoid } .empty { padding: 16px; text-align: center; color: #666 }
  </style></head><body>
    <h1>${esc(cafeName)} — ${esc(report.title)}</h1><div class="meta">الفترة: ${esc(from)} إلى ${esc(to)} · عدد السجلات: ${report.rows.length}</div>
    ${report.rows.length ? `<table><thead><tr>${headers}</tr></thead><tbody>${rows}</tbody></table>` : '<div class="empty">لا توجد بيانات في هذه الفترة.</div>'}
  </body></html>`;
}

export function buildShiftSummaryHtml(
  summary: ShiftSummary,
  expenses: { category_name: string; amount_minor: number; count: number }[],
  movements: { type: 'CASH_IN' | 'CASH_OUT'; amount_minor: number; reason: string; created_at: string }[],
  currency: string,
  cafeName: string,
  paperWidthMm: number,
) {
  const money = (minor: number) => `${(minor / 100).toFixed(2)} ${currency === 'EGP' ? 'ج.م' : currency}`;
  const date = (value: string | null) => value ? new Date(value).toLocaleString('ar-EG-u-nu-latn', { dateStyle: 'medium', timeStyle: 'short' }) : '—';
  const expenseRows = expenses.length ? expenses.map((e) =>
    `<tr><td>${esc(e.category_name)} × ${e.count}</td><td class="n">${money(e.amount_minor)}</td></tr>`
  ).join('') : '<tr><td colspan="2" class="empty">لا توجد مصروفات</td></tr>';
  const movementRows = movements.length ? movements.map((m) =>
    `<tr><td>${m.type === 'CASH_IN' ? 'إيداع' : 'سحب'} — ${esc(m.reason)}</td><td class="n">${money(m.amount_minor)}</td></tr>`
  ).join('') : '<tr><td colspan="2" class="empty">لا توجد حركات نقدية</td></tr>';

  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>${esc(cafeName)} - ملخص الوردية</title><style>
    @page { size: ${paperWidthMm}mm auto; margin: 0 }
    body { box-sizing: border-box; margin: 0; width: ${paperWidthMm}mm; padding: 2mm; overflow-wrap: anywhere; font: 11px/1.45 Tahoma, "Segoe UI", sans-serif; color: #000 }
    h1 { margin: 0 0 3px; font-size: ${paperWidthMm >= 80 ? 16 : 15}px; text-align: center }
    h2 { margin: 5px 0 2px; font-size: 13px } hr { border: 0; border-top: 1px dashed #000; margin: 5px 0 }
    .meta { text-align: center; font-size: 10px } table { width: 100%; border-collapse: collapse }
    td { padding: 3px 1px; vertical-align: top } .n { text-align: left; white-space: nowrap; direction: ltr; font-weight: bold }
    .total td { border-top: 1px solid #000; padding-top: 5px; font-size: 13px } .empty { text-align: center; color: #555 }
  </style></head><body>
    <h1>${esc(cafeName)}</h1><div class="meta">ملخص الوردية</div><hr>
    <div>الكاشير: <b>${esc(summary.cashier ?? '')}</b></div>
    <div>الفتح: ${esc(date(summary.opened_at))}</div>
    <div>الإغلاق: ${esc(date(summary.closed_at))}</div><hr>
    <table>
      <tr><td>نقدية بداية الوردية</td><td class="n">${money(summary.opening_cash_minor)}</td></tr>
      <tr><td>مبيعات نقدية</td><td class="n">${money(summary.cash_sales_minor)}</td></tr>
      <tr><td>مبيعات غير نقدية</td><td class="n">${money(summary.non_cash_sales_minor)}</td></tr>
      <tr><td>إجمالي الإيداع</td><td class="n">${money(summary.cash_in_minor)}</td></tr>
      <tr><td>إجمالي السحب</td><td class="n">${money(summary.cash_out_minor)}</td></tr>
      <tr><td>مصروفات الدرج</td><td class="n">${money(summary.cash_expenses_minor)}</td></tr>
      <tr class="total"><td>النقدية المتوقعة</td><td class="n">${money(summary.expected_cash_minor)}</td></tr>
      <tr><td>النقدية الموجودة فعليًا</td><td class="n">${money(summary.counted_cash_minor ?? 0)}</td></tr>
      <tr><td>الفرق</td><td class="n">${money(summary.variance_minor ?? 0)}</td></tr>
    </table>
    <h2>المصروفات بأنواعها</h2><table>${expenseRows}</table>
    <h2>الإيداع والسحب</h2><table>${movementRows}</table>
    ${summary.closing_note ? `<hr><div><b>ملاحظة الإغلاق:</b> ${esc(summary.closing_note)}</div>` : ''}
  </body></html>`;
}
