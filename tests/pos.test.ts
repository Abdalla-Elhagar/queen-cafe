import { beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, get, all, type DB } from '../electron/db/connection';
import { migrate, LATEST_VERSION } from '../electron/db/schema';
import { createDispatcher } from '../electron/ipc';
import { pauseTimer } from '../electron/services/license';
import { completeOrder } from '../electron/services/orders';
import { configureLogoutBackupDirectory, createBackupFile, validateBackupFile } from '../electron/services/backup';
import { calcTotals, percentOf } from '../shared/calc';
import type { Session } from '../electron/services/ctx';

const native: any = {};
let db: DB, session: Session, call: (m: string, p?: unknown) => Promise<any>;

async function ok(m: string, p?: unknown) {
  const r = await call(m, p);
  if (!r.ok) throw new Error(`${m}: ${r.error.code} ${r.error.message}`);
  return r.data;
}
const err = async (m: string, p?: unknown) => { const r = await call(m, p); expect(r.ok).toBe(false); return r.error.code as string; };
const login = (u: string) => ok('auth.login', { username: u, password: 'secret1' });

let coffee: number, cake: number, tableId: number;

beforeEach(async () => {
  db = openDb(':memory:'); migrate(db);
  native.printReceiptData = async () => ({ ok: true });
  native.printShiftSummary = async () => ({ ok: true });
  session = { user: null };
  call = createDispatcher(() => db, session, native);
  await ok('auth.setup', { username: 'admin', displayName: 'المدير', password: 'secret1' });
  for (const [u, role] of [['mgr', 'Manager'], ['cash', 'Cashier']])
    await ok('users.create', { username: u, displayName: u, role, password: 'secret1' });
  // المستخدمون الجدد مطالبون بتغيير كلمة المرور — نتجاوز ذلك في الاختبار
  db.exec('UPDATE users SET must_change_password = 0');
  coffee = (await ok('products.save', { categoryId: null, sku: 'C1', name: 'قهوة', priceMinor: 5000, costMinor: 2000, stockQty: 10, lowStockThreshold: 2, isActive: true })).id;
  cake = (await ok('products.save', { categoryId: null, sku: null, name: 'كيك', priceMinor: 7000, costMinor: null, stockQty: 3, lowStockThreshold: 1, isActive: true })).id;
  tableId = (await ok('tables.save', { tableName: 'T1', area: null, capacity: 4, isActive: true })).id;
  await login('cash');
  await ok('shifts.open', { openingCashMinor: 10000 });
});

const sale = (over: any = {}) => ({ serviceType: 'TAKEAWAY', items: [{ productId: coffee, quantity: 2 }], payment: { method: 'CASH' }, ...over });
const stock = (id: number) => get(db, 'SELECT stock_qty s FROM products WHERE id=?', id)!.s;

describe('الحسابات', () => {
  it('تقريب النسبة لأقرب قرش (half-up) وبدون floating', () => {
    expect(percentOf(1005, 10)).toBe(101); // 100.5 -> 101
    expect(percentOf(999, 10)).toBe(100);  // 99.9 -> 100
    expect(calcTotals([{ unitPriceMinor: 333, quantity: 3 }], { type: 'PERCENT', value: 15 })).toEqual({
      subtotalMinor: 999, discountMinor: 150, serviceMinor: 0, serviceRatePercent: 0, totalMinor: 849,
    });
    expect(calcTotals([{ unitPriceMinor: 500, quantity: 1 }], { type: 'FIXED', value: 9999 }).totalMinor).toBe(0);
  });
});

describe('مخزن المواد الخام', () => {
  it('يعزل الأرصدة عن المنتجات، ويسجل الإضافة والصرف والجرد ويمنع الرصيد السالب', async () => {
    expect(await err('warehouse.items')).toBe('FORBIDDEN');
    await call('auth.logout'); await login('mgr');

    const { id } = await ok('warehouse.createItem', { name: 'سكر', unit: 'كيلو' });
    await ok('warehouse.adjust', { itemId: id, type: 'STOCK_IN', quantity: 10, reason: 'توريد جديد' });
    await ok('warehouse.adjust', { itemId: id, type: 'STOCK_OUT', quantity: 2.5, reason: 'صرف للمطبخ' });
    await ok('warehouse.adjust', { itemId: id, type: 'ADJUSTMENT', quantity: 8, reason: 'جرد فعلي' });

    expect(await err('warehouse.adjust', {
      itemId: id, type: 'STOCK_OUT', quantity: 9, reason: 'صرف أكثر من الرصيد',
    })).toBe('INSUFFICIENT_STOCK');
    expect(await ok('warehouse.items')).toMatchObject([{ id, name: 'سكر', unit: 'كيلو', stock_qty: 8 }]);
    expect((await ok('warehouse.movements', { itemId: id })).map((movement: any) => movement.quantity_after))
      .toEqual([8, 7.5, 10]);
    expect(stock(coffee)).toBe(10);
  });
});

