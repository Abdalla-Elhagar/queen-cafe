import { all, get, run, tx } from '../db/connection';
import { AppError, nowIso } from '../util';
import { audit } from './audit';
import type { Ctx } from './ctx';
import { getSettings, intSetting } from './settings';
import { percentOf, round3 } from '../../shared/calc';
import type { ActiveTableOrder, ActiveTableOrderItem, TableWithOrder } from '../../shared/types';
import { closeTablePrintSession } from './printEvents';

export function parseKitchenPrinted(json: string | null | undefined): Record<number, number> {
  if (!json) return {};
  try {
    const raw = JSON.parse(json) as Record<string, unknown>;
    const out: Record<number, number> = {};
    for (const [k, v] of Object.entries(raw)) {
      const id = Number(k);
      const qty = typeof v === 'number' ? round3(v) : 0;
      if (Number.isInteger(id) && id > 0 && qty > 0) out[id] = qty;
    }
    return out;
  } catch {
    return {};
  }
}

export function listTablesWithActiveOrders({ db }: Ctx, i: { floorId?: number | null }): TableWithOrder[] {
  const settings = getSettings(db);
  const defaultEnabled = settings.service_charge_enabled !== '0';
  const defaultRate = defaultEnabled ? intSetting(settings, 'service_charge_percent', 12) : 0;

  const rows = all<any>(db, `
    SELECT t.id, t.table_name, t.floor_id, f.name AS floor_name, t.area, t.capacity, t.is_active,
           ato.id AS active_order_id, ato.user_id AS order_user_id, ato.note AS order_note,
           ato.promo_code, ato.created_at AS order_created_at,
           u.display_name AS order_cashier_name
    FROM cafe_tables t
    LEFT JOIN floors f ON f.id = t.floor_id
    LEFT JOIN active_table_orders ato ON ato.table_id = t.id
    LEFT JOIN users u ON u.id = ato.user_id
    WHERE t.is_active = 1
      AND (? IS NULL OR t.floor_id = ?)
    ORDER BY COALESCE(f.sort_order, 9999), LENGTH(t.table_name), t.table_name
  `, i.floorId ?? null, i.floorId ?? null);

  const activeOrderIds = rows.filter((r) => r.active_order_id).map((r) => r.active_order_id);
  const itemsByOrder = new Map<number, ActiveTableOrderItem[]>();

  if (activeOrderIds.length > 0) {
    const placeholders = activeOrderIds.map(() => '?').join(',');
    const items = all<any>(db, `
      SELECT i.id, i.active_order_id, i.product_id, i.quantity, i.note,
             p.name AS product_name, p.price_minor, p.stock_qty
      FROM active_table_order_items i
      JOIN products p ON p.id = i.product_id
      WHERE i.active_order_id IN (${placeholders})
      ORDER BY i.id
    `, ...activeOrderIds);

    for (const item of items) {
      if (!itemsByOrder.has(item.active_order_id)) {
        itemsByOrder.set(item.active_order_id, []);
      }
      itemsByOrder.get(item.active_order_id)!.push({
        id: item.id,
        productId: item.product_id,
        productName: item.product_name,
        unitPriceMinor: item.price_minor,
        quantity: item.quantity,
        stockQty: item.stock_qty,
        note: item.note,
        lineTotalMinor: Math.round(item.price_minor * item.quantity),
      });
    }
  }

  return rows.map((r): TableWithOrder => {
    if (!r.active_order_id) {
      return {
        id: r.id,
        tableName: r.table_name,
        floorId: r.floor_id,
        floorName: r.floor_name || r.area || null,
        area: r.area,
        capacity: r.capacity,
        isActive: r.is_active === 1,
        activeOrder: null,
      };
    }

    const orderItems = itemsByOrder.get(r.active_order_id) || [];
    const subtotalMinor = orderItems.reduce((acc, it) => acc + it.lineTotalMinor, 0);
    const serviceMinor = defaultRate > 0 ? percentOf(subtotalMinor, defaultRate) : 0;
    const totalMinor = subtotalMinor + serviceMinor;

    return {
      id: r.id,
      tableName: r.table_name,
      floorId: r.floor_id,
      floorName: r.floor_name || r.area || null,
      area: r.area,
      capacity: r.capacity,
      isActive: r.is_active === 1,
      activeOrder: {
        id: r.active_order_id,
        tableId: r.id,
        userId: r.order_user_id,
        cashierName: r.order_cashier_name,
        note: r.order_note,
        promoCode: r.promo_code,
        subtotalMinor,
        serviceMinor,
        totalMinor,
        itemCount: orderItems.reduce((acc, it) => acc + it.quantity, 0),
        items: orderItems,
        createdAt: r.order_created_at,
      },
    };
  });
}

