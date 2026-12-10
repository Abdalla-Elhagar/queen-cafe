import { all, run, type DB } from '../db/connection';
import { nowIso } from '../util';
import type { Ctx } from './ctx';

export function audit(db: DB, userId: number | null, action: string, entityType: string,
  entityId: number | null, details?: unknown, reason?: string | null) {
  run(db, `INSERT INTO audit_logs(user_id,action,entity_type,entity_id,details_json,reason,created_at)
           VALUES (?,?,?,?,?,?,?)`,
    userId, action, entityType, entityId, details === undefined ? null : JSON.stringify(details), reason ?? null, nowIso());
}

export function listAudit({ db }: Ctx, f: { action?: string; limit?: number }) {
  return all(db, `SELECT a.*, u.display_name AS user_name FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
                  WHERE (? IS NULL OR a.action = ?) ORDER BY a.id DESC LIMIT ?`,
    f.action ?? null, f.action ?? null, f.limit ?? 200);
}
