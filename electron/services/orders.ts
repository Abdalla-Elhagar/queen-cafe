import { all, get, run, tx, type DB } from '../db/connection';
import { AppError, dayRange, localDateStr, nowIso } from '../util';
import { calcTotals, lineTotal, round3 } from '../../shared/calc';
import type { ReceiptData, ServiceFilter } from '../../shared/types';
import { can } from '../../shared/permissions';
import { audit } from './audit';
import { getSettings, intSetting } from './settings';
import { openShiftOf } from './shifts';
import type { Ctx } from './ctx';
import { evaluatePromotion } from './promotions';
import { attachSessionPrintsToOrder, recordPrintEvent } from './printEvents';
import { parseKitchenPrinted } from './tableOrders';

export interface CompleteInput {
  serviceType: 'DINE_IN' | 'TAKEAWAY'; tableId?: number | null;
  items: { productId: number; quantity: number }[];
  takeawayType?: 'PICKUP' | 'DELIVERY';
  deliveryDriverName?: string | null;
  deliveryAddress?: string | null;
  customerName?: string | null;
  customerPhone?: string | null;
  deliveryFeeMinor?: number;
  promoCode?: string | null;
  printSessionId?: string | null;
  payment: { method: 'CASH' | 'CARD' | 'WALLET' | 'OTHER'; amountMinor?: number; reference?: string | null } |
    { method: 'CASH' | 'CARD' | 'WALLET' | 'OTHER'; amountMinor: number; reference?: string | null }[];
  note?: string | null;
}

export interface TakeawayDraftInput extends Omit<CompleteInput, 'serviceType' | 'payment' | 'tableId'> {
  id?: number;
  status: 'HELD' | 'OUT_FOR_DELIVERY';
}

type StoredTakeawayDraft = Omit<CompleteInput, 'payment'>;

function getTakeawayDetails(user: Ctx['user'], input: Pick<CompleteInput,
  'serviceType' | 'takeawayType' | 'deliveryDriverName' | 'deliveryAddress' | 'customerName' | 'customerPhone' | 'deliveryFeeMinor'>) {
  if (input.serviceType !== 'TAKEAWAY') return {
    takeawayType: null,
    deliveryDriverName: null,
    deliveryAddress: null,
    customerName: null,
    customerPhone: null,
    deliveryFeeMinor: 0,
  };
  const takeawayType = input.takeawayType ?? 'PICKUP';
  if (takeawayType === 'DELIVERY' && !user.isTakeawayOnly)
    throw new AppError('DELIVERY_NOT_ALLOWED', 'اختيار الديليفاري متاح لحسابات التيك أواي فقط');
  if (takeawayType === 'PICKUP') return {
    takeawayType,
    deliveryDriverName: null,
    deliveryAddress: null,
    customerName: null,
    customerPhone: null,
    deliveryFeeMinor: 0,
  };

  const deliveryDriverName = input.deliveryDriverName?.trim() ?? '';
  const deliveryAddress = input.deliveryAddress?.trim() ?? '';
  const customerName = input.customerName?.trim() ?? '';
  const customerPhone = input.customerPhone?.trim() ?? '';
  if (!deliveryDriverName || !deliveryAddress || !customerName || !customerPhone)
    throw new AppError('DELIVERY_DETAILS_REQUIRED', 'أدخل اسم السائق والعنوان واسم العميل ورقم هاتفه للديليفاري');
  const deliveryFeeMinor = input.deliveryFeeMinor;
  if (deliveryFeeMinor == null || !Number.isSafeInteger(deliveryFeeMinor) || deliveryFeeMinor < 0 || deliveryFeeMinor > 1_000_000_000)
    throw new AppError('DELIVERY_FEE_REQUIRED', 'أدخل سعر توصيل صحيحًا');
  return { takeawayType, deliveryDriverName, deliveryAddress, customerName, customerPhone, deliveryFeeMinor };
}

/**
 * إتمام البيع (BR-06 / FR-ORD-08): الطلب + الأصناف + الدفع + المخزون + التدقيق في معاملة واحدة.
 * الإجماليات تُحسب هنا من أسعار قاعدة البيانات، ولا يُوثق بأي مبلغ قادم من الواجهة.
 */
