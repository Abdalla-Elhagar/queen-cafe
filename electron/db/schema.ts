import type { DB } from './connection';
import { DEFAULT_ROLE_PERMISSIONS } from '../../shared/permissions';

// كل عنصر = migration واحدة. لا تعدّل migration قديمة؛ أضف واحدة جديدة.
const V1 = `
CREATE TABLE roles (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE CHECK (name IN ('Admin','Manager','Cashier')));

CREATE TABLE users (
  id INTEGER PRIMARY KEY, role_id INTEGER NOT NULL REFERENCES roles(id),
  username TEXT NOT NULL UNIQUE COLLATE NOCASE, password_hash TEXT NOT NULL, display_name TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  must_change_password INTEGER NOT NULL DEFAULT 0 CHECK (must_change_password IN (0,1)),
  last_login_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);

CREATE TABLE categories (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, sort_order INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)), created_at TEXT NOT NULL, updated_at TEXT NOT NULL);

-- ملاحظة: حُذف CHECK (stock_qty >= 0) من المستند الأصلي لأن BR-07 يسمح بمخزون سالب عبر إعداد صريح.
-- المنع الافتراضي يُنفَّذ في طبقة الخدمة.
CREATE TABLE products (
  id INTEGER PRIMARY KEY, category_id INTEGER REFERENCES categories(id), sku TEXT UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL, description TEXT, price_minor INTEGER NOT NULL CHECK (price_minor >= 0),
  cost_minor INTEGER CHECK (cost_minor IS NULL OR cost_minor >= 0),
  stock_qty REAL NOT NULL DEFAULT 0, low_stock_threshold REAL NOT NULL DEFAULT 0 CHECK (low_stock_threshold >= 0),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)), created_at TEXT NOT NULL, updated_at TEXT NOT NULL);

CREATE TABLE cafe_tables (
  id INTEGER PRIMARY KEY, table_name TEXT NOT NULL UNIQUE COLLATE NOCASE, area TEXT,
  capacity INTEGER CHECK (capacity IS NULL OR capacity > 0),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)), created_at TEXT NOT NULL, updated_at TEXT NOT NULL);

CREATE TABLE shifts (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), opened_at TEXT NOT NULL, closed_at TEXT,
  opening_cash_minor INTEGER NOT NULL CHECK (opening_cash_minor >= 0), expected_cash_minor INTEGER,
  counted_cash_minor INTEGER CHECK (counted_cash_minor IS NULL OR counted_cash_minor >= 0), variance_minor INTEGER,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','CLOSED')),
  opening_note TEXT, closing_note TEXT, closed_by_user_id INTEGER REFERENCES users(id));
CREATE UNIQUE INDEX one_open_shift_per_user ON shifts(user_id) WHERE status = 'OPEN';

CREATE TABLE orders (
  id INTEGER PRIMARY KEY, order_number TEXT NOT NULL UNIQUE, user_id INTEGER NOT NULL REFERENCES users(id),
  shift_id INTEGER NOT NULL REFERENCES shifts(id), table_id INTEGER REFERENCES cafe_tables(id),
  service_type TEXT NOT NULL CHECK (service_type IN ('DINE_IN','TAKEAWAY')),
  status TEXT NOT NULL CHECK (status IN ('COMPLETED','VOIDED')),
  subtotal_minor INTEGER NOT NULL CHECK (subtotal_minor >= 0),
  discount_type TEXT CHECK (discount_type IS NULL OR discount_type IN ('FIXED','PERCENT')),
  discount_value INTEGER CHECK (discount_value IS NULL OR discount_value >= 0),
  discount_minor INTEGER NOT NULL DEFAULT 0 CHECK (discount_minor >= 0),
  total_minor INTEGER NOT NULL CHECK (total_minor >= 0), note TEXT, created_at TEXT NOT NULL, completed_at TEXT NOT NULL,
  voided_at TEXT, voided_by_user_id INTEGER REFERENCES users(id), void_reason TEXT,
  CHECK ((service_type = 'DINE_IN' AND table_id IS NOT NULL) OR (service_type = 'TAKEAWAY' AND table_id IS NULL)));

CREATE TABLE order_items (
  id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id), product_id INTEGER REFERENCES products(id),
  product_name_snapshot TEXT NOT NULL, sku_snapshot TEXT, unit_price_minor INTEGER NOT NULL CHECK (unit_price_minor >= 0),
  quantity REAL NOT NULL CHECK (quantity > 0), line_discount_minor INTEGER NOT NULL DEFAULT 0 CHECK (line_discount_minor >= 0),
  line_total_minor INTEGER NOT NULL CHECK (line_total_minor >= 0), created_at TEXT NOT NULL);

CREATE TABLE payments (
  id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id),
  method TEXT NOT NULL CHECK (method IN ('CASH','CARD','WALLET','OTHER')),
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0), reference_note TEXT, paid_at TEXT NOT NULL);

CREATE TABLE cash_transactions (
  id INTEGER PRIMARY KEY, shift_id INTEGER NOT NULL REFERENCES shifts(id), user_id INTEGER NOT NULL REFERENCES users(id),
  type TEXT NOT NULL CHECK (type IN ('CASH_IN','CASH_OUT')), amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  reason TEXT NOT NULL, created_at TEXT NOT NULL);

CREATE TABLE expense_categories (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)));

CREATE TABLE expenses (
  id INTEGER PRIMARY KEY, category_id INTEGER NOT NULL REFERENCES expense_categories(id),
  shift_id INTEGER REFERENCES shifts(id), user_id INTEGER NOT NULL REFERENCES users(id),
  description TEXT NOT NULL, amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  payment_source TEXT NOT NULL CHECK (payment_source IN ('CASH_DRAWER','OUTSIDE_DRAWER')),
  expense_date TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','VOIDED')),
  created_at TEXT NOT NULL, voided_at TEXT, voided_by_user_id INTEGER REFERENCES users(id), void_reason TEXT,
  CHECK ((payment_source = 'CASH_DRAWER' AND shift_id IS NOT NULL) OR (payment_source = 'OUTSIDE_DRAWER')));

CREATE TABLE stock_movements (
  id INTEGER PRIMARY KEY, product_id INTEGER NOT NULL REFERENCES products(id), user_id INTEGER NOT NULL REFERENCES users(id),
  order_id INTEGER REFERENCES orders(id),
  movement_type TEXT NOT NULL CHECK (movement_type IN ('SALE','VOID_RESTOCK','STOCK_IN','STOCK_OUT','ADJUSTMENT')),
  quantity_delta REAL NOT NULL CHECK (quantity_delta <> 0), reason TEXT, created_at TEXT NOT NULL);

CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL,
  updated_by_user_id INTEGER REFERENCES users(id));

CREATE TABLE audit_logs (
  id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users(id), action TEXT NOT NULL, entity_type TEXT NOT NULL,
  entity_id INTEGER, details_json TEXT, reason TEXT, created_at TEXT NOT NULL);

CREATE INDEX idx_products_active_category ON products(is_active, category_id);
CREATE INDEX idx_products_name ON products(name);
CREATE INDEX idx_orders_created_status ON orders(created_at, status);
CREATE INDEX idx_orders_shift ON orders(shift_id);
CREATE INDEX idx_order_items_order ON order_items(order_id);
CREATE INDEX idx_payments_order ON payments(order_id);
CREATE INDEX idx_shifts_user_status ON shifts(user_id, status);
CREATE INDEX idx_expenses_date_status ON expenses(expense_date, status);
CREATE INDEX idx_stock_movements_product_date ON stock_movements(product_id, created_at);
CREATE INDEX idx_audit_logs_created ON audit_logs(created_at);

INSERT INTO roles(id, name) VALUES (1,'Admin'),(2,'Manager'),(3,'Cashier');
INSERT INTO expense_categories(name) VALUES ('مشتريات'),('إيجار'),('كهرباء ومياه'),('رواتب'),('صيانة'),('أخرى');
`;

