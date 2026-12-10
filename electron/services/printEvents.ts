import { get, run, type DB } from '../db/connection';
import { nowIso } from '../util';
import type { ReceiptData } from '../../shared/types';
import { buildReceiptHtml } from '../printing/receiptHtml';
import type { Ctx } from './ctx';

export type PrintType = 'BEFORE_PAYMENT' | 'AFTER_PAYMENT' | 'KITCHEN';

export function recordPrintEvent(
  { db, user }: Ctx,
  input: {
    receipt: ReceiptData;
    printType: PrintType;
    result: { ok: boolean; reason?: string };
    tableId?: number | null;
    sessionId?: string | null;
  },
) {
  const { receipt } = input;
  const orderId = receipt.order.id > 0 ? receipt.order.id : null;
  const order = orderId
    ? get<any>(db, 'SELECT id, order_number, table_id, table_started_at, created_at, completed_at, status FROM orders WHERE id=?', orderId)
    : null;
  const tableId = order?.table_id ?? input.tableId ?? null;
  const activeOrder = tableId
    ? get<{ id: number; created_at: string }>(db, 'SELECT id, created_at FROM active_table_orders WHERE table_id=?', tableId)
    : null;
  const tableName = receipt.order.table_name ??
    (tableId ? get<{ table_name: string }>(db, 'SELECT table_name FROM cafe_tables WHERE id=?', tableId)?.table_name : null);
  const printedAt = nowIso();
  const tableStartedAt = activeOrder?.created_at ?? order?.table_started_at ??
    (tableId ? order?.created_at ?? printedAt : null);

  run(db, `INSERT INTO print_events(
      print_type, session_id, order_id, active_order_id, table_id, service_type, takeaway_type, table_name,
      order_number, table_started_at, table_ended_at, was_paid, print_succeeded, error_message, user_id, receipt_html, printed_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    input.printType, input.sessionId ?? null, order?.id ?? null, activeOrder?.id ?? null, tableId,
    receipt.order.service_type, receipt.order.takeaway_type ?? null, tableName, order?.order_number ?? null, tableStartedAt,
    order?.completed_at ?? null, order?.status === 'COMPLETED' ? 1 : 0, input.result.ok ? 1 : 0,
    input.result.ok ? null : (input.result.reason ?? 'فشلت الطباعة').slice(0, 300), user.id,
    buildReceiptHtml(receipt), printedAt);
}

export function attachSessionPrintsToOrder(db: DB, input: {
  orderId: number;
  orderNumber: string;
  activeOrderId: number | null;
  sessionId: string | null;
  tableStartedAt: string | null;
  tableEndedAt: string;
}) {
  if (!input.activeOrderId && !input.sessionId) return;
  run(db, `UPDATE print_events
           SET order_id=?, order_number=?, table_started_at=COALESCE(?, table_started_at),
               table_ended_at=?, was_paid=1
           WHERE order_id IS NULL
             AND ((? IS NOT NULL AND active_order_id=?) OR (? IS NOT NULL AND session_id=?))`,
    input.orderId, input.orderNumber, input.tableStartedAt, input.tableEndedAt,
    input.activeOrderId, input.activeOrderId, input.sessionId, input.sessionId);
}

export function closeTablePrintSession(db: DB, activeOrderId: number, endedAt: string) {
  run(db, 'UPDATE print_events SET table_ended_at=? WHERE active_order_id=? AND table_ended_at IS NULL',
    endedAt, activeOrderId);
}
