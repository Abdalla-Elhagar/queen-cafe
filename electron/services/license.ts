import { get, run, tx, type DB } from '../db/connection';
import { AppError, nowIso } from '../util';
import { hashPassword, verifyPassword } from '../security';
import { audit } from './audit';
import type { Ctx } from './ctx';

const EXPIRES_KEY = 'license_expires_at';
const PASSWORD_KEY = 'license_password_hash';
const PAUSED_AT_KEY = 'license_paused_at';

function resumeTimer(db: DB) {
  const pausedAt = get<{ value: string }>(db, 'SELECT value FROM settings WHERE key=?', PAUSED_AT_KEY)?.value;
  if (!pausedAt) return;
  const expiresAt = get<{ value: string }>(db, 'SELECT value FROM settings WHERE key=?', EXPIRES_KEY)?.value;
  const pausedDuration = Date.now() - Date.parse(pausedAt);
  const expiryTime = expiresAt ? Date.parse(expiresAt) : NaN;
  if (expiresAt && Number.isFinite(pausedDuration) && pausedDuration > 0 && Number.isFinite(expiryTime)) {
    const adjustedExpiry = new Date(expiryTime + pausedDuration).toISOString();
    run(db, 'UPDATE settings SET value=?, updated_at=? WHERE key=?', adjustedExpiry, nowIso(), EXPIRES_KEY);
  }
  run(db, 'DELETE FROM settings WHERE key=?', PAUSED_AT_KEY);
}

function readStatus(db: DB) {
  resumeTimer(db);
  const expiresAt = get<{ value: string }>(db, 'SELECT value FROM settings WHERE key=?', EXPIRES_KEY)?.value ?? null;
  const passwordConfigured = !!get<{ value: string }>(db, 'SELECT value FROM settings WHERE key=?', PASSWORD_KEY)?.value;
  const active = !expiresAt || Date.parse(expiresAt) > Date.now();
  return { active, locked: !active, expires_at: expiresAt, password_configured: passwordConfigured };
}

function validateFutureDate(expiresAt: string) {
  if (!Number.isFinite(Date.parse(expiresAt)) || Date.parse(expiresAt) <= Date.now())
    throw new AppError('VALIDATION', 'موعد الانتهاء يجب أن يكون في المستقبل');
}

export const status = (db: DB) => readStatus(db);

export function pauseTimer(db: DB) {
  const expiresAt = get<{ value: string }>(db, 'SELECT value FROM settings WHERE key=?', EXPIRES_KEY)?.value;
  const alreadyPaused = get(db, 'SELECT 1 FROM settings WHERE key=?', PAUSED_AT_KEY);
  if (!expiresAt || alreadyPaused) return;
  const pausedAt = nowIso();
  run(db, `INSERT INTO settings(key,value,updated_at) VALUES (?,?,?)
           ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`,
    PAUSED_AT_KEY, pausedAt, pausedAt);
}

export function renew({ db }: Ctx, input: { password: string; expires_at: string }) {
  const stored = get<{ value: string }>(db, 'SELECT value FROM settings WHERE key=?', PASSWORD_KEY)?.value;
  if (!stored || !verifyPassword(input.password, stored)) throw new AppError('BAD_CREDENTIALS', 'كلمة مرور التجديد غير صحيحة');
  validateFutureDate(input.expires_at);
  run(db, `INSERT INTO settings(key,value,updated_at) VALUES (?,?,?)
           ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`,
    EXPIRES_KEY, input.expires_at, nowIso());
  run(db, 'DELETE FROM settings WHERE key=?', PAUSED_AT_KEY);
  audit(db, null, 'LICENSE_RENEWED', 'license', null, { expires_at: input.expires_at });
  return readStatus(db);
}

export function configure({ db, user }: Ctx, input: { expires_at: string; password: string; password_confirmation: string }) {
  validateFutureDate(input.expires_at);
  const currentPasswordHash = get<{ value: string }>(db, 'SELECT value FROM settings WHERE key=?', PASSWORD_KEY)?.value;
  const hasNewPassword = input.password.length > 0;
  if (!currentPasswordHash && !hasNewPassword) throw new AppError('VALIDATION', 'كلمة مرور التجديد مطلوبة');
  if (hasNewPassword && input.password.length < 6) throw new AppError('WEAK_PASSWORD', 'كلمة المرور لا تقل عن 6 أحرف');
  if (hasNewPassword && input.password !== input.password_confirmation) throw new AppError('PASSWORD_MISMATCH', 'كلمتا المرور غير متطابقتين');
  if (!hasNewPassword && input.password_confirmation) throw new AppError('PASSWORD_MISMATCH', 'كلمتا المرور غير متطابقتين');

  const nextHash = hasNewPassword ? hashPassword(input.password) : currentPasswordHash ?? '';
  const previous = readStatus(db);
  tx(db, () => {
    run(db, 'DELETE FROM settings WHERE key=?', PAUSED_AT_KEY);
    run(db, `INSERT INTO settings(key,value,updated_at,updated_by_user_id) VALUES (?,?,?,?)
             ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at, updated_by_user_id=excluded.updated_by_user_id`,
      EXPIRES_KEY, input.expires_at, nowIso(), user.id);
    run(db, `INSERT INTO settings(key,value,updated_at,updated_by_user_id) VALUES (?,?,?,?)
             ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at, updated_by_user_id=excluded.updated_by_user_id`,
      PASSWORD_KEY, nextHash, nowIso(), user.id);
    audit(db, user.id, 'LICENSE_CONFIGURED', 'license', null, {
      expires_at: input.expires_at,
      password_changed: hasNewPassword,
      previous_expires_at: previous.expires_at,
    });
  });
  return readStatus(db);
}
