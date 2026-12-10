import { all, get, run, tx } from '../db/connection';
import { AppError, mapDbError, nowIso } from '../util';
import { hashPassword, verifyPassword } from '../security';
import { audit } from './audit';
import type { Ctx, Session } from './ctx';
import type { DB } from '../db/connection';
import { DEFAULT_ROLE_PERMISSIONS, PERMISSION_KEYS, isPermission } from '../../shared/permissions';
import type { Permission, Role, RoleDefinition, SessionUser } from '../../shared/types';

const ROLE_ID: Record<string, number> = { Admin: 1, Manager: 2, Cashier: 3 };
const MIN_PASSWORD = 6;
const REMOVED_PERMISSIONS = new Set(['orders.discount', 'service.manage']);

const toSession = (db: DB, r: any): SessionUser => {
  const access = getRoleAccess(db, r.id);
  return {
    id: r.id, username: r.username, displayName: r.display_name, role: access.role,
    mustChangePassword: !!r.must_change_password, permissions: access.permissions, isTakeawayOnly: access.isTakeawayOnly,
  };
};
const USER_SQL = `SELECT u.*, r.name AS role FROM users u JOIN roles r ON r.id = u.role_id`;

function parsePermissions(json: string): Permission[] {
  let value: unknown;
  try { value = JSON.parse(json); } catch { throw new AppError('ROLE_CONFIG_INVALID', 'إعدادات صلاحيات الدور غير صالحة'); }
  if (!Array.isArray(value) || !value.every((permission) =>
    isPermission(permission) || (typeof permission === 'string' && REMOVED_PERMISSIONS.has(permission))))
    throw new AppError('ROLE_CONFIG_INVALID', 'إعدادات صلاحيات الدور غير صالحة');
  return value.filter(isPermission);
}

export function getRoleAccess(db: DB, userId: number) {
  const r = get<any>(db, `SELECT COALESCE(cr.name, r.name) AS role,
                                 COALESCE(cr.permissions_json, rp.permissions_json) AS permissions_json,
                                 COALESCE(cr.is_takeaway_only, rp.is_takeaway_only, 0) AS is_takeaway_only
                          FROM users u JOIN roles r ON r.id=u.role_id
                          LEFT JOIN custom_roles cr ON cr.id=u.custom_role_id
                          LEFT JOIN role_permissions rp ON rp.role_id=r.id
                          WHERE u.id=?`, userId);
  if (!r) throw new AppError('NOT_FOUND', 'المستخدم غير موجود');
  if (r.role === 'Admin') return { role: r.role, permissions: PERMISSION_KEYS, isTakeawayOnly: false };
  if (typeof r.permissions_json !== 'string')
    throw new AppError('ROLE_CONFIG_INVALID', 'لا توجد صلاحيات مضبوطة لهذا الدور');
  return {
    role: r.role, permissions: parsePermissions(r.permissions_json), isTakeawayOnly: !!r.is_takeaway_only,
  };
}

export function currentSessionUser(db: DB, session: Session) {
  if (!session.user) return null;
  const row = get(db, `${USER_SQL} WHERE u.id=? AND u.is_active=1`, session.user.id);
  if (!row) {
    session.user = null;
    return null;
  }
  session.user = toSession(db, row);
  return session.user;
}

function roleTarget(db: DB, name: string) {
  const builtIn = get<{ id: number }>(db, 'SELECT id FROM roles WHERE name=? COLLATE NOCASE', name.trim());
  if (builtIn) return { roleId: builtIn.id, customRoleId: null };
  const custom = get<{ id: number }>(db, 'SELECT id FROM custom_roles WHERE name=? COLLATE NOCASE', name.trim());
  if (!custom) throw new AppError('ROLE_NOT_FOUND', 'الدور غير موجود');
  return { roleId: ROLE_ID.Cashier, customRoleId: custom.id };
}

export const needsSetup = (db: DB) => (get<{ c: number }>(db, 'SELECT COUNT(*) c FROM users')!.c === 0);

function checkPassword(pw: string) {
  if (pw.length < MIN_PASSWORD) throw new AppError('WEAK_PASSWORD', `كلمة المرور لا تقل عن ${MIN_PASSWORD} أحرف`);
}

