import type { ReportData } from '../../shared/types';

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
