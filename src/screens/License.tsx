import { useEffect, useState } from 'react';
import { call, dt } from '../lib/api';
import { useApp } from '../lib/app';
import { ErrorBox, Field, useAction, useLoad } from '../components/ui';
import type { LicenseStatus } from '../../shared/types';

function localDateTime(iso: string | null) {
  if (!iso) return '';
  const date = new Date(iso);
  date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
  return date.toISOString().slice(0, 19);
}

function remaining(expiresAt: string | null, now: number) {
  if (!expiresAt) return null;
  const seconds = Math.max(0, Math.floor((new Date(expiresAt).getTime() - now) / 1000));
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  return `${days} أيام، ${hours} ساعات، ${minutes} دقائق، ${rest} ثوانٍ`;
}

export default function LicenseScreen() {
  const { toast } = useApp();
  const status = useLoad(() => call<LicenseStatus>('license.status'), []);
  const [expiresAt, setExpiresAt] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [now, setNow] = useState(Date.now());
  const { busy, error, run } = useAction();
  const current = status.data;

  useEffect(() => {
    if (current) setExpiresAt(localDateTime(current.expires_at));
  }, [current]);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const save = () => run(async () => {
    const next = await call<LicenseStatus>('license.configure', {
      expires_at: new Date(expiresAt).toISOString(),
      password,
      password_confirmation: confirmation,
    });
    setPassword('');
    setConfirmation('');
    await status.reload();
    toast('تم حفظ إعدادات الاشتراك', 'ok');
    return next;
  });

  return (
    <>
      <div className="page-head"><h1>إدارة الاشتراك</h1></div>
      <div style={{ maxWidth: 760 }}>
        <div className="card" style={{ marginBottom: 16 }}>
          <h2>حالة الاشتراك</h2>
          {status.loading && !current ? <p className="muted">جارٍ تحميل حالة الاشتراك…</p> : <>
            <p>تاريخ ووقت الانتهاء: <b>{current?.expires_at ? dt(current.expires_at) : 'غير محدد'}</b></p>
            {current?.active && <p>الوقت المتبقي: <b>{remaining(current.expires_at, now) ?? 'غير محدد'}</b></p>}
          </>}
        </div>
        <div className="card">
          <h2>إعداد كلمة مرور التجديد</h2>
          <ErrorBox msg={error} />
          <Field label="موعد انتهاء الاشتراك">
            <input className="input" type="datetime-local" step="1" value={expiresAt} onChange={(e) => setExpiresAt(e.target.value)} required />
          </Field>
          <Field label={current?.password_configured ? 'كلمة مرور التجديد (اتركيها فارغة للإبقاء على الحالية)' : 'كلمة مرور التجديد'}>
            <input className="input" type="password" value={password} onChange={(e) => { setPassword(e.target.value); setConfirmation(''); }} autoComplete="new-password" />
          </Field>
          {password && <Field label="تأكيد كلمة مرور التجديد">
            <input className="input" type="password" value={confirmation} onChange={(e) => setConfirmation(e.target.value)} autoComplete="new-password" />
          </Field>}
          <button className="btn primary lg" disabled={busy || status.loading || !expiresAt || (!!password && password !== confirmation) || (!current?.password_configured && !password)} onClick={save}>
            {busy ? 'جارٍ الحفظ…' : 'حفظ إعدادات الاشتراك'}
          </button>
        </div>
      </div>
    </>
  );
}