export function getTableOrder({ db }: Ctx, i: { tableId: number }): ActiveTableOrder | null {
  const settings = getSettings(db);
  const defaultEnabled = settings.service_charge_enabled !== '0';
  const defaultRate = defaultEnabled ? intSetting(settings, 'service_charge_percent', 12) : 0;

  const ato = get<any>(db, `
    SELECT ato.*, u.display_name AS order_cashier_name
    FROM active_table_orders ato
    LEFT JOIN users u ON u.id = ato.user_id
    WHERE ato.table_id = ?
  `, i.tableId);

  if (!ato) return null;

  const items = all<any>(db, `
    SELECT i.id, i.product_id, i.quantity, i.note,
           p.name AS product_name, p.price_minor, p.stock_qty
    FROM active_table_order_items i
    JOIN products p ON p.id = i.product_id
    WHERE i.active_order_id = ?
    ORDER BY i.id
  `, ato.id).map((item): ActiveTableOrderItem => ({
    id: item.id,
    productId: item.product_id,
    productName: item.product_name,
    unitPriceMinor: item.price_minor,
    quantity: item.quantity,
    stockQty: item.stock_qty,
    note: item.note,
    lineTotalMinor: Math.round(item.price_minor * item.quantity),
  }));

  const subtotalMinor = items.reduce((acc, it) => acc + it.lineTotalMinor, 0);
  const serviceMinor = defaultRate > 0 ? percentOf(subtotalMinor, defaultRate) : 0;
  const totalMinor = subtotalMinor + serviceMinor;

  return {
    id: ato.id,
    tableId: ato.table_id,
    userId: ato.user_id,
    cashierName: ato.order_cashier_name,
    note: ato.note,
    promoCode: ato.promo_code ?? null,
    subtotalMinor,
    serviceMinor,
    totalMinor,
    itemCount: items.reduce((acc, it) => acc + it.quantity, 0),
    items,
    kitchenPrinted: parseKitchenPrinted(ato.kitchen_printed_json),
    createdAt: ato.created_at,
  };
}

export interface SaveTableOrderInput {
  tableId: number;
  items: { productId: number; quantity: number; note?: string | null }[];
  promoCode?: string | null;
  note?: string | null;
}

export function saveTableOrder({ db, user }: Ctx, i: SaveTableOrderInput) {
  const table = get<any>(db, 'SELECT id, is_active FROM cafe_tables WHERE id=?', i.tableId);
  if (!table || !table.is_active) throw new AppError('TABLE_NOT_FOUND', 'الطاولة غير موجودة أو غير نشطة');

  return tx(db, () => {
    const existing = get<any>(db, 'SELECT id, promo_code FROM active_table_orders WHERE table_id=?', i.tableId);
    const now = nowIso();

    // إذا كانت السلة فارغة، نقوم بإلغاء/حذف طلب الطاولة
    if (!i.items || i.items.length === 0) {
      if (existing) {
        closeTablePrintSession(db, existing.id, now);
        run(db, 'DELETE FROM active_table_orders WHERE id=?', existing.id);
        audit(db, user.id, 'TABLE_ORDER_CLEARED', 'table', i.tableId, {});
      }
      return null;
    }

    let orderId: number;
    if (existing) {
      orderId = existing.id;
      run(db, `UPDATE active_table_orders
               SET user_id=?, note=?, discount_type=NULL, discount_value=NULL, service_rate_percent=NULL, promo_code=?, updated_at=?
               WHERE id=?`,
        user.id, i.note || null, i.promoCode !== undefined ? i.promoCode : existing.promo_code, now, orderId);
      run(db, 'DELETE FROM active_table_order_items WHERE active_order_id=?', orderId);
    } else {
      const res = run(db, `INSERT INTO active_table_orders(table_id, user_id, note, discount_type, discount_value, service_rate_percent, promo_code, created_at, updated_at)
                           VALUES (?,?,?,?,?,?,?,?,?)`,
        i.tableId, user.id, i.note || null, null, null, null, i.promoCode ?? null, now, now);
      orderId = res.id;
    }

    for (const it of i.items) {
      if (it.quantity > 0) {
        run(db, `INSERT INTO active_table_order_items(active_order_id, product_id, quantity, note, created_at)
                 VALUES (?,?,?,?,?)`,
          orderId, it.productId, it.quantity, it.note || null, now);
      }
    }

    audit(db, user.id, 'TABLE_ORDER_SAVED', 'table', i.tableId, { itemsCount: i.items.length, promoCode: i.promoCode ?? null });
    return getTableOrder({ db, user } as Ctx, { tableId: i.tableId });
  });
}

export function clearTableOrder({ db, user }: Ctx, i: { tableId: number }) {
  const existing = get<any>(db, 'SELECT id FROM active_table_orders WHERE table_id=?', i.tableId);
  if (!existing) return { ok: true };

  closeTablePrintSession(db, existing.id, nowIso());
  run(db, 'DELETE FROM active_table_orders WHERE id=?', existing.id);
  audit(db, user.id, 'TABLE_ORDER_CLEARED', 'table', i.tableId, {});
  return { ok: true };
}

