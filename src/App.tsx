import { useCallback, useEffect, useState } from 'react';
import { Coffee, LayoutDashboard, ReceiptText, Package, Boxes, PackageOpen, Wallet, Banknote, BarChart3, Users, Settings as Cog, LogOut, KeyRound, Tag } from 'lucide-react';
import logo from './assets/logo.png';
import { call, errMsg, toMinor } from './lib/api';
import { AppProvider, useApp, type Screen } from './lib/app';
import { ErrorBox, Field, Modal, useAction } from './components/ui';
import { can, type Permission } from '../shared/permissions';
import type { LicenseStatus, SessionUser, ShiftSummary } from '../shared/types';
import Dashboard from './screens/Dashboard';
import POS from './screens/POS';
import Orders from './screens/Orders';
import Catalog from './screens/Catalog';
import Inventory from './screens/Inventory';
import Warehouse from './screens/Warehouse';
import Shift from './screens/Shift';
import Expenses from './screens/Expenses';
import Reports from './screens/Reports';
import UsersScreen from './screens/Users';
import SettingsScreen from './screens/Settings';
import LicenseScreen from './screens/License';
import Promotions from './screens/Promotions';

const NAV: { id: Screen; label: string; icon: any; perm: Permission; adminOnly?: boolean }[] = [
  { id: 'pos', label: 'الطاولات والبيع', icon: Coffee, perm: 'pos.sell' },
  { id: 'dashboard', label: 'الرئيسية', icon: LayoutDashboard, perm: 'shift.use' },
  { id: 'orders', label: 'الطلبات', icon: ReceiptText, perm: 'orders.read' },
  { id: 'shift', label: 'الوردية والدرج', icon: Wallet, perm: 'shift.use' },
  { id: 'catalog', label: 'المنتجات والطاولات', icon: Package, perm: 'products.read' },
  { id: 'promotions', label: 'العروض', icon: Tag, perm: 'promotions.manage' },
  { id: 'inventory', label: 'المخزون', icon: Boxes, perm: 'inventory.manage' },
  { id: 'warehouse', label: 'المخزن', icon: PackageOpen, perm: 'warehouse.manage' },
  { id: 'expenses', label: 'المصروفات', icon: Banknote, perm: 'expenses.manage' },
  { id: 'reports', label: 'التقارير', icon: BarChart3, perm: 'reports.view' },
  { id: 'users', label: 'المستخدمون', icon: Users, perm: 'users.manage' },
  { id: 'settings', label: 'الإعدادات والنسخ', icon: Cog, perm: 'settings.manage' },
  { id: 'license', label: 'إدارة الاشتراك', icon: KeyRound, perm: 'settings.manage', adminOnly: true },
];

function RenewalScreen({ onRenew }: { onRenew: (status: LicenseStatus) => void }) {
  const [password, setPassword] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  const { busy, error, run } = useAction();
  const submit = () => run(async () => {
    const status = await call<LicenseStatus>('license.renew', { password, expires_at: new Date(expiresAt).toISOString() });
    onRenew(status);
  });
  return (
    <div className="login">
      <img src={logo} alt="Queen Café" />
      <form className="card" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <h1>انتهى الاشتراك</h1>
        <p className="muted">أدخلي كلمة مرور التجديد وموعد الانتهاء الجديد. العداد يتوقف عند إغلاق التطبيق.</p>
        <ErrorBox msg={error} />
        <Field label="كلمة مرور التجديد">
          <input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoFocus autoComplete="current-password" />
        </Field>
        <Field label="موعد الانتهاء الجديد">
          <input className="input" type="datetime-local" step="1" value={expiresAt} onChange={(e) => setExpiresAt(e.target.value)} required />
        </Field>
        <button className="btn primary lg" style={{ width: '100%' }} disabled={busy || !password || !expiresAt}>تجديد الاشتراك</button>
      </form>
    </div>
  );
}

