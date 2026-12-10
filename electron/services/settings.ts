import { all, get, run, tx, type DB } from '../db/connection';
import { DEFAULT_SETTINGS } from '../db/schema';
import { AppError, nowIso } from '../util';
import { audit } from './audit';
import type { Ctx } from './ctx';

export function getSettings(db: DB): Record<string, string> {
  const out = { ...DEFAULT_SETTINGS };
  for (const r of all<{ key: string; value: string }>(db, "SELECT key, value FROM settings WHERE key NOT GLOB 'license_*'")) out[r.key] = r.value;
  return out;
}
export const intSetting = (s: Record<string, string>, k: string, d = 0) => {
  const n = parseInt(s[k], 10); return Number.isFinite(n) ? n : d;
};

const BOOL = ['allow_negative_stock', 'cashier_can_record_expenses', 'receipt_show_logo', 'service_charge_enabled', 'service_charge_dine_in_only'];
const INT_RANGE: Record<string, [number, number]> = {
  inactivity_minutes: [0, 600], paper_width_mm: [40, 120],
  service_charge_percent: [0, 100],
};
const TEXT = ['cafe_name', 'currency', 'receipt_header', 'receipt_footer', 'printer_name', 'enabled_payment_methods'];

export function updateSettings(ctx: Ctx, values: Record<string, string>) {
  const { db, user } = ctx;
  const serviceKeys = ['service_charge_enabled', 'service_charge_percent', 'service_charge_dine_in_only'];
  if (Object.keys(values).some((key) => serviceKeys.includes(key)) && !['Admin', 'Manager'].includes(user.role))
    throw new AppError('FORBIDDEN', 'التحكم في رسوم الخدمة متاح للمدير والأدمن فقط');
  const before = getSettings(db);
  const changes: Record<string, { from: string; to: string }> = {};
  tx(db, () => {
    for (const [k, v] of Object.entries(values)) {
      if (BOOL.includes(k) && !['0', '1'].includes(v)) throw new AppError('VALIDATION', `قيمة غير صالحة: ${k}`);
      if (k in INT_RANGE) {
        const n = Number(v);
        if (!Number.isInteger(n) || n < INT_RANGE[k][0] || n > INT_RANGE[k][1]) throw new AppError('VALIDATION', `قيمة غير صالحة: ${k}`);
      }
      if (![...BOOL, ...Object.keys(INT_RANGE), ...TEXT].includes(k)) throw new AppError('VALIDATION', `إعداد غير معروف: ${k}`);
      if (k === 'cafe_name' && !v.trim()) throw new AppError('VALIDATION', 'اسم الكافيه مطلوب');
      if (k === 'enabled_payment_methods') {
        const list = v.split(',').filter(Boolean);
        if (!list.length || !list.every((m) => ['CASH', 'CARD', 'WALLET', 'OTHER'].includes(m)))
          throw new AppError('VALIDATION', 'طرق الدفع غير صالحة');
      }
      if (before[k] === v) continue;
      run(db, `INSERT INTO settings(key,value,updated_at,updated_by_user_id) VALUES (?,?,?,?)
               ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at, updated_by_user_id=excluded.updated_by_user_id`,
        k, v, nowIso(), user.id);
      changes[k] = { from: before[k], to: v };
    }
    if (Object.keys(changes).length) audit(db, user.id, 'SETTINGS_CHANGED', 'settings', null, changes);
  });
  return getSettings(db);
}

/** يُستخدم داخليًا (مثل وقت آخر نسخة احتياطية) بدون قيود المستخدم */
export function setInternal(db: DB, key: string, value: string) {
  run(db, `INSERT INTO settings(key,value,updated_at) VALUES (?,?,?)
           ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`, key, value, nowIso());
}
export const settingExists = (db: DB, k: string) => !!get(db, 'SELECT 1 FROM settings WHERE key=?', k);
