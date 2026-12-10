import { useState } from 'react';
import { call, toMinor, toPounds } from '../lib/api';
import { useApp } from '../lib/app';
import { Empty, ErrorBox, Field, Modal, useAction, useLoad } from '../components/ui';
import type { Product, Promotion } from '../../shared/types';
type PromotionType = Promotion['promotion_type'];

const TYPES: { value: PromotionType; label: string }[] = [
  { value: 'BUNDLE', label: 'مجموعة منتجات بسعر محدد' },
  { value: 'THRESHOLD_QTY', label: 'خصم عند شراء كمية' },
  { value: 'THRESHOLD_AMOUNT', label: 'خصم عند الوصول لمبلغ' },
  { value: 'FREE_ITEM', label: 'منتجات محددة مع منتج مجاني' },
];
const WEEKDAYS = ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

export default function Promotions() {
  const { money } = useApp();
  const [edit, setEdit] = useState<Promotion | null | undefined>(undefined);
  const { data, reload } = useLoad(() => call<Promotion[]>('promotions.list'), []);
  const products = useLoad(() => call<Product[]>('products.list', { status: 'active' }), []);
  return (
    <>
      <div className="page-head"><h1>العروض الترويجية</h1>
        <button className="btn primary" onClick={() => setEdit(null)}>+ عرض جديد</button>
      </div>
      <p className="muted">تُطبق العروض المؤهلة تلقائيًا. يمكن للكاشير إدخال كود خاص أثناء البيع.</p>
      {data?.length ? <table className="t"><thead><tr><th>العرض</th><th>الشروط</th><th>الكود / الاستخدامات</th><th>الحالة</th></tr></thead><tbody>
        {data.map((p) => <tr key={p.id} className="click" onClick={() => setEdit(p)}>
          <td><b>{p.name}</b></td><td>{describe(p, money)}</td><td>{p.code
            ? <><b>{p.code}</b><small className="muted"> · {p.used_count}/{p.usage_limit ?? 'مفتوح'} طلب</small></>
            : 'تلقائي'}</td>
          <td><span className={`badge ${p.is_active ? 'ok' : ''}`}>{p.is_active ? 'نشط' : 'موقوف'}</span></td>
        </tr>)}
      </tbody></table> : <Empty text="لا توجد عروض. أضف عرضًا جديدًا لتفعيل الخصومات أو المنتجات المجانية." />}
      {edit !== undefined && <PromotionModal promotion={edit} products={products.data ?? []} onClose={() => setEdit(undefined)}
        onSaved={() => { setEdit(undefined); reload(); }} />}
    </>
  );
}

function describe(p: Promotion, money: (minor: number) => string) {
  const day = p.weekday == null ? '' : ` · يوم ${WEEKDAYS[p.weekday]}`;
  if (p.promotion_type === 'BUNDLE') return `${p.product_names || 'المنتجات المحددة'} بسعر ${money(p.bundle_price_minor ?? 0)}${day}`;
  if (p.promotion_type === 'FREE_ITEM') return `${p.product_names || 'المنتجات المحددة'} + ${p.reward_quantity} × ${p.reward_product_name || 'منتج مجاني'}${day}`;
  const threshold = p.promotion_type === 'THRESHOLD_QTY'
    ? `شراء ${p.min_quantity} منتجات`
    : `إجمالي ${money(p.min_amount_minor ?? 0)}`;
  const value = p.discount_type === 'PERCENT' ? `${p.discount_value}%` : money(p.discount_value ?? 0);
  return `${threshold} — خصم ${value}${day}`;
}