/** إنشاء أول مدير للنظام — يعمل فقط إذا لم يوجد أي مستخدم. */
export function setupAdmin(db: DB, session: Session, i: { username: string; displayName: string; password: string }) {
  if (!needsSetup(db)) throw new AppError('FORBIDDEN', 'تم إعداد النظام بالفعل');
  checkPassword(i.password);
  const now = nowIso();
  const { id } = run(db, `INSERT INTO users(role_id,username,password_hash,display_name,created_at,updated_at) VALUES (1,?,?,?,?,?)`,
    i.username, hashPassword(i.password), i.displayName, now, now);
  audit(db, id, 'SYSTEM_SETUP', 'user', id);
  return login(db, session, { username: i.username, password: i.password });
}

const fails = new Map<string, { n: number; until: number }>();

export function login(db: DB, session: Session, i: { username: string; password: string }) {
  const key = i.username.toLowerCase();
  const f = fails.get(key);
  if (f && f.until > Date.now()) throw new AppError('LOCKED', 'محاولات كثيرة خاطئة، حاول بعد دقيقة');
  const row = get(db, `${USER_SQL} WHERE u.username = ?`, i.username);
  const ok = !!row && !!row.is_active && verifyPassword(i.password, row.password_hash);
  if (!ok) {
    const n = (f?.n ?? 0) + 1;
    fails.set(key, { n, until: n >= 5 ? Date.now() + 60_000 : 0 });
    audit(db, row?.id ?? null, 'LOGIN_FAILED', 'user', row?.id ?? null, { username: i.username });
    throw new AppError('BAD_CREDENTIALS', 'اسم المستخدم أو كلمة المرور غير صحيحة'); // رسالة عامة (FR-AUTH-01)
  }
  fails.delete(key);
  run(db, 'UPDATE users SET last_login_at=? WHERE id=?', nowIso(), row.id);
  audit(db, row.id, 'LOGIN', 'user', row.id);
  session.user = toSession(db, row);
  return session.user;
}

export function logout(db: DB, session: Session) {
  if (session.user) audit(db, session.user.id, 'LOGOUT', 'user', session.user.id);
  session.user = null;
}

export function changePassword({ db, user, session }: Ctx, i: { oldPassword: string; newPassword: string }) {
  const row = get(db, 'SELECT password_hash FROM users WHERE id=?', user.id);
  if (!row || !verifyPassword(i.oldPassword, row.password_hash)) throw new AppError('BAD_CREDENTIALS', 'كلمة المرور الحالية غير صحيحة');
  checkPassword(i.newPassword);
  run(db, 'UPDATE users SET password_hash=?, must_change_password=0, updated_at=? WHERE id=?', hashPassword(i.newPassword), nowIso(), user.id);
  audit(db, user.id, 'PASSWORD_CHANGED', 'user', user.id);
  const refreshed = currentSessionUser(db, session);
  if (!refreshed) throw new AppError('AUTH_REQUIRED', 'سجّل الدخول أولاً');
  return refreshed;
}

// ---------- إدارة المستخدمين (Admin) ----------
export const listUsers = ({ db }: Ctx) =>
  all(db, `SELECT u.id, u.username, u.display_name, u.is_active, u.last_login_at,
                  COALESCE(cr.name, r.name) AS role
           FROM users u JOIN roles r ON r.id=u.role_id
           LEFT JOIN custom_roles cr ON cr.id=u.custom_role_id
           ORDER BY u.id`);

export function listRoles({ db }: Ctx): RoleDefinition[] {
  const builtIn = all<any>(db, `SELECT r.id, r.name, rp.permissions_json, rp.is_takeaway_only
                                FROM roles r LEFT JOIN role_permissions rp ON rp.role_id=r.id ORDER BY r.id`);
  const custom = all<any>(db, `SELECT id, name, permissions_json, is_takeaway_only FROM custom_roles ORDER BY name`);
  return [
    ...builtIn.map((role): RoleDefinition => ({
      id: role.id, name: role.name,
      permissions: role.name === 'Admin' ? PERMISSION_KEYS :
        role.permissions_json ? parsePermissions(role.permissions_json) : DEFAULT_ROLE_PERMISSIONS[role.name] ?? [],
      isTakeawayOnly: role.name === 'Admin' ? false : !!role.is_takeaway_only,
      isBuiltin: true,
    })),
    ...custom.map((role): RoleDefinition => ({
      id: role.id, name: role.name, permissions: parsePermissions(role.permissions_json),
      isTakeawayOnly: !!role.is_takeaway_only, isBuiltin: false,
    })),
  ];
}

