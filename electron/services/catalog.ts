import { all, get, run, tx } from '../db/connection';
import { AppError, mapDbError, nowIso } from '../util';
import { round3 } from '../../shared/calc';
import { audit } from './audit';
import type { Ctx } from './ctx';

// ---------- التصنيفات ----------
export const listCategories = ({ db }: Ctx, i: { includeArchived?: boolean }) =>
  all(db, `SELECT c.*, k.name AS kitchen_name FROM categories c
           LEFT JOIN kitchens k ON k.id=c.kitchen_id
           WHERE (? = 1 OR c.is_active = 1) ORDER BY c.sort_order, c.name`, i.includeArchived ? 1 : 0);

export function saveCategory({ db, user }: Ctx, i: {
  id?: number; name: string; sortOrder: number; isActive: boolean; kitchenId?: number | null;
}) {
  const now = nowIso();
  try {
    return tx(db, () => {
      const previous = i.id ? get<{ kitchen_id: number | null }>(db, 'SELECT kitchen_id FROM categories WHERE id=?', i.id) : null;
      if (i.id && !previous) throw new AppError('NOT_FOUND', 'التصنيف غير موجود');
      const kitchenId = i.kitchenId === undefined ? previous?.kitchen_id ?? null : i.kitchenId;
      if (kitchenId) {
        const kitchen = get<{ is_active: number }>(db, 'SELECT is_active FROM kitchens WHERE id=?', kitchenId);
        if (!kitchen) throw new AppError('VALIDATION', 'المطبخ غير موجود');
        if (!kitchen.is_active && previous?.kitchen_id !== kitchenId) throw new AppError('VALIDATION', 'المطبخ مؤرشف');
      }
      if (i.id) {
        run(db, 'UPDATE categories SET name=?, sort_order=?, is_active=?, kitchen_id=?, updated_at=? WHERE id=?',
          i.name, i.sortOrder, i.isActive ? 1 : 0, kitchenId, now, i.id);
        run(db, 'UPDATE products SET kitchen_id=?, updated_at=? WHERE category_id=? AND kitchen_override=0',
          kitchenId, now, i.id);
        audit(db, user.id, 'CATEGORY_UPDATED', 'category', i.id,
          { name: i.name, active: i.isActive, kitchenId });
        return { id: i.id };
      }
      const { id } = run(db, 'INSERT INTO categories(name,sort_order,is_active,kitchen_id,created_at,updated_at) VALUES (?,?,?,?,?,?)',
        i.name, i.sortOrder, i.isActive ? 1 : 0, kitchenId, now, now);
      audit(db, user.id, 'CATEGORY_CREATED', 'category', id, { name: i.name, kitchenId });
      return { id };
    });
  } catch (e) { mapDbError(e, 'اسم التصنيف موجود بالفعل'); }
}

// ---------- المطابخ ----------
export const listKitchens = ({ db }: Ctx, i: { includeArchived?: boolean }) =>
  all(db, `SELECT * FROM kitchens WHERE (? = 1 OR is_active = 1) ORDER BY sort_order, name`, i.includeArchived ? 1 : 0);

export function saveKitchen({ db, user }: Ctx, i: { id?: number; name: string; sortOrder: number; isActive: boolean }) {
  const now = nowIso();
  const name = i.name.trim();
  if (!name) throw new AppError('VALIDATION', 'اسم المطبخ مطلوب');
  try {
    if (i.id) {
      const r = run(db, 'UPDATE kitchens SET name=?, sort_order=?, is_active=?, updated_at=? WHERE id=?',
        name, i.sortOrder, i.isActive ? 1 : 0, now, i.id);
      if (!r.changes) throw new AppError('NOT_FOUND', 'المطبخ غير موجود');
      audit(db, user.id, 'KITCHEN_UPDATED', 'kitchen', i.id, { name, active: i.isActive });
      return { id: i.id, name };
    }
    const { id } = run(db, 'INSERT INTO kitchens(name,sort_order,is_active,created_at,updated_at) VALUES (?,?,?,?,?)',
      name, i.sortOrder, i.isActive ? 1 : 0, now, now);
    audit(db, user.id, 'KITCHEN_CREATED', 'kitchen', id, { name });
    return { id, name };
  } catch (e) { mapDbError(e, 'اسم المطبخ موجود بالفعل'); }
}

