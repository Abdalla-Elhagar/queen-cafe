import { useState } from 'react';
import { call, dt, today } from '../lib/api';
import { useApp } from '../lib/app';
import { Empty, Modal, ReasonModal, ReceiptView, printOrder, useLoad } from '../components/ui';
import { can } from '../../shared/permissions';
import { PAYMENT_LABELS, type ReceiptData, type ServiceFilter } from '../../shared/types';

export default function Orders() {
  const { user, money, toast, refreshShift } = useApp();
  const [from, setFrom] = useState(today()); const [to, setTo] = useState(today());
  const [status, setStatus] = useState(''); const [serviceFilter, setServiceFilter] = useState<ServiceFilter>('ALL'); const [search, setSearch] = useState('');
  const [open, setOpen] = useState<ReceiptData | null>(null); const [voiding, setVoiding] = useState(false);
  const { data, loading, reload } = useLoad(() => call<any[]>('orders.list', {
    from, to, status: status || undefined, serviceFilter, search: search || undefined,
  }), [from, to, status, serviceFilter, search]);

  return (
    <>
      <div className="page-head"><h1>سجل الطلبات</h1>
        <div className="row">
          <input className="input" style={{ width: 150 }} placeholder="رقم الطلب" value={search} onChange={(e) => setSearch(e.target.value)} />
          <select className="input" style={{ width: 145 }} value={serviceFilter} onChange={(e) => setServiceFilter(e.target.value as ServiceFilter)}>
            <option value="ALL">كل الأنواع</option>
            <option value="TAKEAWAY">تيك أواي فقط</option>
            {!user.isTakeawayOnly && <option value="DINE_IN">الصالة فقط</option>}
            <option value="DELIVERY">الديليفاري فقط</option>
          </select>
          <select className="input" style={{ width: 130 }} value={status} onChange={(e) => setStatus(e.target.value)}><option value="">كل الحالات</option><option value="COMPLETED">مكتمل</option><option value="VOIDED">ملغي</option></select>
          <input className="input" style={{ width: 150 }} type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="من" />
          <input className="input" style={{ width: 150 }} type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label="إلى" />
        </div></div>
      {data?.length ? <table className="t"><thead><tr><th>الطلب</th><th>الوقت</th><th>النوع</th><th>الكاشير</th><th>الدفع</th><th>الخصم / العرض</th><th>الإجمالي</th><th>الحالة</th></tr></thead><tbody>
        {data.map((o) => <tr key={o.id} className="click" onClick={async () => setOpen(await call('orders.get', { id: o.id }))}>
          <td><b><bdi dir="ltr">{o.order_number}</bdi></b></td><td>{dt(o.created_at)}</td><td>{o.service_type === 'DINE_IN' ? `داخل — ${o.table_name}` : o.takeaway_type === 'DELIVERY' ? 'تيك أواي — ديليفاري' : o.takeaway_type === 'PICKUP' ? 'تيك أواي — استلام' : 'تيك أواي'}</td><td>{o.cashier}</td>
          <td>{String(o.method ?? '').split(',').map((method: string) => PAYMENT_LABELS[method]).filter(Boolean).join('، ') || '—'}</td>
          <td>{o.discount_minor > 0 ? <>{o.promotion_name ?? (o.discount_type === 'PERCENT' ? `خصم ${o.discount_value}%` : 'خصم')}{o.promo_code && <small className="muted"> ({o.promo_code})</small>} <small className="muted">−{money(o.discount_minor)}</small></> : '—'}</td><td>{money(o.total_minor)}</td>
          <td><span className={`badge ${o.status === 'COMPLETED' ? 'ok' : 'bad'}`}>{o.status === 'COMPLETED' ? 'مكتمل' : 'ملغي'}</span></td></tr>)}</tbody></table>
        : !loading && <Empty text="لا توجد طلبات في هذه الفترة." />}
      {open && !voiding && <Modal title={`طلب ${open.order.order_number}`} onClose={() => setOpen(null)} footer={<>
        <button className="btn teal" onClick={() => printOrder(open.order.id, toast)}>إعادة طباعة</button>
        {can(user, 'orders.void') && open.order.status === 'COMPLETED' && <button className="btn danger" onClick={() => setVoiding(true)}>إلغاء الطلب</button>}</>}>
        <ReceiptView r={open} /></Modal>}
      {open && voiding && <ReasonModal title={`إلغاء طلب ${open.order.order_number}`} confirmLabel="تأكيد الإلغاء وإرجاع المخزون" onClose={() => setVoiding(false)}
        onConfirm={async (reason) => { await call('orders.void', { orderId: open.order.id, reason }); toast('تم إلغاء الطلب وإرجاع المخزون', 'ok'); setOpen(null); reload(); refreshShift(); }} />}
    </>
  );
}
