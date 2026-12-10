import { useEffect, useState } from 'react';
import { call, dt } from '../lib/api';
import { useApp } from '../lib/app';
import { ErrorBox, Field, useAction, useLoad } from '../components/ui';
import { PAYMENT_LABELS } from '../../shared/types';

export default function SettingsScreen() {
  const [tab, setTab] = useState<'s' | 'b' | 'a'>('s');
  return (<>
    <div className="page-head"><h1>الإعدادات والنسخ الاحتياطي</h1></div>
    <div className="tabs">{([['s', 'الإعدادات'], ['b', 'النسخ الاحتياطي'], ['a', 'سجل العمليات']] as const).map(([k, l]) => <button key={k} className={`tab ${tab === k ? 'on' : ''}`} onClick={() => setTab(k)}>{l}</button>)}</div>
    {tab === 's' ? <General /> : tab === 'b' ? <Backup /> : <Audit />}
  </>);
}

function General() {
  const { settings, refreshSettings, toast, user } = useApp();
  const [f, setF] = useState<Record<string, string>>(settings);
  const printers = useLoad(() => call<string[]>('system.printers'), []);
  const { busy, error, run } = useAction();
  useEffect(() => setF(settings), [settings]);
  const set = (k: string, v: string) => setF((s) => ({ ...s, [k]: v }));
  const methods = (f.enabled_payment_methods ?? '').split(',').filter(Boolean);
  const canManageService = user.role === 'Admin' || user.role === 'Manager';
  const toggle = (m: string) => set('enabled_payment_methods', (methods.includes(m) ? methods.filter((x) => x !== m) : [...methods, m]).join(','));
  const save = () => run(async () => {
    const keys = ['cafe_name', 'currency', 'receipt_header', 'receipt_footer', 'paper_width_mm', 'printer_name', 'enabled_payment_methods',
      'allow_negative_stock', 'cashier_can_record_expenses', 'inactivity_minutes', 'receipt_show_logo'];
    if (canManageService) keys.push('service_charge_enabled', 'service_charge_percent', 'service_charge_dine_in_only');
    await call('settings.update', Object.fromEntries(keys.map((k) => [k, f[k] ?? ''])));
    await refreshSettings(); toast('تم حفظ الإعدادات', 'ok');
  });
  return (
    <div style={{ maxWidth: 760 }}>
      <ErrorBox msg={error} />
      <div className="card" style={{ marginBottom: 16 }}><h2>الكافيه والإيصال</h2><div className="grid2">
        <Field label="اسم الكافيه"><input className="input" value={f.cafe_name ?? ''} onChange={(e) => set('cafe_name', e.target.value)} /></Field>
        <Field label="العملة"><select className="input" value={f.currency} onChange={(e) => set('currency', e.target.value)}><option value="EGP">جنيه مصري (EGP)</option><option value="SAR">ريال سعودي</option><option value="AED">درهم إماراتي</option><option value="USD">USD</option></select></Field>
        <Field label="رأس الإيصال (عنوان/تليفون)"><input className="input" value={f.receipt_header ?? ''} onChange={(e) => set('receipt_header', e.target.value)} /></Field>
        <Field label="ذيل الإيصال"><input className="input" value={f.receipt_footer ?? ''} onChange={(e) => set('receipt_footer', e.target.value)} /></Field>
        <label className="row" style={{ marginBottom: 12, gridColumn: '1 / -1' }}><input type="checkbox" checked={f.receipt_show_logo !== '0'} onChange={(e) => set('receipt_show_logo', e.target.checked ? '1' : '0')} /> إظهار اللوجو على الإيصال (لو الطباعة الحرارية طالعة مش واضحة، ألغِه)</label>
        <Field label="عرض الورق (مم)">
          <div className="row">
            <select
              className="input"
              aria-label="مقاس جاهز لعرض الورق"
              value={['58', '70', '80'].includes(f.paper_width_mm) ? f.paper_width_mm : ''}
              onChange={(e) => { if (e.target.value) set('paper_width_mm', e.target.value); }}
              style={{ maxWidth: 180 }}
            >
              <option value="">مقاس جاهز</option><option value="58">58 مم</option><option value="70">70 مم</option><option value="80">80 مم</option>
            </select>
            <input
              className="input num"
              aria-label="عرض الورق بالملليمتر"
              type="number"
              min="40"
              max="120"
              step="1"
              value={f.paper_width_mm ?? '70'}
              onChange={(e) => set('paper_width_mm', e.target.value)}
              style={{ maxWidth: 140 }}
            />
          </div>
          <small className="muted small">اختر مقاسًا جاهزًا أو أدخل عرضًا من 40 إلى 120 مم.</small>
        </Field>
        <Field label="الطابعة الافتراضية (طباعة مباشرة)"><select className="input" value={f.printer_name ?? ''} onChange={(e) => set('printer_name', e.target.value)}><option value="">— اختيار يدوي —</option>{(printers.data ?? []).map((p) => <option key={p}>{p}</option>)}</select>
          {!printers.loading && printers.data?.length === 0 && <small className="muted small">لم يعثر Windows على طابعة. تحقق من تثبيت تعريفها ثم أعد فتح الإعدادات.</small>}
          <small className="muted small">الفاتورة تطبع مباشرة على الطابعة المختارة. اترك الحقل فارغًا للاختيار يدويًا عند الطباعة.</small>
        </Field></div></div>

      {canManageService && <div className="card" style={{ marginBottom: 16 }}>
        <h2>ضريبة خدمة الصالة</h2>
        <label className="row" style={{ marginBottom: 12 }}>
          <input
            type="checkbox"
            checked={f.service_charge_enabled !== '0'}
            onChange={(e) => set('service_charge_enabled', e.target.checked ? '1' : '0')}
          />
          <b>تفعيل ضريبة الخدمة تلقائياً</b>
        </label>
        <div className="grid2">
          <Field label="نسبة ضريبة الخدمة (%)">
            <input
              className="input num"
              type="number"
              min="0"
              max="100"
              value={f.service_charge_percent ?? '12'}
              onChange={(e) => set('service_charge_percent', e.target.value)}
            />
          </Field>
          <div style={{ display: 'flex', alignItems: 'center', marginTop: 12 }}>
            <label className="row">
              <input
                type="checkbox"
                checked={f.service_charge_dine_in_only !== '0'}
                onChange={(e) => set('service_charge_dine_in_only', e.target.checked ? '1' : '0')}
              />
              تطبيق على الطلبات داخل الكافيه فقط (إعفاء التيك أواي)
            </label>
          </div>
        </div>
        <p className="muted small" style={{ margin: '8px 0 0' }}>
          يتحكم المدير أو المسؤول في الإعداد العام لرسوم الخدمة.
        </p>
      </div>}

      <div className="card" style={{ marginBottom: 16 }}><h2>البيع والصلاحيات</h2>
        <Field label="طرق الدفع المفعّلة"><div className="row">{Object.entries(PAYMENT_LABELS).map(([k, l]) => <label key={k} className="row"><input type="checkbox" checked={methods.includes(k)} onChange={() => toggle(k)} />{l}</label>)}</div></Field>
        <div className="grid2">
          <Field label="القفل التلقائي بعد (دقائق، 0 = بدون)"><input className="input num" value={f.inactivity_minutes ?? ''} onChange={(e) => set('inactivity_minutes', e.target.value)} /></Field></div>
        <label className="row"><input type="checkbox" checked={f.allow_negative_stock === '1'} onChange={(e) => set('allow_negative_stock', e.target.checked ? '1' : '0')} /> السماح بالبيع عند نفاد المخزون (مخزون سالب)</label>
        <label className="row" style={{ marginTop: 8 }}><input type="checkbox" checked={f.cashier_can_record_expenses === '1'} onChange={(e) => set('cashier_can_record_expenses', e.target.checked ? '1' : '0')} /> السماح للكاشير بتسجيل مصروفات</label></div>
      <button className="btn primary lg" disabled={busy} onClick={save}>حفظ الإعدادات</button>
    </div>
  );
}

