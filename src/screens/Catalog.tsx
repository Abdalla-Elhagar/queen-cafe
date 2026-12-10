import { useState } from 'react';
import { Plus } from 'lucide-react';
import { call, errMsg, toMinor, toPounds } from '../lib/api';
import { useApp } from '../lib/app';
import { Empty, ErrorBox, Field, Modal, useAction, useLoad } from '../components/ui';
import type { CafeTable, Category, Floor, Kitchen, Product } from '../../shared/types';
import { can } from '../../shared/permissions';

export default function Catalog() {
  const { user } = useApp();
  const readProducts = can(user, 'products.read');
  const manageProducts = can(user, 'products.manage');
  const manageTables = can(user, 'tables.manage');
  const [tab, setTab] = useState<'p' | 'c' | 'k' | 'f' | 't'>('p');
  const tabs: ['p' | 'c' | 'k' | 'f' | 't', string][] = [];
  if (readProducts) tabs.push(['p', 'المنتجات'], ['c', 'التصنيفات'], ['k', 'المطابخ']);
  if (manageTables) tabs.push(['f', 'الطوابق والصالات'], ['t', 'الطاولات']);
  const activeTab = tabs.some(([key]) => key === tab) ? tab : tabs[0]?.[0];
  return (
    <>
      <div className="page-head"><h1>{readProducts && manageTables ? 'المنتجات والطاولات' : readProducts ? 'المنتجات' : 'الطوابق والطاولات'}</h1></div>
      <div className="tabs">
        {tabs.map(([k, l]) =>
          <button key={k} className={`tab ${activeTab === k ? 'on' : ''}`} onClick={() => setTab(k)}>{l}</button>)}
      </div>
      {activeTab === 'p' ? <Products manage={manageProducts} /> : activeTab === 'c' ? <Categories manage={manageProducts} /> :
        activeTab === 'k' ? <Kitchens manage={manageProducts} /> :
        activeTab === 'f' && manageTables ? <Floors /> : activeTab === 't' && manageTables ? <Tables /> : null}
    </>
  );
}