describe('الصلاحيات (T-AUTH)', () => {
  it('كلمة مرور خاطئة تُرفض برسالة عامة', async () => {
    await call('auth.logout');
    const r = await call('auth.login', { username: 'cash', password: 'wrong' });
    expect(r.error.code).toBe('BAD_CREDENTIALS');
  });

  describe('الاشتراك', () => {
    it('يعرض الحالة للعامة ويقصر الإعداد على الأدمن دون كشف تجزئة كلمة التجديد', async () => {
      expect(await ok('license.status')).toMatchObject({ active: true, locked: false, expires_at: null, password_configured: false });
      const expiresAt = new Date(Date.now() + 86_400_000).toISOString();
      expect(await err('license.configure', {
        expires_at: expiresAt, password: 'renewal1', password_confirmation: 'renewal1',
      })).toBe('FORBIDDEN');

      await call('auth.logout'); await login('admin');
      const result = await ok('license.configure', {
        expires_at: expiresAt, password: 'renewal1', password_confirmation: 'renewal1',
      });

      expect(result).toMatchObject({ active: true, locked: false, expires_at: expiresAt, password_configured: true });
      const stored = get<{ value: string }>(db, "SELECT value FROM settings WHERE key='license_password_hash'")!.value;
      expect(stored.startsWith('scrypt$')).toBe(true);
      expect(stored).not.toContain('renewal1');
      expect(await ok('settings.get')).not.toHaveProperty('license_password_hash');
    });

    it('يرفض كلمة مرور تجديد خاطئة ويجدد الاشتراك بكلمة المرور الصحيحة', async () => {
      await call('auth.logout'); await login('admin');
      const expiresAt = new Date(Date.now() + 86_400_000).toISOString();
      await ok('license.configure', { expires_at: expiresAt, password: 'renewal1', password_confirmation: 'renewal1' });
      db.prepare("UPDATE settings SET value=? WHERE key='license_expires_at'").run(new Date(Date.now() - 1000).toISOString());
      expect(await ok('license.status')).toMatchObject({ active: false, locked: true });
      await call('auth.logout');

      const nextExpiry = new Date(Date.now() + 172_800_000).toISOString();
      expect(await err('license.renew', { password: 'wrongpass', expires_at: nextExpiry })).toBe('BAD_CREDENTIALS');
      expect(await ok('license.renew', { password: 'renewal1', expires_at: nextExpiry }))
        .toMatchObject({ active: true, locked: false, expires_at: nextExpiry });
    });

    it('يتطلب تأكيد كلمة مرور الإعداد ويحتفظ بها عند تركها فارغة', async () => {
      await call('auth.logout'); await login('admin');
      const expiresAt = new Date(Date.now() + 86_400_000).toISOString();
      expect(await err('license.configure', {
        expires_at: expiresAt, password: 'renewal1', password_confirmation: 'different',
      })).toBe('PASSWORD_MISMATCH');
      await ok('license.configure', { expires_at: expiresAt, password: 'renewal1', password_confirmation: 'renewal1' });
      const stored = get<{ value: string }>(db, "SELECT value FROM settings WHERE key='license_password_hash'")!.value;
      await ok('license.configure', { expires_at: new Date(Date.now() + 172_800_000).toISOString(), password: '', password_confirmation: '' });
      expect(get<{ value: string }>(db, "SELECT value FROM settings WHERE key='license_password_hash'")!.value).toBe(stored);
    });

    it('يعوّض مدة إغلاق التطبيق عند استئناف العداد', async () => {
      await call('auth.logout'); await login('admin');
      const expiresAt = new Date(Date.now() + 86_400_000).toISOString();
      await ok('license.configure', { expires_at: expiresAt, password: 'renewal1', password_confirmation: 'renewal1' });
      pauseTimer(db);
      db.prepare("UPDATE settings SET value=? WHERE key='license_paused_at'").run(new Date(Date.now() - 60_000).toISOString());

      const resumed = await ok('license.status');
      const adjustment = Date.parse(resumed.expires_at) - Date.parse(expiresAt);
      expect(adjustment).toBeGreaterThanOrEqual(59_000);
      expect(adjustment).toBeLessThan(62_000);
      expect(get(db, "SELECT value FROM settings WHERE key='license_paused_at'")).toBeUndefined();
    });
  });
  it('لا يوجد نص كلمة المرور في القاعدة', () => {
    for (const u of all(db, 'SELECT password_hash h FROM users')) { expect(u.h.startsWith('scrypt$')).toBe(true); expect(u.h).not.toContain('secret1'); }
  });
  it('يقبل عرض الطباعة 70 مم والمقاسات المخصصة ضمن النطاق فقط', async () => {
    await call('auth.logout'); await login('admin');
    await ok('settings.update', { paper_width_mm: '70' });
    expect(get(db, "SELECT value FROM settings WHERE key='paper_width_mm'")!.value).toBe('70');
    await ok('settings.update', { paper_width_mm: '67' });
    expect(get(db, "SELECT value FROM settings WHERE key='paper_width_mm'")!.value).toBe('67');
    expect(await err('settings.update', { paper_width_mm: '39' })).toBe('VALIDATION');
    expect(await err('settings.update', { paper_width_mm: '121' })).toBe('VALIDATION');
  });
  it('يفعّل شعار الإيصال عند تحديث قاعدة بيانات قديمة', () => {
    db.exec('DROP TABLE warehouse_movements');
    db.exec('DROP TABLE warehouse_items');
    db.exec('ALTER TABLE categories DROP COLUMN kitchen_id');
    db.exec('ALTER TABLE products DROP COLUMN kitchen_override');
    db.exec('DROP TABLE kitchen_print_sessions');
    db.exec('DROP INDEX IF EXISTS idx_products_kitchen');
    db.exec('ALTER TABLE products DROP COLUMN kitchen_id');
    db.exec('DROP TABLE kitchens');
    db.exec('ALTER TABLE active_table_orders DROP COLUMN kitchen_printed_json');
    db.exec('DROP TABLE takeaway_drafts');
    db.exec('ALTER TABLE promotions DROP COLUMN weekday');
    db.exec('DROP TABLE print_events');
    db.exec('ALTER TABLE orders DROP COLUMN table_started_at');
    db.exec('ALTER TABLE orders DROP COLUMN takeaway_type');
    db.exec('ALTER TABLE orders DROP COLUMN delivery_driver_name');
    db.exec('ALTER TABLE orders DROP COLUMN delivery_address');
    db.exec('ALTER TABLE orders DROP COLUMN customer_name');
    db.exec('ALTER TABLE orders DROP COLUMN customer_phone');
    db.exec('ALTER TABLE orders DROP COLUMN delivery_fee_minor');
    db.prepare("UPDATE settings SET value='0' WHERE key='receipt_show_logo'").run();
    db.exec(`PRAGMA user_version = ${LATEST_VERSION - 11}`);
    migrate(db);
    expect(get(db, "SELECT value FROM settings WHERE key='receipt_show_logo'")!.value).toBe('1');
  });
  it('ينظف صلاحيات الأدوار القديمة المحذوفة أثناء الترحيل', async () => {
    const managerId = get<{ id: number }>(db, "SELECT id FROM roles WHERE name='Manager'")!.id;
    db.prepare('UPDATE role_permissions SET permissions_json=? WHERE role_id=?')
      .run(JSON.stringify(['pos.sell', 'orders.discount', 'service.manage']), managerId);
    db.prepare('INSERT INTO custom_roles(name, permissions_json, is_takeaway_only) VALUES (?,?,0)')
      .run('دور قديم', JSON.stringify(['reports.view', 'orders.discount', 'service.manage']));

    db.exec('DROP TABLE warehouse_movements');
    db.exec('DROP TABLE warehouse_items');
    db.exec('ALTER TABLE categories DROP COLUMN kitchen_id');
    db.exec('ALTER TABLE products DROP COLUMN kitchen_override');
    db.exec('DROP TABLE kitchen_print_sessions');
    db.exec('DROP INDEX IF EXISTS idx_products_kitchen');
    db.exec('ALTER TABLE products DROP COLUMN kitchen_id');
    db.exec('DROP TABLE kitchens');
    db.exec('ALTER TABLE active_table_orders DROP COLUMN kitchen_printed_json');
    db.exec('ALTER TABLE print_events DROP COLUMN takeaway_type');
    db.exec('DROP TABLE takeaway_drafts');
    db.exec('ALTER TABLE promotions DROP COLUMN weekday');
    db.exec('ALTER TABLE orders DROP COLUMN takeaway_type');
    db.exec('ALTER TABLE orders DROP COLUMN delivery_driver_name');
    db.exec('ALTER TABLE orders DROP COLUMN delivery_address');
    db.exec('ALTER TABLE orders DROP COLUMN customer_name');
    db.exec('ALTER TABLE orders DROP COLUMN customer_phone');
    db.exec('ALTER TABLE orders DROP COLUMN delivery_fee_minor');
    db.exec(`PRAGMA user_version = ${LATEST_VERSION - 4}`);
    migrate(db);
    await call('auth.logout'); await login('admin');
    const roles = await ok('roles.list');
    expect(roles.find((role: any) => role.name === 'Manager').permissions).toEqual(['pos.sell', 'warehouse.manage']);
    expect(roles.find((role: any) => role.name === 'دور قديم').permissions).toEqual(['reports.view']);
  });
  it('رسوم الخدمة إعداد عام لا يغيره إلا المدير أو الأدمن', async () => {
    expect(await err('settings.update', { service_charge_percent: '15' })).toBe('FORBIDDEN');
    await call('auth.logout'); await login('mgr');
    await ok('settings.update', { service_charge_percent: '15' });
    expect(get(db, "SELECT value FROM settings WHERE key='service_charge_percent'")!.value).toBe('15');

    await call('auth.logout'); await login('admin');
    const roleName = 'مسؤول إعدادات مخصص';
    await ok('roles.save', { name: roleName, permissions: ['settings.manage'], isTakeawayOnly: false });
    await ok('users.create', { username: 'settings-user', displayName: roleName, role: roleName, password: 'secret1' });
    db.exec("UPDATE users SET must_change_password=0 WHERE username='settings-user'");
    await call('auth.logout'); await login('settings-user');
    expect(await err('settings.update', { service_charge_percent: '20' })).toBe('FORBIDDEN');
  });
  it('الكاشير لا يستطيع استدعاء دوال الأدمن/المدير مباشرة (T-AUTH-03)', async () => {
    for (const [m, p] of [['users.list', {}], ['backup.create', {}], ['settings.update', { cafe_name: 'x' }], ['reports.sales', { from: '2026-01-01', to: '2026-01-02' }],
      ['orders.void', { orderId: 1, reason: 'سبب' }], ['inventory.adjust', { productId: coffee, type: 'STOCK_IN', quantity: 1, reason: 'سبب' }], ['audit.list', {}],
      ['promotions.list', {}], ['promotions.save', {}]])
      expect(await err(m as string, p)).toBe('FORBIDDEN');
  });
  it('دالة غير معروفة ومدخلات غير صالحة', async () => {
    expect(await err('db.raw', { sql: 'select 1' })).toBe('UNKNOWN_METHOD');
    expect(await err('orders.complete', { serviceType: 'TAKEAWAY', items: [], payment: { method: 'CASH' } })).toBe('VALIDATION');
    expect(await err('constructor')).toBe('UNKNOWN_METHOD');
  });
  it('بدون تسجيل دخول لا يوجد وصول', async () => {
    await call('auth.logout');
    expect(await err('products.list', {})).toBe('AUTH_REQUIRED');
  });
  it('لا يمكن إزالة آخر أدمن', async () => {
    await call('auth.logout'); await login('admin');
    expect(await err('users.update', { id: 1, displayName: 'x', role: 'Manager', isActive: true })).toBe('LAST_ADMIN');
  });
  it('الدور المخصص يطبق صلاحياته ويقصر دور التيك أواي على طلباته دون الصالة', async () => {
    const hallOrder = await ok('orders.complete', sale({ serviceType: 'DINE_IN', tableId }));
    await ok('orders.complete', sale());
    await call('auth.logout'); await login('admin');
    const roleName = 'مبيعات تيك أواي';
    const role = await ok('roles.save', {
      name: roleName,
      permissions: ['pos.sell', 'orders.read', 'orders.read.all', 'products.read', 'shift.use', 'reports.view'],
      isTakeawayOnly: true,
    });
    await ok('users.create', { username: 'take', displayName: 'تيك أواي', role: roleName, password: 'secret1' });
    db.exec("UPDATE users SET must_change_password=0 WHERE username='take'");
    await call('auth.logout'); await login('take');
    await ok('shifts.open', { openingCashMinor: 0 });

    expect(await err('tables.listWithActiveOrders')).toBe('TAKEAWAY_ONLY');
    expect(await err('floors.list')).toBe('TAKEAWAY_ONLY');
    expect(await err('orders.complete', sale({ serviceType: 'DINE_IN', tableId }))).toBe('TAKEAWAY_ONLY');
    const visibleOrders = await ok('orders.list', { from: '2020-01-01', to: '2035-01-01' });
    expect(visibleOrders.length).toBe(1);
    expect(visibleOrders.every((order: any) => order.service_type === 'TAKEAWAY')).toBe(true);
    expect(await err('orders.get', { id: hallOrder.order.id })).toBe('FORBIDDEN');
    expect((await ok('reports.sales', { from: '2020-01-01', to: '2035-01-01' })).orders).toBe(1);
    const orderReport = await ok('reports.data', { kind: 'orders', from: '2020-01-01', to: '2035-01-01' });
    expect(orderReport.rows).toHaveLength(1);
    const productReport = await ok('reports.data', { kind: 'products', from: '2020-01-01', to: '2035-01-01' });
    expect(productReport.rows.find((row: any) => row.name === 'قهوة').revenue_minor).toBe(10000);
    const userReport = await ok('reports.data', { kind: 'users', from: '2020-01-01', to: '2035-01-01' });
    expect(userReport.rows.find((row: any) => row.display_name === 'cash').sales_minor).toBe(10000);

    await call('auth.logout'); await login('admin');
    expect(await err('roles.delete', { id: role.id })).toBe('ROLE_IN_USE');
  });
});

