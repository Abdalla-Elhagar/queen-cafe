import { z, type ZodType } from 'zod';
import type { DB } from './db/connection';
import { can, PERMISSION_KEYS, type Permission } from '../shared/permissions';
import { AppError, zDate, zId, zMinor, zReason, zText } from './util';
import type { Ctx, Session } from './services/ctx';
import * as auth from './services/auth';
import * as catalog from './services/catalog';
import * as tableOrders from './services/tableOrders';
import * as inventory from './services/inventory';
import * as warehouse from './services/warehouse';
import * as orders from './services/orders';
import * as promotions from './services/promotions';
import * as shifts from './services/shifts';
import * as expenses from './services/expenses';
import * as reports from './services/reports';
import * as settings from './services/settings';
import * as license from './services/license';
import { listAudit } from './services/audit';
import * as backup from './services/backup';
import type { ReportKind, ServiceFilter } from '../shared/types';
import { recordPrintEvent } from './services/printEvents';

/** الدوال التي تحتاج واجهات Electron (نوافذ حوار، طباعة، استبدال قاعدة البيانات) — تُحقن من main.ts */
export interface Native {
  printReceiptData(ctx: Ctx, receipt: import('../shared/types').ReceiptData): Promise<{ ok: boolean; reason?: string }>;
  printShiftSummary(ctx: Ctx, shiftId: number): Promise<{ ok: boolean; reason?: string }>;
  exportCsv(ctx: Ctx, i: { kind: 'orders' | 'products' | 'expenses' | 'shifts'; from: string; to: string; serviceFilter?: ServiceFilter }): Promise<{ saved: boolean; path?: string }>;
  exportReport(ctx: Ctx, i: { kind: ReportKind; format: 'xlsx' | 'pdf'; from: string; to: string; serviceFilter?: ServiceFilter }): Promise<{ saved: boolean; path?: string }>;
  printReport(ctx: Ctx, i: { kind: ReportKind; from: string; to: string; serviceFilter?: ServiceFilter }): Promise<{ ok: boolean; reason?: string }>;
  backupCreate(ctx: Ctx): Promise<{ saved: boolean; path?: string }>;
  backupRestore(ctx: Ctx): Promise<{ restored: boolean }>;
  backupChooseDirectory(): Promise<{ selected: boolean; path?: string }>;
  systemInfo(ctx: Ctx): Promise<{ version: string; dbPath: string; backupsDir: string }>;
  printers(ctx: Ctx): Promise<string[]>;
}

interface Def {
  schema?: ZodType;
  perm?: Permission | Permission[];
  public?: boolean;      // لا يحتاج تسجيل دخول
  allowMustChange?: boolean; // مسموح حتى لو المستخدم مطالب بتغيير كلمة المرور
  adminOnly?: boolean;
  run: (ctx: Ctx, input: any) => unknown | Promise<unknown>;
}

const none = z.object({}).optional();
const range = z.object({ from: zDate, to: zDate });
const serviceFilter = z.enum(['ALL', 'TAKEAWAY', 'DINE_IN', 'DELIVERY']).optional();
const role = zText(40).min(1);
const permission = z.enum(PERMISSION_KEYS as [Permission, ...Permission[]]);
const qty = z.number().positive().max(100000);
const password = z.string().min(1).max(200);
const HALL_METHODS = new Set([
  'floors.list', 'floors.save', 'floors.delete', 'tables.list', 'tables.listWithActiveOrders',
  'tables.save', 'tables.delete', 'tableOrders.get', 'tableOrders.save', 'tableOrders.clear',
  'tableOrders.transfer', 'products.seedDemo',
]);

export type Result = { ok: true; data: unknown } | { ok: false; error: { code: string; message: string } };

