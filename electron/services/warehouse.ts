import { all, get, run, tx } from '../db/connection';
import { AppError, mapDbError, nowIso } from '../util';
import { round3 } from '../../shared/calc';
import { audit } from './audit';
import type { Ctx } from './ctx';

export function listItems({ db }: Ctx) {
  return all(db, 'SELECT * FROM warehouse_items ORDER BY name COLLATE NOCASE');
}

export function createItem({ db, user }: Ctx, input: { name: string; unit: string }) {
  const timestamp = nowIso();
  try {
    const result = run(db, 'INSERT INTO warehouse_items(name,unit,created_at,updated_at) VALUES (?,?,?,?)',
      input.name, input.unit, timestamp, timestamp);
    audit(db, user.id, 'WAREHOUSE_ITEM_CREATED', 'warehouse_item', result.id, { name: input.name, unit: input.unit });
    return { id: result.id };
  } catch (e) {
    mapDbError(e, 'اسم المادة موجود بالفعل');
  }
}

export function adjustItem({ db, user }: Ctx, input: {
  itemId: number; type: 'STOCK_IN' | 'STOCK_OUT' | 'ADJUSTMENT'; quantity: number; reason: string;
}) {
  return tx(db, () => {
    const item = get(db, 'SELECT id, name, unit, stock_qty FROM warehouse_items WHERE id=?', input.itemId);
    if (!item) throw new AppError('NOT_FOUND', 'المادة غير موجودة في المخزن');

    const quantity = round3(input.quantity);
    const delta = input.type === 'STOCK_IN' ? quantity
      : input.type === 'STOCK_OUT' ? -quantity
      : round3(quantity - item.stock_qty);
    if (delta === 0) throw new AppError('NO_CHANGE', 'لا يوجد تغيير في الكمية');
    const next = round3(item.stock_qty + delta);
    if (next < 0) throw new AppError('INSUFFICIENT_STOCK', `الرصيد لا يكفي (المتاح ${item.stock_qty} ${item.unit})`);

    const timestamp = nowIso();
    run(db, 'UPDATE warehouse_items SET stock_qty=?, updated_at=? WHERE id=?', next, timestamp, item.id);
    run(db, `INSERT INTO warehouse_movements(item_id,user_id,movement_type,quantity_delta,quantity_after,reason,created_at)
             VALUES (?,?,?,?,?,?,?)`,
      item.id, user.id, input.type, delta, next, input.reason, timestamp);
    audit(db, user.id, 'WAREHOUSE_STOCK_ADJUSTED', 'warehouse_item', item.id,
      { type: input.type, delta, from: item.stock_qty, to: next }, input.reason);
    return { stockQty: next };
  });
}

export function listMovements({ db }: Ctx, input: { itemId?: number; limit?: number }) {
  return all(db, `SELECT m.*, i.name AS item_name, i.unit, u.display_name AS user_name
    FROM warehouse_movements m
    JOIN warehouse_items i ON i.id=m.item_id
    JOIN users u ON u.id=m.user_id
    WHERE (? IS NULL OR m.item_id=?)
    ORDER BY m.id DESC LIMIT ?`, input.itemId ?? null, input.itemId ?? null, input.limit ?? 300);
}
