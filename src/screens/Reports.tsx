import { useState } from 'react';
import { ArrowDownRight, ArrowUpRight, FileSpreadsheet, FileText, Minus, Printer } from 'lucide-react';
import { call, daysAgo, dt, errMsg, monthStart, today } from '../lib/api';
import { useApp } from '../lib/app';
import { Empty, ErrorBox, Modal, useLoad } from '../components/ui';
import { PAYMENT_LABELS, type ReportData, type ReportKind, type ServiceFilter, type ShiftSummary } from '../../shared/types';

type ReportTab = 'sales' | ReportKind;
const TABS: { id: ReportTab; label: string }[] = [
  { id: 'sales', label: 'المبيعات' },
  { id: 'orders', label: 'الطلبات' },
  { id: 'products', label: 'المنتجات والمخزون' },
  { id: 'users', label: 'المستخدمون' },
  { id: 'cash', label: 'السحب والإيداع' },
  { id: 'expenses', label: 'المصروفات' },
  { id: 'prints', label: 'سجل الطباعة' },
];

export default function Reports() {
  const { user, money, toast } = useApp();
  const [from, setFrom] = useState(daysAgo(6)); const [to, setTo] = useState(today());
  const [tab, setTab] = useState<ReportTab>('sales');
  const [serviceFilter, setServiceFilter] = useState<ServiceFilter>('ALL');
  const [paperOpen, setPaperOpen] = useState(false);
  const [paperHtml, setPaperHtml] = useState<string | null>(null);
  const [paperLoading, setPaperLoading] = useState(false);
  const [paperError, setPaperError] = useState('');
  const effectiveFilter: ServiceFilter = user.isTakeawayOnly && serviceFilter === 'DINE_IN' ? 'ALL' : serviceFilter;
  const { data: r } = useLoad(() => call<any>('reports.sales', { from, to, serviceFilter: effectiveFilter }), [from, to, effectiveFilter]);
  const todayReport = useLoad(() => call<any>('reports.sales', { from: today(), to: today(), serviceFilter: effectiveFilter }), [effectiveFilter]);
  const yesterday = daysAgo(1);
  const yesterdayReport = useLoad(() => call<any>('reports.sales', { from: yesterday, to: yesterday, serviceFilter: effectiveFilter }), [effectiveFilter]);
  const shifts = useLoad(() => call<ShiftSummary[]>('reports.shifts', { from, to }), [from, to]);
  const detail = useLoad<ReportData | null>(() => tab === 'sales'
    ? Promise.resolve(null)
    : call<ReportData>('reports.data', { kind: tab, from, to, serviceFilter: effectiveFilter }), [tab, from, to, effectiveFilter]);
  const preset = (a: string, b: string) => { setFrom(a); setTo(b); };
  const reportKind: ReportKind = tab === 'sales' ? 'orders' : tab;
  const showServiceFilter = tab !== 'cash' && tab !== 'expenses';
  const serviceFilterOptions: { id: ServiceFilter; label: string }[] = user.isTakeawayOnly
    ? [
        { id: 'ALL', label: 'الكل' },
        { id: 'TAKEAWAY', label: 'تيك أواي فقط' },
        { id: 'DELIVERY', label: 'الديليفاري فقط' },
      ]
    : [
        { id: 'ALL', label: 'الكل' },
        { id: 'TAKEAWAY', label: 'تيك أواي فقط' },
        { id: 'DINE_IN', label: 'الصالة فقط' },
        { id: 'DELIVERY', label: 'الديليفاري فقط' },
      ];

  const exportReport = async (format: 'xlsx' | 'pdf') => {
    try {
      const result = await call<{ saved: boolean; path?: string }>('reports.export', { kind: reportKind, format, from, to, serviceFilter: effectiveFilter });
      if (result.saved) toast(`تم حفظ التقرير: ${result.path}`, 'ok');
    } catch (error) { toast(errMsg(error), 'bad'); }
  };
  const printReport = async () => {
    try {
      const result = await call<{ ok: boolean; reason?: string }>('reports.print', { kind: reportKind, from, to, serviceFilter: effectiveFilter });
      if (result.ok) toast('تم إرسال التقرير للطباعة', 'ok');
      else toast(result.reason || 'تعذرت طباعة التقرير', 'bad');
    } catch (error) { toast(errMsg(error), 'bad'); }
  };
  const printSalesSummary = async () => {
    try {
      const result = await call<{ ok: boolean; reason?: string }>('reports.print', {
        kind: 'sales_summary', from, to, serviceFilter: effectiveFilter,
      });
      if (result.ok) toast('تم إرسال ملخص المبيعات للطباعة', 'ok');
      else toast(result.reason || 'تعذرت طباعة ملخص المبيعات', 'bad');
    } catch (error) { toast(errMsg(error), 'bad'); }
  };
  const viewPrintedPaper = async (id: number) => {
    setPaperOpen(true);
    setPaperHtml(null);
    setPaperError('');
    setPaperLoading(true);
    try {
      const result = await call<{ html: string }>('reports.printEvent', { id });
      setPaperHtml(result.html);
    } catch (error) {
      setPaperError(errMsg(error));
    } finally {
      setPaperLoading(false);
    }
  };
  const max = Math.max(1, ...(r?.daily ?? []).map((d: any) => d.total));
  const todayNet = todayReport.data?.net ?? 0;
  const yesterdayNet = yesterdayReport.data?.net ?? 0;
  const salesDiff = todayNet - yesterdayNet;
  const salesChangePercent = yesterdayNet > 0 ? Math.round((Math.abs(salesDiff) / yesterdayNet) * 100) : null;

  return (<>
    <div className="page-head"><h1>التقارير</h1><div className="row">
      <button className="btn sm" onClick={() => preset(today(), today())}>اليوم</button><button className="btn sm" onClick={() => preset(daysAgo(6), today())}>٧ أيام</button><button className="btn sm" onClick={() => preset(monthStart(), today())}>هذا الشهر</button>
      <input className="input" style={{ width: 150 }} type="date" value={from} onChange={(e) => setFrom(e.target.value)} /><input className="input" style={{ width: 150 }} type="date" value={to} onChange={(e) => setTo(e.target.value)} /></div></div>
    <div className="tabs report-tabs" role="tablist" aria-label="أقسام التقارير">
      {TABS.map((item) => <button key={item.id} className={`tab ${tab === item.id ? 'on' : ''}`}
        role="tab" aria-selected={tab === item.id} onClick={() => setTab(item.id)}>{item.label}</button>)}
    </div>
    <div className="row report-export" style={{ justifyContent: 'space-between' }}>
      <div className="row">
        <span className="muted">تصدير التقرير الحالي:</span>
        <button className="btn sm" onClick={() => exportReport('xlsx')}><FileSpreadsheet size={16} /> Excel</button>
        <button className="btn sm" onClick={() => exportReport('pdf')}><FileText size={16} /> PDF</button>
        <button className="btn sm" onClick={printReport}><Printer size={16} /> طباعة</button>
        {tab === 'sales' && <button className="btn sm" onClick={printSalesSummary}><Printer size={16} /> طباعة ملخص المبيعات</button>}
      </div>
      {showServiceFilter && (
        <div className="row" role="group" aria-label="تصفية حسب نوع الطلب">
          <span className="muted">نوع الطلب:</span>
          {serviceFilterOptions.map((opt) => (
            <button
              key={opt.id}
              type="button"
              className={`chip ${effectiveFilter === opt.id ? 'on' : ''}`}
              style={{ padding: '5px 12px', fontSize: 13 }}
              onClick={() => setServiceFilter(opt.id)}
            >
              {opt.label}
            </button>
          ))}
        </div>
      )}
    </div>
    {tab === 'sales' && r && <>
      <div className="cards">
        <div className="card stat"><span>صافي المبيعات (بدون التوصيل)</span><b>{money(r.net)}</b></div><div className="card stat"><span>إجمالي التوصيل (للسائق)</span><b>{money(r.deliveryTotal)}</b></div>
        <div className="card stat"><span>عدد الطلبات</span><b>{r.orders}</b></div>
        <div className="card stat"><span>متوسط الطلب</span><b>{money(r.avgOrder)}</b></div><div className="card stat"><span>إجمالي الخصومات</span><b>{money(r.discounts)}</b></div>
        <div className="card stat"><span>المصروفات</span><b>{money(r.expensesTotal)}</b></div><div className="card stat"><span>طلبات ملغاة</span><b>{r.voidedCount}</b></div>
        <div className="card stat"><span>هامش تقديري</span><b>{r.estimatedMarginMinor == null ? '—' : money(r.estimatedMarginMinor)}</b>{r.estimatedMarginMinor == null && <span>يظهر فقط لو كل المنتجات المباعة لها تكلفة</span>}</div>
      </div>
      <div className="card daily-sales-card" style={{ marginBottom: 18 }}>
        <div className="daily-sales-head">
          <div><h2>المبيعات اليومية</h2><span className="muted">مقارنة اليوم بالأمس</span></div>
          <div className={`sales-comparison ${salesDiff > 0 ? 'gain' : salesDiff < 0 ? 'loss' : 'flat'}`}>
            {salesDiff > 0 ? <ArrowUpRight size={24} /> : salesDiff < 0 ? <ArrowDownRight size={24} /> : <Minus size={24} />}
            <div>
              <b>{salesDiff > 0 ? 'أعلى من الأمس' : salesDiff < 0 ? 'أقل من الأمس' : 'مساوية للأمس'}</b>
              <span>{salesChangePercent == null ? (salesDiff === 0 ? 'بدون تغيير' : 'لا توجد مبيعات بالأمس للمقارنة') : `${salesChangePercent}%`} · {salesDiff > 0 ? '+' : ''}{money(salesDiff)}</span>
            </div>
          </div>
        </div>
        <div className="today-vs-yesterday">
          <div><span>مبيعات اليوم</span><b>{money(todayNet)}</b></div>
          <div><span>مبيعات الأمس</span><b>{money(yesterdayNet)}</b></div>
        </div>
        {r.daily.length ? <div className="daily-chart">
          <div className="chart-scale"><span>{money(max)}</span><span>{money(Math.round(max / 2))}</span><span>0</span></div>
          <div className="chart-bars">
            {r.daily.map((d: any) => {
              const date = new Date(`${d.day}T12:00:00`);
              const label = date.toLocaleDateString('ar-EG-u-nu-latn', { weekday: 'short', day: 'numeric', month: 'short' });
              const isToday = d.day === today();
              return <div key={d.day} className={`chart-column ${isToday ? 'today' : ''}`}>
                <span className="chart-value">{money(d.total)}</span>
                <div className="chart-track"><div className="bar" style={{ height: `${Math.max(d.total ? 4 : 0, (d.total / max) * 100)}%` }} /></div>
                <span className="chart-label">{isToday ? 'اليوم' : label}</span>
              </div>;
            })}
          </div>
        </div> : <p className="muted">لا توجد مبيعات.</p>}
      </div>
      <div className="split">
        <div><h2>الأكثر مبيعًا</h2>{r.topProducts.length ? <table className="t"><thead><tr><th>المنتج</th><th>الكمية</th><th>الإيراد</th></tr></thead><tbody>{r.topProducts.map((p: any) => <tr key={p.name}><td>{p.name}</td><td>{p.qty}</td><td>{money(p.revenue)}</td></tr>)}</tbody></table> : <Empty text="—" />}</div>
        <div><h2>حسب طريقة الدفع</h2>{r.byMethod.length ? <table className="t"><thead><tr><th>الطريقة</th><th>الطلبات</th><th>الإجمالي</th></tr></thead><tbody>{r.byMethod.map((m: any) => <tr key={m.method}><td>{PAYMENT_LABELS[m.method]}</td><td>{m.orders}</td><td>{money(m.total)}</td></tr>)}</tbody></table> : <Empty text="—" />}
          <h2 style={{ marginTop: 18 }}>المصروفات حسب التصنيف</h2>{r.expenses.length ? <table className="t"><tbody>{r.expenses.map((e: any) => <tr key={e.category}><td>{e.category}</td><td>{money(e.total)}</td></tr>)}</tbody></table> : <Empty text="—" />}</div>
      </div>
      <h2 style={{ marginTop: 18 }}>الورديات والفروقات</h2>
      {shifts.data?.length ? <div className="report-table-scroll"><table className="t"><thead><tr><th>الكاشير</th><th>الفتح</th><th>المتوقع</th><th>المعدود</th><th>الفرق</th></tr></thead><tbody>{shifts.data.map((s) => <tr key={s.id}><td>{s.cashier}</td><td>{dt(s.opened_at)}</td><td>{money(s.expected_cash_minor)}</td><td>{s.counted_cash_minor == null ? 'مفتوحة' : money(s.counted_cash_minor)}</td><td>{s.variance_minor == null ? '—' : money(s.variance_minor)}</td></tr>)}</tbody></table></div> : <Empty text="لا توجد ورديات." />}
    </>}
    {tab !== 'sales' && detail.data && <ReportTable
      report={detail.data}
      money={money}
      onViewPrint={tab === 'prints' ? viewPrintedPaper : undefined}
      paperLoading={paperLoading}
    />}
    {tab !== 'sales' && !detail.loading && !detail.data && <Empty text="لا توجد بيانات في هذه الفترة." />}
    {paperOpen && <Modal title="نسخة الورقة المطبوعة" onClose={() => setPaperOpen(false)} wide>
      {paperLoading && <p className="muted">جارٍ تحميل نسخة الطباعة…</p>}
      <ErrorBox msg={paperError} />
      {paperHtml && <iframe
        title="نسخة الورقة المطبوعة"
        sandbox=""
        srcDoc={paperHtml.replace('</head>', '<style>body{margin-left:auto!important;margin-right:auto!important}</style></head>')}
        style={{ display: 'block', width: '100%', height: '70vh', border: '1px solid var(--line)', background: '#fff' }}
      />}
    </Modal>}
  </>);
}