export function createDispatcher(getDb: () => DB, session: Session, native: Native) {
  const R: Record<string, Def> = {
    // ---- auth ----
    'auth.needsSetup': { public: true, run: () => auth.needsSetup(getDb()) },
    'auth.setup': { public: true, schema: z.object({ username: zText(50).min(3), displayName: zText(80).min(1), password }),
      run: (_c, i) => auth.setupAdmin(getDb(), session, i) },
    'auth.login': { public: true, schema: z.object({ username: z.string().trim().min(1).max(50), password }),
      run: (_c, i) => auth.login(getDb(), session, i) },
    'auth.logout': { allowMustChange: true, run: () => auth.logout(getDb(), session) },
    'auth.me': { public: true, run: () => auth.currentSessionUser(getDb(), session) },
    'auth.changePassword': { allowMustChange: true, schema: z.object({ oldPassword: password, newPassword: password }),
      run: (c, i) => auth.changePassword(c, i) },
    // ---- license ----
    'license.status': { public: true, run: (c) => license.status(c.db) },
    'license.renew': { public: true, schema: z.object({
      password, expires_at: z.string().datetime(),
    }), run: (c, i) => license.renew(c, i) },
    'license.configure': { adminOnly: true, schema: z.object({
      expires_at: z.string().datetime(), password: z.string().max(200), password_confirmation: z.string().max(200),
    }), run: (c, i) => license.configure(c, i) },
    // ---- users ----
    'users.list': { perm: 'users.manage', run: (c) => auth.listUsers(c) },
    'users.create': { perm: 'users.manage', schema: z.object({ username: zText(50).min(3), displayName: zText(80).min(1), role, password }),
      run: (c, i) => auth.createUser(c, i) },
    'users.update': { perm: 'users.manage', schema: z.object({ id: zId, displayName: zText(80).min(1), role, isActive: z.boolean() }),
      run: (c, i) => auth.updateUser(c, i) },
    'users.resetPassword': { perm: 'users.manage', schema: z.object({ id: zId, newPassword: password }), run: (c, i) => auth.resetPassword(c, i) },
    'roles.list': { perm: 'users.manage', run: (c) => auth.listRoles(c) },
    'roles.save': { adminOnly: true, schema: z.object({
      id: zId.optional(), builtinRole: z.enum(['Manager', 'Cashier']).optional(), name: zText(40).min(2),
      permissions: z.array(permission).max(PERMISSION_KEYS.length), isTakeawayOnly: z.boolean(),
    }), run: (c, i) => auth.saveRoleDefinition(c, i) },
    'roles.delete': { adminOnly: true, schema: z.object({ id: zId }), run: (c, i) => auth.deleteRole(c, i) },
    // ---- catalog ----
    'categories.list': { perm: 'products.read', schema: z.object({ includeArchived: z.boolean().optional() }), run: (c, i) => catalog.listCategories(c, i) },
    'categories.save': { perm: 'products.manage',
      schema: z.object({ id: zId.optional(), name: zText(60).min(1), sortOrder: z.number().int().min(0).max(9999),
        isActive: z.boolean(), kitchenId: zId.nullable().optional() }),
      run: (c, i) => catalog.saveCategory(c, i) },
    'kitchens.list': { perm: 'products.read', schema: z.object({ includeArchived: z.boolean().optional() }), run: (c, i) => catalog.listKitchens(c, i) },
    'kitchens.save': { perm: 'products.manage',
      schema: z.object({
        id: zId.optional(),
        name: zText(60).min(1, 'اسم المطبخ مطلوب'),
        sortOrder: z.number().int().min(0).max(9999).default(0),
        isActive: z.boolean().default(true),
      }),
      run: (c, i) => catalog.saveKitchen(c, i) },
    'products.list': { perm: 'products.read',
      schema: z.object({ search: zText(60).optional(), categoryId: zId.nullable().optional(), status: z.enum(['active', 'inactive', 'all']).optional() }),
      run: (c, i) => catalog.listProducts(c, i) },
    'products.save': { perm: 'products.manage', schema: z.object({
      id: zId.optional(), categoryId: zId.nullable(), kitchenId: zId.nullable().optional(), kitchenOverride: z.boolean().optional(),
      sku: zText(40).nullable(), name: zText(100).min(1, 'اسم المنتج مطلوب'),
      description: zText(300).nullable().optional(), priceMinor: zMinor, costMinor: zMinor.nullable(),
      stockQty: z.number().min(0).max(1_000_000), lowStockThreshold: z.number().min(0).max(1_000_000), isActive: z.boolean() }),
      run: (c, i) => catalog.saveProduct(c, i) },
    'products.seedDemo': { perm: 'products.manage', run: (c) => catalog.seedDemo(c) },
    'promotions.list': { perm: 'promotions.manage', run: (c) => promotions.listPromotions(c) },
    'promotions.save': { perm: 'promotions.manage', schema: z.object({
      id: zId.optional(), name: zText(80).min(1), code: zText(30).nullable(),
      type: z.enum(['BUNDLE', 'THRESHOLD_QTY', 'THRESHOLD_AMOUNT', 'FREE_ITEM']),
      productIds: z.array(zId).max(10), minQuantity: z.number().int().positive().nullable(),
      minAmountMinor: zMinor.nullable(), bundlePriceMinor: zMinor.nullable(),
      weekday: z.number().int().min(0).max(6).nullable().optional(),
      discountType: z.enum(['FIXED', 'PERCENT']).nullable(), discountValue: z.number().int().positive().max(1_000_000_000).nullable(),
      rewardProductId: zId.nullable(), rewardQuantity: z.number().positive().max(1000).nullable(),
      usageLimit: z.number().int().positive().max(1_000_000).nullable().optional(), isActive: z.boolean(),
    }), run: (c, i) => promotions.savePromotion(c, i) },
    'promotions.evaluate': { perm: 'pos.sell', schema: z.object({
      items: z.array(z.object({ productId: zId, quantity: qty })).min(1).max(200),
      code: zText(30).nullable().optional(),
    }), run: (c, i) => promotions.evaluateForOrder(c, i) },
    // ---- floors & tables ----
    'floors.list': { perm: ['products.read', 'tables.manage'], schema: z.object({ includeInactive: z.boolean().optional() }), run: (c, i) => catalog.listFloors(c, i) },
    'floors.save': { perm: 'tables.manage', schema: z.object({
      id: zId.optional(), name: zText(60).min(1, 'اسم الطابق مطلوب'), sortOrder: z.number().int().min(0).max(9999), isActive: z.boolean() }),
      run: (c, i) => catalog.saveFloor(c, i) },
    'floors.delete': { perm: 'tables.manage', schema: z.object({ id: zId }), run: (c, i) => catalog.deleteFloor(c, i) },
    'tables.list': { perm: ['products.read', 'tables.manage'], schema: z.object({ includeInactive: z.boolean().optional(), floorId: zId.nullable().optional() }), run: (c, i) => catalog.listTables(c, i) },
    'tables.listWithActiveOrders': { perm: 'pos.sell', schema: z.object({ floorId: zId.nullable().optional() }), run: (c, i) => tableOrders.listTablesWithActiveOrders(c, i) },
    'tables.save': { perm: 'tables.manage', schema: z.object({
      id: zId.optional(), tableName: zText(40).min(1, 'اسم الطاولة مطلوب'), floorId: zId.nullable().optional(), area: zText(40).nullable().optional(), capacity: z.number().int().positive().max(100).nullable().optional(), isActive: z.boolean() }),
      run: (c, i) => catalog.saveTable(c, i) },
    'tables.delete': { perm: 'tables.manage', schema: z.object({ id: zId }), run: (c, i) => catalog.deleteTable(c, i) },
    // ---- active table orders ----
    'tableOrders.get': { perm: 'pos.sell', schema: z.object({ tableId: zId }), run: (c, i) => tableOrders.getTableOrder(c, i) },
    'tableOrders.save': { perm: 'pos.sell', schema: z.object({
      tableId: zId,
      items: z.array(z.object({ productId: zId, quantity: qty, note: zText(200).nullable().optional() })),
      promoCode: zText(30).nullable().optional(),
      note: zText(300).nullable().optional() }),
      run: (c, i) => tableOrders.saveTableOrder(c, i) },
    'tableOrders.clear': { perm: 'pos.sell', schema: z.object({ tableId: zId }), run: (c, i) => tableOrders.clearTableOrder(c, i) },
    'tableOrders.transfer': { perm: 'pos.sell', schema: z.object({ fromTableId: zId, toTableId: zId, merge: z.boolean().optional() }), run: (c, i) => tableOrders.transferTableOrder(c, i) },
    // ---- inventory ----
    'inventory.adjust': { perm: 'inventory.manage', schema: z.object({
      productId: zId, type: z.enum(['STOCK_IN', 'STOCK_OUT', 'ADJUSTMENT']), quantity: z.number().min(0).max(1_000_000), reason: zReason }),
      run: (c, i) => inventory.adjustStock(c, i) },
    'inventory.movements': { perm: 'inventory.manage', schema: z.object({ productId: zId.optional(), limit: z.number().int().max(1000).optional() }),
      run: (c, i) => inventory.listMovements(c, i) },
    'inventory.lowStock': { perm: 'products.read', run: (c) => inventory.lowStock(c) },
    // ---- raw-material warehouse (independent from products) ----
    'warehouse.items': { perm: 'warehouse.manage', run: (c) => warehouse.listItems(c) },
    'warehouse.createItem': { perm: 'warehouse.manage', schema: z.object({
      name: zText(100).min(1, 'اسم المادة مطلوب'),
      unit: zText(30).min(1, 'وحدة القياس مطلوبة'),
    }), run: (c, i) => warehouse.createItem(c, i) },
    'warehouse.adjust': { perm: 'warehouse.manage', schema: z.object({
      itemId: zId, type: z.enum(['STOCK_IN', 'STOCK_OUT', 'ADJUSTMENT']),
      quantity: z.number().min(0).max(1_000_000), reason: zReason,
    }), run: (c, i) => warehouse.adjustItem(c, i) },
    'warehouse.movements': { perm: 'warehouse.manage', schema: z.object({
      itemId: zId.optional(), limit: z.number().int().max(1000).optional(),
    }), run: (c, i) => warehouse.listMovements(c, i) },
    // ---- orders ----
    'orders.complete': { perm: 'pos.sell', schema: z.object({
      serviceType: z.enum(['DINE_IN', 'TAKEAWAY']), tableId: zId.nullable().optional(),
      items: z.array(z.object({ productId: zId, quantity: qty })).min(1).max(200),
      takeawayType: z.enum(['PICKUP', 'DELIVERY']).optional(),
      deliveryDriverName: zText(100).nullable().optional(),
      deliveryAddress: zText(300).nullable().optional(),
      customerName: zText(100).nullable().optional(),
      customerPhone: zText(40).nullable().optional(),
      deliveryFeeMinor: zMinor.optional(),
      promoCode: zText(30).nullable().optional(),
      printSessionId: z.string().max(100).nullable().optional(),
      payment: z.union([
        z.object({ method: z.enum(['CASH', 'CARD', 'WALLET', 'OTHER']), reference: zText(100).nullable().optional() }),
        z.array(z.object({
          method: z.enum(['CASH', 'CARD', 'WALLET', 'OTHER']),
          amountMinor: z.number().int().min(0).max(1_000_000_000),
          reference: zText(100).nullable().optional(),
        })).min(1).max(4),
      ]),
      note: zText(300).nullable().optional() }),
      run: (c, i) => orders.completeOrder(c, i) },
    'orders.takeawayDrafts': { perm: 'pos.sell', run: (c) => orders.listTakeawayDrafts(c) },
    'orders.getTakeawayDraft': { perm: 'pos.sell', schema: z.object({ id: zId }),
      run: (c, i) => orders.getTakeawayDraft(c, i) },
    'orders.deleteTakeawayDraft': { perm: 'pos.sell', schema: z.object({ id: zId }),
      run: (c, i) => orders.deleteTakeawayDraft(c, i) },
    'orders.saveTakeawayDraft': { perm: 'pos.sell', schema: z.object({
      id: zId.optional(), status: z.enum(['HELD', 'OUT_FOR_DELIVERY']),
      items: z.array(z.object({ productId: zId, quantity: qty })).min(1).max(200),
      takeawayType: z.enum(['PICKUP', 'DELIVERY']),
      deliveryDriverName: zText(100).nullable().optional(),
      deliveryAddress: zText(300).nullable().optional(),
      customerName: zText(100).nullable().optional(),
      customerPhone: zText(40).nullable().optional(),
      deliveryFeeMinor: zMinor.optional(), promoCode: zText(30).nullable().optional(),
      note: zText(300).nullable().optional(), printSessionId: z.string().max(100).nullable().optional(),
    }), run: (c, i) => orders.saveTakeawayDraft(c, i) },
    'orders.completeTakeawayDraft': { perm: 'pos.sell', schema: z.object({
      id: zId,
      payment: z.array(z.object({
        method: z.enum(['CASH', 'CARD', 'WALLET', 'OTHER']),
        amountMinor: z.number().int().min(0).max(1_000_000_000),
        reference: zText(100).nullable().optional(),
      })).min(1).max(4),
    }), run: (c, i) => orders.completeTakeawayDraft(c, i) },
    'orders.list': { perm: 'orders.read', schema: range.extend({ status: z.enum(['COMPLETED', 'VOIDED']).optional(), serviceFilter, search: zText(30).optional() }),
      run: (c, i) => orders.listOrders(c, i) },
    'orders.get': { perm: 'orders.read', schema: z.object({ id: zId }), run: (c, i) => orders.getOrder(c, i) },
    'orders.void': { perm: 'orders.void', schema: z.object({ orderId: zId, reason: zReason }), run: (c, i) => orders.voidOrder(c, i) },
    'orders.previewPrint': { perm: 'pos.sell', schema: z.object({
      serviceType: z.enum(['DINE_IN', 'TAKEAWAY']), tableId: zId.nullable().optional(),
      items: z.array(z.object({ productId: zId, quantity: qty })).min(1).max(200),
      takeawayType: z.enum(['PICKUP', 'DELIVERY']).optional(),
      deliveryDriverName: zText(100).nullable().optional(),
      deliveryAddress: zText(300).nullable().optional(),
      customerName: zText(100).nullable().optional(),
      customerPhone: zText(40).nullable().optional(),
      deliveryFeeMinor: zMinor.optional(),
      promoCode: zText(30).nullable().optional(),
      printSessionId: z.string().max(100).nullable().optional(),
      note: zText(300).nullable().optional(),
      isKitchen: z.boolean().optional(),
    }), run: async (c, i) => {
      if (i.isKitchen) {
        return await orders.printKitchenOrder(c, i, (receipt) => native.printReceiptData(c, receipt));
      }
      const receipt = orders.previewOrder(c, i);
      const result = await native.printReceiptData(c, receipt);
      recordPrintEvent(c, {
        receipt,
        printType: 'BEFORE_PAYMENT',
        result,
        tableId: i.tableId,
        sessionId: i.printSessionId,
      });
      return result;
    } },
    'orders.kitchenPrintState': { perm: 'pos.sell', schema: z.object({
      serviceType: z.enum(['DINE_IN', 'TAKEAWAY']),
      tableId: zId.nullable().optional(),
      printSessionId: z.string().max(100).nullable().optional(),
    }), run: (c, i) => orders.getKitchenPrintState(c, i) },
    'orders.print': { perm: 'orders.read', schema: z.object({ id: zId }),
      run: async (c, i) => {
        const receipt = orders.getOrder(c, i);
        const result = await native.printReceiptData(c, receipt);
        recordPrintEvent(c, { receipt, printType: 'AFTER_PAYMENT', result });
        return result;
      } },
    // ---- shifts ----
    'shifts.current': { perm: 'shift.use', run: (c) => shifts.currentShift(c) },
    'shifts.open': { perm: 'shift.use', schema: z.object({ openingCashMinor: zMinor, note: zText(200).nullable().optional() }), run: (c, i) => shifts.openShift(c, i) },
    'shifts.cashMove': { perm: 'shift.use', schema: z.object({ type: z.enum(['CASH_IN', 'CASH_OUT']), amountMinor: zMinor.refine((n) => n > 0), reason: zReason }),
      run: (c, i) => shifts.cashMove(c, i) },
    'shifts.close': { perm: 'shift.use', schema: z.object({ shiftId: zId.optional(), countedCashMinor: zMinor, note: zText(300).nullable().optional() }),
      run: async (c, i) => {
        const summary = shifts.closeShift(c, i);
        const printResult = await native.printShiftSummary(c, summary.id);
        return { ...summary, printResult };
      } },
    'shifts.list': { perm: 'shift.use', schema: range, run: (c, i) => shifts.listShifts(c, i) },
    // ---- expenses ----
    'expenseCategories.list': { perm: 'products.read', schema: z.object({ includeInactive: z.boolean().optional() }), run: (c, i) => expenses.listExpenseCategories(c, i) },
    'expenseCategories.save': { perm: 'expenses.manage', schema: z.object({ id: zId.optional(), name: zText(60).min(1), isActive: z.boolean() }),
      run: (c, i) => expenses.saveExpenseCategory(c, i) },
    // الصلاحية الدقيقة للكاشير (إعداد cashier_can_record_expenses) تُفحص داخل الخدمة
    'expenses.create': { perm: 'shift.use', schema: z.object({ categoryId: zId, description: zText(200).min(1, 'الوصف مطلوب'), amountMinor: zMinor,
      paymentSource: z.enum(['CASH_DRAWER', 'OUTSIDE_DRAWER']), expenseDate: zDate.optional() }), run: (c, i) => expenses.createExpense(c, i) },
    'expenses.list': { perm: 'expenses.manage', schema: range.extend({ categoryId: zId.nullable().optional(), status: z.enum(['ACTIVE', 'VOIDED']).optional() }),
      run: (c, i) => expenses.listExpenses(c, i) },
    'expenses.void': { perm: 'expenses.manage', schema: z.object({ id: zId, reason: zReason }), run: (c, i) => expenses.voidExpense(c, i) },
    // ---- reports ----
    'reports.dashboard': { perm: 'shift.use', run: (c) => reports.dashboard(c) },
    'reports.sales': { perm: 'reports.view', schema: range.extend({ serviceFilter }), run: (c, i) => reports.salesReport(c, i) },
    'reports.shifts': { perm: 'shifts.review', schema: range, run: (c, i) => shifts.listShifts(c, i) },
    'reports.data': { perm: 'reports.view', schema: range.extend({ kind: z.enum(['orders', 'products', 'users', 'cash', 'expenses', 'prints', 'sales_summary']), serviceFilter }),
      run: (c, i) => reports.reportData(c.db, i.kind, i.from, i.to, c.user.isTakeawayOnly, i.serviceFilter) },
    'reports.printEvent': { perm: 'reports.view', schema: z.object({ id: zId }),
      run: (c, i) => reports.getPrintEvent(c, i) },
    'reports.export': { perm: 'reports.view', schema: range.extend({
      kind: z.enum(['orders', 'products', 'users', 'cash', 'expenses', 'prints', 'sales_summary']), format: z.enum(['xlsx', 'pdf']), serviceFilter,
    }), run: (c, i) => native.exportReport(c, i) },
    'reports.print': { perm: 'reports.view', schema: range.extend({ kind: z.enum(['orders', 'products', 'users', 'cash', 'expenses', 'prints', 'sales_summary']), serviceFilter }),
      run: (c, i) => native.printReport(c, i) },
    'reports.exportCsv': { perm: 'reports.view', schema: range.extend({ kind: z.enum(['orders', 'products', 'expenses', 'shifts']), serviceFilter }), run: (c, i) => native.exportCsv(c, i) },
    // ---- settings / audit / backup / system ----
    'settings.get': { perm: 'shift.use', run: (c) => settings.getSettings(c.db) },
    'settings.update': { perm: 'settings.manage', schema: z.record(z.string(), z.string().max(300)), run: (c, i) => settings.updateSettings(c, i) },
    'audit.list': { perm: 'audit.view', schema: z.object({ action: zText(50).optional(), limit: z.number().int().max(1000).optional() }), run: (c, i) => listAudit(c, i) },
    'backup.create': { perm: 'backup.manage', run: (c) => native.backupCreate(c) },
    'backup.restore': { perm: 'backup.manage', run: (c) => native.backupRestore(c) },
    'backup.logoutDirectory': { adminOnly: true, run: (c) => backup.getLogoutBackupDirectory(c.db)?.value ?? null },
    'backup.chooseLogoutDirectory': { adminOnly: true, run: async (c) => {
      const selected = await native.backupChooseDirectory();
      if (!selected.selected || !selected.path) return { selected: false };
      return { selected: true, path: backup.configureLogoutBackupDirectory(c.db, selected.path, c.user.id) };
    } },
    'backup.beforeLogout': { allowMustChange: true, run: (c) => backup.backupOnLogout(c.db, c.user.id) },
    'system.info': { perm: 'shift.use', run: (c) => native.systemInfo(c) },
    'system.printers': { perm: 'settings.manage', run: (c) => native.printers(c) },
  };

  return async function dispatch(method: string, payload: unknown): Promise<Result> {
    try {
      const def = Object.prototype.hasOwnProperty.call(R, method) ? R[method] : undefined;
      if (!def) throw new AppError('UNKNOWN_METHOD', 'طلب غير معروف');
      const db = getDb();
      let user = session.user;
      if (!def.public) {
        if (!user) throw new AppError('AUTH_REQUIRED', 'سجّل الدخول أولاً');
        user = auth.currentSessionUser(db, session);
        if (!user) throw new AppError('AUTH_REQUIRED', 'سجّل الدخول أولاً');
        if (user.mustChangePassword && !def.allowMustChange) throw new AppError('MUST_CHANGE_PASSWORD', 'يجب تغيير كلمة المرور أولاً');
        // الصلاحيات تُفحص هنا في الـ main process وليس في الواجهة فقط (FR-AUTH-04)
        if (def.adminOnly && user.role !== 'Admin') throw new AppError('FORBIDDEN', 'هذا الإجراء متاح لمدير النظام فقط');
        if (def.perm && !(Array.isArray(def.perm) ? def.perm.some((permission) => can(user, permission)) : can(user, def.perm)))
          throw new AppError('FORBIDDEN', 'ليس لديك صلاحية لهذا الإجراء');
      }
      let input: unknown = payload ?? {};
      if (def.schema) {
        const parsed = def.schema.safeParse(input);
        if (!parsed.success) {
          const issue = parsed.error.issues[0];
          const custom = issue.message && !/^(Invalid|Too |Expected|String must|Number must|Required)/i.test(issue.message) ? issue.message : null;
          throw new AppError('VALIDATION', custom ?? `بيانات غير صالحة (${issue.path.join('.') || 'الطلب'})`);
        }
        input = parsed.data;
      }
      if (user?.isTakeawayOnly && (HALL_METHODS.has(method) ||
        (method === 'orders.complete' && (input as { serviceType?: string }).serviceType === 'DINE_IN')))
        throw new AppError('TAKEAWAY_ONLY', 'هذا الدور مخصص لطلبات التيك أواي فقط');
      if (method === 'products.seedDemo' && user && !can(user, 'tables.manage'))
        throw new AppError('FORBIDDEN', 'لا يمكن تحميل بيانات الطاولات دون صلاحية إدارة الطاولات');
      const data = await def.run({ db, user: user as Ctx['user'], session }, input);
      return { ok: true, data: data === undefined ? null : data };
    } catch (e) {
      if (e instanceof AppError) return { ok: false, error: { code: e.code, message: e.message } };
      console.error(`[rpc ${method}]`, e); // لا نُظهر تفاصيل داخلية للمستخدم (NFR-UX-03)
      return { ok: false, error: { code: 'INTERNAL', message: 'حدث خطأ غير متوقع. حاول مرة أخرى.' } };
    }
  };
}
