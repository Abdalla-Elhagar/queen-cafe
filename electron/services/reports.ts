import { all, get, type DB } from '../db/connection';
import { AppError, dayRange, localDateStr } from '../util';
import { PAYMENT_LABELS } from '../../shared/types';
import { lowStock } from './inventory';
import { currentShift } from './shifts';
import type { Ctx } from './ctx';
import type { ReportData, ReportKind, ServiceFilter } from '../../shared/types';

function orderServiceCondition(alias: string, serviceFilter: ServiceFilter, takeawayOnly: boolean): string {
  const clauses: string[] = [];
  if (takeawayOnly) clauses.push(`${alias}.service_type = 'TAKEAWAY'`);
  if (serviceFilter === 'DINE_IN') {
    clauses.push(`${alias}.service_type = 'DINE_IN'`);
  } else if (serviceFilter === 'TAKEAWAY') {
    clauses.push(`${alias}.service_type = 'TAKEAWAY' AND (${alias}.takeaway_type IS NULL OR ${alias}.takeaway_type = 'PICKUP')`);
  } else if (serviceFilter === 'DELIVERY') {
    clauses.push(`${alias}.service_type = 'TAKEAWAY' AND ${alias}.takeaway_type = 'DELIVERY'`);
  }
  return clauses.length ? ` AND ${clauses.join(' AND ')}` : '';
}

function printEventServiceCondition(serviceFilter: ServiceFilter, takeawayOnly: boolean): string {
  const clauses: string[] = [];
  if (takeawayOnly) clauses.push(`pe.service_type = 'TAKEAWAY'`);
  if (serviceFilter === 'DINE_IN') {
    clauses.push(`pe.service_type = 'DINE_IN'`);
  } else if (serviceFilter === 'TAKEAWAY') {
    clauses.push(`pe.service_type = 'TAKEAWAY' AND (COALESCE(pe.takeaway_type, o.takeaway_type) IS NULL OR COALESCE(pe.takeaway_type, o.takeaway_type) = 'PICKUP')`);
  } else if (serviceFilter === 'DELIVERY') {
    clauses.push(`pe.service_type = 'TAKEAWAY' AND COALESCE(pe.takeaway_type, o.takeaway_type) = 'DELIVERY'`);
  }
  return clauses.length ? ` AND ${clauses.join(' AND ')}` : '';
}

function filterTitleSuffix(serviceFilter: ServiceFilter): string {
  if (serviceFilter === 'TAKEAWAY') return ' — تيك أواي فقط';
  if (serviceFilter === 'DINE_IN') return ' — الصالة فقط';
  if (serviceFilter === 'DELIVERY') return ' — الديليفاري فقط';
  return '';
}