function Products({ manage }: { manage: boolean }) {
  const { money, toast, user } = useApp();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<'active' | 'inactive' | 'all'>('all');
  const [edit, setEdit] = useState<Partial<Product> | null>(null);
  const { data, reload } = useLoad(() => call<Product[]>('products.list', { search, status }), [search, status]);
  const cats = useLoad(() => call<Category[]>('categories.list', {}), []);
  const kitchens = useLoad(() => call<Kitchen[]>('kitchens.list', {}), []);

  return (
    <>
      <div className="row" style={{ marginBottom: 14 }}>
        <input className="input" style={{ maxWidth: 260 }} placeholder="بحث بالاسم أو الكود" value={search} onChange={(e) => setSearch(e.target.value)} />
        <select className="input" style={{ width: 140 }} value={status} onChange={(e) => setStatus(e.target.value as any)}>
          <option value="all">الكل</option>
          <option value="active">النشطة</option>
          <option value="inactive">المؤرشفة</option>
        </select>
        {manage && <button className="btn primary" onClick={() => setEdit({ is_active: 1, stock_qty: 0, low_stock_threshold: 5 })}>+ منتج جديد</button>}
      </div>
      {data?.length ? (
        <table className="t">
          <thead>
            <tr><th>المنتج</th><th>التصنيف</th><th>المطبخ</th><th>السعر</th><th>التكلفة</th><th>المخزون</th><th>الحالة</th></tr>
          </thead>
          <tbody>
            {data.map((p) => (
              <tr key={p.id} className={manage ? 'click' : ''} onClick={() => manage && setEdit(p)}>
                <td><b>{p.name}</b>{p.sku && <small className="muted"> · {p.sku}</small>}</td>
                <td>{p.category_name ?? '—'}</td>
                <td>{p.kitchen_name ?? '—'}<small className="muted" style={{ display: 'block' }}>
                  {p.kitchen_override ? 'محدد للمنتج' : 'حسب التصنيف'}
                </small></td>
                <td>{money(p.price_minor)}</td>
                <td>{p.cost_minor == null ? '—' : money(p.cost_minor)}</td>
                <td><span className={`badge ${p.stock_qty <= p.low_stock_threshold ? 'warn' : ''}`}>{p.stock_qty}</span></td>
                <td><span className={`badge ${p.is_active ? 'ok' : ''}`}>{p.is_active ? 'نشط' : 'مؤرشف'}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <Empty
          text="لا توجد منتجات."
          action={!search && manage && can(user, 'tables.manage') && (
            <button className="btn teal" onClick={async () => {
              try {
                await call('products.seedDemo');
                toast('تم تحميل منتجات وطاولات وطوابق تجريبية', 'ok');
                reload();
                cats.reload();
              } catch {
                toast('أضف منتجاتك بنفسك بزر «منتج جديد»');
              }
            }}>تحميل بيانات تجريبية</button>
          )}
        />
      )}
      {edit && (
        <ProductModal
          p={edit}
          cats={cats.data ?? []}
          kitchens={kitchens.data ?? []}
          onKitchensChanged={() => void kitchens.reload()}
          onClose={() => setEdit(null)}
          onSaved={() => { setEdit(null); reload(); }}
        />
      )}
    </>
  );
}

function ProductModal({ p, cats, kitchens, onKitchensChanged, onClose, onSaved }: {
  p: Partial<Product>;
  cats: Category[];
  kitchens: Kitchen[];
  onKitchensChanged: () => void;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { toast } = useApp();
  const [f, setF] = useState({
    name: p.name ?? '', sku: p.sku ?? '', categoryId: p.category_id ? String(p.category_id) : '',
    kitchenId: p.kitchen_override ? (p.kitchen_id ? String(p.kitchen_id) : 'none') : 'inherit',
    price: toPounds(p.price_minor), cost: toPounds(p.cost_minor),
    stock: String(p.stock_qty ?? 0), low: String(p.low_stock_threshold ?? 5), active: p.is_active !== 0
  });
  const [extraKitchens, setExtraKitchens] = useState<Kitchen[]>([]);
  const [addingKitchen, setAddingKitchen] = useState(false);
  const [newKitchenName, setNewKitchenName] = useState('');
  const [kitchenBusy, setKitchenBusy] = useState(false);
  const { busy, error, run, setError } = useAction();

  const mergedKitchens = [...kitchens];
  for (const k of extraKitchens) {
    if (!mergedKitchens.some((x) => x.id === k.id)) mergedKitchens.push(k);
  }
  if (p.kitchen_id && !mergedKitchens.some((k) => k.id === p.kitchen_id)) {
    mergedKitchens.push({ id: p.kitchen_id, name: `${p.kitchen_name ?? 'مطبخ'} (مؤرشف)`, sort_order: 9999, is_active: 0 });
  }

  const createQuickKitchen = async () => {
    const name = newKitchenName.trim();
    if (!name) return setError('اكتب اسم المطبخ أولاً');
    setKitchenBusy(true);
    setError('');
    try {
      const created = await call<{ id: number; name: string }>('kitchens.save', {
        name,
        sortOrder: mergedKitchens.length + 1,
        isActive: true,
      });
      setExtraKitchens((prev) => [...prev, { id: created.id, name: created.name, sort_order: mergedKitchens.length + 1, is_active: 1 }]);
      setF((prev) => ({ ...prev, kitchenId: String(created.id) }));
      setNewKitchenName('');
      setAddingKitchen(false);
      onKitchensChanged();
      toast(`تمت إضافة مطبخ «${created.name}»`, 'ok');
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setKitchenBusy(false);
    }
  };

  const save = () => {
    const price = toMinor(f.price); const cost = f.cost.trim() ? toMinor(f.cost) : null;
    if (!f.name.trim()) return setError('اسم المنتج مطلوب');
    if (price == null) return setError('السعر غير صالح');
    if (f.cost.trim() && cost == null) return setError('التكلفة غير صالحة');
    run(async () => {
      await call('products.save', {
        id: p.id, name: f.name, sku: f.sku || null,
        categoryId: f.categoryId ? Number(f.categoryId) : null,
        kitchenId: f.kitchenId !== 'inherit' && f.kitchenId !== 'none' ? Number(f.kitchenId) : null,
        kitchenOverride: f.kitchenId !== 'inherit',
        priceMinor: price, costMinor: cost,
        stockQty: Number(f.stock) || 0, lowStockThreshold: Number(f.low) || 0, isActive: f.active
      });
      toast('تم حفظ المنتج', 'ok'); onSaved();
    });
  };
  return (
    <Modal title={p.id ? 'تعديل منتج' : 'منتج جديد'} onClose={onClose} footer={<button className="btn primary" disabled={busy || kitchenBusy} onClick={save}>حفظ</button>}>
      <ErrorBox msg={error} />
      <Field label="الاسم"><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus /></Field>
      <div className="grid2">
        <Field label="الكود (اختياري)"><input className="input" value={f.sku} onChange={(e) => setF({ ...f, sku: e.target.value })} /></Field>
        <Field label="التصنيف"><select className="input" value={f.categoryId} onChange={(e) => setF({ ...f, categoryId: e.target.value })}><option value="">بدون</option>{cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
        <Field label="سعر البيع"><input className="input num" inputMode="decimal" value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} /></Field>
        <Field label="التكلفة (اختياري — لتقدير الهامش)"><input className="input num" inputMode="decimal" value={f.cost} onChange={(e) => setF({ ...f, cost: e.target.value })} /></Field>
        {!p.id && <Field label="الرصيد الافتتاحي"><input className="input num" value={f.stock} onChange={(e) => setF({ ...f, stock: e.target.value })} /></Field>}
        <Field label="حد التنبيه"><input className="input num" value={f.low} onChange={(e) => setF({ ...f, low: e.target.value })} /></Field>
      </div>
      <Field label="المطبخ / جهة التحضير">
        <div className="row" style={{ flexWrap: 'nowrap', gap: 8 }}>
          <select className="input" value={f.kitchenId} onChange={(e) => setF({ ...f, kitchenId: e.target.value })}>
            <option value="inherit">مطبخ التصنيف ({cats.find((c) => String(c.id) === f.categoryId)?.kitchen_name ?? 'بدون مطبخ'})</option>
            <option value="none">بدون مطبخ محدد (تجاوز مطبخ التصنيف)</option>
            {mergedKitchens.map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}
          </select>
          <button type="button" className="btn" style={{ flexShrink: 0 }} onClick={() => setAddingKitchen((v) => !v)}>
            <Plus size={15} /> إضافة مطبخ
          </button>
        </div>
      </Field>
      {addingKitchen && (
        <div className="row" style={{ marginBottom: 12, padding: 10, background: '#f7f7f7', borderRadius: 8, border: '1px solid var(--line-2)', flexWrap: 'nowrap' }}>
          <input
            className="input sm"
            placeholder="اسم المطبخ (مثال: البار، المطبخ، الحلويات…)"
            value={newKitchenName}
            onChange={(e) => setNewKitchenName(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void createQuickKitchen(); } }}
          />
          <button type="button" className="btn primary sm" disabled={kitchenBusy} onClick={() => void createQuickKitchen()}>إضافة</button>
          <button type="button" className="btn sm" disabled={kitchenBusy} onClick={() => { setAddingKitchen(false); setNewKitchenName(''); }}>إلغاء</button>
        </div>
      )}
      {p.id && <p className="muted small">تعديل الرصيد يتم من شاشة «المخزون» ليُسجَّل في سجل الحركات.</p>}
      <label className="row"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> نشط (يظهر في البيع). إلغاء التفعيل = أرشفة مع بقاء السجل التاريخي.</label>
    </Modal>
  );
}

function Categories({ manage }: { manage: boolean }) {
  const { toast } = useApp();
  const { data, reload } = useLoad(() => call<Category[]>('categories.list', { includeArchived: true }), []);
  const kitchens = useLoad(() => call<Kitchen[]>('kitchens.list', { includeArchived: true }), []);
  const [edit, setEdit] = useState<Partial<Category> | null>(null);
  return (
    <>
      {manage && <button className="btn primary" style={{ marginBottom: 14 }} onClick={() => setEdit({ is_active: 1, sort_order: (data?.length ?? 0) + 1, kitchen_id: null })}>+ تصنيف جديد</button>}
      {data?.length ? (
        <table className="t">
          <thead><tr><th>التصنيف</th><th>مطبخ التحضير</th><th>الترتيب</th><th>الحالة</th></tr></thead>
          <tbody>
            {data.map((c) => (
              <tr key={c.id} className={manage ? 'click' : ''} onClick={() => manage && setEdit(c)}>
                <td><b>{c.name}</b></td><td>{c.kitchen_name ?? '—'}</td><td>{c.sort_order}</td><td><span className={`badge ${c.is_active ? 'ok' : ''}`}>{c.is_active ? 'نشط' : 'مؤرشف'}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : <Empty text="لا توجد تصنيفات." />}
      {edit && (
        <CategoryModal category={edit} kitchens={kitchens.data ?? []} onClose={() => setEdit(null)}
          onSaved={() => { toast('تم حفظ التصنيف ومطبخ التحضير', 'ok'); setEdit(null); reload(); }} />
      )}
    </>
  );
}

function CategoryModal({ category, kitchens, onClose, onSaved }: {
  category: Partial<Category>; kitchens: Kitchen[]; onClose: () => void; onSaved: () => void;
}) {
  const [name, setName] = useState(category.name ?? '');
  const [sortOrder, setSortOrder] = useState(String(category.sort_order ?? 0));
  const [kitchenId, setKitchenId] = useState(category.kitchen_id ? String(category.kitchen_id) : '');
  const [active, setActive] = useState(category.is_active !== 0);
  const { busy, error, run, setError } = useAction();
  const save = () => {
    if (!name.trim()) return setError('اسم التصنيف مطلوب');
    run(async () => {
      await call('categories.save', {
        id: category.id, name: name.trim(), sortOrder: parseInt(sortOrder, 10) || 0, isActive: active,
        kitchenId: kitchenId ? Number(kitchenId) : null,
      });
      onSaved();
    });
  };
  return <Modal title={category.id ? 'تعديل تصنيف' : 'تصنيف جديد'} onClose={onClose} footer={
    <div className="row"><button className="btn primary" disabled={busy} onClick={save}>حفظ</button><button className="btn" disabled={busy} onClick={onClose}>إلغاء</button></div>
  }>
    <ErrorBox msg={error} />
    <Field label="اسم التصنيف"><input className="input" value={name} onChange={(e) => setName(e.target.value)} autoFocus /></Field>
    <Field label="الترتيب"><input className="input num" type="number" min="0" max="9999" value={sortOrder} onChange={(e) => setSortOrder(e.target.value)} /></Field>
    <Field label="مطبخ التحضير الافتراضي">
      <select className="input" value={kitchenId} onChange={(e) => setKitchenId(e.target.value)}>
        <option value="">بدون مطبخ</option>
        {kitchens.map((k) => <option key={k.id} value={k.id}>{k.name}{!k.is_active ? ' (مؤرشف)' : ''}</option>)}
      </select>
    </Field>
    <p className="muted small">تغيير مطبخ التصنيف يحدّث المنتجات التي تتبع التصنيف فقط، ولا يغيّر المطابخ المحددة يدويًا للمنتجات.</p>
    <label className="row"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> نشط</label>
  </Modal>;
}

function Kitchens({ manage }: { manage: boolean }) {
  const { toast } = useApp();
  const { data, reload } = useLoad(() => call<Kitchen[]>('kitchens.list', { includeArchived: true }), []);
  const [edit, setEdit] = useState<Partial<Kitchen> | null>(null);
  return (
    <>
      {manage && <button className="btn primary" style={{ marginBottom: 14 }} onClick={() => setEdit({ is_active: 1, sort_order: (data?.length ?? 0) + 1 })}>+ مطبخ جديد</button>}
      {data?.length ? (
        <table className="t">
          <thead><tr><th>المطبخ</th><th>الترتيب</th><th>الحالة</th></tr></thead>
          <tbody>
            {data.map((k) => (
              <tr key={k.id} className={manage ? 'click' : ''} onClick={() => manage && setEdit(k)}>
                <td><b>{k.name}</b></td><td>{k.sort_order}</td><td><span className={`badge ${k.is_active ? 'ok' : ''}`}>{k.is_active ? 'نشط' : 'مؤرشف'}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : <Empty text="لا توجد مطابخ مضافة بعد. أضف مطابخ مثل (المطبخ، البار، الحلويات) لفصل ورق التحضير تلقائياً." />}
      {edit && (
        <SimpleModal
          title={edit.id ? 'تعديل مطبخ' : 'مطبخ جديد'}
          onClose={() => setEdit(null)}
          fields={[{ k: 'name', l: 'اسم المطبخ', v: edit.name ?? '' }, { k: 'sort', l: 'الترتيب', v: String(edit.sort_order ?? 0) }]}
          active={edit.is_active !== 0}
          onSave={async (v, active) => {
            await call('kitchens.save', { id: edit.id, name: v.name, sortOrder: parseInt(v.sort) || 0, isActive: active });
            toast('تم الحفظ', 'ok'); setEdit(null); reload();
          }}
        />
      )}
    </>
  );
}

function Floors() {
  const { toast } = useApp();
  const { data, reload } = useLoad(() => call<Floor[]>('floors.list', { includeInactive: true }), []);
  const [edit, setEdit] = useState<Partial<Floor> | null>(null);
  const { busy, run } = useAction();

  const removeFloor = (id: number) => {
    if (!window.confirm('هل تريد بالتأكيد حذف هذا الطابق؟')) return;
    run(async () => {
      await call('floors.delete', { id });
      toast('تم حذف الطابق بنجاح', 'ok');
      setEdit(null);
      reload();
    });
  };

  return (
    <>
      <div className="row" style={{ marginBottom: 14 }}>
        <button className="btn primary" onClick={() => setEdit({ is_active: 1, sort_order: (data?.length ?? 0) + 1 })}>+ طابق / صالة جديدة</button>
      </div>
      {data?.length ? (
        <table className="t">
          <thead>
            <tr><th>اسم الطابق / الصالة</th><th>الترتيب</th><th>عدد الطاولات</th><th>الحالة</th></tr>
          </thead>
          <tbody>
            {data.map((f) => (
              <tr key={f.id} className="click" onClick={() => setEdit(f)}>
                <td><b>{f.name}</b></td>
                <td>{f.sort_order}</td>
                <td><span className="badge">{f.table_count ?? 0} طاولة</span></td>
                <td><span className={`badge ${f.is_active ? 'ok' : ''}`}>{f.is_active ? 'نشط' : 'موقوف'}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <Empty text="لا توجد طوابق مضافة بعد. أضف طوابق أو صالات لتنظيم الطاولات (مثل: الدور الأرضي، التراس، الطابق الأول)." />
      )}
      {edit && (
        <SimpleModal
          title={edit.id ? 'تعديل طابق / صالة' : 'إضافة طابق جديد'}
          onClose={() => setEdit(null)}
          fields={[{ k: 'name', l: 'اسم الطابق أو الصالة', v: edit.name ?? '' }, { k: 'sort', l: 'ترتيب الظهور', v: String(edit.sort_order ?? 0) }]}
          active={edit.is_active !== 0}
          onDelete={edit.id ? () => removeFloor(edit.id!) : undefined}
          onSave={async (v, active) => {
            await call('floors.save', { id: edit.id, name: v.name, sortOrder: parseInt(v.sort) || 0, isActive: active });
            toast('تم حفظ الطابق بنجاح', 'ok');
            setEdit(null);
            reload();
          }}
        />
      )}
    </>
  );
}

function Tables() {
  const { toast } = useApp();
  const [selectedFloor, setSelectedFloor] = useState<string>('all');
  const floors = useLoad(() => call<Floor[]>('floors.list', { includeInactive: false }), []);
  const { data, reload } = useLoad(
    () => call<CafeTable[]>('tables.list', {
      includeInactive: true,
      floorId: selectedFloor !== 'all' ? Number(selectedFloor) : undefined,
    }),
    [selectedFloor]
  );
  const [edit, setEdit] = useState<Partial<CafeTable> | null>(null);
  const { busy, error, run, setError } = useAction();

  const removeTable = (id: number) => {
    if (!window.confirm('هل تريد بالتأكيد حذف هذه الطاولة؟')) return;
    run(async () => {
      const res = await call<any>('tables.delete', { id });
      if (res?.archived) {
        toast('تم تعطيل/أرشفة الطاولة لوجود طلبات سابقة مسجلة عليها', 'ok');
      } else {
        toast('تم حذف الطاولة بنجاح', 'ok');
      }
      setEdit(null);
      reload();
    });
  };

  return (
    <>
      <div className="row" style={{ marginBottom: 14 }}>
        <button className="btn primary" onClick={() => setEdit({ is_active: 1, floor_id: selectedFloor !== 'all' ? Number(selectedFloor) : null })}>+ طاولة جديدة</button>
        <select className="input" style={{ width: 220 }} value={selectedFloor} onChange={(e) => setSelectedFloor(e.target.value)}>
          <option value="all">جميع الطوابق والصالات</option>
          {(floors.data ?? []).map((f) => (
            <option key={f.id} value={f.id}>{f.name}</option>
          ))}
        </select>
      </div>
      {data?.length ? (
        <table className="t">
          <thead>
            <tr><th>رقم / اسم الطاولة</th><th>الطابق / الصالة</th><th>السعة (أفراد)</th><th>الحالة</th></tr>
          </thead>
          <tbody>
            {data.map((t) => (
              <tr key={t.id} className="click" onClick={() => setEdit(t)}>
                <td><b>{t.table_name}</b></td>
                <td>{t.floor_name || t.area || '—'}</td>
                <td>{t.capacity ? `${t.capacity} مقاعد` : '—'}</td>
                <td><span className={`badge ${t.is_active ? 'ok' : ''}`}>{t.is_active ? 'نشطة' : 'موقوفة'}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <Empty text="لا توجد طاولات مضافة بعد." />
      )}
      {edit && (
        <TableEditModal
          table={edit}
          floors={floors.data ?? []}
          onClose={() => setEdit(null)}
          onDelete={edit.id ? () => removeTable(edit.id!) : undefined}
          onSaved={() => { setEdit(null); reload(); }}
        />
      )}
    </>
  );
}

function TableEditModal({ table, floors, onClose, onSaved, onDelete }: {
  table: Partial<CafeTable>;
  floors: Floor[];
  onClose: () => void;
  onSaved: () => void;
  onDelete?: () => void;
}) {
  const { toast } = useApp();
  const [name, setName] = useState(table.table_name ?? '');
  const [floorId, setFloorId] = useState(table.floor_id ? String(table.floor_id) : '');
  const [capacity, setCapacity] = useState(table.capacity ? String(table.capacity) : '4');
  const [active, setActive] = useState(table.is_active !== 0);
  const { busy, error, run, setError } = useAction();

  const save = () => {
    if (!name.trim()) return setError('اسم الطاولة مطلوب');
    run(async () => {
      await call('tables.save', {
        id: table.id,
        tableName: name.trim(),
        floorId: floorId ? Number(floorId) : null,
        capacity: capacity ? parseInt(capacity) : null,
        isActive: active,
      });
      toast('تم حفظ الطاولة بنجاح', 'ok');
      onSaved();
    });
  };

  return (
    <Modal
      title={table.id ? 'تعديل طاولة' : 'إضافة طاولة جديدة'}
      onClose={onClose}
      footer={
        <div className="row" style={{ width: '100%', justifyContent: 'space-between' }}>
          <div className="row">
            <button className="btn primary" disabled={busy} onClick={save}>حفظ</button>
            <button className="btn" disabled={busy} onClick={onClose}>إلغاء</button>
          </div>
          {onDelete && <button className="btn danger" disabled={busy} onClick={onDelete}>حذف الطاولة</button>}
        </div>
      }
    >
      <ErrorBox msg={error} />
      <Field label="اسم / رقم الطاولة (مثال: طاولة 1, VIP 2)"><input className="input" value={name} onChange={(e) => setName(e.target.value)} autoFocus /></Field>
      <div className="grid2">
        <Field label="الطابق أو الصالة">
          <select className="input" value={floorId} onChange={(e) => setFloorId(e.target.value)}>
            <option value="">بدون طابق محدد</option>
            {floors.map((f) => (
              <option key={f.id} value={f.id}>{f.name}</option>
            ))}
          </select>
        </Field>
        <Field label="سعة الطاولة (عدد الكراسي / الأفراد)"><input className="input num" type="number" min="1" max="100" value={capacity} onChange={(e) => setCapacity(e.target.value)} /></Field>
      </div>
      <label className="row" style={{ marginTop: 8 }}>
        <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
        نشطة (تظهر في شاشة البيع وحجز الطاولات)
      </label>
    </Modal>
  );
}

export function SimpleModal({ title, fields, active, onSave, onClose, onDelete }: {
  title: string;
  fields: { k: string; l: string; v: string }[];
  active: boolean;
  onSave: (v: Record<string, string>, active: boolean) => Promise<void>;
  onClose: () => void;
  onDelete?: () => void;
}) {
  const [v, setV] = useState(Object.fromEntries(fields.map((f) => [f.k, f.v])));
  const [on, setOn] = useState(active);
  const { busy, error, run } = useAction();
  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={
        <div className="row" style={{ width: '100%', justifyContent: 'space-between' }}>
          <div className="row">
            <button className="btn primary" disabled={busy} onClick={() => run(() => onSave(v, on))}>حفظ</button>
            <button className="btn" disabled={busy} onClick={onClose}>إلغاء</button>
          </div>
          {onDelete && <button className="btn danger" disabled={busy} onClick={onDelete}>حذف</button>}
        </div>
      }
    >
      <ErrorBox msg={error} />
      {fields.map((f, i) => <Field key={f.k} label={f.l}><input className="input" value={v[f.k]} autoFocus={i === 0} onChange={(e) => setV({ ...v, [f.k]: e.target.value })} /></Field>)}
      <label className="row"><input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} /> نشط</label>
    </Modal>
  );
}
