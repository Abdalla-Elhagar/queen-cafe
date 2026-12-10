import { useState } from 'react';
import { call, dt, daysAgo, today, toMinor } from '../lib/api';
import { useApp } from '../lib/app';
import { Empty, ErrorBox, Field, Modal, useAction, useLoad } from '../components/ui';
import { ExpenseModal } from './Expenses';
import type { ShiftSummary } from '../../shared/types';
import { can } from '../../shared/permissions';

export function ShiftCard({ s }: { s: ShiftSummary }) {
  const { money } = useApp();
  const rows: [string, number][] = [['نقدية بداية الوردية', s.opening_cash_minor], ['مبيعات نقدية', s.cash_sales_minor], ['إيداع (Cash In)', s.cash_in_minor],
    ['سحب (Cash Out)', -s.cash_out_minor], ['مصروفات من الدرج', -s.cash_expenses_minor]];
  return (
    <div className="card">
      <table style={{ width: '100%' }}><tbody>
        {rows.map(([l, v]) => <tr key={l}><td className="muted" style={{ padding: '5px 0' }}>{l}</td><td className="num">{money(v)}</td></tr>)}
        <tr><td style={{ paddingTop: 10 }}><b>النقدية المتوقعة</b></td><td className="num" style={{ paddingTop: 10, fontSize: 20 }}><b>{money(s.expected_cash_minor)}</b></td></tr>
        {s.counted_cash_minor != null && <>
          <tr><td className="muted">المعدودة فعليًا</td><td className="num">{money(s.counted_cash_minor)}</td></tr>
          <tr><td><b>الفرق</b></td><td className="num" style={{ color: s.variance_minor ? 'var(--bad)' : 'var(--ok)' }}><b>{money(s.variance_minor)}</b></td></tr></>}
      </tbody></table>
      <p className="muted small" style={{ marginBottom: 0 }}>{s.orders_count} طلب · مبيعات غير نقدية {money(s.non_cash_sales_minor)} (لا تدخل الدرج)</p>
    </div>
  );
}

export default function Shift() {
  const { user, settings, shift, refreshShift, toast, money } = useApp();
  const [modal, setModal] = useState<'open' | 'in' | 'out' | 'close' | 'exp' | null>(null);
  const history = useLoad(() => call<ShiftSummary[]>('shifts.list', { from: daysAgo(30), to: today() }), [shift?.id]);
  return (<>
    <div className="page-head"><h1>الوردية والدرج</h1>
      {!shift && <button className="btn primary" onClick={() => setModal('open')}>فتح وردية</button>}</div>
    {shift ? <div className="split" style={{ marginBottom: 24 }}>
      <div><h2>وردية مفتوحة منذ {dt(shift.opened_at)}</h2><ShiftCard s={shift} /></div>
      <div><h2>إجراءات</h2><div className="row">
        <button className="btn" onClick={() => setModal('in')}>إيداع نقدي</button><button className="btn" onClick={() => setModal('out')}>سحب نقدي</button>
        {can(user, 'expenses.create') && (user.role !== 'Cashier' || settings.cashier_can_record_expenses === '1') &&
          <button className="btn" onClick={() => setModal('exp')}>مصروف من الدرج</button>}
        <button className="btn primary" onClick={() => setModal('close')}>إغلاق الوردية</button></div></div>
    </div> : <Empty text="لا توجد وردية مفتوحة. افتح وردية لتبدأ البيع." />}
    <h2>{can(user, 'shifts.review') ? 'ورديات آخر ٣٠ يومًا' : 'ورديات سابقة (٣٠ يومًا)'}</h2>
    {history.data?.length ? <table className="t"><thead><tr><th>الكاشير</th><th>الفتح</th><th>الإغلاق</th><th>المتوقع</th><th>المعدود</th><th>الفرق</th></tr></thead><tbody>
      {history.data.map((s) => <tr key={s.id}><td>{s.cashier}</td><td>{dt(s.opened_at)}</td><td>{s.status === 'OPEN' ? <span className="badge ok">مفتوحة</span> : dt(s.closed_at)}</td>
        <td>{money(s.expected_cash_minor)}</td><td>{s.counted_cash_minor == null ? '—' : money(s.counted_cash_minor)}</td>
        <td>{s.variance_minor == null ? '—' : <span className={`badge ${s.variance_minor === 0 ? 'ok' : 'bad'}`}>{money(s.variance_minor)}</span>}</td></tr>)}</tbody></table> : <Empty text="لا توجد ورديات." />}

    {modal === 'open' && <MoneyModal title="فتح وردية" label="نقدية بداية الوردية" min0 onClose={() => setModal(null)}
      onSave={async (m, note) => { await call('shifts.open', { openingCashMinor: m, note: note || null }); toast('تم فتح الوردية', 'ok'); refreshShift(); }} />}
    {(modal === 'in' || modal === 'out') && <MoneyModal title={modal === 'in' ? 'إيداع نقدي في الدرج' : 'سحب نقدي من الدرج'} label="المبلغ" reason onClose={() => setModal(null)}
      onSave={async (m, reason) => { await call('shifts.cashMove', { type: modal === 'in' ? 'CASH_IN' : 'CASH_OUT', amountMinor: m, reason }); toast('تم التسجيل', 'ok'); refreshShift(); }} />}
    {modal === 'close' && shift && <CloseModal expected={shift.expected_cash_minor} onClose={() => setModal(null)}
      onSave={async (m, note) => {
        const r = await call<ShiftSummary & { printResult?: { ok: boolean; reason?: string } }>('shifts.close', { countedCashMinor: m, note: note || null });
        refreshShift();
        if (r.printResult?.ok) toast('تم إغلاق الوردية وطباعة الملخص', 'ok');
        else toast(r.printResult?.reason || 'تم إغلاق الوردية لكن تعذرت طباعة الملخص', 'bad');
        return r;
      }} />}
    {modal === 'exp' && <ExpenseModal drawerOnly onClose={() => setModal(null)} onSaved={() => { toast('تم تسجيل المصروف', 'ok'); refreshShift(); setModal(null); }} />}
  </>);
}