// ---------- المنتجات ----------
export function listProducts({ db }: Ctx, i: { search?: string; categoryId?: number | null; status?: 'active' | 'inactive' | 'all' }) {
  const status = i.status ?? 'active';
  const q = i.search?.trim() ? `%${i.search.trim().replace(/[%_]/g, '')}%` : null;
  return all(db, `SELECT p.*, c.name AS category_name, k.name AS kitchen_name
    FROM products p
    LEFT JOIN categories c ON c.id = p.category_id
    LEFT JOIN kitchens k ON k.id = p.kitchen_id
    WHERE (? = 'all' OR (? = 'active' AND p.is_active = 1) OR (? = 'inactive' AND p.is_active = 0))
      AND (? IS NULL OR p.name LIKE ? OR p.sku LIKE ?) AND (? IS NULL OR p.category_id = ?)
    ORDER BY p.name LIMIT 2000`,
    status, status, status, q, q, q, i.categoryId ?? null, i.categoryId ?? null);
}

export interface ProductInput {
  id?: number; categoryId: number | null; kitchenId?: number | null; kitchenOverride?: boolean; sku: string | null; name: string; description?: string | null;
  priceMinor: number; costMinor: number | null; stockQty: number; lowStockThreshold: number; isActive: boolean;
}

export function saveProduct({ db, user }: Ctx, i: ProductInput) {
  const now = nowIso();
  const sku = i.sku?.trim() ? i.sku.trim() : null;
  try {
    return tx(db, () => {
      const old = i.id ? get(db, 'SELECT * FROM products WHERE id=?', i.id) : null;
      if (i.id && !old) throw new AppError('NOT_FOUND', 'المنتج غير موجود');
      let categoryKitchenId: number | null = null;
      if (i.categoryId) {
        const c = get<{ is_active: number; kitchen_id: number | null }>(db, 'SELECT is_active, kitchen_id FROM categories WHERE id=?', i.categoryId);
        const prev = old ? { category_id: old.category_id } : null;
        if (!c) throw new AppError('VALIDATION', 'التصنيف غير موجود');
        if (!c.is_active && prev?.category_id !== i.categoryId) throw new AppError('VALIDATION', 'التصنيف مؤرشف');
        categoryKitchenId = c.kitchen_id;
      }
      const kitchenOverride = i.kitchenOverride ?? (i.kitchenId !== undefined ? true : !!old?.kitchen_override);
      const nextKitchenId = kitchenOverride
        ? i.kitchenId !== undefined ? i.kitchenId : old?.kitchen_id ?? null
        : categoryKitchenId;
      if (nextKitchenId) {
        const k = get(db, 'SELECT is_active FROM kitchens WHERE id=?', nextKitchenId);
        if (!k) throw new AppError('VALIDATION', 'المطبخ غير موجود');
        if (!k.is_active && old?.kitchen_id !== nextKitchenId) throw new AppError('VALIDATION', 'المطبخ مؤرشف');
      }
      if (i.id) {
        run(db, `UPDATE products SET category_id=?, kitchen_id=?, kitchen_override=?, sku=?, name=?, description=?, price_minor=?, cost_minor=?,
                 low_stock_threshold=?, is_active=?, updated_at=? WHERE id=?`,
          i.categoryId, nextKitchenId, kitchenOverride ? 1 : 0, sku, i.name, i.description ?? null, i.priceMinor, i.costMinor, i.lowStockThreshold, i.isActive ? 1 : 0, now, i.id);
        audit(db, user.id, 'PRODUCT_UPDATED', 'product', i.id,
          { price: [old.price_minor, i.priceMinor], active: [!!old.is_active, i.isActive], name: [old.name, i.name],
            kitchenId: [old.kitchen_id, nextKitchenId], kitchenOverride: [!!old.kitchen_override, kitchenOverride] });
        return { id: i.id };
      }
      const { id } = run(db, `INSERT INTO products(category_id,kitchen_id,kitchen_override,sku,name,description,price_minor,cost_minor,stock_qty,low_stock_threshold,is_active,created_at,updated_at)
                              VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        i.categoryId, nextKitchenId, kitchenOverride ? 1 : 0, sku, i.name, i.description ?? null, i.priceMinor, i.costMinor, round3(i.stockQty), i.lowStockThreshold, i.isActive ? 1 : 0, now, now);
      if (i.stockQty > 0)
        run(db, `INSERT INTO stock_movements(product_id,user_id,movement_type,quantity_delta,reason,created_at) VALUES (?,?,'STOCK_IN',?,?,?)`,
          id, user.id, round3(i.stockQty), 'رصيد افتتاحي', now);
      audit(db, user.id, 'PRODUCT_CREATED', 'product', id, { name: i.name, price: i.priceMinor, kitchenId: nextKitchenId, kitchenOverride });
      return { id };
    });
  } catch (e) { mapDbError(e, 'الكود (SKU) مستخدم لمنتج آخر'); }
}

/** منتجات تجريبية لتجربة البرنامج — تعمل فقط لو لا توجد منتجات. */
export function seedDemo({ db, user }: Ctx) {
  if (get<{ c: number }>(db, 'SELECT COUNT(*) c FROM products')!.c > 0) throw new AppError('NOT_EMPTY', 'يوجد منتجات بالفعل');
  const demo: Record<string, [string, number, number][]> = {
    'مشروبات ساخنة': [['إسبريسو', 3500, 100], ['كابتشينو', 5500, 100], ['لاتيه', 6000, 100], ['شاي', 2000, 200], ['نسكافيه', 3000, 150]],
    'مشروبات باردة': [['آيس كوفي', 6500, 80], ['عصير برتقال', 5000, 60], ['موهيتو', 5500, 60]],
    'حلويات': [['براونيز', 4500, 30], ['تشيز كيك', 7000, 20], ['كرواسون', 3500, 25]],
  };
  const now = nowIso();
  tx(db, () => {
    let order = 0;
    for (const [cat, items] of Object.entries(demo)) {
      const cid = run(db, 'INSERT INTO categories(name,sort_order,created_at,updated_at) VALUES (?,?,?,?)', cat, order++, now, now).id;
      for (const [name, price, stock] of items)
        run(db, 'INSERT INTO products(category_id,name,price_minor,stock_qty,low_stock_threshold,created_at,updated_at) VALUES (?,?,?,?,5,?,?)',
          cid, name, price, stock, now, now);
    }
    const f1 = run(db, 'INSERT OR IGNORE INTO floors(name,sort_order,created_at,updated_at) VALUES (?,?,?,?)', 'الدور الأرضي (الصالة)', 1, now, now).id
      || get<{ id: number }>(db, 'SELECT id FROM floors WHERE name=?', 'الدور الأرضي (الصالة)')?.id;
    const f2 = run(db, 'INSERT OR IGNORE INTO floors(name,sort_order,created_at,updated_at) VALUES (?,?,?,?)', 'التراس الخارجي', 2, now, now).id
      || get<{ id: number }>(db, 'SELECT id FROM floors WHERE name=?', 'التراس الخارجي')?.id;
    const f3 = run(db, 'INSERT OR IGNORE INTO floors(name,sort_order,created_at,updated_at) VALUES (?,?,?,?)', 'الدور الثاني', 3, now, now).id
      || get<{ id: number }>(db, 'SELECT id FROM floors WHERE name=?', 'الدور الثاني')?.id;

    for (const [n, fId, a] of [
      ['طاولة 1', f1, 'الدور الأرضي (الصالة)'],
      ['طاولة 2', f1, 'الدور الأرضي (الصالة)'],
      ['طاولة 3', f1, 'الدور الأرضي (الصالة)'],
      ['طاولة 4', f1, 'الدور الأرضي (الصالة)'],
      ['طاولة 5', f2, 'التراس الخارجي'],
      ['طاولة 6', f2, 'التراس الخارجي'],
      ['طاولة 7', f3, 'الدور الثاني'],
      ['طاولة 8', f3, 'الدور الثاني'],
    ]) {
      run(db, 'INSERT OR IGNORE INTO cafe_tables(table_name,floor_id,area,capacity,created_at,updated_at) VALUES (?,?,?,4,?,?)', n, fId, a, now, now);
    }
    audit(db, user.id, 'DEMO_DATA_LOADED', 'system', null);
  });
  return { ok: true };
}

// ---------- الطوابق ----------
export function listFloors({ db }: Ctx, i: { includeInactive?: boolean }) {
  return all(db, `
    SELECT f.*,
           (SELECT COUNT(*) FROM cafe_tables t WHERE t.floor_id = f.id AND (? = 1 OR t.is_active = 1)) AS table_count
    FROM floors f
    WHERE (? = 1 OR f.is_active = 1)
    ORDER BY f.sort_order, f.name
  `, i.includeInactive ? 1 : 0, i.includeInactive ? 1 : 0);
}

export function saveFloor({ db, user }: Ctx, i: { id?: number; name: string; sortOrder: number; isActive: boolean }) {
  const now = nowIso();
  try {
    if (i.id) {
      const r = run(db, 'UPDATE floors SET name=?, sort_order=?, is_active=?, updated_at=? WHERE id=?',
        i.name, i.sortOrder, i.isActive ? 1 : 0, now, i.id);
      if (!r.changes) throw new AppError('NOT_FOUND', 'الطابق غير موجود');
      run(db, 'UPDATE cafe_tables SET area=? WHERE floor_id=?', i.name, i.id);
      audit(db, user.id, 'FLOOR_UPDATED', 'floor', i.id, { name: i.name, active: i.isActive });
      return { id: i.id };
    }
    const { id } = run(db, 'INSERT INTO floors(name,sort_order,is_active,created_at,updated_at) VALUES (?,?,?,?,?)',
      i.name, i.sortOrder, i.isActive ? 1 : 0, now, now);
    audit(db, user.id, 'FLOOR_CREATED', 'floor', id, { name: i.name });
    return { id };
  } catch (e) { mapDbError(e, 'اسم الطابق موجود بالفعل'); }
}

export function deleteFloor({ db, user }: Ctx, i: { id: number }) {
  const count = get<{ c: number }>(db, 'SELECT COUNT(*) c FROM cafe_tables WHERE floor_id=?', i.id)?.c ?? 0;
  if (count > 0) throw new AppError('FLOOR_HAS_TABLES', 'لا يمكن حذف الطابق لاحتوائه على طاولات مرتبطة. قم بنقل الطاولات أو حذفها أولاً.');
  run(db, 'DELETE FROM floors WHERE id=?', i.id);
  audit(db, user.id, 'FLOOR_DELETED', 'floor', i.id, {});
  return { ok: true };
}

// ---------- الطاولات ----------
export const listTables = ({ db }: Ctx, i: { includeInactive?: boolean; floorId?: number | null }) =>
  all(db, `SELECT t.*, f.name AS floor_name
           FROM cafe_tables t
           LEFT JOIN floors f ON f.id = t.floor_id
           WHERE (? = 1 OR t.is_active = 1)
             AND (? IS NULL OR t.floor_id = ?)
           ORDER BY COALESCE(f.sort_order, 9999), LENGTH(t.table_name), t.table_name`,
    i.includeInactive ? 1 : 0, i.floorId ?? null, i.floorId ?? null);

export function saveTable({ db, user }: Ctx, i: { id?: number; tableName: string; floorId?: number | null; area?: string | null; capacity: number | null; isActive: boolean }) {
  const now = nowIso();
  let area = i.area || null;
  if (i.floorId) {
    const f = get<{ name: string }>(db, 'SELECT name FROM floors WHERE id=?', i.floorId);
    if (f) area = f.name;
  }
  try {
    if (i.id) {
      const r = run(db, 'UPDATE cafe_tables SET table_name=?, floor_id=?, area=?, capacity=?, is_active=?, updated_at=? WHERE id=?',
        i.tableName, i.floorId || null, area, i.capacity, i.isActive ? 1 : 0, now, i.id);
      if (!r.changes) throw new AppError('NOT_FOUND', 'الطاولة غير موجودة');
      audit(db, user.id, 'TABLE_UPDATED', 'table', i.id, { name: i.tableName, floorId: i.floorId, active: i.isActive });
      return { id: i.id };
    }
    const { id } = run(db, 'INSERT INTO cafe_tables(table_name,floor_id,area,capacity,is_active,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      i.tableName, i.floorId || null, area, i.capacity, i.isActive ? 1 : 0, now, now);
    audit(db, user.id, 'TABLE_CREATED', 'table', id, { name: i.tableName, floorId: i.floorId });
    return { id };
  } catch (e) { mapDbError(e, 'اسم الطاولة موجود بالفعل'); }
}

export function deleteTable({ db, user }: Ctx, i: { id: number }) {
  const active = get(db, 'SELECT id FROM active_table_orders WHERE table_id=?', i.id);
  if (active) throw new AppError('TABLE_HAS_ACTIVE_ORDER', 'لا يمكن حذف الطاولة لأن بها طلب جاري مفتوح');
  const ordersCount = get<{ c: number }>(db, 'SELECT COUNT(*) c FROM orders WHERE table_id=?', i.id)?.c ?? 0;
  if (ordersCount > 0) {
    run(db, 'UPDATE cafe_tables SET is_active=0, updated_at=? WHERE id=?', nowIso(), i.id);
    audit(db, user.id, 'TABLE_ARCHIVED', 'table', i.id, {});
    return { archived: true };
  }
  run(db, 'DELETE FROM cafe_tables WHERE id=?', i.id);
  audit(db, user.id, 'TABLE_DELETED', 'table', i.id, {});
  return { deleted: true };
}