function AuthScreen({ setup, onDone }: { setup: boolean; onDone: (u: SessionUser) => void }) {
  const [f, setF] = useState({ username: '', displayName: '', password: '' });
  const { busy, error, run } = useAction();
  const submit = () => run(async () => onDone(await call(setup ? 'auth.setup' : 'auth.login', setup ? f : { username: f.username, password: f.password })));
  return (
    <div className="login">
      <img src={logo} alt="Queen Café" />
      <form className="card" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <h1>{setup ? 'إعداد النظام لأول مرة' : 'تسجيل الدخول'}</h1>
        <p className="muted">{setup ? 'أنشئ حساب المدير. هذا الحساب يتحكم في المستخدمين والإعدادات والنسخ الاحتياطي.' : 'سجّل دخولك للبدء'}</p>
        <ErrorBox msg={error} />
        {setup && <Field label="الاسم"><input className="input" value={f.displayName} onChange={(e) => setF({ ...f, displayName: e.target.value })} autoFocus /></Field>}
        <Field label="اسم المستخدم"><input className="input" value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} autoFocus={!setup} autoComplete="username" /></Field>
        <Field label={setup ? 'كلمة المرور (6 أحرف على الأقل)' : 'كلمة المرور'}>
          <input className="input" type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} autoComplete="current-password" /></Field>
        <button className="btn primary lg" style={{ width: '100%' }} disabled={busy || !f.username || !f.password || (setup && !f.displayName)}>{setup ? 'إنشاء الحساب والدخول' : 'دخول'}</button>
      </form>
    </div>
  );
}

function LogoutShiftModal({ shift, onClose, onLogout }: { shift: ShiftSummary; onClose: () => void; onLogout: () => Promise<void> }) {
  const [amount, setAmount] = useState('');
  const [closed, setClosed] = useState(false);
  const { busy, error, run, setError } = useAction();
  const { money, refreshShift } = useApp();
  const submit = () => {
    const countedCashMinor = toMinor(amount);
    if (!closed && countedCashMinor == null) return setError('أدخل الرصيد المعدود في الدرج');
    run(async () => {
      if (!closed) {
        await call('shifts.close', { shiftId: shift.id, countedCashMinor });
        await refreshShift();
        setClosed(true);
      }
      await onLogout();
    });
  };
  return (
    <Modal title={closed ? 'تم إغلاق الوردية' : 'إغلاق الوردية قبل تسجيل الخروج'} onClose={onClose}
      footer={<button className="btn primary" disabled={busy} onClick={submit}>
        {busy ? 'جارٍ التنفيذ…' : closed ? 'إعادة محاولة تسجيل الخروج' : 'إغلاق الوردية وتسجيل الخروج'}
      </button>}>
      <ErrorBox msg={error} />
      {!closed && <>
        <p>النقدية المتوقعة في الدرج: <b>{money(shift.expected_cash_minor)}</b></p>
        <Field label="الرصيد المعدود فعليًا في الدرج">
          <input className="input num" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} autoFocus />
        </Field>
      </>}
      {closed && <p>أُغلقت الوردية. أعد المحاولة لإكمال تسجيل الخروج.</p>}
    </Modal>
  );
}

export function ChangePassword({ forced, onClose }: { forced?: boolean; onClose: () => void }) {
  const { setUser, toast } = useApp();
  const [f, setF] = useState({ oldPassword: '', newPassword: '', again: '' });
  const { busy, error, run, setError } = useAction();
  const save = () => {
    if (f.newPassword !== f.again) return setError('كلمتا المرور غير متطابقتين');
    run(async () => { setUser(await call('auth.changePassword', { oldPassword: f.oldPassword, newPassword: f.newPassword })); toast('تم تغيير كلمة المرور', 'ok'); onClose(); });
  };
  return (
    <Modal title={forced ? 'يجب تغيير كلمة المرور للمتابعة' : 'تغيير كلمة المرور'} onClose={forced ? () => {} : onClose}
      footer={<button className="btn primary" disabled={busy} onClick={save}>حفظ</button>}>
      <ErrorBox msg={error} />
      <Field label="كلمة المرور الحالية"><input className="input" type="password" value={f.oldPassword} onChange={(e) => setF({ ...f, oldPassword: e.target.value })} autoFocus /></Field>
      <Field label="كلمة المرور الجديدة"><input className="input" type="password" value={f.newPassword} onChange={(e) => setF({ ...f, newPassword: e.target.value })} /></Field>
      <Field label="تأكيد كلمة المرور الجديدة"><input className="input" type="password" value={f.again} onChange={(e) => setF({ ...f, again: e.target.value })} /></Field>
    </Modal>
  );
}

