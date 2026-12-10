import type { ReceiptData } from '../../shared/types';
import { PAYMENT_LABELS } from '../../shared/types';
import { RECEIPT_LOGO_B64 } from './logoData';

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const sym: Record<string, string> = { EGP: 'ج.م' };
const money = (m: number, cur: string) => `${(m / 100).toFixed(2)} ${sym[cur] ?? cur}`;

export function buildReceiptHtml(r: ReceiptData): string {
  const { order: o, items, payment, shop } = r;
  const w = shop.paperWidthMm;
  const date = new Date(o.created_at).toLocaleString('ar-EG-u-nu-latn', { dateStyle: 'medium', timeStyle: 'short' });
  const takeawayLabel = o.takeaway_type === 'DELIVERY' ? 'تيك أواي — ديليفاري'
    : o.takeaway_type === 'PICKUP' ? 'تيك أواي — استلام' : 'تيك أواي';
  const deliveryDetails = o.takeaway_type === 'DELIVERY' ? `
    <div><b>العميل:</b> ${esc(o.customer_name)} · <b>الهاتف:</b> <bdi dir="ltr">${esc(o.customer_phone)}</bdi></div>
    <div><b>العنوان:</b> ${esc(o.delivery_address)}</div><div><b>السائق:</b> ${esc(o.delivery_driver_name)}</div>` : '';
  if (r.isKitchen) {
    const kitchenRows = items.map((i) => `<tr><td>${esc(i.product_name_snapshot)}</td>
      <td class="n"><b style="font-size:18px">${i.quantity}</b></td></tr>`).join('');
    return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>Queen Cafe - Kitchen Order ${esc(o.order_number)}</title><style>
    @page { margin: 0 } body { box-sizing: border-box; margin: 0; width: ${w}mm; padding: 0; overflow-wrap: anywhere; font: 14px/1.5 Tahoma, "Segoe UI", sans-serif; color: #000 }
    h1 { font-size: 20px; text-align: center; margin: 0 0 5px } table { width: 100%; border-collapse: collapse } td { padding: 4px 0; vertical-align: top }
    .n { text-align: left; white-space: nowrap } hr { border: 0; border-top: 2px solid #000; margin: 6px 0 } small { font-size: 12px }
    </style></head><body>${shop.showLogo ? `<img src="data:image/png;base64,${RECEIPT_LOGO_B64}" style="display:block;margin:0 auto 3px;width:${w > 60 ? 38 : 30}mm">` : ''}<h1>ورقة تحضير الطلب</h1>
    ${r.kitchenName ? `<div style="text-align:center;font-size:17px;font-weight:700;margin:0 0 5px">${esc(r.kitchenName)}</div>` : ''}<hr>
    <div><b>النوع:</b> ${o.service_type === 'DINE_IN' ? `داخل الكافيه — ${esc(o.table_name)}` : takeawayLabel}</div>
    ${o.takeaway_type === 'DELIVERY' ? `<div><b>العميل:</b> ${esc(o.customer_name)} · <b>السائق:</b> ${esc(o.delivery_driver_name)}</div>` : ''}
    <div><b>الوقت:</b> ${esc(date)}</div><hr><table>${kitchenRows}</table>
    ${o.note ? `<hr><div><b>ملاحظات الطلب:</b> ${esc(o.note)}</div>` : ''}
    </body></html>`;
  }
  const rows = items.map((i) => `<tr><td>${esc(i.product_name_snapshot)}<br><small>${i.quantity} × ${(i.unit_price_minor / 100).toFixed(2)}</small></td>
    <td class="n">${(i.line_total_minor / 100).toFixed(2)}</td></tr>`).join('');
  const documentTitle = r.isPreview ? 'Queen Cafe - Receipt Preview' : `Queen Cafe - Receipt ${esc(o.order_number)}`;
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>${documentTitle}</title><style>
  @page { margin: 0 } body { box-sizing: border-box; margin: 0; width: ${w}mm; padding: 0; overflow-wrap: anywhere; font: 12px/1.5 Tahoma, "Segoe UI", sans-serif; color: #000 }
  h1 { font-size: 16px; text-align: center; margin: 0 0 2px } .c { text-align: center } small { color: #333 }
  table { width: 100%; border-collapse: collapse } td { padding: 2px 0; vertical-align: top } .n { text-align: left; white-space: nowrap; direction: ltr }
  hr { border: 0; border-top: 1px dashed #000; margin: 5px 0 } .t td { font-size: 14px; font-weight: bold }
  </style></head><body>
  ${r.isPreview ? '<h1>معاينة قبل الدفع</h1>' : ''}
  ${shop.showLogo ? `<img src="data:image/png;base64,${RECEIPT_LOGO_B64}" style="display:block;margin:0 auto 3px;width:${w > 60 ? 38 : 30}mm">` : ''}
  ${shop.showLogo ? '' : `<h1>${esc(shop.name)}</h1>`}${shop.header ? `<div class="c">${esc(shop.header)}</div>` : ''}
  <hr><div>طلب رقم: <b><bdi dir="ltr">${esc(o.order_number)}</bdi></b>${o.status === 'VOIDED' ? ' <b>(ملغي)</b>' : ''}</div>
  <div>${esc(date)}</div>  <div>${o.service_type === 'DINE_IN' ? `داخل الكافيه — ${esc(o.table_name)}` : takeawayLabel}</div>${deliveryDetails}
  <div>الكاشير: ${esc(o.cashier)}</div><hr><table>${rows}</table><hr>
  <table><tr><td>الإجمالي</td><td class="n">${money(o.subtotal_minor, shop.currency)}</td></tr>
  ${o.discount_minor ? `<tr><td>${o.promotion_name ? `العرض: ${esc(o.promotion_name)}${o.promo_code ? ` (${esc(o.promo_code)})` : ''}` : `الخصم${o.discount_type === 'PERCENT' ? ` (${o.discount_value}%)` : ''}`}</td><td class="n">-${money(o.discount_minor, shop.currency)}</td></tr>` : ''}
  ${o.service_minor ? `<tr><td>خدمة الصالة${o.service_rate_percent ? ` (${o.service_rate_percent}%)` : ''}</td><td class="n">+${money(o.service_minor, shop.currency)}</td></tr>` : ''}
  ${o.takeaway_type === 'DELIVERY' ? `<tr><td>سعر التوصيل (للسائق منفصلًا)</td><td class="n">${money(o.delivery_fee_minor ?? 0, shop.currency)}</td></tr>` : ''}
  <tr class="t"><td>إجمالي الفاتورة</td><td class="n">${money(o.total_minor, shop.currency)}</td></tr>
  ${o.takeaway_type === 'DELIVERY' ? '<tr><td colspan="2">سعر التوصيل يُدفع للسائق منفصلًا</td></tr>' : ''}
  ${(payment ?? []).map((p) => `<tr><td>الدفع للكافيه — ${esc(PAYMENT_LABELS[p.method] ?? p.method)}</td><td class="n">${money(p.amount_minor, shop.currency)}</td></tr>`).join('')}</table>
  <hr><div class="c">${esc(shop.footer)}</div></body></html>`;
}