function MoneyModal({ title, label, reason, min0, onSave, onClose }: { title: string; label: string; reason?: boolean; min0?: boolean; onSave: (m: number, text: string) => Promise<void>; onClose: () => void }) {
  const [amt, setAmt] = useState(min0 ? '0' : ''); const [text, setText] = useState('');
  const { busy, error, run, setError } = useAction();
  const go = () => { const m = toMinor(amt); if (m == null || (!min0 && m <= 0)) return setError('أدخل مبلغًا صحيحًا');
    if (reason && text.trim().length < 3) return setError('السبب مطلوب'); run(async () => { await onSave(m, text.trim()); onClose(); }); };
  return (
    <Modal title={title} onClose={onClose} footer={<button className="btn primary" disabled={busy} onClick={go}>تأكيد</button>}>
      <ErrorBox msg={error} />
      <Field label={label}><input className="input num" inputMode="decimal" value={amt} onChange={(e) => setAmt(e.target.value)} autoFocus /></Field>
      <Field label={reason ? 'السبب (إلزامي)' : 'ملاحظة (اختياري)'}><input className="input" value={text} onChange={(e) => setText(e.target.value)} /></Field>
    </Modal>
  );
}

function CloseModal({ expected, onSave, onClose }: { expected: number; onSave: (m: number, note: string) => Promise<ShiftSummary>; onClose: () => void }) {
  const [amt, setAmt] = useState(''); const [note, setNote] = useState(''); const [res, setRes] = useState<ShiftSummary | null>(null);
  const { busy, error, run, setError } = useAction();
  const { money } = useApp();
  if (res) return <Modal title="تم إغلاق الوردية" onClose={onClose}><ShiftCard s={res} /></Modal>;
  const m = toMinor(amt);
  return (
    <Modal title="إغلاق الوردية" onClose={onClose} footer={<button className="btn primary" disabled={busy} onClick={() => { if (m == null) return setError('أدخل المبلغ المعدود'); run(async () => setRes(await onSave(m, note))); }}>إغلاق وحساب الفرق</button>}>
      <ErrorBox msg={error} />
      <p className="muted">النقدية المتوقعة: <b>{money(expected)}</b></p>
      <Field label="النقدية المعدودة فعليًا في الدرج"><input className="input num" inputMode="decimal" value={amt} onChange={(e) => setAmt(e.target.value)} autoFocus /></Field>
      {m != null && <p style={{ fontWeight: 600, color: m === expected ? 'var(--ok)' : 'var(--bad)' }}>الفرق: {money(m - expected)}</p>}
      <Field label="ملاحظة (اختياري)"><input className="input" value={note} onChange={(e) => setNote(e.target.value)} /></Field>
    </Modal>
  );
}
