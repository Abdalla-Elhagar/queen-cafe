import { useState } from 'react';
import { call, dt } from '../lib/api';
import { useApp } from '../lib/app';
import { ErrorBox, Field, Modal, useAction, useLoad } from '../components/ui';
import { PERMISSIONS, type Permission } from '../../shared/permissions';
import type { RoleDefinition as RoleDefinitionData } from '../../shared/types';

const BUILTIN_ROLE_LABELS: Record<string, string> = { Admin: 'مدير النظام', Manager: 'مدير', Cashier: 'كاشير' };
const roleLabel = (name: string) => BUILTIN_ROLE_LABELS[name] ?? name;
const DEFAULT_CUSTOM_PERMISSIONS: Permission[] = ['pos.sell', 'products.read', 'shift.use'];

export default function UsersScreen() {
  const { toast, user } = useApp();
  const { data, reload } = useLoad(() => call<any[]>('users.list'), []);
  const roles = useLoad<RoleDefinitionData[]>(() => call('roles.list'), []);
  const [edit, setEdit] = useState<any>(null); const [pw, setPw] = useState<any>(null);
  const defaultRole = roles.data?.find((role) => role.name === 'Cashier')?.name ?? roles.data?.[0]?.name ?? 'Cashier';
  return (<>
    <div className="page-head"><h1>المستخدمون</h1><button className="btn primary" onClick={() => setEdit({ is_active: 1, role: defaultRole })}>+ مستخدم جديد</button></div>
    {user.role === 'Admin' && <RoleManagement roles={roles.data ?? []} reload={roles.reload} onChange={(message) => { reload(); toast(message, 'ok'); }} />}
    <div className="report-table-scroll"><table className="t"><thead><tr><th>الاسم</th><th>اسم الدخول</th><th>الدور</th><th>آخر دخول</th><th>الحالة</th><th></th></tr></thead><tbody>
      {(data ?? []).map((u) => <tr key={u.id}><td><b>{u.display_name}</b></td><td>{u.username}</td><td>{roleLabel(u.role)}</td><td>{dt(u.last_login_at)}</td>
        <td><span className={`badge ${u.is_active ? 'ok' : 'bad'}`}>{u.is_active ? 'نشط' : 'معطّل'}</span></td>
        <td className="row"><button className="btn sm" onClick={() => setEdit(u)}>تعديل</button><button className="btn sm" onClick={() => setPw(u)}>إعادة كلمة المرور</button></td></tr>)}</tbody></table></div>
    {edit && <UserModal u={edit} roles={roles.data ?? []} self={edit.id === user.id} onClose={() => setEdit(null)} onDone={() => { toast('تم الحفظ', 'ok'); setEdit(null); reload(); }} />}
    {pw && <PwModal u={pw} onClose={() => setPw(null)} onDone={() => { toast('تم — سيُطلب من المستخدم تغييرها عند الدخول', 'ok'); setPw(null); }} />}
  </>);
}

function RoleManagement({ roles, reload, onChange }: { roles: RoleDefinitionData[]; reload: () => Promise<void>; onChange: (message: string) => void }) {
  const [editing, setEditing] = useState<RoleDefinitionData | null | undefined>(undefined);
  const { busy, error, run } = useAction();
  return (
    <section className="card role-management">
      <div className="page-head"><h2>الأدوار والصلاحيات</h2><button className="btn primary sm" onClick={() => setEditing(null)}>+ إضافة دور</button></div>
      {error && <ErrorBox msg={error} />}
      <div className="role-list">
        {roles.map((role) => <div className="role-row" key={`${role.isBuiltin ? 'built' : 'custom'}-${role.id}`}>
          <div><b>{roleLabel(role.name)}</b>{role.isTakeawayOnly && <span className="badge warn" style={{ marginInlineStart: 8 }}>تيك أواي فقط</span>}
            <div className="muted small">{role.permissions.length} صلاحية{role.name === 'Admin' ? ' — جميع الصلاحيات ثابتة' : ''}</div></div>
          <div className="row">
            {role.name !== 'Admin' && <button className="btn sm" onClick={() => setEditing(role)}>تعديل الصلاحيات</button>}
            {!role.isBuiltin && <button className="btn sm danger" disabled={busy} onClick={() => {
              if (!window.confirm(`حذف الدور «${role.name}»؟`)) return;
              run(async () => { await call('roles.delete', { id: role.id }); await reload(); onChange('تم حذف الدور'); });
            }}>حذف</button>}
          </div>
        </div>)}
      </div>
      {editing !== undefined && <RoleModal role={editing} onClose={() => setEditing(undefined)} onSaved={async () => {
        await reload(); onChange('تم حفظ الدور'); setEditing(undefined);
      }} />}
    </section>
  );
}