function PromotionModal({ promotion, products, onClose, onSaved }: {
  promotion: Promotion | null;
  products: Product[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { toast, money } = useApp();
  const initialType = promotion?.promotion_type ?? 'BUNDLE';
  const [name, setName] = useState(promotion?.name ?? '');
  const [code, setCode] = useState(promotion?.code ?? '');
  const [usageLimit, setUsageLimit] = useState(promotion?.usage_limit == null ? '' : String(promotion.usage_limit));
  const [type, setType] = useState<PromotionType>(initialType);
  const [productIds, setProductIds] = useState<number[]>(() => {
    try { return promotion ? JSON.parse(promotion.product_ids_json) as number[] : []; } catch { return []; }
  });
  const [bundlePrice, setBundlePrice] = useState(toPounds(promotion?.bundle_price_minor));
  const [weekday, setWeekday] = useState<number | null>(promotion?.weekday ?? null);
  const [minQuantity, setMinQuantity] = useState(String(promotion?.min_quantity ?? ''));
  const [minAmount, setMinAmount] = useState(toPounds(promotion?.min_amount_minor));
  const [discountType, setDiscountType] = useState<'FIXED' | 'PERCENT'>(promotion?.discount_type ?? 'PERCENT');
  const [discountValue, setDiscountValue] = useState(promotion?.discount_type === 'FIXED'
    ? toPounds(promotion.discount_value) : String(promotion?.discount_value ?? ''));
  const [rewardProductId, setRewardProductId] = useState(String(promotion?.reward_product_id ?? ''));
  const [rewardQuantity, setRewardQuantity] = useState(String(promotion?.reward_quantity ?? 1));
  const [productSearch, setProductSearch] = useState('');
  const [rewardSearch, setRewardSearch] = useState('');
  const [active, setActive] = useState(promotion?.is_active !== 0);
  const { busy, error, run, setError } = useAction();
  const visibleProducts = products.filter((p) => {
    const query = productSearch.trim().toLocaleLowerCase();
    return !query || p.name.toLocaleLowerCase().includes(query) || (p.sku ?? '').toLocaleLowerCase().includes(query);
  });
  const matchingRewardProducts = products.filter((p) => {
    const query = rewardSearch.trim().toLocaleLowerCase();
    return !query || p.name.toLocaleLowerCase().includes(query) || (p.sku ?? '').toLocaleLowerCase().includes(query);
  });
  const rewardChoices = matchingRewardProducts.some((p) => p.id === Number(rewardProductId))
    ? matchingRewardProducts
    : [...matchingRewardProducts, ...products.filter((p) => p.id === Number(rewardProductId))];

  const toggleProduct = (id: number) => setProductIds((current) =>
    current.includes(id) ? current.filter((productId) => productId !== id) : [...current, id]);
  const save = () => {
    const bundleMinor = type === 'BUNDLE' ? toMinor(bundlePrice) : null;
    const minimumMinor = type === 'THRESHOLD_AMOUNT' ? toMinor(minAmount) : null;
    const rewardId = type === 'FREE_ITEM' && rewardProductId ? Number(rewardProductId) : null;
    const rewardQty = type === 'FREE_ITEM' ? Number(rewardQuantity) : null;
    const discount = type === 'THRESHOLD_QTY' || type === 'THRESHOLD_AMOUNT'
      ? discountType === 'PERCENT' && /^\d+$/.test(discountValue) ? Number(discountValue) : toMinor(discountValue)
      : null;
    const limit = usageLimit.trim() ? Number(usageLimit) : null;
    if (!name.trim()) return setError('اسم العرض مطلوب');
    if (usageLimit.trim() && (!code.trim() || !Number.isInteger(limit) || limit! < 1))
      return setError('حد الاستخدام يحتاج كود برومو وعدد طلبات صحيح');
    if (type === 'BUNDLE' && (productIds.length < 1 || bundleMinor == null)) return setError('اختر منتجًا واحدًا على الأقل وأدخل سعر المجموعة');
    if (type === 'THRESHOLD_QTY' && (!Number.isInteger(Number(minQuantity)) || Number(minQuantity) < 1))
      return setError('أدخل أقل كمية صحيحة');
    if (type === 'THRESHOLD_AMOUNT' && (minimumMinor == null || minimumMinor < 1)) return setError('أدخل أقل مبلغ صحيح');
    if ((type === 'THRESHOLD_QTY' || type === 'THRESHOLD_AMOUNT') && (!discount || discount < 1 ||
        (discountType === 'PERCENT' && discount > 100))) return setError('أدخل قيمة خصم صحيحة');
    if (type === 'FREE_ITEM' && (productIds.length < 1 || !rewardId || !Number.isFinite(rewardQty) || rewardQty! < 1))
      return setError('حدد المنتجات المطلوبة والمنتج المجاني وكميته');
    run(async () => {
      await call('promotions.save', {
        id: promotion?.id, name, code: code.trim() || null, type, productIds,
        usageLimit: code.trim() ? limit : null,
        minQuantity: type === 'THRESHOLD_QTY' ? Number(minQuantity) : null,
        minAmountMinor: minimumMinor, bundlePriceMinor: bundleMinor,
        weekday,
        discountType: type === 'THRESHOLD_QTY' || type === 'THRESHOLD_AMOUNT' ? discountType : null,
        discountValue: discount, rewardProductId: rewardId, rewardQuantity: rewardQty, isActive: active,
      });
      toast('تم حفظ العرض', 'ok');
      onSaved();
    });
  };
  return (
    <Modal title={promotion ? 'تعديل العرض' : 'إضافة عرض'} onClose={onClose} footer={
      <button className="btn primary" disabled={busy} onClick={save}>حفظ العرض</button>
    }>
      <ErrorBox msg={error} />
      <Field label="اسم العرض"><input className="input" value={name} onChange={(e) => setName(e.target.value)} autoFocus /></Field>
      <Field label="كود برومو (اختياري — اتركه فارغًا للتطبيق التلقائي)">
        <input className="input" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="مثال: COFFEE10" dir="ltr" />
      </Field>
      {code.trim() && <Field label="الحد الإجمالي لاستخدام الكود (عدد الطلبات)">
        <input className="input num" type="number" min="1" step="1" value={usageLimit}
          onChange={(e) => setUsageLimit(e.target.value)} placeholder="اتركه فارغًا بلا حد" />
      </Field>}
      <Field label="نوع العرض"><select className="input" value={type} onChange={(e) => setType(e.target.value as PromotionType)}>
        {TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
      </select></Field>
      <Field label="يوم تطبيق العرض">
        <select className="input" value={weekday ?? ''} onChange={(e) => setWeekday(e.target.value === '' ? null : Number(e.target.value))}>
          <option value="">كل أيام الأسبوع</option>
          {WEEKDAYS.map((day, value) => <option key={day} value={value}>{day}</option>)}
        </select>
      </Field>
      {(type === 'BUNDLE' || type === 'FREE_ITEM') && <Field label={type === 'BUNDLE' ? 'منتجات العرض (منتج واحد من كل صنف)' : 'المنتجات المطلوبة للاستحقاق'}>
        <input className="input" placeholder="بحث بالاسم أو الكود" value={productSearch}
          onChange={(e) => setProductSearch(e.target.value)} />
        {products.length ? <div className="card" style={{ maxHeight: 150, overflow: 'auto', padding: 8 }}>
          {visibleProducts.map((p) => <label key={p.id} className="row" style={{ padding: '4px 2px' }}>
            <input type="checkbox" checked={productIds.includes(p.id)} onChange={() => toggleProduct(p.id)} />{p.name} — {money(p.price_minor)}
          </label>)}
          {!visibleProducts.length && <span className="muted small">لا توجد منتجات مطابقة.</span>}
        </div> : <p className="muted small">أضف منتجات نشطة أولًا.</p>}
      </Field>}
      {type === 'BUNDLE' && <Field label="سعر المجموعة"><input className="input num" inputMode="decimal" value={bundlePrice} onChange={(e) => setBundlePrice(e.target.value)} /></Field>}
      {type === 'THRESHOLD_QTY' && <Field label="أقل عدد من المنتجات في الطلب"><input className="input num" inputMode="numeric" value={minQuantity} onChange={(e) => setMinQuantity(e.target.value)} /></Field>}
      {type === 'THRESHOLD_AMOUNT' && <Field label="أقل إجمالي للطلب"><input className="input num" inputMode="decimal" value={minAmount} onChange={(e) => setMinAmount(e.target.value)} /></Field>}
      {(type === 'THRESHOLD_QTY' || type === 'THRESHOLD_AMOUNT') && <>
        <Field label="نوع الخصم"><select className="input" value={discountType} onChange={(e) => setDiscountType(e.target.value as 'FIXED' | 'PERCENT')}>
          <option value="PERCENT">نسبة مئوية</option><option value="FIXED">مبلغ ثابت</option>
        </select></Field>
        <Field label={discountType === 'PERCENT' ? 'نسبة الخصم %' : 'قيمة الخصم'}>
          <input className="input num" inputMode="decimal" value={discountValue} onChange={(e) => setDiscountValue(e.target.value)} />
        </Field>
      </>}
      {type === 'FREE_ITEM' && <>
        <Field label="المنتج المجاني">
          <input className="input" placeholder="ابحث عن المنتج المجاني بالاسم أو الكود" value={rewardSearch}
            onChange={(e) => setRewardSearch(e.target.value)} />
          <select className="input" value={rewardProductId} onChange={(e) => setRewardProductId(e.target.value)}>
            <option value="">اختر المنتج</option>{rewardChoices.map((p) => <option key={p.id} value={p.id}>{p.name} — {money(p.price_minor)}</option>)}
          </select>
          {rewardSearch.trim() && !matchingRewardProducts.length && <span className="muted small">لا توجد منتجات مطابقة.</span>}
        </Field>
        <Field label="كمية المنتج المجاني لكل مرة"><input className="input num" inputMode="decimal" value={rewardQuantity} onChange={(e) => setRewardQuantity(e.target.value)} /></Field>
      </>}
      <label className="row"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> العرض نشط</label>
    </Modal>
  );
}
