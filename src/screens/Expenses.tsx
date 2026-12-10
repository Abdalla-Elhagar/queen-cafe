import { useState } from 'react';
import { call, dt, monthStart, today, toMinor } from '../lib/api';
import { useApp } from '../lib/app';
import { Empty, ErrorBox, Field, Modal, ReasonModal, useAction, useLoad } from '../components/ui';
import { SimpleModal } from './Catalog';

export function ExpenseModal({ drawerOnly, onClose, onSaved }: { drawerOnly?: boolean; onClose: () => void; onSaved: () => void }) {
  const { toast } = useApp();
  const cats = useLoad(() => call<any[]>('expenseCategories.list', {}), []);
  const [f, setF] = useState({ cat: '', desc: '', amt: '', source: 'CASH_DRAWER' });
  const { busy, error, run, setError } = useAction();
  const save = () => {
    const m = toMinor(f.amt);
    if (!f.cat) return setError('اختر التصنيف'); if (m == null || m <= 0) return setError('أدخل مبلغًا صحيحًا'); if (!f.desc.trim()) return setError('الوصف مطلوب');
    run(async () => { await call('expenses.create', { categoryId: Number(f.cat), description: f.desc.trim(), amountMinor: m, paymentSource: drawerOnly ? 'CASH_DRAWER' : f.source }); toast('تم تسجيل المصروف', 'ok'); onSaved(); });
  };
  return (
    <Modal title="تسجيل مصروف" onClose={onClose} footer={<button className="btn primary" disabled={busy} onClick={save}>حفظ</button>}>
      <ErrorBox msg={error} />
      <Field label="التصنيف"><select className="input" value={f.cat} onChange={(e) => setF({ ...f, cat: e.target.value })}><option value="">اختر…</option>{(cats.data ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
      <Field label="الوصف"><input className="input" value={f.desc} onChange={(e) => setF({ ...f, desc: e.target.value })} /></Field>
      <Field label="المبلغ"><input className="input num" inputMode="decimal" value={f.amt} onChange={(e) => setF({ ...f, amt: e.target.value })} /></Field>
      {!drawerOnly && <Field label="مصدر الدفع"><select className="input" value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })}>
        <option value="CASH_DRAWER">من درج الكاشير (يخصم من النقدية المتوقعة، يلزمه وردية مفتوحة)</option><option value="OUTSIDE_DRAWER">من خارج الدرج</option></select></Field>}
    </Modal>
  );
}

export default function Expenses() {
  const { money, toast } = useApp();
  const [from, setFrom] = useState(monthStart()); const [to, setTo] = useState(today());
  const [add, setAdd] = useState(false); const [voiding, setVoiding] = useState<any>(null); const [catModal, setCatModal] = useState(false);
  const { data, reload } = useLoad(() => call<any[]>('expenses.list', { from, to }), [from, to]);
  const total = (data ?? []).filter((e) => e.status === 'ACTIVE').reduce((s, e) => s + e.amount_minor, 0);
  return (<>
    <div className="page-head"><h1>المصروفات</h1><div className="row">
      <input className="input" style={{ width: 150 }} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
      <input className="input" style={{ width: 150 }} type="date" value={to} onChange={(e) => setTo(e.target.value)} />
      <button className="btn" onClick={() => setCatModal(true)}>+ تصنيف</button><button className="btn primary" onClick={() => setAdd(true)}>+ مصروف</button></div></div>
    <p>إجمالي المصروفات النشطة في الفترة: <b>{money(total)}</b></p>
    {data?.length ? <table className="t"><thead><tr><th>التاريخ</th><th>التصنيف</th><th>الوصف</th><th>المبلغ</th><th>المصدر</th><th>بواسطة</th><th></th></tr></thead><tbody>
      {data.map((e) => <tr key={e.id} style={e.status === 'VOIDED' ? { opacity: .5, textDecoration: 'line-through' } : undefined}><td>{e.expense_date}</td><td>{e.category_name}</td><td>{e.description}</td><td>{money(e.amount_minor)}</td>
        <td>{e.payment_source === 'CASH_DRAWER' ? 'الدرج' : 'خارج الدرج'}</td><td>{e.user_name}</td><td>{e.status === 'ACTIVE' ? <button className="btn sm danger" onClick={() => setVoiding(e)}>إلغاء</button> : <span className="badge bad">ملغي</span>}</td></tr>)}</tbody></table> : <Empty text="لا توجد مصروفات في هذه الفترة." />}
    {add && <ExpenseModal onClose={() => setAdd(false)} onSaved={() => { setAdd(false); reload(); }} />}
    {voiding && <ReasonModal title="إلغاء مصروف" confirmLabel="تأكيد الإلغاء" onClose={() => setVoiding(null)} onConfirm={async (reason) => { await call('expenses.void', { id: voiding.id, reason }); toast('تم الإلغاء', 'ok'); reload(); }} />}
    {catModal && <SimpleModal title="تصنيف مصروف جديد" fields={[{ k: 'name', l: 'الاسم', v: '' }]} active onClose={() => setCatModal(false)}
      onSave={async (v, a) => { await call('expenseCategories.save', { name: v.name, isActive: a }); toast('تمت الإضافة', 'ok'); setCatModal(false); }} />}
  </>);
}