describe('نسخة تسجيل الخروج', () => {
  it('ينشئ نسخة في المجلد المحدد ويحذف النسخ السابقة التي أنشأها دون المساس بالملفات الأخرى', async () => {
    await call('auth.logout'); await login('admin');
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cafe-pos-logout-'));
    try {
      const oldBackup = path.join(directory, 'cafe-pos-logout-123.db');
      const unrelated = path.join(directory, 'notes.txt');
      fs.writeFileSync(oldBackup, 'old backup');
      fs.writeFileSync(unrelated, 'keep');
      configureLogoutBackupDirectory(db, directory, 1);

      const result = await ok('backup.beforeLogout');
      expect(result.configured).toBe(true);
      expect(result.saved).toBe(true);
      expect(result.path).toBeTruthy();
      expect(validateBackupFile(result.path).version).toBe(LATEST_VERSION);
      expect(fs.existsSync(oldBackup)).toBe(false);
      expect(fs.readFileSync(unrelated, 'utf8')).toBe('keep');
      expect(fs.readdirSync(directory).filter((name) => /^cafe-pos-logout-\d+\.db$/.test(name))).toHaveLength(1);
    } finally { fs.rmSync(directory, { recursive: true, force: true }); }
  });
});

describe('البيع (T-POS / T-STK)', () => {
  it('تعيد معاينة ورقة تحضير الطلب بدون حفظ أو خصم المخزون', async () => {
    let printed: any = null;
    native.printReceiptData = async (_ctx: any, receipt: any) => {
      printed = receipt;
      return { ok: true };
    };
    const stockBefore = stock(coffee);
    const r = await ok('orders.previewPrint', {
      serviceType: 'TAKEAWAY',
      items: [{ productId: coffee, quantity: 2 }],
      isKitchen: true,
      note: 'بدون سكر',
    });
    expect(r).toEqual({ ok: true });
    expect(printed.isKitchen).toBe(true);
    expect(printed.items).toEqual([
      expect.objectContaining({ product_name_snapshot: 'قهوة', quantity: 2 }),
    ]);
    expect(printed.items.every((item: any) => item.unit_price_minor === 0)).toBe(false); // المعاينة تستخدم بيانات الأصناف فقط للعرض
    expect(stock(coffee)).toBe(stockBefore);
  });
  it('يسجل الطباعة قبل الدفع وللمطبخ وبعده ويربطها بوقت الطاولة وحالة الدفع', async () => {
    const printSessionId = 'table-session-test';
    await ok('tableOrders.save', { tableId, items: [{ productId: coffee, quantity: 1 }] });
    const beforePrint = await ok('orders.previewPrint', {
      serviceType: 'DINE_IN', tableId, printSessionId,
      items: [{ productId: coffee, quantity: 1 }],
    });
    expect(beforePrint).toEqual({ ok: true });
    await ok('orders.previewPrint', {
      serviceType: 'DINE_IN', tableId, printSessionId,
      items: [{ productId: coffee, quantity: 1 }], isKitchen: true,
    });

    const order = await ok('orders.complete', {
      serviceType: 'DINE_IN', tableId, printSessionId,
      items: [{ productId: coffee, quantity: 1 }],
      payment: [{ method: 'CASH', amountMinor: 5600 }],
    });
    await ok('orders.print', { id: order.order.id });

    await call('auth.logout'); await login('mgr');
    const report = await ok('reports.data', { kind: 'prints', from: '2000-01-01', to: '2099-12-31' });
    expect(report.rows).toHaveLength(3);
    expect(report.rows.map((row: any) => row.print_type)).toEqual(['بعد الدفع', 'للمطبخ', 'قبل الدفع']);
    expect(report.rows.map((row: any) => row.payment_status)).toEqual(['نعم', 'نعم', 'نعم']);
    expect(report.rows.every((row: any) => row.table_name === 'T1' && row.table_started_at && row.table_ended_at)).toBe(true);
    const kitchenPrint = report.rows.find((row: any) => row.print_type === 'للمطبخ');
    const paper = await ok('reports.printEvent', { id: kitchenPrint.id });
    expect(paper.html).toContain('ورقة تحضير الطلب');
    expect(paper.html).toContain('T1');
  });
  it('يسجل فشل إرسال الطباعة في التقرير', async () => {
    native.printReceiptData = async () => ({ ok: false, reason: 'printer error' });
    const result = await ok('orders.previewPrint', {
      serviceType: 'TAKEAWAY', items: [{ productId: coffee, quantity: 1 }],
    });
    expect(result.ok).toBe(false);
    await call('auth.logout'); await login('mgr');
    const report = await ok('reports.data', { kind: 'prints', from: '2000-01-01', to: '2099-12-31' });
    expect(report.rows[0].print_status).toContain('printer error');
    expect(report.rows[0].payment_status).toBe('لا');
  });
  it('بيع تيك أواي نقدي: يحفظ الطلب والدفع ويخصم المخزون مرة واحدة (T-POS-01)', async () => {
    const r = await ok('orders.complete', sale());
    expect(r.order.total_minor).toBe(10000);
    expect(r.payment).toEqual([{ method: 'CASH', amount_minor: 10000 }]);
    expect(stock(coffee)).toBe(8);
    expect(all(db, "SELECT * FROM stock_movements WHERE movement_type='SALE'")).toHaveLength(1);
    expect(all(db, "SELECT * FROM audit_logs WHERE action='ORDER_COMPLETED'")).toHaveLength(1);
  });
  it('الطلب الداخلي بدون طاولة مرفوض (T-POS-02)', async () => {
    expect(await err('orders.complete', sale({ serviceType: 'DINE_IN' }))).toBe('TABLE_REQUIRED');
    const r = await ok('orders.complete', sale({ serviceType: 'DINE_IN', tableId }));
    expect(r.order.table_name).toBe('T1');
  });
  it('حساب التيك أواي يدعم الاستلام والديليفاري مع إلزام وحفظ بيانات التوصيل', async () => {
    const delivery = {
      takeawayType: 'DELIVERY',
      deliveryDriverName: '  أحمد  ',
      deliveryAddress: '  شارع النيل  ',
      customerName: '  سارة  ',
      customerPhone: '  01012345678  ',
      deliveryFeeMinor: 250,
    };
    const hallDelivery = await ok('orders.complete', sale(delivery));
    expect(hallDelivery.order.takeaway_type).toBe('DELIVERY');

    await call('auth.logout'); await login('admin');
    const roleName = 'مبيعات توصيل';
    await ok('roles.save', {
      name: roleName,
      permissions: ['pos.sell', 'orders.read', 'products.read', 'shift.use'],
      isTakeawayOnly: true,
    });
    await ok('users.create', { username: 'delivery', displayName: roleName, role: roleName, password: 'secret1' });
    db.exec("UPDATE users SET must_change_password=0 WHERE username='delivery'");
    await call('auth.logout'); await login('delivery');
    await ok('shifts.open', { openingCashMinor: 10000 });

    const held = await ok('orders.saveTakeawayDraft', {
      status: 'HELD', items: [{ productId: coffee, quantity: 1 }], takeawayType: 'PICKUP',
    });
    const dispatched = await ok('orders.saveTakeawayDraft', {
      status: 'OUT_FOR_DELIVERY', items: [{ productId: coffee, quantity: 2 }],
      takeawayType: 'DELIVERY', ...delivery,
    });
    expect((await ok('orders.takeawayDrafts')).map((draft: any) => draft.status).sort())
      .toEqual(['HELD', 'OUT_FOR_DELIVERY']);
    expect(stock(coffee)).toBe(8);
    const paidDelivery = await ok('orders.completeTakeawayDraft', {
      id: dispatched.id, payment: [{ method: 'CASH', amountMinor: 10000 }],
    });
    expect(paidDelivery.order.status).toBe('COMPLETED');
    expect(paidDelivery.order.takeaway_type).toBe('DELIVERY');
    expect((await ok('orders.takeawayDrafts')).map((draft: any) => draft.id)).toEqual([held.id]);
    await ok('orders.completeTakeawayDraft', {
      id: held.id, payment: [{ method: 'CASH', amountMinor: 5000 }],
    });
    expect(await ok('orders.takeawayDrafts')).toEqual([]);

    expect(await err('orders.previewPrint', sale({ takeawayType: 'DELIVERY' }))).toBe('DELIVERY_DETAILS_REQUIRED');
    expect(await err('orders.complete', sale({ takeawayType: 'DELIVERY' }))).toBe('DELIVERY_DETAILS_REQUIRED');
    expect(await err('orders.complete', sale({ ...delivery, deliveryFeeMinor: undefined }))).toBe('DELIVERY_FEE_REQUIRED');
    expect(await err('orders.complete', sale({ ...delivery, payment: [{ method: 'CASH', amountMinor: 10250 }] }))).toBe('PAYMENT_TOTAL_MISMATCH');
    const completed = await ok('orders.complete', sale(delivery));
    expect(completed.order).toMatchObject({
      takeaway_type: 'DELIVERY',
      delivery_driver_name: 'أحمد',
      delivery_address: 'شارع النيل',
      customer_name: 'سارة',
      customer_phone: '01012345678',
      delivery_fee_minor: 250,
      total_minor: 10250,
    });
    expect(completed.payment).toEqual([{ method: 'CASH', amount_minor: 10000 }]);
    expect((await ok('shifts.current')).cash_sales_minor).toBe(25000);
    expect((await ok('orders.get', { id: completed.order.id })).order).toMatchObject(completed.order);

    const pickup = await ok('orders.complete', sale({ takeawayType: 'PICKUP' }));
    expect(pickup.order.takeaway_type).toBe('PICKUP');
    expect(pickup.order.delivery_address).toBeNull();
  });
  it('يسمح بتقسيم الإجمالي على أكثر من وسيلة دفع ويتحقق من مجموعها', async () => {
    const r = await ok('orders.complete', sale({
      payment: [
        { method: 'CASH', amountMinor: 4000 },
        { method: 'CARD', amountMinor: 6000 },
      ],
    }));
    expect(r.payment).toEqual([
      { method: 'CASH', amount_minor: 4000 },
      { method: 'CARD', amount_minor: 6000 },
    ]);
    expect((await ok('shifts.current')).cash_sales_minor).toBe(4000);
    expect((await ok('shifts.current')).non_cash_sales_minor).toBe(6000);
    expect(await err('orders.complete', sale({
      payment: [{ method: 'CASH', amountMinor: 4000 }, { method: 'CARD', amountMinor: 5000 }],
    }))).toBe('PAYMENT_TOTAL_MISMATCH');
  });
  it('الأسعار من قاعدة البيانات وليست من الواجهة ولقطة السعر تبقى بعد التعديل', async () => {
    const r = await ok('orders.complete', { ...sale(), totalMinor: 1, items: [{ productId: coffee, quantity: 1, priceMinor: 1 }] }).catch((e) => e);
    expect(r.order?.total_minor ?? 5000).toBe(5000);
    await call('auth.logout'); await login('mgr');
    await ok('products.save', { id: coffee, categoryId: null, sku: 'C1', name: 'قهوة', priceMinor: 9999, costMinor: 2000, stockQty: 0, lowStockThreshold: 2, isActive: true });
    await call('auth.logout'); await login('cash');
    const old = get(db, 'SELECT id FROM orders LIMIT 1')!.id;
    expect((await ok('orders.get', { id: old })).items[0].unit_price_minor).toBe(5000);
  });
  it('لا يطبق الخصم اليدوي المرسل من واجهة قديمة', async () => {
    const r = await ok('orders.complete', sale({ discount: { type: 'PERCENT', value: 10 } }));
    expect(r.order.discount_minor).toBe(0);
    expect(r.order.total_minor).toBe(10000);
  });
  it('يعرض باقة المنتجات تلقائيًا ويحفظ اسم العرض والخصم في الطلب', async () => {
    await call('auth.logout'); await login('mgr');
    await ok('promotions.save', {
      name: 'باقة القهوة والكيك', code: null, type: 'BUNDLE', productIds: [coffee, cake],
      minQuantity: null, minAmountMinor: null, bundlePriceMinor: 10000, discountType: null,
      discountValue: null, rewardProductId: null, rewardQuantity: null, isActive: true,
    });
    await call('auth.logout'); await login('cash');
    const items = [{ productId: coffee, quantity: 1 }, { productId: cake, quantity: 1 }];
    const offer = await ok('promotions.evaluate', { items });
    expect(offer.discountMinor).toBe(2000);
    const order = await ok('orders.complete', sale({
      items, payment: [{ method: 'CASH', amountMinor: 10000 }],
    }));
    expect(order.order.subtotal_minor).toBe(12000);
    expect(order.order.discount_minor).toBe(2000);
    expect(order.order.promotion_name).toBe('باقة القهوة والكيك');
    expect(order.order.total_minor).toBe(10000);
  });
  it('يقبل عرض الباقة منتجًا واحدًا ويطبّق سعر العرض على كل وحدة', async () => {
    const today = new Date().getDay();
    await call('auth.logout'); await login('mgr');
    const promotion = await ok('promotions.save', {
      name: 'سعر القهوة الخاص', code: null, type: 'BUNDLE', productIds: [coffee],
      minQuantity: null, minAmountMinor: null, bundlePriceMinor: 4000, discountType: null,
      discountValue: null, rewardProductId: null, rewardQuantity: null, isActive: true,
      weekday: (today + 1) % 7,
    });
    await call('auth.logout'); await login('cash');
    expect(await ok('promotions.evaluate', {
      items: [{ productId: coffee, quantity: 1 }],
    })).toBeNull();
    await call('auth.logout'); await login('mgr');
    await ok('promotions.save', {
      id: promotion.id, name: 'سعر القهوة الخاص', code: null, type: 'BUNDLE', productIds: [coffee],
      minQuantity: null, minAmountMinor: null, bundlePriceMinor: 4000, discountType: null,
      discountValue: null, rewardProductId: null, rewardQuantity: null, isActive: true, weekday: today,
    });
    await call('auth.logout'); await login('cash');
    expect((await ok('promotions.evaluate', {
      items: [{ productId: coffee, quantity: 1 }],
    })).discountMinor).toBe(1000);
    expect((await ok('promotions.evaluate', {
      items: [{ productId: coffee, quantity: 2 }],
    })).discountMinor).toBe(2000);
  });
  it('يجمع خصومات العروض المؤهلة للمنتجات المختلفة بدلاً من اختيار أكبر خصم فقط', async () => {
    await call('auth.logout'); await login('mgr');
    await ok('promotions.save', {
      name: 'خصم القهوة', code: null, type: 'THRESHOLD_AMOUNT', productIds: [coffee],
      minQuantity: null, minAmountMinor: 5000, bundlePriceMinor: null, discountType: 'PERCENT',
      discountValue: 10, rewardProductId: null, rewardQuantity: null, isActive: true,
    });
    await ok('promotions.save', {
      name: 'خصم الكيك', code: null, type: 'THRESHOLD_AMOUNT', productIds: [cake],
      minQuantity: null, minAmountMinor: 7000, bundlePriceMinor: null, discountType: 'FIXED',
      discountValue: 1000, rewardProductId: null, rewardQuantity: null, isActive: true,
    });
    await call('auth.logout'); await login('cash');
    const offer = await ok('promotions.evaluate', {
      items: [{ productId: coffee, quantity: 1 }, { productId: cake, quantity: 1 }],
    });
    expect(offer.discountMinor).toBe(1500);
  });
  it('يتحقق من كود البرومو ويضيف المنتج المجاني للطلب ويخصم مخزونه', async () => {
    await call('auth.logout'); await login('mgr');
    await ok('promotions.save', {
      name: 'خصم الكود', code: 'SAVE10', type: 'THRESHOLD_AMOUNT', productIds: [],
      minQuantity: null, minAmountMinor: 9000, bundlePriceMinor: null, discountType: 'PERCENT',
      discountValue: 10, rewardProductId: null, rewardQuantity: null, usageLimit: 1, isActive: true,
    });
    await ok('promotions.save', {
      name: 'كيك هدية', code: null, type: 'FREE_ITEM', productIds: [coffee],
      minQuantity: null, minAmountMinor: null, bundlePriceMinor: null, discountType: null,
      discountValue: null, rewardProductId: cake, rewardQuantity: 1, isActive: true,
    });
    await call('auth.logout'); await login('cash');
    const codeOffer = await ok('promotions.evaluate', {
      items: [{ productId: coffee, quantity: 2 }], code: 'save10',
    });
    expect(codeOffer.discountMinor).toBe(1000);
    expect(await err('promotions.evaluate', {
      items: [{ productId: coffee, quantity: 1 }], code: 'SAVE10',
    })).toBe('PROMO_NOT_ELIGIBLE');
    const codedOrder = await ok('orders.complete', sale({
      items: [{ productId: coffee, quantity: 2 }],
      promoCode: 'save10',
      payment: [{ method: 'CASH', amountMinor: 9000 }],
    }));
    expect(codedOrder.order.promo_code).toBe('SAVE10');
    expect(codedOrder.order.promotion_name).toBe('خصم الكود');
    expect(await err('promotions.evaluate', {
      items: [{ productId: coffee, quantity: 2 }], code: 'SAVE10',
    })).toBe('PROMO_CODE_EXHAUSTED');
    const order = await ok('orders.complete', sale({
      items: [{ productId: coffee, quantity: 1 }],
      payment: [{ method: 'CASH', amountMinor: 5000 }],
    }));
    expect(order.order.promotion_name).toBe('كيك هدية');
    expect(order.order.subtotal_minor).toBe(12000);
    expect(order.order.discount_minor).toBe(7000);
    expect(order.items.find((item: any) => item.product_name_snapshot === 'كيك').line_total_minor).toBe(0);
    expect(stock(cake)).toBe(2);
  });
  it('يحفظ كود البرومو مع طلب الطاولة حتى يتم إنهاء الطلب', async () => {
    await ok('tableOrders.save', { tableId, items: [{ productId: coffee, quantity: 1 }], promoCode: 'SAVE10' });
    expect((await ok('tableOrders.get', { tableId })).promoCode).toBe('SAVE10');
    await ok('tableOrders.save', { tableId, items: [{ productId: coffee, quantity: 2 }] });
    expect((await ok('tableOrders.get', { tableId })).promoCode).toBe('SAVE10');
    await ok('tableOrders.save', { tableId, items: [{ productId: coffee, quantity: 2 }], promoCode: null });
    expect((await ok('tableOrders.get', { tableId })).promoCode).toBeNull();
  });
  it('المخزون غير الكافي يرفض البيع ولا يغيّر شيئًا (T-STK-01)', async () => {
    expect(await err('orders.complete', sale({ items: [{ productId: cake, quantity: 2 }, { productId: cake, quantity: 2 }] }))).toBe('INSUFFICIENT_STOCK');
    expect(stock(cake)).toBe(3);
    expect(get(db, 'SELECT COUNT(*) c FROM orders')!.c).toBe(0);
  });
  it('السماح بالمخزون السالب يعمل عبر الإعداد فقط', async () => {
    await call('auth.logout'); await login('admin');
    await ok('settings.update', { allow_negative_stock: '1' });
    await call('auth.logout'); await login('cash');
    await ok('orders.complete', sale({ items: [{ productId: cake, quantity: 5 }] }));
    expect(stock(cake)).toBe(-2);
  });
  it('منتج غير نشط لا يُباع (BR-04)', async () => {
    await call('auth.logout'); await login('mgr');
    await ok('products.save', { id: cake, categoryId: null, sku: null, name: 'كيك', priceMinor: 7000, costMinor: null, stockQty: 0, lowStockThreshold: 1, isActive: false });
    await call('auth.logout'); await login('cash');
    expect(await err('orders.complete', sale({ items: [{ productId: cake, quantity: 1 }] }))).toBe('PRODUCT_UNAVAILABLE');
  });
  it('فشل في منتصف المعاملة يرجّع كل شيء (T-POS-05 / NFR-REL-01)', () => {
    const user = session.user!;
    expect(() => completeOrder({ db, user, session }, sale(), { afterPayment: () => { throw new Error('boom'); } })).toThrow('boom');
    for (const t of ['orders', 'order_items', 'payments']) expect(get(db, `SELECT COUNT(*) c FROM ${t}`)!.c).toBe(0);
    expect(get(db, "SELECT COUNT(*) c FROM stock_movements WHERE movement_type='SALE'")!.c).toBe(0);
    expect(stock(coffee)).toBe(10);
    expect(get(db, "SELECT COUNT(*) c FROM audit_logs WHERE action='ORDER_COMPLETED'")!.c).toBe(0);
  });
  it('لا بيع بدون وردية مفتوحة (BR-03)', async () => {
    await ok('shifts.close', { countedCashMinor: 10000 });
    expect(await err('orders.complete', sale())).toBe('NO_OPEN_SHIFT');
  });
});

