import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { call, errMsg } from '../lib/api';
import { useApp } from '../lib/app';
import logo from '../assets/logo-sm.png';
import { PAYMENT_LABELS, type ReceiptData } from '../../shared/types';

export function Modal({ title, onClose, children, footer, wide }: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h);
  }, [onClose]);
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <header>{title}<button className="btn sm" onClick={onClose} aria-label="إغلاق">✕</button></header>
        <div className="body">{children}</div>
        {footer && <footer>{footer}</footer>}
      </div>
    </div>
  );
}

export const Field = ({ label, children }: { label: string; children: ReactNode }) => (
  <label className="field"><span>{label}</span>{children}</label>
);

export function Empty({ text, action }: { text: string; action?: ReactNode }) {
  return <div className="empty"><p>{text}</p>{action}</div>;
}

export function useLoad<T>(fn: () => Promise<T>, deps: unknown[]) {
  const { toast } = useApp();
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const reload = useCallback(async () => {
    setLoading(true);
    try { setData(await fn()); } catch (e) { toast(errMsg(e), 'bad'); } finally { setLoading(false); }
  }, deps);
  useEffect(() => { reload(); }, [reload]);
  return { data, loading, reload };
}

/** تشغيل إجراء مع حالة تحميل ورسالة خطأ داخل النافذة */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true); setError('');
    try { return await fn(); } catch (e) { setError(errMsg(e)); } finally { setBusy(false); }
  };
  return { busy, error, run, setError };
}
export const ErrorBox = ({ msg }: { msg: string }) => (msg ? <div className="err" role="alert">{msg}</div> : null);

/** نافذة تطلب سببًا إلزاميًا (إلغاء طلب/مصروف…) */
export function ReasonModal({ title, confirmLabel, onClose, onConfirm }: { title: string; confirmLabel: string; onClose: () => void; onConfirm: (reason: string) => Promise<unknown> }) {
  const [reason, setReason] = useState('');
  const { busy, error, run } = useAction();
  return (
    <Modal title={title} onClose={onClose} footer={<>
      <button className="btn danger" disabled={busy || reason.trim().length < 3} onClick={() => run(async () => { await onConfirm(reason.trim()); onClose(); })}>{confirmLabel}</button>
      <button className="btn" onClick={onClose}>رجوع</button></>}>
      <ErrorBox msg={error} />
      <Field label="السبب (إلزامي)"><textarea className="input" value={reason} onChange={(e) => setReason(e.target.value)} autoFocus /></Field>
    </Modal>
  );
}

export function ReceiptView({ r }: { r: ReceiptData }) {
  const { money } = useApp();
  const { order: o, items, payment, shop } = r;
  const takeawayLabel = o.takeaway_type === 'DELIVERY' ? 'تيك أواي — ديليفاري'
    : o.takeaway_type === 'PICKUP' ? 'تيك أواي — استلام' : 'تيك أواي';
  return (
    <div className="receipt">
      {r.isPreview && <h3 style={{ color: 'var(--warn)', textAlign: 'center' }}>معاينة قبل الدفع</h3>}
      {shop.showLogo && <img className="rlogo" src={logo} alt="" />}
      {!shop.showLogo && <h3>{shop.name}</h3>}{shop.header && <div style={{ textAlign: 'center' }}>{shop.header}</div>}
      <hr />
      <div>طلب رقم: <b><bdi dir="ltr">{o.order_number}</bdi></b> {o.status === 'VOIDED' && <b style={{ color: 'var(--bad)' }}>(ملغي)</b>}</div>
      <div><bdi>{new Date(o.created_at).toLocaleString('ar-EG-u-nu-latn', { dateStyle: 'medium', timeStyle: 'short' })}</bdi></div>
      <div>{o.service_type === 'DINE_IN' ? `داخل الكافيه — ${o.table_name}` : takeawayLabel} · {o.cashier}</div>
      {o.takeaway_type === 'DELIVERY' && <>
        <div><b>العميل:</b> {o.customer_name} · <b>الهاتف:</b> <bdi dir="ltr">{o.customer_phone}</bdi></div>
        <div><b>العنوان:</b> {o.delivery_address}</div>
        <div><b>السائق:</b> {o.delivery_driver_name}</div>
      </>}
      <hr />
      {items.map((i, k) => (
        <div className="rr" key={k}><span>{i.product_name_snapshot}<br /><small>{i.quantity} × {(i.unit_price_minor / 100).toFixed(2)}</small></span><span>{(i.line_total_minor / 100).toFixed(2)}</span></div>
      ))}
      <hr />
      <div className="rr"><span>الإجمالي</span><span>{money(o.subtotal_minor)}</span></div>
      {o.discount_minor > 0 && <div className="rr"><span>
        {o.promotion_name ? `العرض: ${o.promotion_name}${o.promo_code ? ` (${o.promo_code})` : ''}` : `الخصم${o.discount_type === 'PERCENT' ? ` (${o.discount_value}%)` : ''}`}
      </span><span>-{money(o.discount_minor)}</span></div>}
      {(o.service_minor ?? 0) > 0 && <div className="rr" style={{ color: 'var(--copper)' }}><span>خدمة الصالة{o.service_rate_percent ? ` (${o.service_rate_percent}%)` : ''}</span><span>+{money(o.service_minor)}</span></div>}
      {o.takeaway_type === 'DELIVERY' && <div className="rr"><span>سعر التوصيل (للسائق منفصلًا)</span><span>{money(o.delivery_fee_minor ?? 0)}</span></div>}
      <div className="rr tot"><span>إجمالي الفاتورة</span><span>{money(o.total_minor)}</span></div>
      {o.takeaway_type === 'DELIVERY' && <div className="muted small">سعر التوصيل يُدفع للسائق منفصلًا ولا يدخل ضمن الدفع للكافيه.</div>}
      {payment?.map((p) => <div className="rr" key={p.method}>
        <span>الدفع للكافيه — {PAYMENT_LABELS[p.method] ?? p.method}</span><span>{money(p.amount_minor)}</span>
      </div>)}
      {o.void_reason && <div style={{ color: 'var(--bad)' }}>سبب الإلغاء: {o.void_reason}</div>}
      <hr /><div style={{ textAlign: 'center' }}>{shop.footer}</div>
    </div>
  );
}

/** يطبع إيصال طلب عبر main process؛ فشل الطباعة لا يلغي البيع */
export async function printOrder(id: number, toast: (m: string, k?: any) => void) {
  try {
    const r = await call<{ ok: boolean; reason?: string }>('orders.print', { id });
    if (!r.ok) toast('تم البيع لكن فشلت الطباعة — يمكنك إعادة الطباعة من سجل الطلبات', 'bad');
  } catch (e) { toast(errMsg(e), 'bad'); }
}