function ReportTable({ report, money, onViewPrint, paperLoading }: {
  report: ReportData;
  money: (amount: number | null | undefined) => string;
  onViewPrint?: (id: number) => void;
  paperLoading: boolean;
}) {
  const isPrintReport = report.columns.some((column) => column.key === 'print_type');
  const display = (key: string, value: string | number | null) => {
    if (value == null || value === '') return '—';
    const column = report.columns.find((item) => item.key === key);
    if (column?.format === 'money' && typeof value === 'number') return money(value);
    if (column?.format === 'date') {
      const text = String(value);
      if (text.length === 10) return new Date(`${text}T00:00:00`).toLocaleDateString('ar-EG-u-nu-latn');
      return dt(text);
    }
    return value;
  };
  return (
    <section>
      <h2>{report.title}</h2>
      {report.rows.length ? <div className="report-table-scroll"><table className="t"><thead><tr>
        {report.columns.map((column) => <th key={column.key}>{column.label}</th>)}
        {isPrintReport && <th>النسخة</th>}
      </tr></thead><tbody>{report.rows.map((row, index) => <tr key={index}>
        {report.columns.map((column) => <td key={column.key}>{display(column.key, row[column.key])}</td>)}
        {isPrintReport && <td><button className="btn sm" disabled={paperLoading || typeof row.id !== 'number'}
          onClick={() => typeof row.id === 'number' && onViewPrint?.(row.id)}>عرض الورقة</button></td>}
      </tr>)}</tbody></table></div> : <Empty text="لا توجد بيانات في هذه الفترة." />}
    </section>
  );
}
