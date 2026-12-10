import { DatabaseSync } from 'node:sqlite';

export type DB = DatabaseSync;

export function openDb(file: string, opts?: { readOnly?: boolean }): DB {
  const db = new DatabaseSync(file, { readOnly: !!opts?.readOnly });
  if (!opts?.readOnly) db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;'); // NFR-DATA-02: على كل اتصال
  return db;
}

type P = any[];
export const get = <T = any>(db: DB, sql: string, ...p: P) => db.prepare(sql).get(...p) as T | undefined;
export const all = <T = any>(db: DB, sql: string, ...p: P) => db.prepare(sql).all(...p) as T[];
export const run = (db: DB, sql: string, ...p: P) => {
  const r = db.prepare(sql).run(...p);
  return { changes: Number(r.changes), id: Number(r.lastInsertRowid) };
};

/** معاملة ذرية: كل شيء أو لا شيء (BR-06). */
export function tx<T>(db: DB, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    throw e;
  }
}