describe('الإلغاء (T-STK-02)', () => {
  it('المدير يلغي بسبب والمخزون يرجع مرة واحدة فقط', async () => {
    const r = await ok('orders.complete', sale());
    expect(await err('orders.void', { orderId: r.order.id, reason: 'خطأ' })).toBe('FORBIDDEN');
    await call('auth.logout'); await login('mgr');
    expect(await err('orders.void', { orderId: r.order.id, reason: 'ab' })).toBe('VALIDATION');
    await ok('orders.void', { orderId: r.order.id, reason: 'طلب خاطئ' });
    expect(stock(coffee)).toBe(10);
    expect(await err('orders.void', { orderId: r.order.id, reason: 'مرة تانية' })).toBe('ALREADY_VOIDED');
    expect(stock(coffee)).toBe(10);
    expect(get(db, "SELECT COUNT(*) c FROM audit_logs WHERE action='ORDER_VOIDED'")!.c).toBe(1);
  });
});

describe('الورديات والدرج (T-SHIFT / T-EXP)', () => {
  it('وردية بمبلغ سالب مرفوضة، ووردية ثانية مرفوضة (T-SHIFT-01)', async () => {
    expect(await err('shifts.open', { openingCashMinor: -1 })).toBe('VALIDATION');
    expect(await err('shifts.open', { openingCashMinor: 0 })).toBe('SHIFT_EXISTS');
  });
  it('المتوقع = افتتاحي + نقدي + إيداع − سحب − مصروف درج؛ غير النقدي لا يؤثر (T-SHIFT-02/03, T-EXP-01)', async () => {
    await ok('orders.complete', sale());                                                    // +10000 نقدي
    await ok('orders.complete', sale({ payment: { method: 'CARD' }, items: [{ productId: cake, quantity: 1 }] })); // بطاقة: لا يؤثر
    await ok('shifts.cashMove', { type: 'CASH_IN', amountMinor: 2000, reason: 'فكة' });
    expect(await err('shifts.cashMove', { type: 'CASH_OUT', amountMinor: 500, reason: 'بقشيش' })).toBe('VALIDATION');
    await call('auth.logout'); await login('admin'); await ok('shifts.open', { openingCashMinor: 0 });
    await call('auth.logout'); await login('cash');
    await ok('settings.get'); db.exec("UPDATE settings SET value='1' WHERE key='cashier_can_record_expenses'");
    const cat = (await ok('expenseCategories.list', {}))[0].id;
    await ok('expenses.create', { categoryId: cat, description: 'ثلج', amountMinor: 1500, paymentSource: 'CASH_DRAWER' });
    await ok('expenses.create', { categoryId: cat, description: 'إيجار', amountMinor: 99900, paymentSource: 'OUTSIDE_DRAWER' }); // لا يخصم من الدرج
    const cur = await ok('shifts.current');
    expect(cur.expected_cash_minor).toBe(10000 + 10000 + 2000 - 1500);
    expect(cur.non_cash_sales_minor).toBe(7000);
    const closed = await ok('shifts.close', { countedCashMinor: 19800 });
    expect(closed.expected_cash_minor).toBe(20500); expect(closed.variance_minor).toBe(-700);
    expect(closed.status).toBe('CLOSED');
  });
  it('الكاشير لا يسجل مصروفًا إلا لو الإعداد مفعّل', async () => {
    const cat = (await ok('expenseCategories.list', {}))[0].id;
    expect(await err('expenses.create', { categoryId: cat, description: 'x', amountMinor: 100, paymentSource: 'OUTSIDE_DRAWER' })).toBe('FORBIDDEN');
  });
  it('إلغاء طلب نقدي من وردية مغلقة يسجّل سحبًا في وردية المدير', async () => {
    const r = await ok('orders.complete', sale());
    await ok('shifts.close', { countedCashMinor: 20000 });
    await call('auth.logout'); await login('mgr');
    expect(await err('orders.void', { orderId: r.order.id, reason: 'مرتجع' })).toBe('NO_OPEN_SHIFT');
    await ok('shifts.open', { openingCashMinor: 5000 });
    await ok('orders.void', { orderId: r.order.id, reason: 'مرتجع' });
    expect((await ok('shifts.current')).expected_cash_minor).toBe(5000 - 10000);
  });
});

