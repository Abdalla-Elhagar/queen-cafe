// حسابات المبالغ — كل القيم أعداد صحيحة بوحدة minor (قرش). لا floating-point للفلوس (NFR-DATA-01).
// قاعدة التقريب الموثّقة: التقريب لأقرب قرش، والنصف يُقرَّب لأعلى (round half up).
export type DiscountType = 'FIXED' | 'PERCENT';

export interface CalcLine { unitPriceMinor: number; quantity: number }
export interface Discount { type: DiscountType; value: number }

export const round3 = (n: number) => Math.round(n * 1000) / 1000;

export const lineTotal = (unitPriceMinor: number, quantity: number) =>
  Math.round(unitPriceMinor * quantity);

/** نسبة مئوية من مبلغ، بحساب صحيح فقط: floor(amount*pct/100 + 0.5) */
export const percentOf = (amountMinor: number, percent: number) =>
  Math.floor((amountMinor * percent * 2 + 100) / 200);

export function calcTotals(lines: CalcLine[], discount?: Discount | null, serviceRatePercent: number = 0) {
  const subtotalMinor = lines.reduce((s, l) => s + lineTotal(l.unitPriceMinor, l.quantity), 0);
  let discountMinor = 0;
  if (discount && discount.value > 0) {
    discountMinor = discount.type === 'PERCENT' ? percentOf(subtotalMinor, discount.value) : discount.value;
  }
  discountMinor = Math.min(discountMinor, subtotalMinor); // BR-11: لا إجمالي سالب
  const afterDiscount = subtotalMinor - discountMinor;
  const rate = Math.max(0, Math.min(100, Math.round(serviceRatePercent || 0)));
  const serviceMinor = rate > 0 ? percentOf(afterDiscount, rate) : 0;
  return {
    subtotalMinor,
    discountMinor,
    serviceRatePercent: rate,
    serviceMinor,
    totalMinor: afterDiscount + serviceMinor,
  };
}
