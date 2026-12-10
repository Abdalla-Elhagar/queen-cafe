export class ApiError extends Error { constructor(public code: string, message: string) { super(message); } }

/** كل ما تفعله الواجهة هو استدعاء دوال مسجّلة في main process. الصلاحيات والتحقق هناك. */
export async function call<T = any>(method: string, payload?: unknown): Promise<T> {
  const r = await window.api.invoke(method, payload);
  if (!r.ok) {
    if (r.error.code === 'AUTH_REQUIRED') window.dispatchEvent(new Event('auth-required'));
    throw new ApiError(r.error.code, r.error.message);
  }
  return r.data as T;
}

export const errMsg = (e: unknown) => (e instanceof Error ? e.message : 'حدث خطأ غير متوقع');

// ---- المبالغ والتواريخ ----
const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
/** يحوّل نص مُدخل بالجنيه (يقبل الأرقام العربية والفاصلة) إلى قروش صحيحة، أو null لو غير صالح */
export function toMinor(input: string): number | null {
  const s = input.trim().replace(/[٠-٩]/g, (d) => String(AR_DIGITS.indexOf(d))).replace(/[٫,]/g, '.');
  if (!/^\d+(\.\d{0,2})?$/.test(s)) return null;
  return Math.round(parseFloat(s) * 100);
}
export const toPounds = (minor: number | null | undefined) => (minor == null ? '' : (minor / 100).toFixed(2).replace(/\.00$/, ''));
const SYM: Record<string, string> = { EGP: 'ج.م', SAR: 'ر.س', AED: 'د.إ', USD: '$' };
export const money = (minor: number | null | undefined, cur = 'EGP') =>
  `${((minor ?? 0) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${SYM[cur] ?? cur}`;

const pad = (n: number) => String(n).padStart(2, '0');
export const dateStr = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const today = () => dateStr(new Date());
export const daysAgo = (n: number) => { const d = new Date(); d.setDate(d.getDate() - n); return dateStr(d); };
export const monthStart = () => { const d = new Date(); d.setDate(1); return dateStr(d); };
export const dt = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString('ar-EG-u-nu-latn', { dateStyle: 'medium', timeStyle: 'short' }) : '—';
export const timeOnly = (iso: string) => new Date(iso).toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' });