describe('التقارير (T-REP-01)', () => {
  it('تتطابق مع الطلبات المكتملة غير الملغاة', async () => {
    const a = await ok('orders.complete', sale());
    await ok('orders.complete', sale({ items: [{ productId: cake, quantity: 1 }], payment: { method: 'WALLET' } }));
    await call('auth.logout'); await login('mgr');
    await ok('orders.void', { orderId: a.order.id, reason: 'تجربة' }).catch(() => 0);
    await call('auth.logout'); await login('admin');
    const today = new Date(); const d = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const rep = await ok('reports.sales', { from: d, to: d });
    expect(rep.orders).toBe(1); expect(rep.net).toBe(7000); expect(rep.voidedCount).toBe(1);
    expect(rep.estimatedMarginMinor).toBeNull(); // تكلفة الكيك غير معروفة → لا هامش (FR-REP-07)
  });
  it('يعرض تقارير المنتجات والمستخدمين والسحب والإيداع والمصروفات حسب الفترة', async () => {
    const d = new Date();
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    await ok('orders.complete', sale());
    await ok('shifts.cashMove', { type: 'CASH_IN', amountMinor: 2000, reason: 'إيداع اختبار' });
    expect(await err('shifts.cashMove', { type: 'CASH_OUT', amountMinor: 500, reason: 'سحب اختبار' })).toBe('VALIDATION');

    await call('auth.logout'); await login('mgr');
    await ok('shifts.open', { openingCashMinor: 0 });
    const category = (await ok('expenseCategories.list', {}))[0];
    await ok('expenses.create', { categoryId: category.id, description: 'مصروف اختبار', amountMinor: 1200, paymentSource: 'CASH_DRAWER', expenseDate: day });

    await call('auth.logout'); await login('admin');
    const productReport = await ok('reports.data', { kind: 'products', from: day, to: day });
    expect(productReport.rows.find((row: any) => row.name === 'قهوة')).toMatchObject({ sold_qty: 2, revenue_minor: 10000 });
    const usersReport = await ok('reports.data', { kind: 'users', from: day, to: day });
    expect(usersReport.rows.find((row: any) => row.display_name === 'cash')).toMatchObject({ completed_orders: 1, sales_minor: 10000 });
    const cashReport = await ok('reports.data', { kind: 'cash', from: day, to: day });
    expect(cashReport.rows.map((row: any) => row.movement_type)).toContain('إيداع');
    const expensesReport = await ok('reports.data', { kind: 'expenses', from: day, to: day });
    expect(expensesReport.rows).toHaveLength(1);
    expect(expensesReport.rows[0]).toMatchObject({ description: 'مصروف اختبار', amount_minor: 1200 });
  });
});