const V2 = `
CREATE TABLE floors (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

ALTER TABLE cafe_tables ADD COLUMN floor_id INTEGER REFERENCES floors(id);

CREATE TABLE active_table_orders (
  id INTEGER PRIMARY KEY,
  table_id INTEGER NOT NULL UNIQUE REFERENCES cafe_tables(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  note TEXT,
  discount_type TEXT CHECK (discount_type IS NULL OR discount_type IN ('FIXED','PERCENT')),
  discount_value INTEGER CHECK (discount_value IS NULL OR discount_value >= 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE active_table_order_items (
  id INTEGER PRIMARY KEY,
  active_order_id INTEGER NOT NULL REFERENCES active_table_orders(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id),
  quantity REAL NOT NULL CHECK (quantity > 0),
  note TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_cafe_tables_floor ON cafe_tables(floor_id);
CREATE INDEX idx_active_table_orders_table ON active_table_orders(table_id);
CREATE INDEX idx_active_table_order_items_order ON active_table_order_items(active_order_id);

INSERT OR IGNORE INTO floors(name, sort_order, is_active, created_at, updated_at)
SELECT DISTINCT area, 0, 1, datetime('now'), datetime('now')
FROM cafe_tables WHERE area IS NOT NULL AND TRIM(area) != '';

UPDATE cafe_tables
SET floor_id = (SELECT id FROM floors WHERE floors.name = cafe_tables.area)
WHERE area IS NOT NULL AND TRIM(area) != '';
`;

