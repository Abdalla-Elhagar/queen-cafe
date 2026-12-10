import { useState } from 'react';
import { call, dt } from '../lib/api';
import { useApp } from '../lib/app';
import { Empty, ErrorBox, Field, Modal, useAction, useLoad } from '../components/ui';
import type { Product } from '../../shared/types';

const TYPE_LABEL: Record<string, string> = { SALE: 'بيع', VOID_RESTOCK: 'إرجاع (إلغاء)', STOCK_IN: 'إضافة', STOCK_OUT: 'صرف', ADJUSTMENT: 'تصحيح' };

export default function Inventory() {
  const [tab, setTab] = useState<'s' | 'm'>('s');
  return (<>
    <div className="page-head"><h1>المخزون</h1></div>
    <div className="tabs"><button className={`tab ${tab === 's' ? 'on' : ''}`} onClick={() => setTab('s')}>الأرصدة</button><button className={`tab ${tab === 'm' ? 'on' : ''}`} onClick={() => setTab('m')}>سجل الحركات</button></div>
    {tab === 's' ? <Stock /> : <Movements />}
  </>);
}

function Stock() {
  const { toast } = useApp();
  const [search, setSearch] = useState(''); const [lowOnly, setLowOnly] = useState(false);
  const { data, reload } = useLoad(() => call<Product[]>('products.list', { search, status: 'active' }), [search]);
  const [adj, setAdj] = useState<Product | null>(null);
  const rows = (data ?? []).filter((p) => !lowOnly || p.stock_qty <= p.low_stock_threshold);
  return (<>
    <div className="row" style={{ marginBottom: 14 }}>
      <input className="input" style={{ maxWidth: 260 }} placeholder="بحث" value={search} onChange={(e) => setSearch(e.target.value)} />
      <label className="row"><input type="checkbox" checked={lowOnly} onChange={(e) => setLowOnly(e.target.checked)} /> المنخفضة فقط</label>
    </div>
    {rows.length ? <table className="t"><thead><tr><th>المنتج</th><th>الرصيد</th><th>حد التنبيه</th><th></th></tr></thead><tbody>
      {rows.map((p) => <tr key={p.id}><td><b>{p.name}</b></td><td><span className={`badge ${p.stock_qty <= p.low_stock_threshold ? 'warn' : 'ok'}`}>{p.stock_qty}</span></td><td>{p.low_stock_threshold}</td>
        <td><button className="btn sm" onClick={() => setAdj(p)}>تعديل الرصيد</button></td></tr>)}</tbody></table> : <Empty text="لا توجد منتجات." />}
    {adj && <AdjustModal p={adj} onClose={() => setAdj(null)} onDone={() => { toast('تم تسجيل الحركة', 'ok'); setAdj(null); reload(); }} />}
  </>);
}

function AdjustModal({ p, onClose, onDone }: { p: Product; onClose: () => void; onDone: () => void }) {
  const [type, setType] = useState<'STOCK_IN' | 'STOCK_OUT' | 'ADJUSTMENT'>('STOCK_IN');
  const [qty, setQty] = useState(''); const [reason, setReason] = useState('');
  const { busy, error, run, setError } = useAction();
  const save = () => {
    const n = Number(qty);
    if (qty.trim() === '' || !Number.isFinite(n) || n < 0) return setError('أدخل كمية صحيحة');
    run(async () => { await call('inventory.adjust', { productId: p.id, type, quantity: n, reason }); onDone(); });
  };
  return (
    <Modal title={`تعديل رصيد: ${p.name}`} onClose={onClose} footer={<button className="btn primary" disabled={busy} onClick={save}>تسجيل</button>}>
      <ErrorBox msg={error} /><p className="muted">الرصيد الحالي: <b>{p.stock_qty}</b></p>
      <div className="seg" style={{ gridTemplateColumns: '1fr 1fr 1fr', marginBottom: 14 }}>
        {([['STOCK_IN', 'إضافة'], ['STOCK_OUT', 'صرف'], ['ADJUSTMENT', 'جرد / تصحيح']] as const).map(([k, l]) => <button key={k} className={type === k ? 'on' : ''} onClick={() => setType(k)}>{l}</button>)}</div>
      <Field label={type === 'ADJUSTMENT' ? 'الرصيد الصحيح بعد الجرد' : 'الكمية'}><input className="input num" inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} autoFocus /></Field>
      <Field label="السبب (إلزامي)"><input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="مثال: توريد جديد / تالف / جرد نهاية الشهر" /></Field>
    </Modal>
  );
}

function Movements() {
  const { data } = useLoad(() => call<any[]>('inventory.movements', { limit: 300 }), []);
  return data?.length ? <table className="t"><thead><tr><th>الوقت</th><th>المنتج</th><th>النوع</th><th>التغيير</th><th>السبب / المرجع</th><th>المستخدم</th></tr></thead><tbody>
    {data.map((m) => <tr key={m.id}><td>{dt(m.created_at)}</td><td>{m.product_name}</td><td>{TYPE_LABEL[m.movement_type]}</td>
      <td className="num" style={{ color: m.quantity_delta > 0 ? 'var(--ok)' : 'var(--bad)', fontWeight: 600 }}>{m.quantity_delta > 0 ? '+' : ''}{m.quantity_delta}</td>
      <td>{m.reason ?? ''}{m.order_number ? ` (${m.order_number})` : ''}</td><td>{m.user_name}</td></tr>)}</tbody></table> : <Empty text="لا توجد حركات بعد." />;
}