export function reportData(db: DB, kind: ReportKind, from: string, to: string, takeawayOnly = false, serviceFilter: ServiceFilter = 'ALL'): ReportData {
  const [a, b] = dayRange(from, to);
  const suffix = filterTitleSuffix(serviceFilter);
  const ordCond = orderServiceCondition('o', serviceFilter, takeawayOnly);
  const printCond = printEventServiceCondition(serviceFilter, takeawayOnly);
  if (kind === 'sales_summary') {
    const totals = get(db, `SELECT
      COALESCE(SUM(total_minor - delivery_fee_minor), 0) AS sales_minor,
      COALESCE(SUM(CASE WHEN takeaway_type='DELIVERY' THEN delivery_fee_minor ELSE 0 END), 0) AS delivery_minor,
      COALESCE(SUM(CASE WHEN service_type='TAKEAWAY' THEN total_minor - delivery_fee_minor ELSE 0 END), 0) AS takeaway_minor,
      COALESCE(SUM(CASE WHEN service_type='DINE_IN' THEN total_minor - delivery_fee_minor ELSE 0 END), 0) AS dine_in_minor
      FROM orders o WHERE status='COMPLETED' AND created_at>=? AND created_at<?${ordCond}`, a, b)!;
    const cashDeposits = get(db, `SELECT COALESCE(SUM(amount_minor), 0) AS total
                                  FROM cash_transactions
                                  WHERE type='CASH_IN' AND created_at>=? AND created_at<?`, a, b)!.total;
    const expenseTotals = get(db, `SELECT
      COALESCE(SUM(amount_minor), 0) AS total,
      COALESCE(SUM(CASE WHEN payment_source='CASH_DRAWER' THEN amount_minor ELSE 0 END), 0) AS drawer_total
      FROM expenses
      WHERE status='ACTIVE' AND expense_date>=? AND expense_date<=?`, from, to)!;
    const cashSales = get(db, `SELECT COALESCE(SUM(p.amount_minor), 0) AS total
                               FROM payments p JOIN orders o ON o.id=p.order_id
                               WHERE p.method='CASH' AND o.status='COMPLETED'
                                 AND o.created_at>=? AND o.created_at<?${ordCond}`, a, b)!.total;
    return {
      title: `ملخص المبيعات والتوصيل${suffix}`,
      columns: [
        { key: 'sales_minor', label: 'إجمالي المبيعات (بدون التوصيل)', format: 'money' },
        { key: 'delivery_minor', label: 'إجمالي التوصيل (للسائق)', format: 'money' },
        { key: 'takeaway_minor', label: 'إجمالي التيك أواي', format: 'money' },
        { key: 'dine_in_minor', label: 'إجمالي الصالة', format: 'money' },
        { key: 'cash_sales_minor', label: 'المبيعات النقدية', format: 'money' },
        { key: 'cash_deposit_minor', label: 'إجمالي الإيداعات', format: 'money' },
        { key: 'expenses_minor', label: 'إجمالي المصروفات', format: 'money' },
        { key: 'drawer_expenses_minor', label: 'مصروفات الدرج', format: 'money' },
        { key: 'cash_movement_net_minor', label: 'صافي حركة الدرج', format: 'money' },
      ],
      rows: [{
        ...totals,
        cash_sales_minor: cashSales,
        cash_deposit_minor: cashDeposits,
        expenses_minor: expenseTotals.total,
        drawer_expenses_minor: expenseTotals.drawer_total,
        cash_movement_net_minor: cashSales + cashDeposits - expenseTotals.drawer_total,
      }],
    };
  }
  if (kind === 'prints') return {
    title: `سجل عمليات الطباعة${suffix}`,
    columns: [
      { key: 'printed_at', label: 'وقت الطباعة', format: 'date' },
      { key: 'print_type', label: 'نوع الفاتورة' },
      { key: 'order_number', label: 'رقم الفاتورة' },
      { key: 'table_name', label: 'الطاولة' },
      { key: 'table_started_at', label: 'وقت بداية الطاولة', format: 'date' },
      { key: 'table_ended_at', label: 'وقت نهاية الطاولة', format: 'date' },
      { key: 'payment_status', label: 'تم الدفع؟' },
      { key: 'print_status', label: 'نتيجة الطباعة' },
      { key: 'user_name', label: 'طبع بواسطة' },
    ],
    rows: all(db, `SELECT pe.printed_at,
                          pe.id,
                          CASE pe.print_type
                            WHEN 'BEFORE_PAYMENT' THEN 'قبل الدفع'
                            WHEN 'AFTER_PAYMENT' THEN 'بعد الدفع'
                            ELSE 'للمطبخ'
                          END AS print_type,
                          COALESCE(pe.order_number, '—') AS order_number,
                          COALESCE(pe.table_name, '—') AS table_name,
                          pe.table_started_at, pe.table_ended_at,
                          CASE
                            WHEN o.status='VOIDED' AND pe.was_paid=1 AND COALESCE(o.total_minor,0)>0 THEN 'تم الدفع ثم إلغاء الطلب'
                            WHEN o.status='VOIDED' AND pe.was_paid=1 THEN 'مكتمل بدون مبلغ ثم إلغاء الطلب'
                            WHEN o.status='VOIDED' THEN 'ملغي قبل الدفع'
                            WHEN pe.was_paid=1 AND COALESCE(o.total_minor,0)=0 THEN 'مكتمل بدون مبلغ'
                            WHEN pe.was_paid=1 THEN 'نعم'
                            ELSE 'لا'
                          END AS payment_status,
                          CASE WHEN pe.print_succeeded=1 THEN 'تم الإرسال للطابعة'
                            ELSE 'فشل الإرسال: ' || COALESCE(pe.error_message, '') END AS print_status,
                          COALESCE(u.display_name, '—') AS user_name
                   FROM print_events pe
                   LEFT JOIN orders o ON o.id=pe.order_id
                   LEFT JOIN users u ON u.id=pe.user_id
                   WHERE pe.printed_at>=? AND pe.printed_at<?${printCond}
                   ORDER BY pe.id DESC`, a, b),
  };
  if (kind === 'products') return {
    title: `تقرير المنتجات والمخزون${suffix}`,
    columns: [
      { key: 'name', label: 'المنتج' }, { key: 'sku', label: 'الكود' }, { key: 'category_name', label: 'التصنيف' },
      { key: 'stock_qty', label: 'الرصيد الحالي', format: 'number' }, { key: 'low_stock_threshold', label: 'حد التنبيه', format: 'number' },
      { key: 'price_minor', label: 'السعر', format: 'money' }, { key: 'sold_qty', label: 'الكمية المباعة', format: 'number' },
      { key: 'revenue_minor', label: 'إيراد الفترة', format: 'money' }, { key: 'status', label: 'الحالة' },
    ],
    rows: all(db, `SELECT p.name, p.sku, c.name AS category_name, p.stock_qty, p.low_stock_threshold, p.price_minor,
                          COALESCE(SUM(CASE WHEN o.id IS NOT NULL THEN oi.quantity ELSE 0 END), 0) AS sold_qty,
                          COALESCE(SUM(CASE WHEN o.id IS NOT NULL THEN oi.line_total_minor ELSE 0 END), 0) AS revenue_minor,
                          CASE WHEN p.is_active=1 THEN 'نشط' ELSE 'موقوف' END AS status
                   FROM products p LEFT JOIN categories c ON c.id=p.category_id
                   LEFT JOIN order_items oi ON oi.product_id=p.id
                   LEFT JOIN orders o ON o.id=oi.order_id AND o.status='COMPLETED' AND o.created_at>=? AND o.created_at<?${ordCond}
                   GROUP BY p.id ORDER BY p.name`, a, b),
  };
  if (kind === 'users') return {
    title: `تقرير أداء المستخدمين${suffix}`,
    columns: [
      { key: 'display_name', label: 'المستخدم' }, { key: 'role_name', label: 'الدور' }, { key: 'active_status', label: 'الحالة' },
      { key: 'last_login_at', label: 'آخر دخول', format: 'date' }, { key: 'completed_orders', label: 'الطلبات المكتملة', format: 'number' },
      { key: 'sales_minor', label: 'المبيعات', format: 'money' }, { key: 'voided_orders', label: 'الطلبات الملغاة', format: 'number' },
    ],
    rows: all(db, `SELECT u.display_name,
                          CASE COALESCE(cr.name,r.name) WHEN 'Admin' THEN 'مدير النظام' WHEN 'Manager' THEN 'مدير'
                            WHEN 'Cashier' THEN 'كاشير' ELSE COALESCE(cr.name,r.name) END AS role_name,
                          CASE WHEN u.is_active=1 THEN 'نشط' ELSE 'موقوف' END AS active_status,
                          u.last_login_at,
                          SUM(CASE WHEN o.status='COMPLETED' THEN 1 ELSE 0 END) AS completed_orders,
                          SUM(CASE WHEN o.status='COMPLETED' THEN o.total_minor ELSE 0 END) AS sales_minor,
                          SUM(CASE WHEN o.status='VOIDED' THEN 1 ELSE 0 END) AS voided_orders
                   FROM users u JOIN roles r ON r.id=u.role_id LEFT JOIN custom_roles cr ON cr.id=u.custom_role_id
                   LEFT JOIN orders o ON o.user_id=u.id AND o.created_at>=? AND o.created_at<?${ordCond}
                   GROUP BY u.id ORDER BY u.display_name`, a, b),
  };
  if (kind === 'cash') return {
    title: 'تقرير السحب والإيداع',
    columns: [
      { key: 'created_at', label: 'التاريخ والوقت', format: 'date' }, { key: 'user_name', label: 'المستخدم' },
      { key: 'movement_type', label: 'العملية' }, { key: 'amount_minor', label: 'المبلغ', format: 'money' },
      { key: 'reason', label: 'السبب' },
    ],
    rows: all(db, `SELECT c.created_at, u.display_name AS user_name,
                          CASE c.type WHEN 'CASH_IN' THEN 'إيداع' ELSE 'سحب' END AS movement_type,
                          c.amount_minor, c.reason
                   FROM cash_transactions c JOIN users u ON u.id=c.user_id
                   WHERE c.created_at>=? AND c.created_at<?
                   ORDER BY c.id DESC`, a, b),
  };
  if (kind === 'expenses') return {
    title: 'تقرير المصروفات',
    columns: [
      { key: 'expense_date', label: 'التاريخ', format: 'date' }, { key: 'category_name', label: 'التصنيف' },
      { key: 'description', label: 'الوصف' }, { key: 'amount_minor', label: 'المبلغ', format: 'money' },
      { key: 'payment_source', label: 'مصدر الدفع' }, { key: 'status', label: 'الحالة' }, { key: 'user_name', label: 'المسجّل' },
    ],
    rows: all(db, `SELECT e.expense_date, c.name AS category_name, e.description, e.amount_minor,
                          CASE e.payment_source WHEN 'CASH_DRAWER' THEN 'من الدرج' ELSE 'خارج الدرج' END AS payment_source,
                          CASE e.status WHEN 'ACTIVE' THEN 'نشط' ELSE 'ملغي' END AS status, u.display_name AS user_name
                   FROM expenses e JOIN expense_categories c ON c.id=e.category_id JOIN users u ON u.id=e.user_id
                   WHERE e.expense_date>=? AND e.expense_date<=? ORDER BY e.expense_date DESC, e.id DESC`, from, to),
  };
  return {
    title: `تقرير الطلبات والمبيعات${suffix}`,
    columns: [
      { key: 'created_at', label: 'التاريخ والوقت', format: 'date' }, { key: 'order_number', label: 'رقم الطلب' },
      { key: 'service_type', label: 'نوع الطلب' }, { key: 'table_name', label: 'الطاولة' }, { key: 'cashier', label: 'الكاشير' },
      { key: 'methods', label: 'طرق الدفع' }, { key: 'delivery_fee_minor', label: 'سعر التوصيل', format: 'money' },
      { key: 'total_minor', label: 'الإجمالي', format: 'money' }, { key: 'status', label: 'الحالة' },
    ],
    rows: all(db, `SELECT o.created_at, o.order_number,
                          CASE WHEN o.service_type='DINE_IN' THEN 'داخل الكافيه'
                               WHEN o.takeaway_type='DELIVERY' THEN 'تيك أواي — ديليفاري'
                               WHEN o.takeaway_type='PICKUP' THEN 'تيك أواي — استلام'
                               ELSE 'تيك أواي' END AS service_type,
                          t.table_name, u.display_name AS cashier,
                          COALESCE((SELECT GROUP_CONCAT(DISTINCT p.method) FROM payments p WHERE p.order_id=o.id), '—') AS methods,
                          o.delivery_fee_minor, o.total_minor,
                          CASE o.status WHEN 'COMPLETED' THEN 'مكتمل' ELSE 'ملغي' END AS status
                   FROM orders o JOIN users u ON u.id=o.user_id LEFT JOIN cafe_tables t ON t.id=o.table_id
                   WHERE o.created_at>=? AND o.created_at<?${ordCond}
                   ORDER BY o.id DESC`, a, b).map((row: any) => ({
      ...row,
      methods: String(row.methods).split(',').map((method: string) => PAYMENT_LABELS[method] ?? method).join('، '),
    })),
  };
}

