import { z } from 'zod';

export class AppError extends Error {
  constructor(public code: string, message: string) { super(message); }
}

/** التخزين: UTC ISO-8601 (BR-13). العرض: بتوقيت الجهاز المحلي. */
export const nowIso = () => new Date().toISOString();

const pad = (n: number) => String(n).padStart(2, '0');
export const localDateStr = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** يحوّل تاريخين محليين YYYY-MM-DD إلى مدى UTC [from, toExclusive) */
export function dayRange(from: string, to: string): [string, string] {
  const [fy, fm, fd] = from.split('-').map(Number);
  const [ty, tm, td] = to.split('-').map(Number);
  const start = new Date(fy, fm - 1, fd, 0, 0, 0, 0);
  const end = new Date(ty, tm - 1, td + 1, 0, 0, 0, 0);
  return [start.toISOString(), end.toISOString()];
}

// مخططات zod مشتركة
export const zId = z.number().int().positive();
export const zMinor = z.number().int().min(0).max(1_000_000_000);
export const zDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const zText = (max = 200) => z.string().trim().max(max);
export const zReason = z.string().trim().min(3, 'السبب مطلوب').max(300);

/** يحوّل أخطاء قيود SQLite إلى رسائل مفهومة */
export function mapDbError(e: unknown, uniqueMsg = 'القيمة موجودة بالفعل'): never {
  if (e instanceof AppError) throw e;
  const msg = String((e as Error)?.message ?? e);
  if (msg.includes('UNIQUE')) throw new AppError('DUPLICATE', uniqueMsg);
  if (msg.includes('FOREIGN KEY')) throw new AppError('REFERENCE', 'السجل مرتبط ببيانات أخرى');
  if (msg.includes('CHECK')) throw new AppError('CONSTRAINT', 'القيمة المدخلة غير مسموحة');
  throw e;
}