export function completeOrder(ctx: Ctx, input: CompleteInput, hooks?: { afterPayment?: () => void }): ReceiptData {
  const { db, user } = ctx;
  const settings = getSettings(db);
  const payments = Array.isArray(input.payment) ? input.payment : [input.payment];
  const enabledMethods = settings.enabled_payment_methods.split(',');
  if (payments.some((payment) => !enabledMethods.includes(payment.method)))
    throw new AppError('PAYMENT_METHOD_DISABLED', 'طريقة الدفع غير مفعّلة');
  if (new Set(payments.map((payment) => payment.method)).size !== payments.length)
    throw new AppError('PAYMENT_INVALID', 'لا يمكن تكرار وسيلة الدفع');
  if (!input.items.length) throw new AppError('EMPTY_ORDER', 'السلة فارغة');
  if (input.serviceType === 'DINE_IN' && !input.tableId) throw new AppError('TABLE_REQUIRED', 'اختر الطاولة للطلب الداخلي');
  const takeaway = getTakeawayDetails(user, input);

  const orderId = tx(db, () => {
    const shift = openShiftOf(db, user.id);
    if (!shift) throw new AppError('NO_OPEN_SHIFT', 'افتح وردية قبل البيع');
    const tableId = input.serviceType === 'DINE_IN' ? input.tableId! : null;
    if (tableId && !get(db, 'SELECT 1 FROM cafe_tables WHERE id=? AND is_active=1', tableId))
      throw new AppError('TABLE_INVALID', 'الطاولة غير متاحة');
    const activeTableOrder = tableId
      ? get<{ id: number; created_at: string }>(db, 'SELECT id, created_at FROM active_table_orders WHERE table_id=?', tableId)
      : null;

    let lines = input.items.map((it) => {
      const p = get(db, 'SELECT * FROM products WHERE id=?', it.productId);
      if (!p || !p.is_active) throw new AppError('PRODUCT_UNAVAILABLE', `منتج غير متاح للبيع${p ? `: ${p.name}` : ''}`); // BR-04
      return { p, qty: round3(it.quantity), isReward: false };
    });

    const promotion = evaluatePromotion(db, input.items, input.promoCode);
    for (const reward of promotion?.rewards ?? (promotion?.reward ? [promotion.reward] : [])) {
      const gift = get(db, 'SELECT * FROM products WHERE id=? AND is_active=1', reward.productId);
      if (!gift) throw new AppError('PRODUCT_UNAVAILABLE', 'المنتج المجاني غير متاح للبيع');
      lines = [...lines, { p: gift, qty: reward.quantity, isReward: true }];
    }

    // المخزون: تجميع الكميات لكل منتج
    const need = new Map<number, number>();
    for (const l of lines) need.set(l.p.id, round3((need.get(l.p.id) ?? 0) + l.qty));
    if (settings.allow_negative_stock !== '1')
      for (const [pid, q] of need) {
        const p = lines.find((l) => l.p.id === pid)!.p;
        if (p.stock_qty < q) throw new AppError('INSUFFICIENT_STOCK', `الكمية غير كافية: ${p.name} (المتاح ${p.stock_qty})`);
      }

    const calcLines = lines.map((l) => ({ unitPriceMinor: l.p.price_minor, quantity: l.qty }));
    const { subtotalMinor } = calcTotals(calcLines);
    const d = promotion
      ? { type: 'FIXED' as const, value: promotion.discountMinor }
      : null;

    // احتساب ضريبة الخدمة
    const defaultEnabled = settings.service_charge_enabled !== '0';
    const defaultDineInOnly = settings.service_charge_dine_in_only === '1';
    const defaultRate = defaultEnabled && (!defaultDineInOnly || input.serviceType === 'DINE_IN')
      ? intSetting(settings, 'service_charge_percent', 12)
      : 0;
    const servicePercent = defaultRate;

    const { discountMinor, serviceMinor, totalMinor: totalWithoutDeliveryMinor } = calcTotals(calcLines, d, servicePercent);
    const totalMinor = totalWithoutDeliveryMinor + takeaway.deliveryFeeMinor;
    const cafePaymentMinor = totalWithoutDeliveryMinor;
    const paymentEntries = payments.map((payment) => ({
      ...payment,
      amountMinor: payment.amountMinor ?? cafePaymentMinor,
    }));
    if (cafePaymentMinor > 0 && paymentEntries.some((payment) => !Number.isInteger(payment.amountMinor) || payment.amountMinor <= 0))
      throw new AppError('PAYMENT_INVALID', 'يجب أن يكون مبلغ كل وسيلة دفع أكبر من صفر');
    if (cafePaymentMinor > 0 && paymentEntries.reduce((sum, payment) => sum + payment.amountMinor, 0) !== cafePaymentMinor)
      throw new AppError('PAYMENT_TOTAL_MISMATCH', 'مجموع الدفع للكافيه يجب أن يساوي إجمالي الطلب بدون التوصيل');
    if (cafePaymentMinor === 0 && paymentEntries.some((payment) => payment.amountMinor !== 0))
      throw new AppError('PAYMENT_TOTAL_MISMATCH', 'الطلب المجاني لا يقبل مبلغ دفع للكافيه');

    // رقم الطلب: YYYYMMDD-NNNN لكل يوم
    const day = localDateStr().replace(/-/g, '');
    const seq = get<{ c: number }>(db, 'SELECT COUNT(*) c FROM orders WHERE order_number LIKE ?', `${day}-%`)!.c + 1;
    const orderNumber = `${day}-${String(seq).padStart(4, '0')}`;
    const now = nowIso();
    const tableStartedAt = tableId ? activeTableOrder?.created_at ?? now : null;

    const { id } = run(db, `INSERT INTO orders(order_number,user_id,shift_id,table_id,service_type,
        takeaway_type,delivery_driver_name,delivery_address,customer_name,customer_phone,delivery_fee_minor,status,subtotal_minor,
        discount_type,discount_value,discount_minor,service_rate_percent,service_minor,total_minor,promotion_name,promo_code,note,table_started_at,created_at,completed_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,'COMPLETED',?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      orderNumber, user.id, shift.id, tableId, input.serviceType,
      takeaway.takeawayType, takeaway.deliveryDriverName, takeaway.deliveryAddress, takeaway.customerName, takeaway.customerPhone,
      takeaway.deliveryFeeMinor, subtotalMinor,
      d?.type ?? null, d?.value ?? null, discountMinor, servicePercent, serviceMinor, totalMinor,
      promotion?.promotionName ?? null, promotion?.promoCode ?? null, input.note || null, tableStartedAt, now, now);

    for (const l of lines)
      run(db, `INSERT INTO order_items(order_id,product_id,product_name_snapshot,sku_snapshot,unit_price_minor,quantity,line_discount_minor,line_total_minor,created_at)
               VALUES (?,?,?,?,?,?,?,?,?)`,
        id, l.p.id, l.p.name, l.p.sku, l.p.price_minor, l.qty,
        l.isReward ? lineTotal(l.p.price_minor, l.qty) : 0,
        l.isReward ? 0 : lineTotal(l.p.price_minor, l.qty), now);

    if (cafePaymentMinor > 0) // رسوم التوصيل يدفعها العميل للسائق ولا تُسجل كدفعة للكافيه
      for (const payment of paymentEntries)
        run(db, 'INSERT INTO payments(order_id,method,amount_minor,reference_note,paid_at) VALUES (?,?,?,?,?)',
          id, payment.method, payment.amountMinor, payment.reference || null, now);
    hooks?.afterPayment?.();
    attachSessionPrintsToOrder(db, {
      orderId: id,
      orderNumber,
      activeOrderId: activeTableOrder?.id ?? null,
      sessionId: input.printSessionId ?? null,
      tableStartedAt,
      tableEndedAt: now,
    });

    for (const [pid, q] of need) {
      const cur = get(db, 'SELECT stock_qty FROM products WHERE id=?', pid)!.stock_qty;
      run(db, 'UPDATE products SET stock_qty=?, updated_at=? WHERE id=?', round3(cur - q), now, pid);
      run(db, `INSERT INTO stock_movements(product_id,user_id,order_id,movement_type,quantity_delta,reason,created_at)
               VALUES (?,?,?,'SALE',?,?,?)`, pid, user.id, id, -q, `طلب ${orderNumber}`, now);
    }
    if (tableId) {
      run(db, 'DELETE FROM active_table_orders WHERE table_id = ?', tableId);
    }
    if (input.printSessionId) {
      run(db, 'DELETE FROM kitchen_print_sessions WHERE session_id = ?', input.printSessionId);
    }
    if (d) audit(db, user.id, 'DISCOUNT_APPLIED', 'order', id,
      { type: d.type, value: d.value, amount: discountMinor, promotion: promotion?.promotionName ?? null, code: promotion?.promoCode ?? null });
    audit(db, user.id, 'ORDER_COMPLETED', 'order', id, { orderNumber, total: totalMinor, methods: paymentEntries.map((payment) => payment.method) });
    return id;
  });
  return getReceipt(db, orderId);
}

export function listTakeawayDrafts({ db, user }: Ctx) {
  const ownerId = can(user, 'orders.read.all') ? null : user.id;
  return all(db, `SELECT d.id,d.status,d.created_at,d.updated_at,d.data_json,u.display_name AS cashier
                  FROM takeaway_drafts d JOIN users u ON u.id=d.user_id
                  WHERE (? IS NULL OR d.user_id=?) ORDER BY d.updated_at DESC`,
    ownerId, ownerId).map((draft) => {
    const data = JSON.parse(draft.data_json) as StoredTakeawayDraft;
    return {
      id: draft.id,
      status: draft.status,
      createdAt: draft.created_at,
      updatedAt: draft.updated_at,
      cashier: draft.cashier,
      takeawayType: data.takeawayType,
      customerName: data.customerName ?? '',
      deliveryAddress: data.deliveryAddress ?? '',
      itemCount: data.items.reduce((sum, item) => sum + item.quantity, 0),
    };
  });
}

export function getTakeawayDraft({ db, user }: Ctx, input: { id: number }) {
  const draft = get<{ id: number; user_id: number; status: string; data_json: string }>(
    db, 'SELECT id,user_id,status,data_json FROM takeaway_drafts WHERE id=?', input.id);
  if (!draft) throw new AppError('NOT_FOUND', 'الطلب المعلق غير موجود');
  if (!can(user, 'orders.read.all') && draft.user_id !== user.id)
    throw new AppError('FORBIDDEN', 'غير مسموح');
  const parsed = JSON.parse(draft.data_json) as StoredTakeawayDraft;
  const sessionRow = parsed.printSessionId
    ? get<{ printed_json: string }>(db, 'SELECT printed_json FROM kitchen_print_sessions WHERE session_id=?', parsed.printSessionId)
    : undefined;
  return {
    id: draft.id,
    status: draft.status,
    ...parsed,
    kitchenPrinted: parseKitchenPrinted(sessionRow?.printed_json),
  };
}

export function deleteTakeawayDraft({ db, user }: Ctx, input: { id: number }) {
  const draft = get<{ user_id: number }>(db, 'SELECT user_id FROM takeaway_drafts WHERE id=?', input.id);
  if (!draft) throw new AppError('NOT_FOUND', 'الطلب المعلق غير موجود');
  if (!can(user, 'orders.read.all') && draft.user_id !== user.id)
    throw new AppError('FORBIDDEN', 'غير مسموح');
  run(db, 'DELETE FROM takeaway_drafts WHERE id=?', input.id);
  audit(db, user.id, 'TAKEAWAY_DRAFT_DELETED', 'takeaway_draft', input.id, {});
  return { ok: true };
}

export function saveTakeawayDraft(ctx: Ctx, input: TakeawayDraftInput) {
  const { db, user } = ctx;
  if (input.takeawayType === 'DELIVERY' && !user.isTakeawayOnly)
    throw new AppError('DELIVERY_NOT_ALLOWED', 'اختيار الديليفاري متاح لحسابات التيك أواي فقط');
  if (input.status === 'OUT_FOR_DELIVERY') {
    if (input.takeawayType !== 'DELIVERY')
      throw new AppError('DRAFT_STATUS_INVALID', 'حالة خرج للتوصيل متاحة لطلبات الديليفاري فقط');
    getTakeawayDetails(user, { ...input, serviceType: 'TAKEAWAY' });
  }
  for (const item of input.items)
    if (!get(db, 'SELECT id FROM products WHERE id=? AND is_active=1', item.productId))
      throw new AppError('PRODUCT_UNAVAILABLE', 'يوجد منتج غير متاح للبيع');

  const data: StoredTakeawayDraft = {
    serviceType: 'TAKEAWAY',
    items: input.items,
    takeawayType: input.takeawayType,
    deliveryDriverName: input.deliveryDriverName ?? null,
    deliveryAddress: input.deliveryAddress ?? null,
    customerName: input.customerName ?? null,
    customerPhone: input.customerPhone ?? null,
    deliveryFeeMinor: input.deliveryFeeMinor,
    promoCode: input.promoCode ?? null,
    note: input.note ?? null,
    printSessionId: input.printSessionId ?? null,
  };
  const now = nowIso();
  if (input.id) {
    const existing = get<{ user_id: number }>(db, 'SELECT user_id FROM takeaway_drafts WHERE id=?', input.id);
    if (!existing) throw new AppError('NOT_FOUND', 'الطلب المعلق غير موجود');
    if (existing.user_id !== user.id && !can(user, 'orders.read.all'))
      throw new AppError('FORBIDDEN', 'غير مسموح');
    run(db, 'UPDATE takeaway_drafts SET status=?,data_json=?,updated_at=? WHERE id=?',
      input.status, JSON.stringify(data), now, input.id);
    return { id: input.id, status: input.status };
  }
  const created = run(db, `INSERT INTO takeaway_drafts(user_id,status,data_json,created_at,updated_at)
    VALUES (?,?,?,?,?)`, user.id, input.status, JSON.stringify(data), now, now);
  return { id: created.id, status: input.status };
}

export function completeTakeawayDraft(ctx: Ctx, input: {
  id: number;
  payment: { method: 'CASH' | 'CARD' | 'WALLET' | 'OTHER'; amountMinor: number; reference?: string | null }[];
}) {
  const draft = get<{ user_id: number; data_json: string }>(
    ctx.db, 'SELECT user_id,data_json FROM takeaway_drafts WHERE id=?', input.id);
  if (!draft) throw new AppError('NOT_FOUND', 'الطلب المعلق غير موجود');
  if (draft.user_id !== ctx.user.id && !can(ctx.user, 'orders.read.all'))
    throw new AppError('FORBIDDEN', 'غير مسموح');
  const data = JSON.parse(draft.data_json) as StoredTakeawayDraft;
  return completeOrder(ctx, { ...data, serviceType: 'TAKEAWAY', payment: input.payment }, {
    afterPayment: () => {
      const deleted = run(ctx.db, 'DELETE FROM takeaway_drafts WHERE id=? AND user_id=?', input.id, draft.user_id);
      if (!deleted.changes) throw new AppError('NOT_FOUND', 'الطلب المعلق لم يعد متاحًا');
    },
  });
}

export function previewOrder(ctx: Ctx, input: Omit<CompleteInput, 'payment'> & { isKitchen?: boolean }): ReceiptData {
  const { db, user } = ctx;
  const s = getSettings(db);
  const takeaway = getTakeawayDetails(user, input);
  if (input.serviceType === 'DINE_IN' && !input.tableId)
    throw new AppError('TABLE_REQUIRED', 'اختر الطاولة للطلب الداخلي');

  let lines = input.items.map((it) => {
    const p = get(db, 'SELECT * FROM products WHERE id=? AND is_active=1', it.productId);
    if (!p) throw new AppError('PRODUCT_UNAVAILABLE', 'منتج غير متاح للبيع');
    return { p, qty: round3(it.quantity), isReward: false };
  });

  const promotion = evaluatePromotion(db, input.items, input.promoCode);
  for (const reward of promotion?.rewards ?? (promotion?.reward ? [promotion.reward] : [])) {
    const gift = get(db, 'SELECT * FROM products WHERE id=? AND is_active=1', reward.productId);
    if (!gift) throw new AppError('PRODUCT_UNAVAILABLE', 'المنتج المجاني غير متاح للبيع');
    lines = [...lines, { p: gift, qty: reward.quantity, isReward: true }];
  }

  const calcLines = lines.map((l) => ({ unitPriceMinor: l.p.price_minor, quantity: l.qty }));
  const d = promotion
    ? { type: 'FIXED' as const, value: promotion.discountMinor }
    : null;

  const defaultEnabled = s.service_charge_enabled !== '0';
  const defaultDineInOnly = s.service_charge_dine_in_only === '1';
  const defaultRate = defaultEnabled && (!defaultDineInOnly || input.serviceType === 'DINE_IN')
    ? intSetting(s, 'service_charge_percent', 12)
    : 0;
  const servicePercent = defaultRate;

  const totals = calcTotals(calcLines, d, servicePercent);
  const totalMinor = totals.totalMinor + takeaway.deliveryFeeMinor;
  const tableName = input.tableId
    ? get(db, 'SELECT table_name FROM cafe_tables WHERE id=?', input.tableId)?.table_name ?? null
    : null;
  const items = lines.map((l) => ({
    product_name_snapshot: l.p.name,
    unit_price_minor: l.isReward ? 0 : l.p.price_minor,
    quantity: l.qty,
    line_total_minor: l.isReward ? 0 : l.p.price_minor * l.qty,
  }));
  return {
    isPreview: true,
    isKitchen: input.isKitchen === true,
    order: {
      id: 0,
      order_number: 'معاينة',
      service_type: input.serviceType,
      takeaway_type: takeaway.takeawayType,
      delivery_driver_name: takeaway.deliveryDriverName,
      delivery_address: takeaway.deliveryAddress,
      customer_name: takeaway.customerName,
      customer_phone: takeaway.customerPhone,
      delivery_fee_minor: takeaway.deliveryFeeMinor,
      status: 'COMPLETED',
      subtotal_minor: totals.subtotalMinor,
      discount_type: d?.type ?? null,
      discount_value: d?.value ?? null,
      discount_minor: totals.discountMinor,
      promotion_name: promotion?.promotionName ?? null,
      promo_code: promotion?.promoCode ?? null,
      service_rate_percent: servicePercent,
      service_minor: totals.serviceMinor,
      total_minor: totalMinor,
      note: input.note ?? null,
      created_at: nowIso(),
      void_reason: null,
      cashier: user.displayName,
      table_name: tableName,
    },
    items,
    payment: null,
    shop: {
      name: s.cafe_name,
      header: s.receipt_header,
      footer: s.receipt_footer,
      currency: s.currency,
      paperWidthMm: intSetting(s, 'paper_width_mm', 70),
      showLogo: s.receipt_show_logo !== '0',
    },
  };
}

function readKitchenPrintedMap(db: DB, input: {
  serviceType: 'DINE_IN' | 'TAKEAWAY';
  tableId?: number | null;
  printSessionId?: string | null;
}): Record<number, number> {
  if (input.serviceType === 'DINE_IN' && input.tableId) {
    const ato = get<{ kitchen_printed_json: string }>(
      db, 'SELECT kitchen_printed_json FROM active_table_orders WHERE table_id=?', input.tableId);
    if (ato) return parseKitchenPrinted(ato.kitchen_printed_json);
  }
  if (input.printSessionId) {
    const row = get<{ printed_json: string }>(
      db, 'SELECT printed_json FROM kitchen_print_sessions WHERE session_id=?', input.printSessionId);
    if (row) return parseKitchenPrinted(row.printed_json);
  }
  return {};
}

function writeKitchenPrintedMap(db: DB, input: {
  serviceType: 'DINE_IN' | 'TAKEAWAY';
  tableId?: number | null;
  printSessionId?: string | null;
}, map: Record<number, number>) {
  const serialized = JSON.stringify(map);
  if (input.serviceType === 'DINE_IN' && input.tableId) {
    const r = run(db, 'UPDATE active_table_orders SET kitchen_printed_json=? WHERE table_id=?', serialized, input.tableId);
    if (r.changes > 0) return;
  }
  if (input.printSessionId) {
    run(db, `INSERT INTO kitchen_print_sessions(session_id, printed_json, updated_at) VALUES (?,?,?)
             ON CONFLICT(session_id) DO UPDATE SET printed_json=excluded.printed_json, updated_at=excluded.updated_at`,
      input.printSessionId, serialized, nowIso());
  }
}

export function getKitchenPrintState({ db }: Ctx, input: {
  serviceType: 'DINE_IN' | 'TAKEAWAY';
  tableId?: number | null;
  printSessionId?: string | null;
}): Record<number, number> {
  return readKitchenPrintedMap(db, input);
}

export async function printKitchenOrder(
  ctx: Ctx,
  input: Omit<CompleteInput, 'payment'> & { isKitchen?: boolean },
  printFn: (receipt: ReceiptData) => Promise<{ ok: boolean; reason?: string }>,
): Promise<{ ok: boolean; reason?: string }> {
  const { db } = ctx;
  const baseReceipt = previewOrder(ctx, { ...input, isKitchen: true });

  // إعادة تحميل الأصناف مع بيانات المطبخ، وتجميع الكميات لكل منتج (بما فيها الهدية المجانية)
  type AggregatedLine = {
    productId: number;
    name: string;
    priceMinor: number;
    hasPaidQty: boolean;
    totalQty: number;
    kitchenId: number | null;
    kitchenName: string | null;
    kitchenSortOrder: number;
  };
  const agg = new Map<number, AggregatedLine>();
  const addAgg = (productId: number, qty: number, isReward: boolean) => {
    const p = get<any>(db, `SELECT p.id, p.name, p.price_minor, p.kitchen_id,
                                   k.name AS kitchen_name, COALESCE(k.sort_order, 9999) AS kitchen_sort_order
                            FROM products p
                            LEFT JOIN kitchens k ON k.id = p.kitchen_id
                            WHERE p.id=? AND p.is_active=1`, productId);
    if (!p) throw new AppError('PRODUCT_UNAVAILABLE', 'منتج غير متاح للبيع');
    const existing = agg.get(p.id);
    if (existing) {
      existing.totalQty = round3(existing.totalQty + qty);
      if (!isReward) existing.hasPaidQty = true;
    } else {
      agg.set(p.id, {
        productId: p.id,
        name: p.name,
        priceMinor: p.price_minor,
        hasPaidQty: !isReward,
        totalQty: round3(qty),
        kitchenId: p.kitchen_id ?? null,
        kitchenName: p.kitchen_name ?? null,
        kitchenSortOrder: p.kitchen_sort_order ?? 9999,
      });
    }
  };

  for (const it of input.items) addAgg(it.productId, round3(it.quantity), false);
  const promotion = evaluatePromotion(db, input.items, input.promoCode);
  for (const reward of promotion?.rewards ?? (promotion?.reward ? [promotion.reward] : []))
    addAgg(reward.productId, round3(reward.quantity), true);

  const trackState = Boolean((input.serviceType === 'DINE_IN' && input.tableId) || input.printSessionId);
  const printedMap = trackState ? readKitchenPrintedMap(db, input) : {};

  // حساب الفارق (المضاف حديثاً أو مقدار الزيادة فقط)
  const deltaLines: (AggregatedLine & { deltaQty: number })[] = [];
  for (const line of agg.values()) {
    const already = printedMap[line.productId] ?? 0;
    const delta = round3(line.totalQty - already);
    if (delta > 0) deltaLines.push({ ...line, deltaQty: delta });
  }

  if (!deltaLines.length) {
    return { ok: false, reason: 'تمت طباعة جميع الأصناف للشيف بالفعل' };
  }

  // تجميع الأصناف حسب المطبخ بحيث تصدر ورقة مستقلة لكل مطبخ
  const groups = new Map<number, {
    kitchenId: number | null;
    kitchenName: string | null;
    sortOrder: number;
    items: (AggregatedLine & { deltaQty: number })[];
  }>();
  for (const line of deltaLines) {
    const key = line.kitchenId ?? 0;
    const g = groups.get(key);
    if (g) {
      g.items.push(line);
    } else {
      groups.set(key, {
        kitchenId: line.kitchenId,
        kitchenName: line.kitchenName,
        sortOrder: line.kitchenSortOrder,
        items: [line],
      });
    }
  }

  const orderedGroups = [...groups.values()].sort((a, b) => {
    const aNull = a.kitchenId == null ? 1 : 0;
    const bNull = b.kitchenId == null ? 1 : 0;
    if (aNull !== bNull) return aNull - bNull;
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    return (a.kitchenName ?? '').localeCompare(b.kitchenName ?? '', 'ar');
  });

  for (const group of orderedGroups) {
    const kitchenReceipt: ReceiptData = {
      ...baseReceipt,
      isKitchen: true,
      kitchenName: group.kitchenName,
      items: group.items.map((item) => ({
        product_name_snapshot: item.name,
        unit_price_minor: item.hasPaidQty ? item.priceMinor : 0,
        quantity: item.deltaQty,
        line_total_minor: item.hasPaidQty ? item.priceMinor * item.deltaQty : 0,
      })),
    };
    const result = await printFn(kitchenReceipt);
    recordPrintEvent(ctx, {
      receipt: kitchenReceipt,
      printType: 'KITCHEN',
      result,
      tableId: input.tableId,
      sessionId: input.printSessionId,
    });
    if (!result.ok) {
      return result;
    }
    if (trackState) {
      for (const item of group.items) {
        printedMap[item.productId] = round3((printedMap[item.productId] ?? 0) + item.deltaQty);
      }
      writeKitchenPrintedMap(db, input, printedMap);
    }
  }

  return { ok: true };
}

export function getReceipt(db: DB, orderId: number): ReceiptData {
  const o = get(db, `SELECT o.*, u.display_name AS cashier, t.table_name FROM orders o
                     JOIN users u ON u.id = o.user_id LEFT JOIN cafe_tables t ON t.id = o.table_id WHERE o.id = ?`, orderId);
  if (!o) throw new AppError('NOT_FOUND', 'الطلب غير موجود');
  const items = all(db, `SELECT product_name_snapshot, unit_price_minor, quantity, line_total_minor FROM order_items WHERE order_id = ? ORDER BY id`, orderId);
  const payment = all<{ method: string; amount_minor: number }>(db, 'SELECT method, amount_minor FROM payments WHERE order_id = ? ORDER BY id', orderId);
  const s = getSettings(db);
  return {
    order: o, items, payment: payment.length ? payment : null,
    shop: { name: s.cafe_name, header: s.receipt_header, footer: s.receipt_footer, currency: s.currency, paperWidthMm: intSetting(s, 'paper_width_mm', 70), showLogo: s.receipt_show_logo !== '0' },
  };
}

export function listOrders({ db, user }: Ctx, i: { from: string; to: string; status?: 'COMPLETED' | 'VOIDED'; serviceFilter?: ServiceFilter; search?: string; limit?: number }) {
  const [a, b] = dayRange(i.from, i.to);
  const mine = can(user, 'orders.read.all') ? null : user.id;
  const q = i.search?.trim() ? `%${i.search.trim()}%` : null;
  const sf = i.serviceFilter ?? 'ALL';
  const serviceClause = sf === 'DINE_IN'
    ? ` AND o.service_type = 'DINE_IN'`
    : sf === 'TAKEAWAY'
      ? ` AND o.service_type = 'TAKEAWAY' AND (o.takeaway_type IS NULL OR o.takeaway_type = 'PICKUP')`
      : sf === 'DELIVERY'
        ? ` AND o.service_type = 'TAKEAWAY' AND o.takeaway_type = 'DELIVERY'`
        : '';
  return all(db, `SELECT o.id, o.order_number, o.service_type, o.takeaway_type, o.status, o.total_minor, o.discount_minor,
                         o.promotion_name, o.promo_code, o.discount_type, o.discount_value, o.created_at,
                         u.display_name AS cashier, t.table_name, p.method
                  FROM orders o JOIN users u ON u.id = o.user_id LEFT JOIN cafe_tables t ON t.id = o.table_id
                  LEFT JOIN (SELECT order_id, GROUP_CONCAT(DISTINCT method) AS method FROM payments GROUP BY order_id) p ON p.order_id = o.id
                  WHERE o.created_at >= ? AND o.created_at < ? AND (? IS NULL OR o.status = ?)
                    AND (? IS NULL OR o.order_number LIKE ?) AND (? IS NULL OR o.user_id = ?)
                    AND (? = 0 OR o.service_type = 'TAKEAWAY')${serviceClause}
                  ORDER BY o.id DESC LIMIT ?`,
    a, b, i.status ?? null, i.status ?? null, q, q, mine, mine, user.isTakeawayOnly ? 1 : 0, i.limit ?? 300);
}

export function getOrder({ db, user }: Ctx, i: { id: number }) {
  const r = getReceipt(db, i.id);
  const ownerId = get<{ user_id: number; service_type: string }>(db, 'SELECT user_id,service_type FROM orders WHERE id=?', i.id);
  if ((user.isTakeawayOnly && ownerId?.service_type !== 'TAKEAWAY') ||
      (!can(user, 'orders.read.all') && ownerId?.user_id !== user.id))
    throw new AppError('FORBIDDEN', 'غير مسموح');
  return r;
}

/**
 * إلغاء طلب (FR-ORD-10): السبب إجباري، المخزون يرجع مرة واحدة فقط.
 * الاسترداد النقدي: لو الوردية الأصلية ما زالت مفتوحة يُستبعد الطلب تلقائيًا من مبيعاتها النقدية.
 * لو كانت مغلقة نسجّل CASH_OUT في وردية المستخدم الحالية (لا نعدّل تاريخ وردية مغلقة).
 */
export function voidOrder({ db, user }: Ctx, i: { orderId: number; reason: string }) {
  return tx(db, () => {
    const o = get(db, 'SELECT * FROM orders WHERE id = ?', i.orderId);
    if (!o) throw new AppError('NOT_FOUND', 'الطلب غير موجود');
    if (user.isTakeawayOnly && o.service_type !== 'TAKEAWAY')
      throw new AppError('TAKEAWAY_ONLY', 'هذا الدور مخصص لطلبات التيك أواي فقط');
    if (o.status !== 'COMPLETED') throw new AppError('ALREADY_VOIDED', 'الطلب ملغي بالفعل');
    const now = nowIso();
    const cashPayment = get<{ amount_minor: number }>(db,
      "SELECT COALESCE(SUM(amount_minor), 0) AS amount_minor FROM payments WHERE order_id = ? AND method = 'CASH'", o.id);
    if (cashPayment && cashPayment.amount_minor > 0) {
      const origin = get(db, 'SELECT status FROM shifts WHERE id = ?', o.shift_id)!;
      if (origin.status === 'CLOSED') {
        const mine = openShiftOf(db, user.id);
        if (!mine) throw new AppError('NO_OPEN_SHIFT', 'الطلب من وردية مغلقة. افتح وردية أولاً لتسجيل المرتجع النقدي');
        run(db, `INSERT INTO cash_transactions(shift_id,user_id,type,amount_minor,reason,created_at) VALUES (?,?,'CASH_OUT',?,?,?)`,
          mine.id, user.id, cashPayment.amount_minor, `مرتجع طلب ${o.order_number}`, now);
      }
    }
    run(db, `UPDATE orders SET status='VOIDED', voided_at=?, voided_by_user_id=?, void_reason=? WHERE id=?`, now, user.id, i.reason, o.id);
    for (const it of all(db, 'SELECT product_id, SUM(quantity) q FROM order_items WHERE order_id=? AND product_id IS NOT NULL GROUP BY product_id', o.id)) {
      const cur = get(db, 'SELECT stock_qty FROM products WHERE id=?', it.product_id)!.stock_qty;
      run(db, 'UPDATE products SET stock_qty=?, updated_at=? WHERE id=?', round3(cur + it.q), now, it.product_id);
      run(db, `INSERT INTO stock_movements(product_id,user_id,order_id,movement_type,quantity_delta,reason,created_at)
               VALUES (?,?,?,'VOID_RESTOCK',?,?,?)`, it.product_id, user.id, o.id, it.q, `إلغاء طلب ${o.order_number}`, now);
    }
    audit(db, user.id, 'ORDER_VOIDED', 'order', o.id, { orderNumber: o.order_number, total: o.total_minor }, i.reason);
    return getReceipt(db, o.id);
  });
}
