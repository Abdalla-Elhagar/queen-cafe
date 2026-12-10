import { useState } from 'react';
import { call, dt } from '../lib/api';
import { useApp } from '../lib/app';
import { Empty, ErrorBox, Field, Modal, useAction, useLoad } from '../components/ui';
import type { WarehouseItem, WarehouseMovement } from '../../shared/types';

const MOVEMENT_LABEL: Record<WarehouseMovement['movement_type'], string> = {
  STOCK_IN: 'إضافة',
  STOCK_OUT: 'صرف',
  ADJUSTMENT: 'جرد / تصحيح',
};
const quantityText = (value: number) => value.toLocaleString('ar-EG-u-nu-latn', { maximumFractionDigits: 3 });

export default function Warehouse() {
  const [tab, setTab] = useState<'items' | 'movements'>('items');
  const [creating, setCreating] = useState(false);
  const [adjusting, setAdjusting] = useState<WarehouseItem | null>(null);
  const { toast } = useApp();
  const { data: items, reload } = useLoad(() => call<WarehouseItem[]>('warehouse.items'), []);

  return (<>
    <div className="page-head">
      <h1>المخزن</h1>
      {tab === 'items' && <button className="btn primary" onClick={() => setCreating(true)}>+ إضافة مادة</button>}
    </div>
    <div className="tabs">
      <button className={`tab ${tab === 'items' ? 'on' : ''}`} onClick={() => setTab('items')}>المواد والأرصدة</button>
      <button className={`tab ${tab === 'movements' ? 'on' : ''}`} onClick={() => setTab('movements')}>سجل الحركات</button>
    </div>
    {tab === 'items' ? <Items items={items ?? []} onAdjust={setAdjusting} /> : <Movements />}
    {creating && <CreateItemModal onClose={() => setCreating(false)} onDone={() => {
      toast('تمت إضافة المادة', 'ok'); setCreating(false); void reload();
    }} />}
    {adjusting && <AdjustItemModal item={adjusting} onClose={() => setAdjusting(null)} onDone={() => {
      toast('تم تسجيل حركة المخزن', 'ok'); setAdjusting(null); void reload();
    }} />}
  </>);
}

function Items({ items, onAdjust }: { items: WarehouseItem[]; onAdjust: (item: WarehouseItem) => void }) {
  return items.length ? <table className="t">
    <thead><tr><th>المادة الخام</th><th>الرصيد</th><th>وحدة القياس</th><th>آخر تحديث</th><th></th></tr></thead>
    <tbody>{items.map((item) => <tr key={item.id}>
      <td><b>{item.name}</b></td><td>{quantityText(item.stock_qty)}</td><td>{item.unit}</td><td>{dt(item.updated_at)}</td>
      <td><button className="btn sm" onClick={() => onAdjust(item)}>إضافة / صرف / جرد</button></td>
    </tr>)}</tbody>
  </table> : <Empty text="لم تتم إضافة مواد للمخزن بعد." />;
}

function CreateItemModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState('');
  const [unit, setUnit] = useState('');
  const { busy, error, run } = useAction();
  const save = () => run(async () => {
    await call('warehouse.createItem', { name: name.trim(), unit: unit.trim() });
    onDone();
  });
  return <Modal title="إضافة مادة خام" onClose={onClose} footer={
    <button className="btn primary" disabled={busy || !name.trim() || !unit.trim()} onClick={save}>إضافة</button>
  }>
    <ErrorBox msg={error} />
    <Field label="اسم المادة"><input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="مثال: سكر" autoFocus /></Field>
    <Field label="وحدة القياس"><input className="input" value={unit} onChange={(e) => setUnit(e.target.value)} placeholder="مثال: كيلو، لتر، قطعة" /></Field>
    <p className="muted small">يبدأ الرصيد بصفر؛ سجّلي الكمية المتاحة من خلال الإضافة أو الجرد.</p>
  </Modal>;
}

function AdjustItemModal({ item, onClose, onDone }: {
  item: WarehouseItem; onClose: () => void; onDone: () => void;
}) {
  const [type, setType] = useState<'STOCK_IN' | 'STOCK_OUT' | 'ADJUSTMENT'>('STOCK_IN');
  const [quantity, setQuantity] = useState('');
  const [reason, setReason] = useState('');
  const { busy, error, run, setError } = useAction();
  const save = () => {
    const amount = Number(quantity);
    if (quantity.trim() === '' || !Number.isFinite(amount) || amount < 0 || (type !== 'ADJUSTMENT' && amount === 0))
      return setError('أدخل كمية صحيحة');
    if (reason.trim().length < 3) return setError('السبب مطلوب');
    return run(async () => {
      await call('warehouse.adjust', { itemId: item.id, type, quantity: amount, reason: reason.trim() });
      onDone();
    });
  };
  return <Modal title={`حركة مخزن: ${item.name}`} onClose={onClose} footer={
    <button className="btn primary" disabled={busy} onClick={save}>تسجيل</button>
  }>
    <ErrorBox msg={error} />
    <p className="muted">الرصيد الحالي: <b>{quantityText(item.stock_qty)} {item.unit}</b></p>
    <div className="seg" style={{ gridTemplateColumns: '1fr 1fr 1fr', marginBottom: 14 }}>
      {([['STOCK_IN', 'إضافة'], ['STOCK_OUT', 'صرف'], ['ADJUSTMENT', 'جرد']] as const).map(([key, label]) =>
        <button key={key} className={type === key ? 'on' : ''} onClick={() => { setType(key); setQuantity(''); }}>{label}</button>)}
    </div>
    <Field label={type === 'ADJUSTMENT' ? `الرصيد الفعلي بعد الجرد (${item.unit})` : `الكمية (${item.unit})`}>
      <input className="input num" inputMode="decimal" value={quantity} onChange={(e) => setQuantity(e.target.value)} autoFocus />
    </Field>
    <Field label="السبب (إلزامي)">
      <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="مثال: توريد جديد / صرف للمطبخ / جرد" />
    </Field>
  </Modal>;
}

function Movements() {
  const { data } = useLoad(() => call<WarehouseMovement[]>('warehouse.movements', { limit: 300 }), []);
  return data?.length ? <div className="report-table-scroll"><table className="t">
    <thead><tr><th>الوقت</th><th>المادة</th><th>النوع</th><th>التغيير</th><th>الرصيد بعد الحركة</th><th>السبب</th><th>المستخدم</th></tr></thead>
    <tbody>{data.map((movement) => <tr key={movement.id}>
      <td>{dt(movement.created_at)}</td><td>{movement.item_name}</td><td>{MOVEMENT_LABEL[movement.movement_type]}</td>
      <td className="num" style={{ color: movement.quantity_delta > 0 ? 'var(--ok)' : 'var(--bad)', fontWeight: 600 }}>
        {movement.quantity_delta > 0 ? '+' : ''}{quantityText(movement.quantity_delta)} {movement.unit}
      </td>
      <td>{quantityText(movement.quantity_after)} {movement.unit}</td><td>{movement.reason}</td><td>{movement.user_name}</td>
    </tr>)}</tbody>
  </table></div> : <Empty text="لا توجد حركات في المخزن بعد." />;
}
