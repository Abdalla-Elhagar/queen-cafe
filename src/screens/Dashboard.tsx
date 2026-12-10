import { call, dt } from '../lib/api';
import { useApp } from '../lib/app';
import { Empty, useLoad } from '../components/ui';
import { can } from '../../shared/permissions';
import type { ShiftSummary } from '../../shared/types';

export default function Dashboard() {
  const { user, money, go } = useApp();
  const { data } = useLoad(() => call<any>('reports.dashboard'), []);
  if (!data) return null;
  const shift: ShiftSummary | null = data.shift;
  const sees = can(user, 'reports.view');
  return (
    <>
      <div className="page-head"><div><h1>أهلاً {user.displayName}</h1><span className="muted">ملخص اليوم</span></div>
        {can(user, 'pos.sell') && <button className="btn primary lg" onClick={() => go('pos')}>{shift ? 'متابعة البيع' : 'ابدأ وردية جديدة'}</button>}</div>
      <div className="cards">
        {sees && <><div className="card stat"><span>مبيعات اليوم</span><b>{money(data.today.net)}</b></div>
          <div className="card stat"><span>عدد الطلبات</span><b>{data.today.orders}</b></div>
          <div className="card stat"><span>متوسط الطلب</span><b>{money(data.today.avgOrder)}</b></div>
          <div className="card stat"><span>مصروفات اليوم</span><b>{money(data.today.expenses)}</b></div></>}
        <div className="card stat"><span>{shift ? `وردية مفتوحة منذ ${dt(shift.opened_at)}` : 'لا توجد وردية مفتوحة'}</span>
          <b>{shift ? money(shift.expected_cash_minor) : '—'}</b>{shift && <span>النقدية المتوقعة في الدرج</span>}</div>
      </div>
      <div className="split">
        <div><h2>أقل من حد التنبيه</h2>
          {data.lowStock.length ? <table className="t"><thead><tr><th>المنتج</th><th>المتاح</th><th>الحد</th></tr></thead><tbody>
            {data.lowStock.slice(0, 8).map((p: any) => <tr key={p.id}><td>{p.name}</td><td><span className="badge warn">{p.stock_qty}</span></td><td>{p.low_stock_threshold}</td></tr>)}</tbody></table>
            : <Empty text="كل المنتجات فوق حد التنبيه." />}</div>
        {sees && <div><h2>الأكثر مبيعًا اليوم</h2>
          {data.today.topProducts.length ? <table className="t"><thead><tr><th>المنتج</th><th>الكمية</th></tr></thead><tbody>
            {data.today.topProducts.map((p: any) => <tr key={p.name}><td>{p.name}</td><td>{p.qty}</td></tr>)}</tbody></table>
            : <Empty text="لا توجد مبيعات اليوم بعد." />}</div>}
      </div>
    </>
  );
}
