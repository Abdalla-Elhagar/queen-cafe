export type Role = string;

export const PERMISSIONS = {
  'pos.sell': 'البيع وفتح الطلبات',
  'orders.read': 'عرض سجل الطلبات',
  'orders.read.all': 'عرض طلبات جميع المستخدمين',
  'orders.void': 'إلغاء الطلبات',
  'promotions.manage': 'إدارة العروض الترويجية',
  'products.read': 'عرض المنتجات',
  'products.manage': 'إدارة المنتجات والتصنيفات',
  'tables.manage': 'إدارة الطاولات والصالات',
  'inventory.manage': 'إدارة المخزون',
  'warehouse.manage': 'إدارة مخزن المواد الخام',
  'shift.use': 'استخدام الوردية والدرج',
  'shifts.review': 'مراجعة ورديات المستخدمين',
  'expenses.create': 'تسجيل المصروفات',
  'expenses.manage': 'إدارة المصروفات',
  'reports.view': 'عرض التقارير',
  'users.manage': 'إدارة المستخدمين',
  'settings.manage': 'إدارة الإعدادات',
  'backup.manage': 'إدارة النسخ الاحتياطية',
  'audit.view': 'عرض سجل التدقيق',
} as const;

export type Permission = keyof typeof PERMISSIONS;
export const PERMISSION_KEYS = Object.keys(PERMISSIONS) as Permission[];

export const DEFAULT_ROLE_PERMISSIONS: Record<string, Permission[]> = {
  Admin: PERMISSION_KEYS,
  Manager: [
    'pos.sell', 'orders.read', 'orders.read.all', 'orders.void',
    'products.read', 'products.manage', 'promotions.manage', 'tables.manage', 'inventory.manage', 'warehouse.manage', 'shift.use',
    'shifts.review', 'expenses.create', 'expenses.manage', 'reports.view', 'settings.manage',
  ],
  Cashier: ['pos.sell', 'orders.read', 'products.read', 'shift.use', 'expenses.create'],
};

export function isPermission(value: unknown): value is Permission {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(PERMISSIONS, value);
}

export function can(subject: string | {
  role: string; permissions?: readonly Permission[]; isTakeawayOnly?: boolean;
} | null | undefined, perm: Permission) {
  const role = typeof subject === 'string' ? subject : subject?.role;
  if (!role) return false;
  if (role === 'Admin') return true;
  if (typeof subject !== 'string' && subject?.isTakeawayOnly && perm === 'tables.manage') return false;
  const permissions = typeof subject === 'string'
    ? DEFAULT_ROLE_PERMISSIONS[role] ?? []
    : subject?.permissions ?? DEFAULT_ROLE_PERMISSIONS[role] ?? [];
  if (perm === 'products.read' &&
      (permissions.includes('pos.sell') || permissions.includes('products.manage') || permissions.includes('inventory.manage'))) return true;
  if (perm === 'orders.read' && permissions.includes('orders.read.all')) return true;
  if (perm === 'expenses.create' && permissions.includes('expenses.manage')) return true;
  return permissions.includes(perm);
}