function Backup() {
  const { settings, toast, refreshSettings, user } = useApp();
  const info = useLoad(() => call<any>('system.info'), []);
  const logoutDirectory = useLoad(() => user.role === 'Admin' ? call<string | null>('backup.logoutDirectory') : Promise.resolve(null), [user.role]);
  const { busy, error, run } = useAction();
  return (
    <div style={{ maxWidth: 680 }}>
      <ErrorBox msg={error} />
      {user.role === 'Admin' && <div className="card" style={{ marginBottom: 16 }}>
        <h2>النسخ الاحتياطي عند تسجيل الخروج</h2>
        <p>سيُنشئ البرنامج نسخة احتياطية في المجلد المحدد قبل كل تسجيل خروج، ثم يحذف النسخ السابقة التي أنشأها لهذا الغرض فقط.</p>
        <p>المجلد الحالي: <b dir="ltr">{logoutDirectory.data || 'لم يتم تحديد مجلد'}</b></p>
        <button className="btn" disabled={busy} onClick={() => run(async () => {
          const result = await call<{ selected: boolean; path?: string }>('backup.chooseLogoutDirectory');
          if (result.selected) {
            await logoutDirectory.reload();
            toast('تم تحديد مجلد النسخ الاحتياطي', 'ok');
          }
        })}>تحديد مجلد النسخ الاحتياطي</button>
      </div>}
      <div className="card" style={{ marginBottom: 16 }}>
        <p>آخر نسخة احتياطية: <b>{settings.last_backup_at ? dt(settings.last_backup_at) : 'لم تُنشأ بعد'}</b></p>
        <div className="row"><button className="btn primary" disabled={busy} onClick={() => run(async () => { const r = await call<any>('backup.create'); if (r.saved) { toast('تم حفظ النسخة والتحقق من سلامتها', 'ok'); refreshSettings(); } })}>إنشاء نسخة احتياطية الآن</button>
          <button className="btn danger" disabled={busy} onClick={() => run(async () => { const r = await call<any>('backup.restore'); if (r.restored) toast('تمت الاستعادة', 'ok'); })}>استعادة من نسخة…</button></div>
        <p className="muted small" style={{ marginTop: 14 }}>احفظ النسخة على فلاشة أو قرص آخر؛ النسخة على نفس القرص لا تحميك من تلف القرص. النسخ غير مشفّرة. تُنشأ نسخة تلقائية يوميًا في مجلد البيانات (آخر 7 أيام).</p></div>
      {info.data && <p className="muted small">الإصدار {info.data.version}<br />قاعدة البيانات: <span dir="ltr">{info.data.dbPath}</span><br />النسخ التلقائية: <span dir="ltr">{info.data.backupsDir}</span></p>}
    </div>
  );
}

function Audit() {
  const { data } = useLoad(() => call<any[]>('audit.list', { limit: 300 }), []);
  return <table className="t"><thead><tr><th>الوقت</th><th>المستخدم</th><th>العملية</th><th>الكيان</th><th>السبب</th></tr></thead><tbody>
    {(data ?? []).map((a) => <tr key={a.id}><td>{dt(a.created_at)}</td><td>{a.user_name ?? '—'}</td><td><code>{a.action}</code></td><td>{a.entity_type}{a.entity_id ? ` #${a.entity_id}` : ''}</td><td>{a.reason ?? ''}</td></tr>)}</tbody></table>;
}