describe('النسخ الاحتياطي (T-BKP)', () => {
  it('ينشئ نسخة سليمة ويرفض ملفًا تالفًا', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-'));
    const f = path.join(dir, 'b.db');
    createBackupFile(db, f);
    expect(validateBackupFile(f).version).toBe(LATEST_VERSION);
    const bad = path.join(dir, 'bad.db'); fs.writeFileSync(bad, 'not a database at all');
    expect(() => validateBackupFile(bad)).toThrow();
    expect(get(db, 'SELECT COUNT(*) c FROM users')!.c).toBe(3); // القاعدة الحالية لم تتأثر
  });
  it('المفاتيح الأجنبية مفعّلة (NFR-DATA-02)', () => {
    expect(get(db, 'PRAGMA foreign_keys')!.foreign_keys).toBe(1);
  });
});

describe('الطوابق وطلبات الطاولات ونقل الطلب (T-TABLES-ORDERS)', () => {
  it('إضافة طوابق وربط طاولات وتعديلها', async () => {
    await call('auth.logout'); await login('mgr');
    const f1 = await ok('floors.save', { name: 'الدور الأرضي', sortOrder: 1, isActive: true });
    const f2 = await ok('floors.save', { name: 'الروف', sortOrder: 2, isActive: true });
    expect(f1.id).toBeDefined();

    const tFloor = await ok('tables.save', { tableName: 'طاولة روف 1', floorId: f2.id, capacity: 6, isActive: true });
    expect(tFloor.id).toBeDefined();

    const tables = await ok('tables.list', { floorId: f2.id });
    expect(tables).toHaveLength(1);
    expect(tables[0].floor_name).toBe('الروف');

    // تعديل اسم الطابق ينعكس على الطاولات المرتبطة
    await ok('floors.save', { id: f2.id, name: 'الروف العلوي', sortOrder: 2, isActive: true });
    const tablesUpdated = await ok('tables.list', { floorId: f2.id });
    expect(tablesUpdated[0].floor_name).toBe('الروف العلوي');
  });

  it('حفظ طلبات مستقلة لكل طاولة وتخزين المنتجات', async () => {
    // إنشاء الطاولات كمدير
    await call('auth.logout'); await login('mgr');
    const t2 = (await ok('tables.save', { tableName: 'T2', area: null, capacity: 4, isActive: true })).id;
    const t3 = (await ok('tables.save', { tableName: 'T3', area: null, capacity: 2, isActive: true })).id;

    // تسجيل الدخول ككاشير وإجراء عمليات البيع والطلبات
    await call('auth.logout'); await login('cash');
    // فتح وردية للكاشير إذا لم تكن مفتوحة
    try { await ok('shifts.open', { openingCashMinor: 10000 }); } catch { /* الوردية مفتوحة بالفعل */ }

    // حفظ طلب على طاولة 1 (tableId المعرف مسبقاً في beforeEach)
    await ok('tableOrders.save', {
      tableId,
      items: [{ productId: coffee, quantity: 2 }, { productId: cake, quantity: 1 }],
      note: 'سكر زيادة',
    });

    // حفظ طلب مستقل على طاولة 2
    await ok('tableOrders.save', {
      tableId: t2,
      items: [{ productId: coffee, quantity: 1 }],
      note: 'سادة',
    });

    const o1 = await ok('tableOrders.get', { tableId });
    expect(o1).not.toBeNull();
    expect(o1.items).toHaveLength(2);
    expect(o1.totalMinor).toBe(19040); // 17,000 + 12% service charge
    expect(o1.note).toBe('سكر زيادة');

    const o2 = await ok('tableOrders.get', { tableId: t2 });
    expect(o2).not.toBeNull();
    expect(o2.items).toHaveLength(1);
    expect(o2.totalMinor).toBe(5600);
    expect(o2.note).toBe('سادة');

    // فحص قائمة الطاولات مع الطلبات النشطة
    const allTablesWithOrders = await ok('tables.listWithActiveOrders', {});
    const row1 = allTablesWithOrders.find((x: any) => x.id === tableId);
    const row2 = allTablesWithOrders.find((x: any) => x.id === t2);
    const row3 = allTablesWithOrders.find((x: any) => x.id === t3);

    expect(row1.activeOrder).not.toBeNull();
    expect(row2.activeOrder).not.toBeNull();
    expect(row3.activeOrder).toBeNull(); // طاولة فارغة

    // نقل الطلب من طاولة 1 إلى طاولة 3 الفارغة
    const transferRes = await ok('tableOrders.transfer', { fromTableId: tableId, toTableId: t3 });
    expect(transferRes.ok).toBe(true);
    expect(transferRes.merged).toBe(false);

    // طاولة 1 أصبحت فارغة
    expect(await ok('tableOrders.get', { tableId })).toBeNull();
    // طاولة 3 تحتوي على طلب طاولة 1
    const o3 = await ok('tableOrders.get', { tableId: t3 });
    expect(o3).not.toBeNull();
    expect(o3.items).toHaveLength(2);
    expect(o3.totalMinor).toBe(19040);

    // نقل بالدمج إلى طاولة 2 (التي تحتوي قهوة واحدة)
    const mergeRes = await ok('tableOrders.transfer', { fromTableId: t3, toTableId: t2, merge: true });
    expect(mergeRes.ok).toBe(true);
    expect(mergeRes.merged).toBe(true);

    // طاولة 2 الآن بها 3 قهوة (1 قديمة + 2 مدموجة) و 1 كيك
    const o2Merged = await ok('tableOrders.get', { tableId: t2 });
    expect(o2Merged.items).toHaveLength(2);
    const coffeeItem = o2Merged.items.find((x: any) => x.productId === coffee);
    expect(coffeeItem.quantity).toBe(3);
    expect(o2Merged.totalMinor).toBe(24640); // 22,000 + 12% service charge

    // إتمام ودفع الطلب لطاولة 2 يفرغ الطاولة تلقائياً ويخصم المخزون
    await ok('orders.complete', {
      serviceType: 'DINE_IN',
      tableId: t2,
      items: o2Merged.items.map((x: any) => ({ productId: x.productId, quantity: x.quantity })),
      payment: { method: 'CASH' },
    });

    expect(await ok('tableOrders.get', { tableId: t2 })).toBeNull();
    const finalTables = await ok('tables.listWithActiveOrders', {});
    expect(finalTables.find((x: any) => x.id === t2).activeOrder).toBeNull();
  });
});