const V3 = `
ALTER TABLE orders ADD COLUMN service_rate_percent INTEGER DEFAULT 0;
ALTER TABLE orders ADD COLUMN service_minor INTEGER NOT NULL DEFAULT 0;

ALTER TABLE active_table_orders ADD COLUMN service_rate_percent INTEGER DEFAULT NULL;
ALTER TABLE active_table_orders ADD COLUMN service_minor INTEGER NOT NULL DEFAULT 0;

INSERT OR IGNORE INTO settings(key, value, updated_at) VALUES
  ('service_charge_enabled', '1', datetime('now')),
  ('service_charge_percent', '12', datetime('now')),
  ('service_charge_dine_in_only', '1', datetime('now'));
`;

const V4 = `
CREATE TABLE custom_roles (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  permissions_json TEXT NOT NULL,
  is_takeaway_only INTEGER NOT NULL DEFAULT 0 CHECK (is_takeaway_only IN (0,1))
);

CREATE TABLE role_permissions (
  role_id INTEGER PRIMARY KEY REFERENCES roles(id) ON DELETE CASCADE,
  permissions_json TEXT NOT NULL,
  is_takeaway_only INTEGER NOT NULL DEFAULT 0 CHECK (is_takeaway_only IN (0,1))
);

ALTER TABLE users ADD COLUMN custom_role_id INTEGER REFERENCES custom_roles(id);
CREATE INDEX idx_users_custom_role ON users(custom_role_id);
`;

const V5 = `
CREATE TABLE promotions (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  code TEXT COLLATE NOCASE UNIQUE,
  promotion_type TEXT NOT NULL CHECK (promotion_type IN ('BUNDLE','THRESHOLD_QTY','THRESHOLD_AMOUNT','FREE_ITEM')),
  product_ids_json TEXT NOT NULL DEFAULT '[]',
  min_quantity REAL,
  min_amount_minor INTEGER,
  bundle_price_minor INTEGER,
  discount_type TEXT CHECK (discount_type IS NULL OR discount_type IN ('FIXED','PERCENT')),
  discount_value INTEGER,
  reward_product_id INTEGER REFERENCES products(id),
  reward_quantity REAL,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
ALTER TABLE orders ADD COLUMN promotion_name TEXT;
ALTER TABLE orders ADD COLUMN promo_code TEXT;
CREATE INDEX idx_promotions_active ON promotions(is_active, promotion_type);
UPDATE role_permissions
SET permissions_json=json_insert(permissions_json, '$[#]', 'promotions.manage')
WHERE role_id=(SELECT id FROM roles WHERE name='Manager')
  AND NOT EXISTS (
    SELECT 1 FROM json_each(role_permissions.permissions_json) WHERE value='promotions.manage'
  );
`;