function Shell() {
  const { user, screen, go, logout } = useApp();
  const [pw, setPw] = useState(false);
  const [logoutShift, setLogoutShift] = useState<ShiftSummary | null>(null);
  const logoutAction = useAction();
  const requestLogout = useCallback(async () => {
    const activeShift = await call<ShiftSummary | null>('shifts.current');
    if (activeShift) setLogoutShift(activeShift);
    else await logout();
  }, [logout]);
  const handleLogoutRequest = useCallback(() => { void logoutAction.run(requestLogout); }, [logoutAction.run, requestLogout]);
  useEffect(() => {
    window.addEventListener('logout-requested', handleLogoutRequest);
    return () => window.removeEventListener('logout-requested', handleLogoutRequest);
  }, [handleLogoutRequest]);
  const items = NAV.filter((n) => (!n.adminOnly || user.role === 'Admin') && (can(user, n.perm) || (n.id === 'catalog' && can(user, 'tables.manage'))));
  const roleAr: Record<string, string> = { Admin: 'مدير النظام', Manager: 'مدير', Cashier: 'كاشير' };
  const view = { dashboard: <Dashboard />, pos: <POS />, orders: <Orders />, catalog: <Catalog />, inventory: <Inventory />, shift: <Shift />,
    warehouse: <Warehouse />, promotions: <Promotions />, expenses: <Expenses />, reports: <Reports />, users: <UsersScreen />, settings: <SettingsScreen />, license: <LicenseScreen /> }[screen];
  return (
    <div className="app">
      <nav className="side" aria-label="القائمة الرئيسية">
        <div className="brand"><img className="brand-logo" src={logo} alt="Queen Café" /><span className="brand-name">RIEF CODE</span></div>
        {items.map((n) => <button key={n.id} className={`nav ${screen === n.id ? 'on' : ''}`} onClick={() => go(n.id)}>
          <n.icon size={19} />{user.isTakeawayOnly && n.id === 'pos' ? 'البيع (تيك أواي)' : user.isTakeawayOnly && n.id === 'catalog' ? 'المنتجات' : n.label}
        </button>)}
        <div className="spacer" />
        <div className="me"><b>{user.displayName}</b>{roleAr[user.role] ?? user.role}</div>
        <button className="nav" onClick={() => setPw(true)}><KeyRound size={18} />تغيير كلمة المرور</button>
        <button className="nav" disabled={logoutAction.busy} onClick={handleLogoutRequest}><LogOut size={18} />{logoutAction.busy ? 'جارٍ تسجيل الخروج…' : 'تسجيل الخروج'}</button>
        <ErrorBox msg={logoutAction.error} />
      </nav>
      <main className={`main ${screen === 'pos' ? 'flush' : ''}`}>{view}</main>
      {pw && <ChangePassword onClose={() => setPw(false)} />}
      {logoutShift && <LogoutShiftModal shift={logoutShift} onClose={() => setLogoutShift(null)} onLogout={logout} />}
      {user.mustChangePassword && <ChangePassword forced onClose={() => {}} />}
    </div>
  );
}

export default function App() {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [setup, setSetup] = useState<boolean | null>(null);
  const [fatal, setFatal] = useState('');
  const [licenseStatus, setLicenseStatus] = useState<LicenseStatus | null>(null);
  const [licenseError, setLicenseError] = useState('');

  const boot = useCallback(async () => {
    try {
      setUser(await call<SessionUser | null>('auth.me'));
      setSetup(await call<boolean>('auth.needsSetup'));
    } catch (e) { setFatal(errMsg(e)); }
  }, []);
  useEffect(() => { boot(); }, [boot]);
  useEffect(() => {
    let active = true;
    let pending = false;
    const refresh = async () => {
      if (pending) return;
      pending = true;
      try {
        const status = await call<LicenseStatus>('license.status');
        if (active) { setLicenseStatus(status); setLicenseError(''); }
      } catch (e) {
        if (active) setLicenseError(errMsg(e));
      } finally { pending = false; }
    };
    refresh();
    const timer = setInterval(refresh, 1000);
    return () => { active = false; clearInterval(timer); };
  }, []);

  const logout = useCallback(async () => {
    await call('backup.beforeLogout');
    try { await call('auth.logout'); } catch { /* ignore */ }
    setUser(null); setSetup(false);
  }, []);
  useEffect(() => { const h = () => setUser(null); window.addEventListener('auth-required', h); return () => window.removeEventListener('auth-required', h); }, []);

  if (fatal) return <div className="gate"><div className="card"><ErrorBox msg={fatal} /></div></div>;
  if (licenseError) return <div className="gate"><div className="card"><ErrorBox msg={licenseError} /></div></div>;
  if (!licenseStatus) return null;
  if (!licenseStatus.active || licenseStatus.locked) return <RenewalScreen onRenew={setLicenseStatus} />;
  if (setup === null) return null;
  if (!user) return <AuthScreen setup={setup} onDone={(u) => { setUser(u); setSetup(false); }} />;
  return <AppProvider user={user} setUser={setUser} onLogout={logout}><Shell /></AppProvider>;
}