export function saveRoleDefinition({ db, user }: Ctx, i: {
  id?: number; builtinRole?: 'Manager' | 'Cashier'; name: string; permissions: Permission[]; isTakeawayOnly: boolean;
}) {
  if (new Set(i.permissions).size !== i.permissions.length)
    throw new AppError('VALIDATION', 'الصلاحية مكررة');
  if (i.id != null && i.builtinRole != null)
    throw new AppError('VALIDATION', 'بيانات الدور غير صالحة');
  const name = i.name.trim();
  if (i.builtinRole) {
    if (name !== i.builtinRole) throw new AppError('VALIDATION', 'لا يمكن تغيير اسم الدور الأساسي');
    const role = get<{ id: number }>(db, 'SELECT id FROM roles WHERE name=?', i.builtinRole);
    if (!role) throw new AppError('ROLE_NOT_FOUND', 'الدور غير موجود');
    const permissions = i.isTakeawayOnly ? i.permissions.filter((permission) => permission !== 'tables.manage') : i.permissions;
    run(db, `INSERT INTO role_permissions(role_id,permissions_json,is_takeaway_only) VALUES (?,?,?)
             ON CONFLICT(role_id) DO UPDATE SET permissions_json=excluded.permissions_json,is_takeaway_only=excluded.is_takeaway_only`,
      role.id, JSON.stringify(permissions), i.isTakeawayOnly ? 1 : 0);
    audit(db, user.id, 'ROLE_UPDATED', 'role', role.id, { name, isTakeawayOnly: i.isTakeawayOnly, permissions });
    return { ok: true };
  }

  if (['Admin', 'Manager', 'Cashier'].some((builtIn) => builtIn.toLowerCase() === name.toLowerCase()))
    throw new AppError('DUPLICATE', 'اسم الدور محجوز لدور أساسي');
  const builtInName = get(db, 'SELECT 1 FROM roles WHERE name=? COLLATE NOCASE', name);
  if (builtInName) throw new AppError('DUPLICATE', 'اسم الدور مستخدم بالفعل');
  const duplicate = get(db, `SELECT id FROM custom_roles
                             WHERE name=? COLLATE NOCASE AND (? IS NULL OR id<>?)`,
    name, i.id ?? null, i.id ?? null);
  if (duplicate) throw new AppError('DUPLICATE', 'اسم الدور مستخدم بالفعل');
  const permissions = i.isTakeawayOnly ? i.permissions.filter((permission) => permission !== 'tables.manage') : i.permissions;
  if (i.id != null) {
    const exists = get(db, 'SELECT id FROM custom_roles WHERE id=?', i.id);
    if (!exists) throw new AppError('ROLE_NOT_FOUND', 'الدور غير موجود');
    try {
      run(db, `UPDATE custom_roles SET name=?, permissions_json=?, is_takeaway_only=? WHERE id=?`,
        name, JSON.stringify(permissions), i.isTakeawayOnly ? 1 : 0, i.id);
    } catch (e) { mapDbError(e, 'اسم الدور مستخدم بالفعل'); }
    audit(db, user.id, 'ROLE_UPDATED', 'role', i.id, { name, isTakeawayOnly: i.isTakeawayOnly, permissions });
    return { id: i.id };
  }
  let id: number;
  try {
    id = run(db, `INSERT INTO custom_roles(name,permissions_json,is_takeaway_only) VALUES (?,?,?)`,
      name, JSON.stringify(permissions), i.isTakeawayOnly ? 1 : 0).id;
  } catch (e) { mapDbError(e, 'اسم الدور مستخدم بالفعل'); }
  audit(db, user.id, 'ROLE_CREATED', 'role', id, { name, isTakeawayOnly: i.isTakeawayOnly, permissions });
  return { id };
}