export function getPrintEvent({ db, user }: Ctx, input: { id: number }) {
  const event = get<{ receipt_html: string | null }>(db, `SELECT receipt_html FROM print_events
    WHERE id=? AND (?=0 OR service_type='TAKEAWAY')`, input.id, user.isTakeawayOnly ? 1 : 0);
  if (!event) throw new AppError('NOT_FOUND', 'عملية الطباعة غير موجودة');
  if (!event.receipt_html) throw new AppError('PRINT_COPY_NOT_AVAILABLE', 'لا توجد نسخة محفوظة لهذه العملية');
  return { html: event.receipt_html };
}

export function salesReport({ db, user }: Ctx, i: { from: string; to: string; serviceFilter?: ServiceFilter }) {
  const [a, b] = dayRange(i.from, i.to);
  const serviceFilter = i.serviceFilter ?? 'ALL';
  const condNoAlias = orderServiceCondition('orders', serviceFilter, user.isTakeawayOnly);
  const condAlias = orderServiceCondition('o', serviceFilter, user.isTakeawayOnly);
  const sales = get(db, `SELECT COUNT(*) orders, COALESCE(SUM(total_minor - delivery_fee_minor),0) net,
                                COALESCE(SUM(subtotal_minor),0) gross, COALESCE(SUM(discount_minor),0) discounts,
                                COALESCE(SUM(CASE WHEN takeaway_type='DELIVERY' THEN delivery_fee_minor ELSE 0 END),0) deliveryTotal
                         FROM orders
                         WHERE status='COMPLETED' AND created_at >= ? AND created_at < ?${condNoAlias}`, a, b)!;
  const voided = get(db, `SELECT COUNT(*) c, COALESCE(SUM(total_minor),0) t FROM orders
                          WHERE status='VOIDED' AND created_at >= ? AND created_at < ?${condNoAlias}`, a, b)!;
  const byMethod = all(db, `SELECT p.method, COUNT(*) orders, SUM(p.amount_minor) total FROM payments p JOIN orders o ON o.id = p.order_id
                            WHERE o.status='COMPLETED' AND o.created_at >= ? AND o.created_at < ?${condAlias} GROUP BY p.method`, a, b);
  const byService = all(db, `SELECT service_type, COUNT(*) orders, SUM(total_minor - delivery_fee_minor) total FROM orders
                             WHERE status='COMPLETED' AND created_at >= ? AND created_at < ?${condNoAlias} GROUP BY service_type`, a, b);
  const daily = all(db, `SELECT strftime('%Y-%m-%d', created_at, 'localtime') day, COUNT(*) orders, SUM(total_minor - delivery_fee_minor) total FROM orders
                         WHERE status='COMPLETED' AND created_at >= ? AND created_at < ?${condNoAlias} GROUP BY day ORDER BY day`, a, b);
  const topProducts = all(db, `SELECT oi.product_name_snapshot name, SUM(oi.quantity) qty, SUM(oi.line_total_minor) revenue
                               FROM order_items oi JOIN orders o ON o.id = oi.order_id
                               WHERE o.status='COMPLETED' AND o.created_at >= ? AND o.created_at < ?${condAlias}
                               GROUP BY oi.product_name_snapshot ORDER BY qty DESC LIMIT 15`, a, b);
  const expenses = all(db, `SELECT c.name category, COUNT(*) count, SUM(e.amount_minor) total FROM expenses e
                            JOIN expense_categories c ON c.id = e.category_id
                            WHERE e.status='ACTIVE' AND e.expense_date >= ? AND e.expense_date <= ? GROUP BY c.name ORDER BY total DESC`,
    i.from, i.to);
  // FR-REP-07: هامش تقديري، ويُحذف إذا بيانات التكلفة ناقصة
  const cost = get(db, `SELECT SUM(oi.quantity * p.cost_minor) cost, SUM(CASE WHEN p.cost_minor IS NULL THEN 1 ELSE 0 END) missing
                        FROM order_items oi JOIN orders o ON o.id = oi.order_id LEFT JOIN products p ON p.id = oi.product_id
                        WHERE o.status='COMPLETED' AND o.created_at >= ? AND o.created_at < ?${condAlias}`, a, b)!;
  const estimatedMarginMinor = sales.orders > 0 && !cost.missing && cost.cost != null ? sales.net - Math.round(cost.cost) : null;
  return {
    ...sales, avgOrder: sales.orders ? Math.round(sales.net / sales.orders) : 0,
    voidedCount: voided.c, voidedTotal: voided.t, byMethod, byService, daily, topProducts, expenses,
    expensesTotal: expenses.reduce((s: number, e: any) => s + e.total, 0), estimatedMarginMinor,
  };
}

