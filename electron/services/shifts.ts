import { all, get, run, tx, type DB } from '../db/connection';
import { AppError, dayRange, nowIso } from '../util';
import { audit } from './audit';
import type { Ctx } from './ctx';
import type { ShiftSummary } from '../../shared/types';
import { can } from '../../shared/permissions';

/** BR-09: المتوقع = الافتتاحي + مبيعات نقدية + إيداع − سحب − مصروفات من الدرج */
export function shiftSummary(db: DB, shiftId: number): ShiftSummary {
  const s = get(db, `SELECT s.*, u.display_name AS cashier FROM shifts s JOIN users u ON u.id = s.user_id WHERE s.id = ?`, shiftId);
  if (!s) throw new AppError('NOT_FOUND', 'الوردية غير موجودة');
  const sales = get(db, `
    SELECT COALESCE(SUM(CASE WHEN p.method = 'CASH' THEN p.amount_minor END), 0) cash,
           COALESCE(SUM(CASE WHEN p.method <> 'CASH' THEN p.amount_minor END), 0) other
    FROM payments p JOIN orders o ON o.id = p.order_id WHERE o.shift_id = ? AND o.status = 'COMPLETED'`, shiftId)!;
  const cnt = get(db, `SELECT COUNT(*) c FROM orders WHERE shift_id = ? AND status = 'COMPLETED'`, shiftId)!.c;
  const mv = get(db, `SELECT COALESCE(SUM(CASE WHEN type='CASH_IN' THEN amount_minor END),0) cin,
                             COALESCE(SUM(CASE WHEN type='CASH_OUT' THEN amount_minor END),0) cout
                      FROM cash_transactions WHERE shift_id = ?`, shiftId)!;
  const exp = get(db, `SELECT COALESCE(SUM(amount_minor),0) t FROM expenses
                       WHERE shift_id = ? AND payment_source = 'CASH_DRAWER' AND status = 'ACTIVE'`, shiftId)!.t;
  const expected = s.opening_cash_minor + sales.cash + mv.cin - mv.cout - exp;
  return {
    id: s.id, user_id: s.user_id, cashier: s.cashier, status: s.status, opened_at: s.opened_at, closed_at: s.closed_at,
    opening_cash_minor: s.opening_cash_minor, cash_sales_minor: sales.cash, non_cash_sales_minor: sales.other,
    cash_in_minor: mv.cin, cash_out_minor: mv.cout, cash_expenses_minor: exp, orders_count: cnt,
    // للوردية المغلقة نعرض القيمة المخزّنة وقت الإغلاق
    expected_cash_minor: s.status === 'CLOSED' && s.expected_cash_minor != null ? s.expected_cash_minor : expected,
    counted_cash_minor: s.counted_cash_minor, variance_minor: s.variance_minor,
    opening_note: s.opening_note, closing_note: s.closing_note,
  };
}

export const openShiftOf = (db: DB, userId: number) =>
  get<{ id: number }>(db, `SELECT id FROM shifts WHERE user_id = ? AND status = 'OPEN'`, userId);

export function currentShift({ db, user }: Ctx) {
  const s = openShiftOf(db, user.id);
  return s ? shiftSummary(db, s.id) : null;
}

export function openShift({ db, user }: Ctx, i: { openingCashMinor: number; note?: string | null }) {
  return tx(db, () => {
    if (openShiftOf(db, user.id)) throw new AppError('SHIFT_EXISTS', 'لديك وردية مفتوحة بالفعل');
    const { id } = run(db, `INSERT INTO shifts(user_id,opened_at,opening_cash_minor,status,opening_note) VALUES (?,?,?,'OPEN',?)`,
      user.id, nowIso(), i.openingCashMinor, i.note || null);
    audit(db, user.id, 'SHIFT_OPENED', 'shift', id, { openingCash: i.openingCashMinor });
    return shiftSummary(db, id);
  });
}

export function cashMove({ db, user }: Ctx, i: { type: 'CASH_IN' | 'CASH_OUT'; amountMinor: number; reason: string }) {
  return tx(db, () => {
    const s = openShiftOf(db, user.id);
    if (!s) throw new AppError('NO_OPEN_SHIFT', 'افتح وردية أولاً');
    if (i.type === 'CASH_OUT' && i.amountMinor > shiftSummary(db, s.id).expected_cash_minor)
      throw new AppError('INSUFFICIENT_CASH', 'المبلغ أكبر من النقدية المتوقعة في الدرج');
    const { id } = run(db, `INSERT INTO cash_transactions(shift_id,user_id,type,amount_minor,reason,created_at) VALUES (?,?,?,?,?,?)`,
      s.id, user.id, i.type, i.amountMinor, i.reason, nowIso());
    audit(db, user.id, i.type, 'cash_transaction', id, { amount: i.amountMinor }, i.reason);
    return shiftSummary(db, s.id);
  });
}

/** الكاشير يغلق ورديته فقط. المدير/الأدمن يستطيع إغلاق أي وردية مفتوحة (shiftId). */
export function closeShift({ db, user }: Ctx, i: { shiftId?: number; countedCashMinor: number; note?: string | null }) {
  return tx(db, () => {
    let shiftId = i.shiftId;
    if (!shiftId) shiftId = openShiftOf(db, user.id)?.id;
    if (!shiftId) throw new AppError('NO_OPEN_SHIFT', 'لا توجد وردية مفتوحة');
    const row = get(db, 'SELECT user_id, status FROM shifts WHERE id = ?', shiftId);
    if (!row) throw new AppError('NOT_FOUND', 'الوردية غير موجودة');
    if (row.status !== 'OPEN') throw new AppError('SHIFT_CLOSED', 'الوردية مغلقة بالفعل');
    if (row.user_id !== user.id && !can(user, 'shifts.review')) throw new AppError('FORBIDDEN', 'لا يمكنك إغلاق وردية غيرك');
    const sum = shiftSummary(db, shiftId);
    const variance = i.countedCashMinor - sum.expected_cash_minor; // BR-10
    run(db, `UPDATE shifts SET status='CLOSED', closed_at=?, expected_cash_minor=?, counted_cash_minor=?, variance_minor=?,
             closing_note=?, closed_by_user_id=? WHERE id=?`,
      nowIso(), sum.expected_cash_minor, i.countedCashMinor, variance, i.note || null, user.id, shiftId);
    audit(db, user.id, 'SHIFT_CLOSED', 'shift', shiftId,
      { expected: sum.expected_cash_minor, counted: i.countedCashMinor, variance });
    return shiftSummary(db, shiftId);
  });
}

export function listShifts({ db, user }: Ctx, i: { from: string; to: string; onlyMine?: boolean }) {
  const [a, b] = dayRange(i.from, i.to);
  const mine = !can(user, 'shifts.review') || i.onlyMine ? user.id : null;
  const ids = all<{ id: number }>(db, `SELECT id FROM shifts WHERE opened_at >= ? AND opened_at < ? AND (? IS NULL OR user_id = ?)
                                       ORDER BY id DESC`, a, b, mine, mine);
  return ids.map((r) => shiftSummary(db, r.id));
}
