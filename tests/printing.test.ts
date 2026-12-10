import { describe, expect, it } from 'vitest';
import { buildReceiptHtml } from '../electron/printing/receiptHtml';
import { buildReportHtml, buildShiftSummaryHtml } from '../electron/printing/reportHtml';
import type { ReceiptData, ReportData, ShiftSummary } from '../shared/types';

const receipt: ReceiptData = {
  order: {
    id: 1, order_number: 'Q-42', service_type: 'TAKEAWAY', status: 'COMPLETED',
    subtotal_minor: 500, discount_type: null, discount_value: null, discount_minor: 0,
    total_minor: 500, note: null, created_at: '2026-01-01T10:00:00Z', void_reason: null,
    cashier: 'Cashier', table_name: null,
  },
  items: [],
  payment: [],
  shop: { name: 'Queen Cafe', header: '', footer: '', currency: 'EGP', paperWidthMm: 58, showLogo: false },
};

describe('print document titles', () => {
  it('uses the order number as the receipt print-job title', () => {
    expect(buildReceiptHtml(receipt)).toContain('<title>Queen Cafe - Receipt Q-42</title>');
  });

  it('prints at the selected 70 mm width without software margins', () => {
    expect(buildReceiptHtml({ ...receipt, shop: { ...receipt.shop, paperWidthMm: 70 } }))
      .toContain('@page { margin: 0 } body { box-sizing: border-box; margin: 0; width: 70mm; padding: 0;');
  });

  it('uses the same zero-margin page width for kitchen slips', () => {
    expect(buildReceiptHtml({ ...receipt, isKitchen: true, shop: { ...receipt.shop, paperWidthMm: 70 } }))
      .toContain('@page { margin: 0 } body { box-sizing: border-box; margin: 0; width: 70mm; padding: 0;');
  });

  it('places the cafe logo at the top of receipts and kitchen slips', () => {
    const withLogo = { ...receipt, shop: { ...receipt.shop, showLogo: true } };
    const regular = buildReceiptHtml(withLogo);
    const kitchen = buildReceiptHtml({ ...withLogo, isKitchen: true });
    const logoTag = '<img src="data:image/png;base64,';
    expect(regular.indexOf(logoTag)).toBeGreaterThanOrEqual(0);
    expect(regular.indexOf(logoTag)).toBeLessThan(regular.indexOf('<hr>'));
    expect(kitchen.indexOf(logoTag)).toBeGreaterThanOrEqual(0);
    expect(kitchen.indexOf(logoTag)).toBeLessThan(kitchen.indexOf('<h1>'));
  });

  it('uses a distinct title for kitchen slips and renders kitchen name when provided', () => {
    expect(buildReceiptHtml({ ...receipt, isKitchen: true })).toContain('<title>Queen Cafe - Kitchen Order Q-42</title>');
    expect(buildReceiptHtml({ ...receipt, isKitchen: true, kitchenName: 'البار' })).toContain('البار');
  });

  it('prints delivery information safely on receipts and identifies the delivery on kitchen slips', () => {
    const delivery = {
      ...receipt,
      order: {
        ...receipt.order,
        takeaway_type: 'DELIVERY' as const,
        delivery_driver_name: 'أحمد',
        delivery_address: 'شارع النيل',
        customer_name: '<img src=x>',
        customer_phone: '01012345678',
        delivery_fee_minor: 250,
        total_minor: 750,
      },
    };
    const regular = buildReceiptHtml(delivery);
    expect(regular).toContain('تيك أواي — ديليفاري');
    expect(regular).toContain('&lt;img src=x&gt;');
    expect(regular).toContain('شارع النيل');
    expect(regular).toContain('01012345678');
    expect(regular).toContain('أحمد');
    expect(regular).toContain('سعر التوصيل');
    expect(regular).toContain('2.50');

    const kitchen = buildReceiptHtml({ ...delivery, isKitchen: true });
    expect(kitchen).toContain('تيك أواي — ديليفاري');
    expect(kitchen).toContain('<b>العميل:</b> &lt;img src=x&gt;');
    expect(kitchen).not.toContain('شارع النيل');
    expect(kitchen).not.toContain('01012345678');
  });

  it('uses the cafe and report names as the report print-job title', () => {
    const report: ReportData = { title: 'Daily Sales', columns: [], rows: [] };
    expect(buildReportHtml(report, '2026-01-01', '2026-01-01', 'EGP', 'Queen Cafe'))
      .toContain('<title>Queen Cafe - Daily Sales</title>');
  });

  it('prints sales summaries on the configured receipt paper width', () => {
    const report: ReportData = {
      title: 'ملخص المبيعات والتوصيل',
      columns: [
        { key: 'sales_minor', label: 'إجمالي المبيعات (بدون التوصيل)', format: 'money' },
        { key: 'delivery_minor', label: 'إجمالي التوصيل (للسائق)', format: 'money' },
      ],
      rows: [{ sales_minor: 12550, delivery_minor: 2000 }],
    };
    const html = buildReportHtml(report, '2026-01-01', '2026-01-31', 'EGP', 'Queen Cafe', 58, true);
    expect(html).toContain('@page { size: 58mm auto; margin: 0 }');
    expect(html).toContain('width: 58mm');
    expect(html).toContain('إجمالي المبيعات (بدون التوصيل)');
    expect(html).toContain('125.50');
  });

  it('prints a detailed shift summary on the configured receipt paper width', () => {
    const summary: ShiftSummary = {
      id: 7, user_id: 2, cashier: 'Cashier', status: 'CLOSED',
      opened_at: '2026-01-01T10:00:00Z', closed_at: '2026-01-01T18:00:00Z',
      opening_cash_minor: 10000, cash_sales_minor: 25000, non_cash_sales_minor: 5000,
      cash_in_minor: 3000, cash_out_minor: 2000, cash_expenses_minor: 4000,
      orders_count: 12, expected_cash_minor: 32000, counted_cash_minor: 31500,
      variance_minor: -500, opening_note: null, closing_note: 'مراجعة الفرق',
    };
    const html = buildShiftSummaryHtml(
      summary,
      [{ category_name: 'مشتريات', amount_minor: 2500, count: 2 }, { category_name: 'نظافة', amount_minor: 1500, count: 1 }],
      [{ type: 'CASH_IN', amount_minor: 3000, reason: 'إيداع أول اليوم', created_at: summary.opened_at }, { type: 'CASH_OUT', amount_minor: 2000, reason: 'صرافة', created_at: summary.closed_at! }],
      'EGP',
      'Queen Cafe',
      58,
    );
    expect(html).toContain('@page { size: 58mm auto; margin: 0 }');
    expect(html).toContain('ملخص الوردية');
    expect(html).toContain('المصروفات بأنواعها');
    expect(html).toContain('مشتريات');
    expect(html).toContain('الإيداع والسحب');
    expect(html).toContain('النقدية الموجودة فعليًا');
  });
});