function RoleModal({ role, onClose, onSaved }: { role: RoleDefinitionData | null; onClose: () => void; onSaved: () => Promise<void> }) {
  const [name, setName] = useState(role?.name ?? '');
  const [permissions, setPermissions] = useState<Permission[]>(role?.permissions ?? DEFAULT_CUSTOM_PERMISSIONS);
  const [isTakeawayOnly, setIsTakeawayOnly] = useState(role?.isTakeawayOnly ?? false);
  const { busy, error, run } = useAction();
  const save = () => run(async () => {
    const builtinRole = role?.isBuiltin ? role.name as 'Manager' | 'Cashier' : undefined;
    await call('roles.save', {
      id: role && !role.isBuiltin ? role.id : undefined,
      builtinRole,
      name: name.trim(),
      permissions,
      isTakeawayOnly,
    });
    await onSaved();
  });
  return (
    <Modal wide title={role ? `صلاحيات: ${roleLabel(role.name)}` : 'إضافة دور جديد'} onClose={onClose}
      footer={<><button className="btn primary" disabled={busy || name.trim().length < 2} onClick={save}>حفظ الدور</button><button className="btn" onClick={onClose}>إلغاء</button></>}>
      <ErrorBox msg={error} />
      <Field label="اسم الدور"><input className="input" value={name} disabled={!!role?.isBuiltin}
        onChange={(e) => setName(e.target.value)} autoFocus={!role} /></Field>
      <label className="role-takeaway">
        <input type="checkbox" checked={isTakeawayOnly} onChange={(e) => setIsTakeawayOnly(e.target.checked)} />
        هذا الدور مخصص لطلبات التيك أواي فقط ولا يستطيع فتح أو إدارة الصالة والطاولات
      </label>
      <h3>الصلاحيات</h3>
      <div className="permission-list">
        {(Object.entries(PERMISSIONS) as [Permission, string][]).map(([key, label]) => (
          <label key={key} className="permission-option">
            <input type="checkbox" checked={permissions.includes(key)}
              disabled={isTakeawayOnly && key === 'tables.manage'}
              onChange={(e) => setPermissions((current) => e.target.checked
                ? [...current, key] : current.filter((permission) => permission !== key))} />
            {label}
          </label>
        ))}
      </div>
      {isTakeawayOnly && <p className="muted small">صلاحية إدارة الطاولات تُزال تلقائيًا لهذا الدور، كما يُمنع الوصول إليها من الخادم.</p>}
    </Modal>
  );
}

function UserModal({ u, roles, self, onClose, onDone }: {
  u: any; roles: RoleDefinitionData[]; self: boolean; onClose: () => void; onDone: () => void;
}) {
  const [f, setF] = useState({ username: u.username ?? '', name: u.display_name ?? '', role: u.role, active: u.is_active !== 0, password: '' });
  const { busy, error, run } = useAction();
  const save = () => run(async () => {
    if (u.id) await call('users.update', { id: u.id, displayName: f.name, role: f.role, isActive: f.active });
    else await call('users.create', { username: f.username, displayName: f.name, role: f.role, password: f.password });
    onDone();
  });
  return (
    <Modal title={u.id ? 'تعديل مستخدم' : 'مستخدم جديد'} onClose={onClose} footer={<button className="btn primary" disabled={busy} onClick={save}>حفظ</button>}>
      <ErrorBox msg={error} />
      <Field label="الاسم"><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus /></Field>
      {!u.id && <Field label="اسم الدخول"><input className="input" value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} /></Field>}
      <Field label="الدور"><select className="input" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })} disabled={self}>
        {roles.map((role) => <option key={`${role.isBuiltin ? 'built' : 'custom'}-${role.id}`} value={role.name}>{roleLabel(role.name)}</option>)}
      </select></Field>
      {!u.id && <Field label="كلمة مرور مؤقتة (6 أحرف على الأقل)"><input className="input" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></Field>}
      {u.id && <label className="row"><input type="checkbox" checked={f.active} disabled={self} onChange={(e) => setF({ ...f, active: e.target.checked })} /> نشط (المعطّل لا يستطيع الدخول وتبقى سجلاته)</label>}
    </Modal>
  );
}

function PwModal({ u, onClose, onDone }: { u: any; onClose: () => void; onDone: () => void }) {
  const [p, setP] = useState(''); const { busy, error, run } = useAction();
  return (
    <Modal title={`كلمة مرور جديدة: ${u.display_name}`} onClose={onClose} footer={<button className="btn primary" disabled={busy} onClick={() => run(async () => { await call('users.resetPassword', { id: u.id, newPassword: p }); onDone(); })}>حفظ</button>}>
      <ErrorBox msg={error} /><Field label="كلمة المرور المؤقتة"><input className="input" value={p} onChange={(e) => setP(e.target.value)} autoFocus /></Field>
    </Modal>
  );
}