export function dashboard(ctx: Ctx) {
  const today = localDateStr();
  const r = salesReport(ctx, { from: today, to: today });
  return {
    today: { net: r.net, orders: r.orders, avgOrder: r.avgOrder, expenses: r.expensesTotal, topProducts: r.topProducts.slice(0, 5) },
    lowStock: lowStock(ctx), shift: currentShift(ctx),
  };
}

// ---------- CSV (FR-REP-06) ----------
const esc = (v: unknown) => {
  const s = v == null ? '' : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const money = (m: number | null | undefined) => (m == null ? '' : (m / 100).toFixed(2));
const toCsv = (head: string[], rows: unknown[][]) =>
  '\uFEFF' + [head, ...rows].map((r) => r.map(esc).join(',')).join('\r\n'); // BOM ليفتح العربي صحيحًا في Excel

export function buildCsv(db: DB, kind: 'orders' | 'products' | 'expenses' | 'shifts', from: string, to: string, takeawayOnly = false, serviceFilter: ServiceFilter = 'ALL') {
  const [a, b] = dayRange(from, to);
  const tag = `${from}_${to}`;
  if (kind === 'orders') {
    const ordCond = orderServiceCondition('o', serviceFilter, takeawayOnly);
    const rows = all(db, `SELECT o.order_number, o.created_at, o.status, o.service_type, t.table_name, u.display_name,
                                 (SELECT GROUP_CONCAT(DISTINCT method) FROM payments WHERE order_id=o.id) AS methods,
                                 o.subtotal_minor, o.discount_minor, o.delivery_fee_minor, o.total_minor FROM orders o JOIN users u ON u.id=o.user_id
                          LEFT JOIN cafe_tables t ON t.id=o.table_id
                          WHERE o.created_at >= ? AND o.created_at < ?${ordCond}
                          ORDER BY o.id`, a, b);
    return { filename: `orders_${tag}.csv`, content: toCsv(
      ['رقم الطلب', 'التاريخ (UTC)', 'الحالة', 'النوع', 'الطاولة', 'الكاشير', 'الدفع', 'الإجمالي قبل الخصم', 'الخصم', 'سعر التوصيل', 'الصافي'],
      rows.map((r: any) => [r.order_number, r.created_at, r.status, r.service_type, r.table_name, r.display_name,
        String(r.methods ?? '').split(',').map((method: string) => PAYMENT_LABELS[method]).filter(Boolean).join('، '),
        money(r.subtotal_minor), money(r.discount_minor), money(r.delivery_fee_minor), money(r.total_minor)])) };
  }
  if (kind === 'expenses') {
    const rows = all(db, `SELECT e.expense_date, c.name cat, e.description, e.amount_minor, e.payment_source, e.status, u.display_name
                          FROM expenses e JOIN expense_categories c ON c.id=e.category_id JOIN users u ON u.id=e.user_id
                          WHERE e.expense_date >= ? AND e.expense_date <= ? ORDER BY e.expense_date, e.id`, from, to);
    return { filename: `expenses_${tag}.csv`, content: toCsv(['التاريخ', 'التصنيف', 'الوصف', 'المبلغ', 'المصدر', 'الحالة', 'المسجِّل'],
      rows.map((r: any) => [r.expense_date, r.cat, r.description, money(r.amount_minor), r.payment_source, r.status, r.display_name])) };
  }
  if (kind === 'shifts') {
    const rows = all(db, `SELECT s.*, u.display_name FROM shifts s JOIN users u ON u.id=s.user_id
                          WHERE s.opened_at >= ? AND s.opened_at < ? ORDER BY s.id`, a, b);
    return { filename: `shifts_${tag}.csv`, content: toCsv(['الكاشير', 'فتح', 'إغلاق', 'افتتاحي', 'المتوقع', 'المعدود', 'الفرق', 'الحالة'],
      rows.map((r: any) => [r.display_name, r.opened_at, r.closed_at, money(r.opening_cash_minor), money(r.expected_cash_minor),
        money(r.counted_cash_minor), money(r.variance_minor), r.status])) };
  }
  const rows = all(db, `SELECT p.name, p.sku, c.name cat, p.price_minor, p.cost_minor, p.stock_qty, p.low_stock_threshold, p.is_active
                        FROM products p LEFT JOIN categories c ON c.id=p.category_id ORDER BY p.name`);
  return { filename: `products_${localDateStr()}.csv`, content: toCsv(['المنتج', 'SKU', 'التصنيف', 'السعر', 'التكلفة', 'المخزون', 'حد التنبيه', 'نشط'],
    rows.map((r: any) => [r.name, r.sku, r.cat, money(r.price_minor), money(r.cost_minor), r.stock_qty, r.low_stock_threshold, r.is_active ? 'نعم' : 'لا'])) };
}