export function deleteRole({ db, user }: Ctx, i: { id: number }) {
  const role = get<{ name: string }>(db, 'SELECT name FROM custom_roles WHERE id=?', i.id);
  if (!role) throw new AppError('ROLE_NOT_FOUND', 'الدور غير موجود');
  const users = get<{ count: number }>(db, 'SELECT COUNT(*) AS count FROM users WHERE custom_role_id=?', i.id)!.count;
  if (users) throw new AppError('ROLE_IN_USE', 'لا يمكن حذف دور مرتبط بمستخدمين');
  run(db, 'DELETE FROM custom_roles WHERE id=?', i.id);
  audit(db, user.id, 'ROLE_DELETED', 'role', i.id, { name: role.name });
  return { ok: true };
}

export function createUser({ db, user }: Ctx, i: { username: string; displayName: string; role: Role; password: string }) {
  checkPassword(i.password);
  if (i.role === 'Admin' && user.role !== 'Admin') throw new AppError('FORBIDDEN', 'إنشاء مدير نظام متاح لمدير النظام فقط');
  const now = nowIso();
  const assignedRole = roleTarget(db, i.role);
  try {
    return tx(db, () => {
      const { id } = run(db, `INSERT INTO users(role_id,custom_role_id,username,password_hash,display_name,must_change_password,created_at,updated_at)
                              VALUES (?,?,?,?,?,1,?,?)`,
        assignedRole.roleId, assignedRole.customRoleId, i.username, hashPassword(i.password), i.displayName, now, now);
      audit(db, user.id, 'USER_CREATED', 'user', id, { username: i.username, role: i.role });
      return { id };
    });
  } catch (e) { mapDbError(e, 'اسم المستخدم مستخدم بالفعل'); }
}

export function updateUser({ db, user }: Ctx, i: { id: number; displayName: string; role: Role; isActive: boolean }) {
  if (i.role === 'Admin' && user.role !== 'Admin') throw new AppError('FORBIDDEN', 'تعيين مدير نظام متاح لمدير النظام فقط');
  const assignedRole = roleTarget(db, i.role);
  tx(db, () => {
    const target = get(db, `${USER_SQL} WHERE u.id=?`, i.id);
    if (!target) throw new AppError('NOT_FOUND', 'المستخدم غير موجود');
    const losesAdmin = target.role === 'Admin' && target.is_active &&
      (assignedRole.roleId !== ROLE_ID.Admin || assignedRole.customRoleId != null || !i.isActive);
    if (losesAdmin) {
      const admins = get<{ c: number }>(db, `SELECT COUNT(*) c FROM users WHERE role_id=1 AND custom_role_id IS NULL AND is_active=1`)!.c;
      if (admins <= 1) throw new AppError('LAST_ADMIN', 'لا يمكن إزالة آخر مدير نشط');
    }
    if (i.id === user.id && !i.isActive) throw new AppError('FORBIDDEN', 'لا يمكنك تعطيل حسابك');
    run(db, 'UPDATE users SET display_name=?, role_id=?, custom_role_id=?, is_active=?, updated_at=? WHERE id=?',
      i.displayName, assignedRole.roleId, assignedRole.customRoleId, i.isActive ? 1 : 0, nowIso(), i.id);
    audit(db, user.id, 'USER_UPDATED', 'user', i.id,
      { role: [target.role, i.role], active: [!!target.is_active, i.isActive] });
  });
  return { ok: true };
}

export function resetPassword({ db, user }: Ctx, i: { id: number; newPassword: string }) {
  checkPassword(i.newPassword);
  const r = run(db, 'UPDATE users SET password_hash=?, must_change_password=1, updated_at=? WHERE id=?',
    hashPassword(i.newPassword), nowIso(), i.id);
  if (!r.changes) throw new AppError('NOT_FOUND', 'المستخدم غير موجود');
  audit(db, user.id, 'PASSWORD_RESET', 'user', i.id);
  return { ok: true };
}
