import { all, get, run, tx } from '../db/connection';
import { AppError, mapDbError, localDateStr } from '../util';
import { nowIso } from '../util';
import { audit } from './audit';
import { getSettings } from './settings';
import { openShiftOf } from './shifts';
import type { Ctx } from './ctx';
import { can } from '../../shared/permissions';

export const listExpenseCategories = ({ db }: Ctx, i: { includeInactive?: boolean }) =>
  all(db, 'SELECT * FROM expense_categories WHERE (? = 1 OR is_active = 1) ORDER BY name', i.includeInactive ? 1 : 0);

export function saveExpenseCategory({ db, user }: Ctx, i: { id?: number; name: string; isActive: boolean }) {
  try {
    if (i.id) {
      run(db, 'UPDATE expense_categories SET name=?, is_active=? WHERE id=?', i.name, i.isActive ? 1 : 0, i.id);
      audit(db, user.id, 'EXPENSE_CATEGORY_UPDATED', 'expense_category', i.id, { name: i.name, active: i.isActive });
      return { id: i.id };
    }
    const { id } = run(db, 'INSERT INTO expense_categories(name,is_active) VALUES (?,?)', i.name, i.isActive ? 1 : 0);
    audit(db, user.id, 'EXPENSE_CATEGORY_CREATED', 'expense_category', id, { name: i.name });
    return { id };
  } catch (e) { mapDbError(e, 'التصنيف موجود بالفعل'); }
}

export interface ExpenseInput {
  categoryId: number; description: string; amountMinor: number;
  paymentSource: 'CASH_DRAWER' | 'OUTSIDE_DRAWER'; expenseDate?: string;
}

export function createExpense({ db, user }: Ctx, i: ExpenseInput) {
  if (!can(user, 'expenses.create') ||
      (user.role === 'Cashier' && getSettings(db).cashier_can_record_expenses !== '1'))
    throw new AppError('FORBIDDEN', 'تسجيل المصروفات غير مسموح للكاشير');
  if (i.amountMinor <= 0) throw new AppError('VALIDATION', 'المبلغ يجب أن يكون أكبر من صفر');
  return tx(db, () => {
    const cat = get(db, 'SELECT is_active FROM expense_categories WHERE id=?', i.categoryId);
    if (!cat?.is_active) throw new AppError('VALIDATION', 'تصنيف المصروف غير متاح');
    let shiftId: number | null = null;
    if (i.paymentSource === 'CASH_DRAWER') { // FR-EXP-02: المصروف من الدرج يلزمه وردية مفتوحة
      shiftId = openShiftOf(db, user.id)?.id ?? null;
      if (!shiftId) throw new AppError('NO_OPEN_SHIFT', 'افتح وردية لتسجيل مصروف من الدرج');
    }
    const { id } = run(db, `INSERT INTO expenses(category_id,shift_id,user_id,description,amount_minor,payment_source,expense_date,created_at)
                            VALUES (?,?,?,?,?,?,?,?)`,
      i.categoryId, shiftId, user.id, i.description, i.amountMinor, i.paymentSource, i.expenseDate ?? localDateStr(), nowIso());
    audit(db, user.id, 'EXPENSE_CREATED', 'expense', id, { amount: i.amountMinor, source: i.paymentSource });
    return { id };
  });
}

export function listExpenses({ db }: Ctx, i: { from: string; to: string; categoryId?: number | null; status?: 'ACTIVE' | 'VOIDED' }) {
  return all(db, `SELECT e.*, c.name AS category_name, u.display_name AS user_name FROM expenses e
                  JOIN expense_categories c ON c.id = e.category_id JOIN users u ON u.id = e.user_id
                  WHERE e.expense_date >= ? AND e.expense_date <= ? AND (? IS NULL OR e.category_id = ?) AND (? IS NULL OR e.status = ?)
                  ORDER BY e.expense_date DESC, e.id DESC LIMIT 500`,
    i.from, i.to, i.categoryId ?? null, i.categoryId ?? null, i.status ?? null, i.status ?? null);
}

/** الإلغاء يحتفظ بالسجل الأصلي (FR-EXP-03). المصروف الملغي لا يُحتسب في الدرج ولا في التقارير. */
export function voidExpense({ db, user }: Ctx, i: { id: number; reason: string }) {
  const r = run(db, `UPDATE expenses SET status='VOIDED', voided_at=?, voided_by_user_id=?, void_reason=? WHERE id=? AND status='ACTIVE'`,
    nowIso(), user.id, i.reason, i.id);
  if (!r.changes) throw new AppError('NOT_FOUND', 'المصروف غير موجود أو ملغي بالفعل');
  audit(db, user.id, 'EXPENSE_VOIDED', 'expense', i.id, undefined, i.reason);
  return { ok: true };
}