describe('المطابخ والطباعة التدريجية للشيف وفلاتر التقارير', () => {
  it('يورّث مطبخ التصنيف للمنتجات مع السماح بتجاوز مستقل لكل منتج', async () => {
    await call('auth.logout'); await login('mgr');
    const bar = await ok('kitchens.save', { name: 'بار التصنيف', sortOrder: 1, isActive: true });
    const kitchen = await ok('kitchens.save', { name: 'مطبخ التصنيف', sortOrder: 2, isActive: true });
    const category = await ok('categories.save', {
      name: 'مشروبات الاختبار', sortOrder: 1, isActive: true, kitchenId: bar.id,
    });
    const inherited = await ok('products.save', {
      categoryId: category.id, name: 'منتج يتبع التصنيف', sku: null, priceMinor: 100,
      costMinor: null, stockQty: 0, lowStockThreshold: 0, isActive: true, kitchenOverride: false,
    });
    const custom = await ok('products.save', {
      categoryId: category.id, name: 'منتج بمطبخ خاص', sku: null, kitchenId: bar.id,
      kitchenOverride: true, priceMinor: 100, costMinor: null, stockQty: 0, lowStockThreshold: 0, isActive: true,
    });

    await ok('categories.save', {
      id: category.id, name: 'مشروبات الاختبار', sortOrder: 1, isActive: true, kitchenId: kitchen.id,
    });
    let products = await ok('products.list', {});
    expect(products.find((product: any) => product.id === inherited.id)).toMatchObject({
      kitchen_id: kitchen.id, kitchen_override: 0,
    });
    expect(products.find((product: any) => product.id === custom.id)).toMatchObject({
      kitchen_id: bar.id, kitchen_override: 1,
    });

    await ok('products.save', {
      id: custom.id, categoryId: category.id, name: 'منتج بمطبخ خاص', sku: null,
      kitchenId: bar.id, kitchenOverride: true, priceMinor: 100, costMinor: null,
      stockQty: 0, lowStockThreshold: 0, isActive: true,
    });
    expect((await ok('categories.list', {})).find((item: any) => item.id === category.id).kitchen_id).toBe(kitchen.id);
  });

  it('ينشئ مطابخ ويربطها بالمنتجات ويطبع للشيف مرة واحدة لكل كمية مع فصل ورق كل مطبخ', async () => {
    await call('auth.logout'); await login('mgr');
    const bar = await ok('kitchens.save', { name: 'البار', sortOrder: 1, isActive: true });
    const kitchen = await ok('kitchens.save', { name: 'المطبخ', sortOrder: 2, isActive: true });
    expect(await err('kitchens.save', { name: 'البار', sortOrder: 3, isActive: true })).toBe('DUPLICATE');

    const tea = (await ok('products.save', {
      categoryId: null, kitchenId: bar.id, sku: null, name: 'شاي', priceMinor: 2000, costMinor: 500, stockQty: 20, lowStockThreshold: 2, isActive: true,
    })).id;
    await ok('products.save', {
      id: coffee, categoryId: null, kitchenId: bar.id, sku: 'C1', name: 'قهوة', priceMinor: 5000, costMinor: 2000, stockQty: 10, lowStockThreshold: 2, isActive: true,
    });
    await ok('products.save', {
      id: cake, categoryId: null, kitchenId: kitchen.id, sku: null, name: 'كيك', priceMinor: 7000, costMinor: null, stockQty: 10, lowStockThreshold: 1, isActive: true,
    });

    const prods = await ok('products.list', {});
    expect(prods.find((p: any) => p.id === coffee).kitchen_name).toBe('البار');
    expect(prods.find((p: any) => p.id === cake).kitchen_name).toBe('المطبخ');

    await call('auth.logout'); await login('cash');
    const printedSlips: any[] = [];
    native.printReceiptData = async (_ctx: any, receipt: any) => {
      printedSlips.push(receipt);
      return { ok: true };
    };

    const printSessionId = 'kitchen-delta-session';
    await ok('tableOrders.save', {
      tableId,
      items: [{ productId: coffee, quantity: 2 }, { productId: cake, quantity: 1 }],
    });

    // الطباعة الأولى: 2 مطبخ مختلفين => ورقتين (البار والمطبخ)
    expect(await ok('orders.previewPrint', {
      serviceType: 'DINE_IN', tableId, printSessionId, isKitchen: true,
      items: [{ productId: coffee, quantity: 2 }, { productId: cake, quantity: 1 }],
    })).toEqual({ ok: true });
    expect(printedSlips).toHaveLength(2);
    expect(printedSlips[0].kitchenName).toBe('البار');
    expect(printedSlips[0].items).toEqual([expect.objectContaining({ product_name_snapshot: 'قهوة', quantity: 2 })]);
    expect(printedSlips[1].kitchenName).toBe('المطبخ');
    expect(printedSlips[1].items).toEqual([expect.objectContaining({ product_name_snapshot: 'كيك', quantity: 1 })]);

    // محاولة طباعة ثانية بدون تعديل => مرفوضة ولا تطبع أي ورقة جديدة
    printedSlips.length = 0;
    const dup = await ok('orders.previewPrint', {
      serviceType: 'DINE_IN', tableId, printSessionId, isKitchen: true,
      items: [{ productId: coffee, quantity: 2 }, { productId: cake, quantity: 1 }],
    });
    expect(dup.ok).toBe(false);
    expect(printedSlips).toHaveLength(0);

    // زيادة القهوة من 2 إلى 3 وإضافة شاي (1) => يطبع فقط البار بورقة واحدة فيها قهوة (1) وشاي (1)
    await ok('tableOrders.save', {
      tableId,
      items: [{ productId: coffee, quantity: 3 }, { productId: cake, quantity: 1 }, { productId: tea, quantity: 1 }],
    });
    expect((await ok('tableOrders.get', { tableId })).kitchenPrinted).toEqual({ [coffee]: 2, [cake]: 1 });

    expect(await ok('orders.previewPrint', {
      serviceType: 'DINE_IN', tableId, printSessionId, isKitchen: true,
      items: [{ productId: coffee, quantity: 3 }, { productId: cake, quantity: 1 }, { productId: tea, quantity: 1 }],
    })).toEqual({ ok: true });
    expect(printedSlips).toHaveLength(1);
    expect(printedSlips[0].kitchenName).toBe('البار');
    expect(printedSlips[0].items).toEqual([
      expect.objectContaining({ product_name_snapshot: 'قهوة', quantity: 1 }),
      expect.objectContaining({ product_name_snapshot: 'شاي', quantity: 1 }),
    ]);

    // محاولة أخرى بعد الطباعة => مرفوضة
    printedSlips.length = 0;
    const dup2 = await ok('orders.previewPrint', {
      serviceType: 'DINE_IN', tableId, printSessionId, isKitchen: true,
      items: [{ productId: coffee, quantity: 3 }, { productId: cake, quantity: 1 }, { productId: tea, quantity: 1 }],
    });
    expect(dup2.ok).toBe(false);
    expect(printedSlips).toHaveLength(0);
  });

  it('لا يسجل الأصناف كمطبوعة للشيف عند فشل الطابعة ويعمل مع طلبات التيك أواي', async () => {
    const slips: any[] = [];
    native.printReceiptData = async () => ({ ok: false, reason: 'no paper' });
    const sessionId = 'takeaway-kitchen-session';
    const failRes = await ok('orders.previewPrint', {
      serviceType: 'TAKEAWAY', printSessionId: sessionId, isKitchen: true,
      items: [{ productId: coffee, quantity: 1 }],
    });
    expect(failRes.ok).toBe(false);
    expect(await ok('orders.kitchenPrintState', { serviceType: 'TAKEAWAY', printSessionId: sessionId })).toEqual({});

    native.printReceiptData = async (_ctx: any, r: any) => { slips.push(r); return { ok: true }; };
    expect(await ok('orders.previewPrint', {
      serviceType: 'TAKEAWAY', printSessionId: sessionId, isKitchen: true,
      items: [{ productId: coffee, quantity: 1 }],
    })).toEqual({ ok: true });
    expect(slips).toHaveLength(1);
    expect(await ok('orders.kitchenPrintState', { serviceType: 'TAKEAWAY', printSessionId: sessionId })).toEqual({ [coffee]: 1 });
  });

  it('يفلتر التقارير وسجل الطلبات حسب التيك أواي فقط والصالة فقط والديليفاري فقط', async () => {
    // طلب صالة
    await ok('orders.complete', sale({ serviceType: 'DINE_IN', tableId, items: [{ productId: coffee, quantity: 1 }], payment: { method: 'CASH' } }));
    // طلب تيك أواي استلام
    await ok('orders.complete', sale({ serviceType: 'TAKEAWAY', takeawayType: 'PICKUP', items: [{ productId: cake, quantity: 1 }], payment: { method: 'CASH' } }));

    // طلب ديليفاري عبر مستخدم تيك أواي
    await call('auth.logout'); await login('admin');
    const roleName = 'كاشير توصيل';
    await ok('roles.save', { name: roleName, permissions: ['pos.sell', 'orders.read', 'products.read', 'shift.use'], isTakeawayOnly: true });
    await ok('users.create', { username: 'deliv1', displayName: 'deliv1', role: roleName, password: 'secret1' });
    db.exec("UPDATE users SET must_change_password=0 WHERE username='deliv1'");
    await call('auth.logout'); await login('deliv1');
    await ok('shifts.open', { openingCashMinor: 0 });
    await ok('orders.complete', sale({
      serviceType: 'TAKEAWAY', takeawayType: 'DELIVERY',
      deliveryDriverName: 'محمد', deliveryAddress: 'المعادي', customerName: 'عميل', customerPhone: '01000000000',
      deliveryFeeMinor: 1000, items: [{ productId: coffee, quantity: 2 }], payment: { method: 'CASH' },
    }));

    await call('auth.logout'); await login('admin');
    const d = new Date();
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

    const allSales = await ok('reports.sales', { from: day, to: day, serviceFilter: 'ALL' });
    expect(allSales.orders).toBe(3);

    const dineInSales = await ok('reports.sales', { from: day, to: day, serviceFilter: 'DINE_IN' });
    expect(dineInSales.orders).toBe(1);
    expect(dineInSales.net).toBe(5600); // 5000 + 12% service

    const takeawaySales = await ok('reports.sales', { from: day, to: day, serviceFilter: 'TAKEAWAY' });
    expect(takeawaySales.orders).toBe(1);
    expect(takeawaySales.net).toBe(7000);

    const deliverySales = await ok('reports.sales', { from: day, to: day, serviceFilter: 'DELIVERY' });
    expect(deliverySales.orders).toBe(1);
    expect(deliverySales.net).toBe(10000);
    expect(deliverySales.deliveryTotal).toBe(1000);
    const summary = await ok('reports.data', { kind: 'sales_summary', from: day, to: day });
    expect(summary.rows[0]).toMatchObject({
      sales_minor: 22600, delivery_minor: 1000, takeaway_minor: 17000, dine_in_minor: 5600,
      cash_sales_minor: 22600, cash_deposit_minor: 0, expenses_minor: 0,
      drawer_expenses_minor: 0, cash_movement_net_minor: 22600,
    });

    expect((await ok('reports.data', { kind: 'orders', from: day, to: day, serviceFilter: 'DINE_IN' })).rows).toHaveLength(1);
    expect((await ok('reports.data', { kind: 'orders', from: day, to: day, serviceFilter: 'TAKEAWAY' })).rows).toHaveLength(1);
    expect((await ok('reports.data', { kind: 'orders', from: day, to: day, serviceFilter: 'DELIVERY' })).rows).toHaveLength(1);

    expect(await ok('orders.list', { from: day, to: day, serviceFilter: 'DINE_IN' })).toHaveLength(1);
    expect(await ok('orders.list', { from: day, to: day, serviceFilter: 'TAKEAWAY' })).toHaveLength(1);
    expect(await ok('orders.list', { from: day, to: day, serviceFilter: 'DELIVERY' })).toHaveLength(1);
  });
});
