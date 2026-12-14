import type { Permission, Role } from './permissions';
export type { Permission, Role };

export interface SessionUser {
  id: number; username: string; displayName: string; role: Role; mustChangePassword: boolean;
  permissions: Permission[]; isTakeawayOnly: boolean;
}
export interface LicenseStatus {
  active: boolean;
  locked: boolean;
  expires_at: string | null;
  password_configured: boolean;
}
export interface RoleDefinition {
  id: number | null;
  name: string;
  permissions: Permission[];
  isTakeawayOnly: boolean;
  isBuiltin: boolean;
}
export interface Category {
  id: number; name: string; sort_order: number; is_active: number;
  kitchen_id?: number | null; kitchen_name?: string | null;
}
export interface Kitchen { id: number; name: string; sort_order: number; is_active: number }
export interface Product {
  id: number; category_id: number | null; category_name: string | null;
  kitchen_id: number | null; kitchen_name: string | null;
  kitchen_override: number;
  sku: string | null; name: string;
  description: string | null; price_minor: number; cost_minor: number | null; stock_qty: number;
  low_stock_threshold: number; is_active: number;
}
export interface WarehouseItem {
  id: number;
  name: string;
  unit: string;
  stock_qty: number;
  created_at: string;
  updated_at: string;
}
export interface WarehouseMovement {
  id: number;
  item_id: number;
  user_id: number;
  movement_type: 'STOCK_IN' | 'STOCK_OUT' | 'ADJUSTMENT';
  quantity_delta: number;
  quantity_after: number;
  reason: string;
  created_at: string;
  item_name: string;
  unit: string;
  user_name: string;
}
export interface Promotion {
  id: number;
  name: string;
  code: string | null;
  promotion_type: 'BUNDLE' | 'THRESHOLD_QTY' | 'THRESHOLD_AMOUNT' | 'FREE_ITEM';
  product_ids_json: string;
  min_quantity: number | null;
  min_amount_minor: number | null;
  bundle_price_minor: number | null;
  discount_type: 'FIXED' | 'PERCENT' | null;
  discount_value: number | null;
  reward_product_id: number | null;
  reward_quantity: number | null;
  usage_limit: number | null;
  weekday: number | null;
  used_count: number;
  is_active: number;
  product_names: string | null;
  reward_product_name: string | null;
}
export interface PromotionEvaluation {
  promotionId: number;
  promotionName: string;
  promoCode: string | null;
  promotionType: Promotion['promotion_type'];
  subtotalMinor: number;
  discountMinor: number;
  discountType: 'FIXED' | 'PERCENT';
  discountValue: number;
  reward: { productId: number; productName: string; unitPriceMinor: number; quantity: number } | null;
  rewards?: { productId: number; productName: string; unitPriceMinor: number; quantity: number }[];
}

export interface Floor {
  id: number;
  name: string;
  sort_order: number;
  is_active: number;
  table_count?: number;
}

export interface CafeTable {
  id: number;
  table_name: string;
  floor_id?: number | null;
  floor_name?: string | null;
  area: string | null;
  capacity: number | null;
  is_active: number;
}

export interface ActiveTableOrderItem {
  id?: number;
  productId: number;
  productName: string;
  unitPriceMinor: number;
  quantity: number;
  stockQty?: number;
  lineTotalMinor: number;
  note?: string | null;
}

export interface ActiveTableOrder {
  id: number;
  tableId: number;
  userId: number;
  cashierName?: string;
  note: string | null;
  promoCode?: string | null;
  subtotalMinor: number;
  serviceMinor: number;
  totalMinor: number;
  itemCount: number;
  items: ActiveTableOrderItem[];
  kitchenPrinted?: Record<number, number>;
  createdAt: string;
}

export interface TableWithOrder {
  id: number;
  tableName: string;
  floorId: number | null;
  floorName: string | null;
  area: string | null;
  capacity: number | null;
  isActive: boolean;
  activeOrder: ActiveTableOrder | null;
}

export type Settings = Record<string, string>;

export interface ReceiptData {
  isPreview?: boolean;
  isKitchen?: boolean;
  kitchenName?: string | null;
  order: {
    id: number; order_number: string; service_type: 'DINE_IN' | 'TAKEAWAY'; status: 'COMPLETED' | 'VOIDED';
    takeaway_type?: 'PICKUP' | 'DELIVERY' | null;
    delivery_driver_name?: string | null;
    delivery_address?: string | null;
    customer_name?: string | null;
    customer_phone?: string | null;
    delivery_fee_minor?: number;
    subtotal_minor: number; discount_type: string | null; discount_value: number | null; discount_minor: number;
    promotion_name?: string | null; promo_code?: string | null;
    service_rate_percent?: number | null; service_minor?: number;
    total_minor: number; note: string | null; created_at: string; void_reason: string | null;
    cashier: string; table_name: string | null;
  };
  items: { product_name_snapshot: string; unit_price_minor: number; quantity: number; line_total_minor: number }[];
  payment: { method: string; amount_minor: number }[] | null;
  shop: { name: string; header: string; footer: string; currency: string; paperWidthMm: number; showLogo: boolean };
}

export type ServiceFilter = 'ALL' | 'TAKEAWAY' | 'DINE_IN' | 'DELIVERY';
export type ReportKind = 'orders' | 'products' | 'users' | 'cash' | 'expenses' | 'prints' | 'sales_summary';
export interface ReportColumn { key: string; label: string; format?: 'money' | 'date' | 'number' }
export interface ReportData {
  title: string;
  columns: ReportColumn[];
  rows: Record<string, string | number | null>[];
}

export interface ShiftSummary {
  id: number; user_id: number; cashier?: string; status: 'OPEN' | 'CLOSED'; opened_at: string; closed_at: string | null;
  opening_cash_minor: number; cash_sales_minor: number; non_cash_sales_minor: number; cash_in_minor: number;
  cash_out_minor: number; cash_expenses_minor: number; orders_count: number; expected_cash_minor: number;
  counted_cash_minor: number | null; variance_minor: number | null; opening_note: string | null; closing_note: string | null;
}

export const PAYMENT_LABELS: Record<string, string> = { CASH: 'نقدي', CARD: 'بطاقة', WALLET: 'محفظة', OTHER: 'أخرى' };