const V6 = `
ALTER TABLE promotions ADD COLUMN usage_limit INTEGER CHECK (usage_limit IS NULL OR usage_limit > 0);
ALTER TABLE active_table_orders ADD COLUMN promo_code TEXT;
CREATE INDEX idx_orders_promo_code ON orders(promo_code COLLATE NOCASE);
`;

const V7 = `
UPDATE settings SET value='1' WHERE key='receipt_show_logo';
`;

const V8 = `
ALTER TABLE orders ADD COLUMN table_started_at TEXT;
UPDATE active_table_orders SET discount_type=NULL, discount_value=NULL, service_rate_percent=NULL;
DELETE FROM settings WHERE key IN ('cashier_max_discount_percent', 'manager_max_discount_percent');
CREATE TABLE print_events (
  id INTEGER PRIMARY KEY,
  print_type TEXT NOT NULL CHECK (print_type IN ('BEFORE_PAYMENT','AFTER_PAYMENT','KITCHEN')),
  session_id TEXT,
  order_id INTEGER REFERENCES orders(id) ON DELETE SET NULL,
  active_order_id INTEGER,
  table_id INTEGER REFERENCES cafe_tables(id) ON DELETE SET NULL,
  service_type TEXT NOT NULL CHECK (service_type IN ('DINE_IN','TAKEAWAY')),
  table_name TEXT,
  order_number TEXT,
  table_started_at TEXT,
  table_ended_at TEXT,
  was_paid INTEGER NOT NULL DEFAULT 0 CHECK (was_paid IN (0,1)),
  print_succeeded INTEGER NOT NULL CHECK (print_succeeded IN (0,1)),
  error_message TEXT,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  printed_at TEXT NOT NULL
);
CREATE INDEX idx_print_events_printed_at ON print_events(printed_at);
CREATE INDEX idx_print_events_session ON print_events(session_id);
CREATE INDEX idx_print_events_active_order ON print_events(active_order_id);
`;

const V9 = `
ALTER TABLE print_events ADD COLUMN receipt_html TEXT;
`;

const V10 = `
UPDATE role_permissions
SET permissions_json=(
  SELECT json_group_array(j.value)
  FROM json_each(role_permissions.permissions_json) j
  WHERE j.value NOT IN ('orders.discount', 'service.manage')
)
WHERE EXISTS (
  SELECT 1 FROM json_each(role_permissions.permissions_json) j
  WHERE j.value IN ('orders.discount', 'service.manage')
);
UPDATE custom_roles
SET permissions_json=(
  SELECT json_group_array(j.value)
  FROM json_each(custom_roles.permissions_json) j
  WHERE j.value NOT IN ('orders.discount', 'service.manage')
)
WHERE EXISTS (
  SELECT 1 FROM json_each(custom_roles.permissions_json) j
  WHERE j.value IN ('orders.discount', 'service.manage')
);
`;

const V11 = `
ALTER TABLE orders ADD COLUMN takeaway_type TEXT CHECK (takeaway_type IS NULL OR takeaway_type IN ('PICKUP','DELIVERY'));
ALTER TABLE orders ADD COLUMN delivery_driver_name TEXT;
ALTER TABLE orders ADD COLUMN delivery_address TEXT;
ALTER TABLE orders ADD COLUMN customer_name TEXT;
ALTER TABLE orders ADD COLUMN customer_phone TEXT;
`;

const V12 = `
ALTER TABLE orders ADD COLUMN delivery_fee_minor INTEGER NOT NULL DEFAULT 0 CHECK (delivery_fee_minor >= 0 AND delivery_fee_minor <= 1000000000);
`;

const V13 = `
CREATE TABLE takeaway_drafts (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  status TEXT NOT NULL CHECK (status IN ('HELD','OUT_FOR_DELIVERY')),
  data_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_takeaway_drafts_status_updated ON takeaway_drafts(status, updated_at);
`;

