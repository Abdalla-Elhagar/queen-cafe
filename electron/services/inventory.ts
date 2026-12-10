import { all, get, run, tx } from '../db/connection';
import { AppError, nowIso } from '../util';
import { round3 } from '../../shared/calc';
import { audit } from './audit';
import { getSettings } from './settings';
import type { Ctx } from './ctx';

export interface AdjustInput { productId: number; type: 'STOCK_IN' | 'STOCK_OUT' | 'ADJUSTMENT'; quantity: number; reason: string }

/** STOCK_IN: زيادة. STOCK_OUT: نقص. ADJUSTMENT: ضبط الرصيد إلى الكمية المعدودة. */
export function adjustStock({ db, user }: Ctx, i: AdjustInput) {
  return tx(db, () => {
    const p = get(db, 'SELECT id, name, stock_qty FROM products WHERE id=?', i.productId);
    if (!p) throw new AppError('NOT_FOUND', 'المنتج غير موجود');
    const allowNegative = getSettings(db).allow_negative_stock === '1';
    let delta: number;
    if (i.type === 'STOCK_IN') delta = round3(i.quantity);
    else if (i.type === 'STOCK_OUT') delta = -round3(i.quantity);
    else delta = round3(i.quantity - p.stock_qty);
    if (delta === 0) throw new AppError('NO_CHANGE', 'لا يوجد تغيير في الكمية');
    const next = round3(p.stock_qty + delta);
    if (next < 0 && !allowNegative) throw new AppError('INSUFFICIENT_STOCK', `الرصيد لا يكفي (المتاح ${p.stock_qty})`);
    run(db, 'UPDATE products SET stock_qty=?, updated_at=? WHERE id=?', next, nowIso(), p.id);
    run(db, `INSERT INTO stock_movements(product_id,user_id,movement_type,quantity_delta,reason,created_at) VALUES (?,?,?,?,?,?)`,
      p.id, user.id, i.type, delta, i.reason, nowIso());
    audit(db, user.id, 'STOCK_ADJUSTED', 'product', p.id, { type: i.type, delta, from: p.stock_qty, to: next }, i.reason);
    return { stockQty: next };
  });
}

export const listMovements = ({ db }: Ctx, i: { productId?: number; limit?: number }) =>
  all(db, `SELECT m.*, p.name AS product_name, u.display_name AS user_name, o.order_number
           FROM stock_movements m JOIN products p ON p.id = m.product_id JOIN users u ON u.id = m.user_id
           LEFT JOIN orders o ON o.id = m.order_id WHERE (? IS NULL OR m.product_id = ?)
           ORDER BY m.id DESC LIMIT ?`, i.productId ?? null, i.productId ?? null, i.limit ?? 200);

export const lowStock = ({ db }: Ctx) =>
  all(db, `SELECT id, name, sku, stock_qty, low_stock_threshold FROM products
           WHERE is_active = 1 AND stock_qty <= low_stock_threshold ORDER BY stock_qty`);
