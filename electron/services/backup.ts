import fs from 'node:fs';
import path from 'node:path';
import { get, openDb, type DB } from '../db/connection';
import { LATEST_VERSION } from '../db/schema';
import { AppError, nowIso } from '../util';
import { audit } from './audit';
import { setInternal } from './settings';

const REQUIRED_TABLES = ['users', 'orders', 'products', 'settings', 'shifts', 'payments'];

/** فحص سلامة ملف قاعدة بيانات قبل الاعتماد عليه (FR-BKP-03). يفتحه للقراءة فقط. */
export function validateBackupFile(file: string): { version: number } {
  let db: DB | null = null;
  try {
    db = openDb(file, { readOnly: true });
    const check = db.prepare('PRAGMA integrity_check').all() as { integrity_check: string }[];
    if (check.length !== 1 || check[0].integrity_check !== 'ok') throw new Error('integrity');
    const tables = new Set((db.prepare(`SELECT name FROM sqlite_master WHERE type='table'`).all() as { name: string }[]).map((r) => r.name));
    if (!REQUIRED_TABLES.every((t) => tables.has(t))) throw new Error('schema');
    const version = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
    if (version > LATEST_VERSION) throw new AppError('BACKUP_INVALID', 'النسخة الاحتياطية من إصدار أحدث من البرنامج');
    return { version };
  } catch (e) {
    if (e instanceof AppError) throw e;
    throw new AppError('BACKUP_INVALID', 'ملف النسخة الاحتياطية تالف أو غير صالح');
  } finally { try { db?.close(); } catch { /* ignore */ } }
}

/** نسخة متسقة أثناء التشغيل عبر VACUUM INTO (BR-14) — لا ننسخ الملف الحي مباشرة. */
export function createBackupFile(db: DB, dest: string) {
  if (fs.existsSync(dest)) fs.unlinkSync(dest); // المستخدم أكّد الاستبدال من نافذة الحفظ
  db.prepare('VACUUM INTO ?').run(dest);
  validateBackupFile(dest);
}

export function backupWithAudit(db: DB, dest: string, userId: number | null, kind: 'MANUAL' | 'AUTO' | 'PRE_RESTORE') {
  createBackupFile(db, dest);
  setInternal(db, 'last_backup_at', nowIso());
  audit(db, userId, 'BACKUP_CREATED', 'backup', null, { kind, file: dest });
  return { path: dest };
}

export function getLogoutBackupDirectory(db: DB) {
  return get<{ value: string }>(db, "SELECT value FROM settings WHERE key='logout_backup_dir'");
}

export function configureLogoutBackupDirectory(db: DB, directory: string, userId: number) {
  const resolved = path.resolve(directory);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory())
    throw new AppError('BACKUP_INVALID', 'مجلد النسخ الاحتياطي غير موجود أو غير صالح');
  setInternal(db, 'logout_backup_dir', resolved);
  audit(db, userId, 'LOGOUT_BACKUP_DIRECTORY_SET', 'backup', null, { directory: resolved });
  return resolved;
}

export function backupOnLogout(db: DB, userId: number) {
  const directory = getLogoutBackupDirectory(db)?.value;
  if (!directory) return { configured: false, saved: false };
  if (!fs.existsSync(directory) || !fs.statSync(directory).isDirectory())
    throw new AppError('BACKUP_INVALID', 'مجلد النسخ الاحتياطي المحدد غير متاح');

  const filename = `cafe-pos-logout-${Date.now()}.db`;
  const destination = path.join(directory, filename);
  backupWithAudit(db, destination, userId, 'AUTO');

  const oldBackups = fs.readdirSync(directory).filter((name) => /^cafe-pos-logout-\d+\.db$/.test(name) && name !== filename);
  for (const name of oldBackups) {
    const oldPath = path.join(directory, name);
    if (fs.lstatSync(oldPath).isFile()) fs.unlinkSync(oldPath);
  }
  return { configured: true, saved: true, path: destination };
}