export interface TransferTableOrderInput {
  fromTableId: number;
  toTableId: number;
  merge?: boolean;
}

export function transferTableOrder({ db, user }: Ctx, i: TransferTableOrderInput) {
  if (i.fromTableId === i.toTableId) {
    throw new AppError('SAME_TABLE', 'لا يمكن نقل الطلب إلى نفس الطاولة');
  }

  const fromTable = get<any>(db, 'SELECT * FROM cafe_tables WHERE id=?', i.fromTableId);
  if (!fromTable) throw new AppError('NOT_FOUND', 'طاولة المصدر غير موجودة');

  const toTable = get<any>(db, 'SELECT * FROM cafe_tables WHERE id=? AND is_active=1', i.toTableId);
  if (!toTable) throw new AppError('NOT_FOUND', 'طاولة الوجهة غير موجودة أو غير نشطة');

  return tx(db, () => {
    const fromOrder = get<any>(db, 'SELECT * FROM active_table_orders WHERE table_id=?', i.fromTableId);
    if (!fromOrder) throw new AppError('NO_ACTIVE_ORDER', 'لا يوجد طلب جاري على طاولة المصدر');

    const toOrder = get<any>(db, 'SELECT * FROM active_table_orders WHERE table_id=?', i.toTableId);
    const now = nowIso();

    if (!toOrder) {
      // الطاولة المستهدفة فارغة: نقل مباشر فوري
      run(db, 'UPDATE active_table_orders SET table_id=?, updated_at=? WHERE id=?', i.toTableId, now, fromOrder.id);
      audit(db, user.id, 'TABLE_ORDER_TRANSFERRED', 'table', i.toTableId, {
        fromTableId: i.fromTableId,
        toTableId: i.toTableId,
        fromTableName: fromTable.table_name,
        toTableName: toTable.table_name,
        merged: false,
      });
      return { ok: true, merged: false, toTableId: i.toTableId };
    }

    // الطاولة المستهدفة بها طلب بالفعل
    if (!i.merge) {
      throw new AppError('TARGET_TABLE_OCCUPIED', `طاولة «${toTable.table_name}» مشغولة بالفعل بطلب آخر. يرجى اختيار طاولة فارغة أو تفعيل خيار الدمج.`);
    }

    // الدمج: دمج الأصناف من طاولة المصدر إلى طاولة الوجهة
    if (fromOrder.promo_code && toOrder.promo_code &&
        fromOrder.promo_code.toUpperCase() !== toOrder.promo_code.toUpperCase())
      throw new AppError('PROMO_CODE_CONFLICT', 'لا يمكن دمج طلبين بكودي عرض مختلفين؛ أزل أحد الكودين أولاً');
    if (fromOrder.promo_code && !toOrder.promo_code)
      run(db, 'UPDATE active_table_orders SET promo_code=? WHERE id=?', fromOrder.promo_code, toOrder.id);
    const fromItems = all<any>(db, 'SELECT * FROM active_table_order_items WHERE active_order_id=?', fromOrder.id);
    const mergedPrinted = parseKitchenPrinted(toOrder.kitchen_printed_json);
    for (const [pidStr, qty] of Object.entries(parseKitchenPrinted(fromOrder.kitchen_printed_json))) {
      const pid = Number(pidStr);
      mergedPrinted[pid] = round3((mergedPrinted[pid] ?? 0) + qty);
    }
    run(db, 'UPDATE active_table_orders SET kitchen_printed_json=? WHERE id=?', JSON.stringify(mergedPrinted), toOrder.id);
    run(db, 'UPDATE print_events SET active_order_id=? WHERE active_order_id=? AND table_ended_at IS NULL',
      toOrder.id, fromOrder.id);
    for (const fit of fromItems) {
      const existingItem = get<any>(db, 'SELECT id, quantity FROM active_table_order_items WHERE active_order_id=? AND product_id=?', toOrder.id, fit.product_id);
      if (existingItem) {
        run(db, 'UPDATE active_table_order_items SET quantity = quantity + ? WHERE id=?', fit.quantity, existingItem.id);
      } else {
        run(db, `INSERT INTO active_table_order_items(active_order_id, product_id, quantity, note, created_at)
                 VALUES (?,?,?,?,?)`,
          toOrder.id, fit.product_id, fit.quantity, fit.note, now);
      }
    }

    // حذف طلب المصدر بعد دمج أصنافه
    run(db, 'DELETE FROM active_table_orders WHERE id=?', fromOrder.id);
    run(db, 'UPDATE active_table_orders SET updated_at=? WHERE id=?', now, toOrder.id);

    audit(db, user.id, 'TABLE_ORDER_TRANSFERRED', 'table', i.toTableId, {
      fromTableId: i.fromTableId,
      toTableId: i.toTableId,
      fromTableName: fromTable.table_name,
      toTableName: toTable.table_name,
      merged: true,
    });

    return { ok: true, merged: true, toTableId: i.toTableId };
  });
}