const V14 = `
ALTER TABLE promotions ADD COLUMN weekday INTEGER CHECK (weekday IS NULL OR weekday BETWEEN 0 AND 6);
`;

const V15 = `
CREATE TABLE kitchens (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
ALTER TABLE products ADD COLUMN kitchen_id INTEGER REFERENCES kitchens(id);
CREATE INDEX idx_products_kitchen ON products(kitchen_id);
ALTER TABLE active_table_orders ADD COLUMN kitchen_printed_json TEXT NOT NULL DEFAULT '{}';
CREATE TABLE kitchen_print_sessions (
  session_id TEXT PRIMARY KEY,
  printed_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL
);
ALTER TABLE print_events ADD COLUMN takeaway_type TEXT;
`;

const V16 = `
CREATE TABLE warehouse_items (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  unit TEXT NOT NULL,
  stock_qty REAL NOT NULL DEFAULT 0 CHECK (stock_qty >= 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE warehouse_movements (
  id INTEGER PRIMARY KEY,
  item_id INTEGER NOT NULL REFERENCES warehouse_items(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  movement_type TEXT NOT NULL CHECK (movement_type IN ('STOCK_IN','STOCK_OUT','ADJUSTMENT')),
  quantity_delta REAL NOT NULL CHECK (quantity_delta <> 0),
  quantity_after REAL NOT NULL CHECK (quantity_after >= 0),
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_warehouse_movements_item_date ON warehouse_movements(item_id, created_at);
UPDATE role_permissions
SET permissions_json=json_insert(permissions_json, '$[#]', 'warehouse.manage')
WHERE role_id=(SELECT id FROM roles WHERE name='Manager')
  AND NOT EXISTS (
    SELECT 1 FROM json_each(role_permissions.permissions_json) WHERE value='warehouse.manage'
  );
`;

const V17 = `
ALTER TABLE categories ADD COLUMN kitchen_id INTEGER REFERENCES kitchens(id);
ALTER TABLE products ADD COLUMN kitchen_override INTEGER NOT NULL DEFAULT 0 CHECK (kitchen_override IN (0,1));
UPDATE products SET kitchen_override=1 WHERE kitchen_id IS NOT NULL;
`;

export const DEFAULT_SETTINGS: Record<string, string> = {
  cafe_name: 'Queen Café',
  currency: 'EGP',
  receipt_header: '',
  receipt_footer: 'شكراً لزيارتكم',
  receipt_show_logo: '1',
  allow_negative_stock: '0',
  enabled_payment_methods: 'CASH,CARD,WALLET',
  cashier_can_record_expenses: '0',
  inactivity_minutes: '15',
  printer_name: '',
  paper_width_mm: '70',
  last_backup_at: '',
  service_charge_enabled: '1',
  service_charge_percent: '12',
  service_charge_dine_in_only: '1',
};

const MIGRATIONS: string[] = [V1, V2, V3, V4, V5, V6, V7, V8, V9, V10, V11, V12, V13, V14, V15, V16, V17];
export const LATEST_VERSION = MIGRATIONS.length;

export function migrate(db: DB) {
  const current = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
  if (current > LATEST_VERSION) throw new Error('قاعدة البيانات أحدث من نسخة البرنامج');
  for (let v = current; v < LATEST_VERSION; v++) {
    db.exec('BEGIN');
    try {
      db.exec(MIGRATIONS[v]);
      if (v === 0) {
        const ins = db.prepare('INSERT INTO settings(key,value,updated_at) VALUES (?,?,?)');
        for (const [k, val] of Object.entries(DEFAULT_SETTINGS)) ins.run(k, val, new Date().toISOString());
      }
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }
  const seedRole = db.prepare(`INSERT OR IGNORE INTO role_permissions(role_id, permissions_json, is_takeaway_only)
    SELECT id, ?, 0 FROM roles WHERE name=?`);
  for (const [name, permissions] of Object.entries(DEFAULT_ROLE_PERMISSIONS))
    seedRole.run(JSON.stringify(permissions), name);
}
