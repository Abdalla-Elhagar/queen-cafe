import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Minus, Plus, Trash2, Search, ArrowRightLeft, ArrowRight, ArrowLeft, Coffee, Layers, Users, Clock, ShoppingBag } from 'lucide-react';
import { call, errMsg, toMinor, toPounds } from '../lib/api';
import { useApp } from '../lib/app';
import { ErrorBox, Field, Modal, ReceiptView, printOrder, useAction, useLoad } from '../components/ui';
import { calcTotals, round3 } from '../../shared/calc';
import { PAYMENT_LABELS, type Category, type Floor, type Product, type PromotionEvaluation, type ReceiptData, type TableWithOrder } from '../../shared/types';
import { can } from '../../shared/permissions';

interface TakeawayDraftSummary {
  id: number;
  status: 'HELD' | 'OUT_FOR_DELIVERY';
  createdAt: string;
  updatedAt: string;
  cashier: string;
  takeawayType: 'PICKUP' | 'DELIVERY';
  customerName: string;
  deliveryAddress: string;
  itemCount: number;
}

export default function POS() {
  const { user, settings, shift, money, toast, refreshShift, go } = useApp();

  // mode: 'tables' (عرض الصالات والطاولات) أو 'order' (شاشة إعداد الطلب والدفع)
  const [activeTable, setActiveTable] = useState<TableWithOrder | null>(null);
  const [isTakeaway, setIsTakeaway] = useState(user.isTakeawayOnly);
  const [printSessionId, setPrintSessionId] = useState<string>(() => window.crypto.randomUUID());
  const [kitchenPrinted, setKitchenPrinted] = useState<Record<number, number>>({});

  // الفلاتر في شاشة الطاولات
  const [selectedFloorId, setSelectedFloorId] = useState<number | null>(null);
  const [tableSearch, setTableSearch] = useState('');

  // بيانات السلة والطلب
  const [cart, setCart] = useState<{ p: Product; qty: number; note?: string | null }[]>([]);
  const [promoCode, setPromoCode] = useState('');
  const [appliedPromoCode, setAppliedPromoCode] = useState<string | null>(null);
  const [promoEvaluation, setPromoEvaluation] = useState<{
    key: string; result: PromotionEvaluation | null; error: string;
  } | null>(null);
  const [orderNote, setOrderNote] = useState('');
  const [takeawayType, setTakeawayType] = useState<'PICKUP' | 'DELIVERY'>('PICKUP');
  const [deliveryDriverName, setDeliveryDriverName] = useState('');
  const [deliveryAddress, setDeliveryAddress] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [deliveryFeeText, setDeliveryFeeText] = useState('');
  const [activeDraftId, setActiveDraftId] = useState<number | null>(null);
  const [activeDraftStatus, setActiveDraftStatus] = useState<'HELD' | 'OUT_FOR_DELIVERY' | null>(null);
  const [draftsOpen, setDraftsOpen] = useState(false);
  const [cat, setCat] = useState<number | null>(null);
  const [q, setQ] = useState('');

  // النوافذ المنبثقة
  const [paying, setPaying] = useState(false);
  const [transferOpen, setTransferOpen] = useState(false);
  const [done, setDone] = useState<ReceiptData | null>(null);
  const searchInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (user.isTakeawayOnly) {
      setActiveTable(null);
      setIsTakeaway(true);
    }
  }, [user.isTakeawayOnly]);

  // تحميل البيانات
  const floors = useLoad(() => user.isTakeawayOnly ? Promise.resolve([]) : call<Floor[]>('floors.list', { includeInactive: false }), [user.isTakeawayOnly]);
  const tables = useLoad(
    () => user.isTakeawayOnly ? Promise.resolve([]) : call<TableWithOrder[]>('tables.listWithActiveOrders', { floorId: selectedFloorId }),
    [selectedFloorId, user.isTakeawayOnly]
  );
  const products = useLoad(() => call<Product[]>('products.list', { status: 'active' }), []);
  const cats = useLoad(() => call<Category[]>('categories.list', {}), []);
  const takeawayDrafts = useLoad(() => call<TakeawayDraftSummary[]>('orders.takeawayDrafts'), []);

  const allowNeg = settings.allow_negative_stock === '1';
  const promoKey = `${JSON.stringify(cart.map((line) => [line.p.id, line.qty]))}|${appliedPromoCode ?? ''}`;
  const promoReady = promoEvaluation?.key === promoKey;
  const promotion = promoReady ? promoEvaluation.result : null;
  const promotionError = promoReady ? promoEvaluation.error : '';
  const promotionLoading = cart.length > 0 && !promoReady;
  const promoCodeNeedsApply = promoCode.trim().toUpperCase() !== (appliedPromoCode ?? '');

  useEffect(() => {
    let current = true;
    if (!cart.length) {
      setPromoEvaluation({ key: promoKey, result: null, error: '' });
      return () => { current = false; };
    }
    call<PromotionEvaluation | null>('promotions.evaluate', {
      items: cart.map((line) => ({ productId: line.p.id, quantity: line.qty })),
      code: appliedPromoCode,
    }).then((result) => {
      if (current) setPromoEvaluation({ key: promoKey, result, error: '' });
    }).catch((error) => {
      if (current) setPromoEvaluation({ key: promoKey, result: null, error: errMsg(error) });
    });
    return () => { current = false; };
  }, [cart, appliedPromoCode, promoKey]);

  // حساب نسبة ضريبة الخدمة الافتراضية للطلب الحالي
  const defaultServiceEnabled = settings.service_charge_enabled !== '0';
  const defaultDineInOnly = settings.service_charge_dine_in_only === '1';
  const defaultServiceRate = defaultServiceEnabled && (!defaultDineInOnly || activeTable != null)
    ? (parseInt(settings.service_charge_percent ?? '12', 10) || 0)
    : 0;
  const currentServiceRate = defaultServiceRate;

  // حفظ سلة الطاولة تلقائياً عند تغيير الأصناف
  const saveCurrentTableOrder = useCallback(async (
    targetTableId: number,
    itemsToSave: { p: Product; qty: number; note?: string | null }[],
    note: string,
    promoCode: string | null = appliedPromoCode
  ) => {
    try {
      await call('tableOrders.save', {
        tableId: targetTableId,
        items: itemsToSave.map((it) => ({ productId: it.p.id, quantity: it.qty, note: it.note || null })),
        promoCode,
        note: note || null,
      });
      return true;
    } catch (e) {
      console.error('Error saving table order', e);
      toast(errMsg(e), 'bad');
      return false;
    }
  }, [appliedPromoCode, toast]);

  // اختيار طاولة للبدء أو استكمال طلبها
  const openTable = useCallback(async (t: TableWithOrder) => {
    setActiveTable(t);
    setIsTakeaway(false);
    setPromoCode('');
    setAppliedPromoCode(null);
    setQ('');
    setCat(null);

    // جلب أحدث بيانات الطلب النشط من الخادم
    try {
      const active = await call<any>('tableOrders.get', { tableId: t.id });
      if (active && active.items?.length > 0) {
        const savedCode = active.promoCode ?? null;
        setPromoCode(savedCode ?? '');
        setAppliedPromoCode(savedCode);
        // مطابقة الأصناف مع قائمة المنتجات
        const prods = products.data ?? await call<Product[]>('products.list', { status: 'active' });
        const loadedCart = active.items.map((it: any) => {
          const foundProd = prods.find((p) => p.id === it.productId);
          return {
            p: foundProd || {
              id: it.productId,
              name: it.productName,
              price_minor: it.unitPriceMinor,
              stock_qty: it.stockQty ?? 999,
              category_id: null,
              category_name: null,
              kitchen_id: null,
              kitchen_name: null,
              sku: null,
              description: null,
              cost_minor: null,
              low_stock_threshold: 0,
              is_active: 1,
            },
            qty: it.quantity,
            note: it.note,
          };
        });
        setCart(loadedCart);
        setPrintSessionId(String(active.id));
        setKitchenPrinted(active.kitchenPrinted ?? {});
        setOrderNote(active.note || '');
      } else {
        setPrintSessionId(window.crypto.randomUUID());
        setKitchenPrinted({});
        setPromoCode('');
        setAppliedPromoCode(null);
        setCart([]);
        setOrderNote('');
      }
    } catch {
      setPrintSessionId(window.crypto.randomUUID());
      setKitchenPrinted({});
      setPromoCode('');
      setAppliedPromoCode(null);
      setCart([]);
      setOrderNote('');
    }
  }, [products.data]);

  // فتح طلب سفري جديد
  const openTakeaway = () => {
    setPrintSessionId(window.crypto.randomUUID());
    setKitchenPrinted({});
    setActiveTable(null);
    setIsTakeaway(true);
    setActiveDraftId(null);
    setActiveDraftStatus(null);
    setTakeawayType('PICKUP');
    setDeliveryDriverName('');
    setDeliveryAddress('');
    setCustomerName('');
    setCustomerPhone('');
    setDeliveryFeeText('');
    setPromoCode('');
    setAppliedPromoCode(null);
    setCart([]);
    setOrderNote('');
    setQ('');
    setCat(null);
  };

  const saveTakeawayDraft = async (status: 'HELD' | 'OUT_FOR_DELIVERY') => {
    const saved = await call<{ id: number; status: 'HELD' | 'OUT_FOR_DELIVERY' }>('orders.saveTakeawayDraft', {
      id: activeDraftId ?? undefined,
      status,
      items: cart.map((line) => ({ productId: line.p.id, quantity: line.qty })),
      takeawayType,
      deliveryDriverName,
      deliveryAddress,
      customerName,
      customerPhone,
      deliveryFeeMinor: enteredDeliveryFeeMinor ?? undefined,
      promoCode: appliedPromoCode,
      note: orderNote || null,
      printSessionId,
    });
    setActiveDraftId(saved.id);
    setActiveDraftStatus(saved.status);
    await takeawayDrafts.reload();
    return saved;
  };

  const resetTakeawayOrder = () => {
    setPrintSessionId(window.crypto.randomUUID());
    setKitchenPrinted({});
    setActiveDraftId(null);
    setActiveDraftStatus(null);
    setTakeawayType('PICKUP');
    setDeliveryDriverName('');
    setDeliveryAddress('');
    setCustomerName('');
    setCustomerPhone('');
    setDeliveryFeeText('');
    setPromoCode('');
    setAppliedPromoCode(null);
    setCart([]);
    setOrderNote('');
    setQ('');
    setCat(null);
  };

  const openTakeawayDraft = async (id: number) => {
    try {
      if (cart.length) await saveTakeawayDraft(activeDraftStatus ?? 'HELD');
      const draft = await call<{
        id: number;
        status: 'HELD' | 'OUT_FOR_DELIVERY';
        takeawayType: 'PICKUP' | 'DELIVERY';
        deliveryDriverName: string | null;
        deliveryAddress: string | null;
        customerName: string | null;
        customerPhone: string | null;
        deliveryFeeMinor: number | undefined;
        promoCode: string | null;
        note: string | null;
        printSessionId?: string | null;
        kitchenPrinted?: Record<number, number>;
        items: { productId: number; quantity: number }[];
      }>('orders.getTakeawayDraft', { id });
      const prods = products.data ?? [];
      setActiveTable(null);
      setIsTakeaway(true);
      setActiveDraftId(draft.id);
      setActiveDraftStatus(draft.status);
      setTakeawayType(draft.takeawayType);
      setDeliveryDriverName(draft.deliveryDriverName ?? '');
      setDeliveryAddress(draft.deliveryAddress ?? '');
      setCustomerName(draft.customerName ?? '');
      setCustomerPhone(draft.customerPhone ?? '');
      setDeliveryFeeText(draft.deliveryFeeMinor == null ? '' : toPounds(draft.deliveryFeeMinor));
      setPromoCode(draft.promoCode ?? '');
      setAppliedPromoCode(draft.promoCode ?? null);
      setOrderNote(draft.note ?? '');
      setCart(draft.items.map((item: { productId: number; quantity: number }) => {
        const product = prods.find((p) => p.id === item.productId);
        if (!product) throw new Error('يوجد منتج في الطلب المعلق لم يعد متاحًا');
        return { p: product, qty: item.quantity };
      }));
      setPrintSessionId(draft.printSessionId || window.crypto.randomUUID());
      setKitchenPrinted(draft.kitchenPrinted ?? {});
      setDraftsOpen(false);
    } catch (e) {
      toast(errMsg(e), 'bad');
    }
  };

  const deleteTakeawayDraft = async (id: number) => {
    if (!window.confirm('هل تريد إزالة هذا الطلب المعلق؟')) return;
    try {
      await call('orders.deleteTakeawayDraft', { id });
      await takeawayDrafts.reload();
      toast('تمت إزالة الطلب المعلق', 'ok');
    } catch (e) {
      toast(errMsg(e), 'bad');
    }
  };

  // الرجوع لشاشة الطاولات مع التأكد من حفظ التغييرات وتحديث القائمة
  const backToTables = async () => {
    if (user.isTakeawayOnly) {
      if (cart.length) {
        try {
          await saveTakeawayDraft(activeDraftStatus ?? 'HELD');
          toast('تم حفظ الطلب المعلق', 'ok');
        } catch (e) {
          toast(errMsg(e), 'bad');
          return;
        }
      }
      resetTakeawayOrder();
      setIsTakeaway(true);
      return;
    }
    if (activeTable) {
      const saved = await saveCurrentTableOrder(activeTable.id, cart, orderNote, appliedPromoCode);
      if (!saved) return;
    } else if (isTakeaway && cart.length) {
      try {
        await saveTakeawayDraft(activeDraftStatus ?? 'HELD');
        toast('تم حفظ الطلب المعلق', 'ok');
      } catch (e) {
        toast(errMsg(e), 'bad');
        return;
      }
    }
    if (isTakeaway) resetTakeawayOrder();
    setActiveTable(null);
    setIsTakeaway(false);
    tables.reload();
  };

  // إلغاء وتفريغ طلب الطاولة الحالي
  const clearCurrentOrder = async () => {
    if (!window.confirm('هل أنت متأكد من إلغاء هذا الطلب وتفريغ الطاولة؟')) return;
    if (activeTable) {
      await call('tableOrders.clear', { tableId: activeTable.id });
      toast('تم إلغاء الطلب وتفريغ الطاولة', 'ok');
    }
    setActiveTable(null);
    setIsTakeaway(false);
    setCart([]);
    setKitchenPrinted({});
    setPromoCode('');
    setAppliedPromoCode(null);
    tables.reload();
  };

  const shownProducts = useMemo(() => (products.data ?? []).filter((p) => (cat == null || p.category_id === cat) &&
    (!q.trim() || p.name.includes(q.trim()) || (p.sku ?? '').toLowerCase().includes(q.trim().toLowerCase()))), [products.data, cat, q]);

  const totalLines = cart.map((l) => ({ unitPriceMinor: l.p.price_minor, quantity: l.qty }));
  if (promotion?.reward) totalLines.push({ unitPriceMinor: promotion.reward.unitPriceMinor, quantity: promotion.reward.quantity });
  const activeDiscount = promotion
    ? { type: 'FIXED' as const, value: promotion.discountMinor }
    : null;
  const totals = calcTotals(totalLines, activeDiscount, currentServiceRate);
  const enteredDeliveryFeeMinor = toMinor(deliveryFeeText);
  const deliveryFeeMinor = user.isTakeawayOnly && takeawayType === 'DELIVERY' && enteredDeliveryFeeMinor != null
    ? enteredDeliveryFeeMinor : 0;
  const orderTotalMinor = totals.totalMinor + deliveryFeeMinor;
  const inCart = (id: number) => cart.find((l) => l.p.id === id)?.qty ?? 0;

  const addProduct = (p: Product) => {
    if (!allowNeg && inCart(p.id) + 1 > p.stock_qty) return toast(`المتاح من ${p.name}: ${p.stock_qty}`, 'bad');
    const newCart = cart.some((l) => l.p.id === p.id)
      ? cart.map((l) => (l.p.id === p.id ? { ...l, qty: l.qty + 1 } : l))
      : [...cart, { p, qty: 1 }];
    setCart(newCart);

    // حفظ تلقائي فوري إذا كانت طاولة
    if (activeTable) {
      saveCurrentTableOrder(activeTable.id, newCart, orderNote);
    }
  };

  const changeQty = (id: number, delta: number) => {
    const line = cart.find((l) => l.p.id === id)!;
    if (delta < 0 && line.qty <= 1) return;
    if (delta > 0 && !allowNeg && line.qty + delta > line.p.stock_qty) {
      return toast(`المتاح من ${line.p.name}: ${line.p.stock_qty}`, 'bad');
    }
    const newCart = cart.map((l) => (l.p.id === id ? { ...l, qty: l.qty + delta } : l)).filter((l) => l.qty > 0);
    setCart(newCart);

    if (activeTable) {
      saveCurrentTableOrder(activeTable.id, newCart, orderNote);
    }
  };

  const removeLine = (id: number) => {
    const newCart = cart.filter((x) => x.p.id !== id);
    setCart(newCart);
    if (activeTable) {
      saveCurrentTableOrder(activeTable.id, newCart, orderNote);
    }
  };

  const canPay = cart.length > 0;
  const deliveryDetailsValid = !user.isTakeawayOnly || takeawayType === 'PICKUP' ||
    !!(deliveryDriverName.trim() && deliveryAddress.trim() && customerName.trim() && customerPhone.trim() &&
      enteredDeliveryFeeMinor != null);
  const canSubmitOrder = canPay && deliveryDetailsValid;
  const hasPendingKitchenItems = useMemo(() => {
    const expected = new Map<number, number>();
    for (const line of cart) expected.set(line.p.id, round3((expected.get(line.p.id) ?? 0) + line.qty));
    if (promotion?.reward) {
      expected.set(
        promotion.reward.productId,
        round3((expected.get(promotion.reward.productId) ?? 0) + promotion.reward.quantity),
      );
    }
    for (const [productId, qty] of expected.entries()) {
      if (round3(qty - (kitchenPrinted[productId] ?? 0)) > 0) return true;
    }
    return false;
  }, [cart, promotion, kitchenPrinted]);
  const closeReceipt = () => {
    setDone(null);
    setPrintSessionId(window.crypto.randomUUID());
    setKitchenPrinted({});
    setActiveTable(null);
    setIsTakeaway(user.isTakeawayOnly);
    setPromoCode('');
    setAppliedPromoCode(null);
    setActiveDraftId(null);
    setActiveDraftStatus(null);
    setTakeawayType('PICKUP');
    setDeliveryDriverName('');
    setDeliveryAddress('');
    setCustomerName('');
    setCustomerPhone('');
    setDeliveryFeeText('');
    if (!user.isTakeawayOnly) tables.reload();
  };

  // اختصارات لوحة المفاتيح
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key === 'F2') { e.preventDefault(); searchInput.current?.focus(); }
      if (e.key === 'F9' && canSubmitOrder && !done && (activeTable || isTakeaway)) {
        e.preventDefault();
        setPaying(true);
      }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [canSubmitOrder, done, activeTable, isTakeaway]);

  if (!shift) return <OpenShiftGate onOpened={refreshShift} go={() => go('shift')} />;

  // ----------------------------------------------------
  // شاشة عرض الطاولات والصالات الرئيسية (عند عدم تحديد طاولة أو تيك أواي)
  // ----------------------------------------------------
  if (!activeTable && !isTakeaway && !user.isTakeawayOnly) {
    const allTablesList = tables.data ?? [];
    const filteredTables = allTablesList.filter((t) => {
      if (tableSearch.trim()) {
        const query = tableSearch.trim().toLowerCase();
        return t.tableName.toLowerCase().includes(query) || (t.floorName ?? '').toLowerCase().includes(query);
      }
      return true;
    });

    const occupiedCount = allTablesList.filter((t) => t.activeOrder != null).length;
    const availableCount = allTablesList.length - occupiedCount;

    return (
      <div className="tables-overview">
        <div className="tables-toolbar">
          <div className="floor-tabs">
            <button
              className={`floor-tab ${selectedFloorId == null ? 'on' : ''}`}
              onClick={() => setSelectedFloorId(null)}
            >
              <span>جميع الصالات</span>
              <span className="pill">{allTablesList.length}</span>
            </button>
            {(floors.data ?? []).map((f) => {
              const countOnFloor = allTablesList.filter((t) => t.floorId === f.id).length;
              return (
                <button
                  key={f.id}
                  className={`floor-tab ${selectedFloorId === f.id ? 'on' : ''}`}
                  onClick={() => setSelectedFloorId(f.id)}
                >
                  <span>{f.name}</span>
                  <span className="pill">{countOnFloor}</span>
                </button>
              );
            })}
          </div>

          <div className="row" style={{ gap: 10 }}>
            <div style={{ position: 'relative', width: 200 }}>
              <Search size={15} style={{ position: 'absolute', insetInlineStart: 10, top: 12, color: 'var(--muted)' }} />
              <input
                className="input sm"
                style={{ paddingInlineStart: 32 }}
                placeholder="بحث عن طاولة…"
                value={tableSearch}
                onChange={(e) => setTableSearch(e.target.value)}
              />
            </div>
            <button className="btn primary" onClick={openTakeaway}>
              <ShoppingBag size={17} />
              طلب سفري / تيك أواي
            </button>
            {can(user, 'tables.manage') && (
              <button className="btn" onClick={() => go('catalog')}>
                <Layers size={16} />
                إدارة الطوابق والطاولات
              </button>
            )}
          </div>
        </div>

        <div className="tables-stats">
          <span>إجمالي الطاولات: <b>{allTablesList.length}</b></span>
          <span>·</span>
          <span style={{ color: '#1a1a1a' }}>طاولات مشغولة: <b>{occupiedCount}</b></span>
          <span>·</span>
          <span style={{ color: '#236523' }}>طاولات متاحة: <b>{availableCount}</b></span>
        </div>

        {filteredTables.length ? (
          <div className="tables-grid">
            {filteredTables.map((t) => {
              const isOccupied = t.activeOrder != null;
              return (
                <button
                  key={t.id}
                  className={`table-card ${isOccupied ? 'occupied' : 'available'}`}
                  onClick={() => openTable(t)}
                >
                  <div className="table-card-head">
                    <div>
                      <div className="table-card-title">{t.tableName}</div>
                      <div className="table-card-floor">
                        {t.floorName || t.area || 'بدون طابق'} {t.capacity ? `· ${t.capacity} مقاعد` : ''}
                      </div>
                    </div>
                    <span className={`table-badge ${isOccupied ? 'busy' : 'vacant'}`}>
                      {isOccupied ? 'مشغولة' : 'متاحة'}
                    </span>
                  </div>

                  <div className="table-card-body">
                    {isOccupied ? (
                      <div className="table-order-preview">
                        <b>{t.activeOrder?.itemCount} منتجات مسجلة</b>
                        {t.activeOrder?.note && (
                          <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 2 }}>{t.activeOrder.note}</div>
                        )}
                        <div className="table-order-time">
                          {t.activeOrder?.cashierName ? `بواسطة: ${t.activeOrder.cashierName}` : ''}
                        </div>
                      </div>
                    ) : (
                      <p className="muted small" style={{ margin: 0 }}>اضغط لفتح الطلب</p>
                    )}
                  </div>

                  <div className="table-card-foot">
                    <span className="small muted">
                      {isOccupied ? 'الحساب الحالي:' : 'جاهزة لاستقبال زبون'}
                    </span>
                    <span className="table-total">
                      {isOccupied ? money(t.activeOrder?.totalMinor) : '—'}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        ) : (
          <div className="empty" style={{ margin: 'auto' }}>
            <p>لا توجد طاولات مضافة في هذا الطابق.</p>
            {can(user, 'tables.manage') && (
              <button className="btn primary" onClick={() => go('catalog')}>
                + إضافة طاولات وطوابق
              </button>
            )}
          </div>
        )}
      </div>
    );
  }

  // ----------------------------------------------------
  // شاشة إعداد الطلب (للطاولة المحددة أو الطلب السفري)
  // ----------------------------------------------------
  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      {/* شريط رأس الطلب الحالي */}
      <div className="order-top-bar">
        <div className="info">
          {!user.isTakeawayOnly && <button className="btn sm" onClick={backToTables}>
            <ArrowRight size={16} />
            رجوع لكافة الطاولات
          </button>}
          <span className="title">
            {activeTable ? (
              <>
                {activeTable.tableName}
                <span className="muted small" style={{ fontWeight: 400, marginInlineStart: 8 }}>
                  ({activeTable.floorName || activeTable.area || 'بدون طابق'})
                </span>
              </>
            ) : (
              'طلب سفري (تيك أواي)'
            )}
          </span>
          {activeTable && (
            <span className="badge ok">طلب جاري مسجل</span>
          )}
        </div>

        <div className="row" style={{ gap: 8 }}>
          {isTakeaway && <>
            <button className="btn sm" onClick={() => setDraftsOpen(true)}>
              الطلبات المعلقة ({takeawayDrafts.data?.length ?? 0})
            </button>
            {activeDraftId != null && <span className={`badge ${activeDraftStatus === 'OUT_FOR_DELIVERY' ? 'warn' : 'ok'}`}>
              {activeDraftStatus === 'OUT_FOR_DELIVERY' ? 'خرج للتوصيل' : 'طلب معلق'}
            </span>}
          </>}
          {activeTable && (
            <>
              <button
                className="btn teal sm"
                disabled={!cart.length}
                onClick={() => setTransferOpen(true)}
                title="نقل الطلب وزبائن الطاولة إلى طاولة أخرى"
              >
                <ArrowRightLeft size={15} />
                نقل الطلب لطاولة أخرى
              </button>
              <button
                className="btn danger sm"
                disabled={!cart.length}
                onClick={clearCurrentOrder}
              >
                <Trash2 size={15} />
                إلغاء طلب الطاولة
              </button>
            </>
          )}
          {!user.isTakeawayOnly && <button className="btn primary sm" onClick={backToTables}>
            حفظ والرجوع للطاولات
          </button>}
        </div>
      </div>

      <div className="pos" style={{ flex: 1, minHeight: 0 }}>
        {/* قائمة المنتجات على اليمين */}
        <section className="catalog">
          <div className="row" style={{ marginBottom: 10 }}>
            <div style={{ position: 'relative', flex: 1 }}>
              <Search size={16} style={{ position: 'absolute', insetInlineStart: 12, top: 12, color: 'var(--muted)' }} />
              <input
                ref={searchInput}
                className="input"
                style={{ paddingInlineStart: 36 }}
                placeholder="ابحث باسم المنتج أو الكود… (F2)"
                value={q}
                onChange={(e) => setQ(e.target.value)}
              />
            </div>
          </div>
          <div className="cats">
            <button className={`chip ${cat == null ? 'on' : ''}`} onClick={() => setCat(null)}>الكل</button>
            {(cats.data ?? []).map((c) => (
              <button key={c.id} className={`chip ${cat === c.id ? 'on' : ''}`} onClick={() => setCat(c.id)}>
                {c.name}
              </button>
            ))}
          </div>
          <div className="tiles">
            {shownProducts.map((p) => {
              const out = !allowNeg && p.stock_qty - inCart(p.id) <= 0;
              const low = p.stock_qty <= p.low_stock_threshold;
              return (
                <button key={p.id} className="tile" disabled={out} onClick={() => addProduct(p)}>
                  <b>{p.name}</b>
                  <span>
                    <span className="price">{money(p.price_minor)}</span>
                    <br />
                    <small className={low ? 'low' : ''}>{out ? 'نفد المخزون' : `المتاح ${p.stock_qty}`}</small>
                  </span>
                </button>
              );
            })}
            {!products.loading && !shownProducts.length && (
              <div className="empty" style={{ gridColumn: '1/-1' }}>
                {products.data?.length ? 'لا توجد منتجات مطابقة.' : 'لا توجد منتجات بعد. أضفها من «المنتجات والطاولات».'}
              </div>
            )}
          </div>
          <div className="hint"><kbd>F2</kbd> بحث · <kbd>F9</kbd> الدفع الحساب</div>
        </section>

        {/* سلة وتذكرة الحساب على اليسار */}
        <section className="ticket-wrap">
          <div className="ticket">
            <div className="ticket-scroll">
              <header>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <b>{activeTable ? activeTable.tableName : 'طلب سفري'}</b>
                  <span className="muted small">{cart.length} أصناف</span>
                </div>
                {activeTable && (
                  <input
                    className="input sm"
                    style={{ marginTop: 8 }}
                    placeholder="ملاحظات على الطاولة (اختياري)…"
                    value={orderNote}
                    onChange={(e) => {
                      setOrderNote(e.target.value);
                      saveCurrentTableOrder(activeTable.id, cart, e.target.value);
                    }}
                  />
                )}
                {user.isTakeawayOnly && (
                  <div style={{ marginTop: 10 }}>
                    <Field label="طريقة استلام الطلب">
                      <select className="input" value={takeawayType}
                        onChange={(e) => setTakeawayType(e.target.value as 'PICKUP' | 'DELIVERY')}>
                        <option value="PICKUP">استلام من الكافيه</option>
                        <option value="DELIVERY">ديليفاري</option>
                      </select>
                    </Field>
                    {takeawayType === 'DELIVERY' && (
                      <>
                        <div className="grid2" style={{ marginTop: 8 }}>
                          <Field label="اسم السائق">
                            <input className="input" value={deliveryDriverName} maxLength={100}
                              onChange={(e) => setDeliveryDriverName(e.target.value)} />
                          </Field>
                          <Field label="عنوان التوصيل">
                            <input className="input" value={deliveryAddress} maxLength={300}
                              onChange={(e) => setDeliveryAddress(e.target.value)} />
                          </Field>
                          <Field label="اسم العميل / صاحب الطلب">
                            <input className="input" value={customerName} maxLength={100}
                              onChange={(e) => setCustomerName(e.target.value)} />
                          </Field>
                          <Field label="رقم هاتف العميل">
                            <input className="input" type="tel" inputMode="tel" value={customerPhone} maxLength={40}
                              onChange={(e) => setCustomerPhone(e.target.value)} />
                          </Field>
                          <Field label="سعر التوصيل">
                            <input className="input num" type="text" inputMode="decimal" dir="ltr"
                              value={deliveryFeeText} placeholder="0.00" aria-required="true"
                              onChange={(e) => setDeliveryFeeText(e.target.value)} />
                          </Field>
                        </div>
                        {!deliveryDetailsValid && <div className="small" role="alert" style={{ color: 'var(--bad)', marginTop: 6 }}>
                          أكمل بيانات التوصيل وأدخل سعرًا صحيحًا قبل الدفع أو الطباعة.
                        </div>}
                      </>
                    )}
                  </div>
                )}
              </header>

              <div className="lines">
                {!cart.length && <p className="muted" style={{ textAlign: 'center', marginTop: 40 }}>اضغط على منتج لإضافته للطلب</p>}
                {cart.map((l) => (
                  <div className="line" key={l.p.id}>
                    <div>
                      <b>{l.p.name}</b>
                      <div className="muted small">{money(l.p.price_minor)} للوحدة</div>
                    </div>
                    <b className="num">{money(Math.round(l.p.price_minor * l.qty))}</b>
                    <span className="qty">
                      <button
                        disabled={l.qty <= 1}
                        onClick={() => changeQty(l.p.id, -1)}
                        aria-label="نقص"
                        title={l.qty <= 1 ? 'استخدم زر الحذف لإزالة المنتج' : 'نقص'}
                      >
                        <Minus size={14} />
                      </button>
                      <span>{l.qty}</span>
                      <button onClick={() => changeQty(l.p.id, 1)} aria-label="زيادة"><Plus size={14} /></button>
                    </span>
                    <button className="btn sm danger" style={{ justifySelf: 'end' }} onClick={() => removeLine(l.p.id)} aria-label="حذف">
                      <Trash2 size={14} />
                    </button>
                  </div>
                ))}
              </div>
            </div>

            <div className="totals">
              <div className="r"><span>الإجمالي</span><span>{money(totals.subtotalMinor)}</span></div>
              {promotion && (
                <div className="r" style={{ color: 'var(--ok)' }}>
                  <span>{promotion.promotionName}{promotion.promoCode ? ` (${promotion.promoCode})` : ''}</span>
                  <span>-{money(promotion.discountMinor)}</span>
                </div>
              )}
              {promotion?.reward && <div className="r small" style={{ color: 'var(--ok)' }}>
                <span>هدية: {promotion.reward.productName} × {promotion.reward.quantity}</span><span>مجاني</span>
              </div>}
              {promotionError && <div className="small" style={{ color: 'var(--bad)' }}>{promotionError}</div>}
              {currentServiceRate > 0 && totals.serviceMinor > 0 && (
                <div className="r" style={{ color: 'var(--copper)' }}>
                  <span>خدمة الصالة ({currentServiceRate}%)</span>
                  <span>+{money(totals.serviceMinor)}</span>
                </div>
              )}
              {currentServiceRate === 0 && defaultServiceRate > 0 && (
                <div className="r" style={{ color: 'var(--ok)', fontSize: 13 }}>
                  <span>خدمة الصالة</span>
                  <span>معفي من الخدمة (0%)</span>
                </div>
              )}
              {user.isTakeawayOnly && takeawayType === 'DELIVERY' && (
                <div className="r"><span>سعر التوصيل (للسائق منفصلًا)</span><span>{enteredDeliveryFeeMinor == null ? '—' : money(deliveryFeeMinor)}</span></div>
              )}
              <div className="r grand"><span>إجمالي الفاتورة</span><span>{money(orderTotalMinor)}</span></div>
            </div>

            <div className="pay-bar">
              <div className="row" style={{ flexWrap: 'nowrap' }}>
                {!user.isTakeawayOnly && <button className="btn" disabled={!cart.length} onClick={backToTables}>
                  حفظ الطلب
                </button>}
                {isTakeaway && <button className="btn" disabled={!cart.length} onClick={async () => {
                  try {
                    await saveTakeawayDraft(activeDraftStatus ?? 'HELD');
                    toast('تم تعليق الطلب وحفظه', 'ok');
                    resetTakeawayOrder();
                  } catch (e) {
                    toast(errMsg(e), 'bad');
                  }
                }}>تعليق الطلب</button>}
                {user.isTakeawayOnly && takeawayType === 'DELIVERY' && <button className="btn teal" disabled={!cart.length} onClick={async () => {
                  try {
                    await saveTakeawayDraft('OUT_FOR_DELIVERY');
                    toast('تم تحديث الحالة إلى خرج للتوصيل', 'ok');
                    resetTakeawayOrder();
                  } catch (e) {
                    toast(errMsg(e), 'bad');
                  }
                }}>خرج للتوصيل</button>}
              </div>
              <div className="row" style={{ marginTop: 8, flexWrap: 'nowrap' }}>
                <input className="input sm" placeholder="كود العرض (اختياري)" value={promoCode}
                  onChange={(e) => setPromoCode(e.target.value.toUpperCase())} dir="ltr" />
                <button className="btn sm" disabled={!cart.length || !promoCode.trim()} onClick={() => {
                  const code = promoCode.trim();
                  setAppliedPromoCode(code);
                  if (activeTable)
                    void saveCurrentTableOrder(activeTable.id, cart, orderNote, code);
                }}>{appliedPromoCode ? 'تحديث الكود' : 'تطبيق الكود'}</button>
                {appliedPromoCode && <button className="btn sm" onClick={() => {
                  setPromoCode(''); setAppliedPromoCode(null);
                  if (activeTable)
                    void saveCurrentTableOrder(activeTable.id, cart, orderNote, null);
                }}>إزالة</button>}
              </div>
              {promoCodeNeedsApply && <div className="small" style={{ color: 'var(--warn)' }}>اضغط «تطبيق الكود» لتفعيل الكود المكتوب.</div>}
              <button
                className="btn primary lg"
                disabled={!canSubmitOrder || promotionLoading || !!promotionError || promoCodeNeedsApply}
                onClick={() => setPaying(true)}
              >
                الدفع وإنهاء الحساب (F9)
              </button>
            </div>
          </div>
        </section>
      </div>

      {/* نافذة نقل الطلب لطاولة أخرى */}
      {transferOpen && activeTable && (
        <TransferModal
          currentTable={activeTable}
          floors={floors.data ?? []}
          onClose={() => setTransferOpen(false)}
          onTransferred={async (newTableId) => {
            setTransferOpen(false);
            toast('تم نقل الطلب بنجاح إلى الطاولة الجديدة ✓', 'ok');
            await tables.reload();
            // الانتقال إلى الطاولة الجديدة مباشرة
            const updatedTables = await call<TableWithOrder[]>('tables.listWithActiveOrders', {});
            const target = updatedTables.find((t) => t.id === newTableId);
            if (target) {
              await openTable(target);
            } else {
              backToTables();
            }
          }}
        />
      )}

      {/* نافذة الدفع */}
      {paying && (
        <PayModal
          total={totals.totalMinor}
          deliveryFee={deliveryFeeMinor}
          orderDetailsValid={deliveryDetailsValid}
          hasPendingKitchenItems={hasPendingKitchenItems}
          methods={settings.enabled_payment_methods.split(',').map((method) => method.trim()).filter(Boolean)}
          onClose={() => setPaying(false)}
          onPrint={async (isKitchen) => {
            const serviceType = !user.isTakeawayOnly && activeTable ? 'DINE_IN' : 'TAKEAWAY';
            const tableId = !user.isTakeawayOnly && activeTable ? activeTable.id : null;
            if (tableId) {
              await saveCurrentTableOrder(tableId, cart, orderNote, appliedPromoCode);
            }
            try {
              return await call<{ ok: boolean; reason?: string }>('orders.previewPrint', {
                serviceType,
                tableId,
                printSessionId,
                items: cart.map((l) => ({ productId: l.p.id, quantity: l.qty })),
                takeawayType: user.isTakeawayOnly ? takeawayType : undefined,
                deliveryDriverName: user.isTakeawayOnly ? deliveryDriverName : undefined,
                deliveryAddress: user.isTakeawayOnly ? deliveryAddress : undefined,
                customerName: user.isTakeawayOnly ? customerName : undefined,
                customerPhone: user.isTakeawayOnly ? customerPhone : undefined,
                deliveryFeeMinor: user.isTakeawayOnly && takeawayType === 'DELIVERY' ? enteredDeliveryFeeMinor ?? 0 : undefined,
                promoCode: appliedPromoCode,
                note: orderNote || null,
                isKitchen,
              });
            } finally {
              if (isKitchen) {
                try {
                  const state = await call<Record<number, number>>('orders.kitchenPrintState', {
                    serviceType,
                    tableId,
                    printSessionId,
                  });
                  setKitchenPrinted(state ?? {});
                } catch { /* ignore */ }
              }
            }
          }}
          onPay={async (payments) => {
            let r: ReceiptData;
            if (activeDraftId != null) {
              await saveTakeawayDraft(activeDraftStatus ?? 'HELD');
              r = await call<ReceiptData>('orders.completeTakeawayDraft', { id: activeDraftId, payment: payments });
            } else {
              r = await call<ReceiptData>('orders.complete', {
                serviceType: !user.isTakeawayOnly && activeTable ? 'DINE_IN' : 'TAKEAWAY',
                tableId: !user.isTakeawayOnly && activeTable ? activeTable.id : null,
                printSessionId,
                note: orderNote || null,
                takeawayType: user.isTakeawayOnly ? takeawayType : undefined,
                deliveryDriverName: user.isTakeawayOnly ? deliveryDriverName : undefined,
                deliveryAddress: user.isTakeawayOnly ? deliveryAddress : undefined,
                customerName: user.isTakeawayOnly ? customerName : undefined,
                customerPhone: user.isTakeawayOnly ? customerPhone : undefined,
                deliveryFeeMinor: user.isTakeawayOnly && takeawayType === 'DELIVERY' ? enteredDeliveryFeeMinor ?? 0 : undefined,
                promoCode: appliedPromoCode,
                payment: payments,
                items: cart.map((l) => ({ productId: l.p.id, quantity: l.qty })),
              });
            }
            setPaying(false);
            setActiveDraftId(null);
            setActiveDraftStatus(null);
            setCart([]);
            setPromoCode('');
            setAppliedPromoCode(null);
            setOrderNote('');
            setTakeawayType('PICKUP');
            setDeliveryDriverName('');
            setDeliveryAddress('');
            setCustomerName('');
            setCustomerPhone('');
            setDeliveryFeeText('');
            setDone(r);
            takeawayDrafts.reload();
            products.reload();
            tables.reload();
            refreshShift();
          }}
        />
      )}

      {/* نافذة تم الطلب وطباعة الإيصال */}
      {done && (
        <Modal
          title="تم الدفع بنجاح ✓"
          onClose={closeReceipt}
          footer={
            <>
              <button className="btn primary" autoFocus onClick={closeReceipt}>الرجوع للطاولات</button>
              <button className="btn" onClick={() => printOrder(done.order.id, toast)}>طباعة الإيصال</button>
            </>
          }
        >
          <ReceiptView r={done} />
        </Modal>
      )}
      {draftsOpen && (
        <Modal title="الطلبات المعلقة" onClose={() => setDraftsOpen(false)}>
          {takeawayDrafts.data?.length ? <div style={{ display: 'grid', gap: 8 }}>
            {takeawayDrafts.data.map((draft) => <div key={draft.id} className="btn"
              style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', textAlign: 'start', padding: 12 }}>
              <button className="btn" style={{ flex: 1, border: 0, background: 'transparent', padding: 0, textAlign: 'start' }}
                onClick={() => void openTakeawayDraft(draft.id)}>
                <span>
                  <b>{draft.takeawayType === 'DELIVERY' ? `ديليفاري — ${draft.customerName || 'عميل'}` : 'استلام من الكافيه'}</b>
                  {draft.deliveryAddress && <span className="muted small" style={{ display: 'block' }}>{draft.deliveryAddress}</span>}
                  <span className="muted small" style={{ display: 'block' }}>{draft.itemCount} قطعة · {draft.cashier}</span>
                </span>
              </button>
              <span className={`badge ${draft.status === 'OUT_FOR_DELIVERY' ? 'warn' : 'ok'}`}>
                {draft.status === 'OUT_FOR_DELIVERY' ? 'خرج للتوصيل' : 'معلق'}
              </span>
              <button className="btn danger sm" title="إزالة الطلب المعلق" onClick={() => void deleteTakeawayDraft(draft.id)}>
                <Trash2 size={15} />
                إزالة
              </button>
            </div>)}
          </div> : <p className="muted">لا توجد طلبات معلقة.</p>}
        </Modal>
      )}
    </div>
  );
}

// ----------------------------------------------------
// نافذة نقل الطلب من طاولة إلى أخرى
// ----------------------------------------------------
function TransferModal({
  currentTable,
  floors,
  onClose,
  onTransferred,
}: {
  currentTable: TableWithOrder;
  floors: Floor[];
  onClose: () => void;
  onTransferred: (newTableId: number) => void;
}) {
  const { money } = useApp();
  const [selectedFloor, setSelectedFloor] = useState<number | null>(null);
  const [targetId, setTargetId] = useState<number | null>(null);
  const [merge, setMerge] = useState(false);
  const { busy, error, run, setError } = useAction();

  const allTables = useLoad(() => call<TableWithOrder[]>('tables.listWithActiveOrders', {}), []);

  const availableTargets = useMemo(() => {
    return (allTables.data ?? []).filter((t) => t.id !== currentTable.id && (selectedFloor == null || t.floorId === selectedFloor));
  }, [allTables.data, currentTable.id, selectedFloor]);

  const selectedTarget = useMemo(() => {
    return (allTables.data ?? []).find((t) => t.id === targetId);
  }, [allTables.data, targetId]);

  const doTransfer = () => {
    if (!targetId) return setError('اختر الطاولة المراد النقل إليها أولاً');
    run(async () => {
      await call('tableOrders.transfer', {
        fromTableId: currentTable.id,
        toTableId: targetId,
        merge,
      });
      onTransferred(targetId);
    });
  };

  return (
    <Modal
      title={`نقل الطلب من «${currentTable.tableName}»`}
      onClose={onClose}
      footer={
        <div className="row" style={{ width: '100%', justifyContent: 'space-between' }}>
          <button className="btn primary" disabled={busy || !targetId} onClick={doTransfer}>
            تأكيد نقل الطلب
          </button>
          <button className="btn" onClick={onClose}>إلغاء</button>
        </div>
      }
    >
      <ErrorBox msg={error} />
      <p className="muted small" style={{ marginBottom: 14 }}>
        اختر الطاولة البديلة لنقل الزبائن وحسابهم إليها مباشرة.
      </p>

      <div className="row" style={{ marginBottom: 12 }}>
        <select
          className="input sm"
          style={{ width: '100%' }}
          value={selectedFloor ?? ''}
          onChange={(e) => setSelectedFloor(e.target.value ? Number(e.target.value) : null)}
        >
          <option value="">جميع الصالات والطوابق</option>
          {floors.map((f) => (
            <option key={f.id} value={f.id}>{f.name}</option>
          ))}
        </select>
      </div>

      <div style={{ maxHeight: 260, overflowY: 'auto', display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(130px, 1fr))', gap: 8, padding: 2 }}>
        {availableTargets.map((t) => {
          const isBusy = t.activeOrder != null;
          const isChosen = targetId === t.id;
          return (
            <button
              key={t.id}
              type="button"
              className="btn"
              style={{
                height: 70,
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'center',
                alignItems: 'center',
                gap: 2,
                border: isChosen ? '2px solid var(--gold-d)' : undefined,
                background: isChosen ? '#f2f2f2' : undefined,
              }}
              onClick={() => {
                setTargetId(t.id);
                if (!isBusy) setMerge(false);
              }}
            >
              <b>{t.tableName}</b>
              <small className={isBusy ? 'badge warn' : 'badge ok'} style={{ fontSize: 10, padding: '1px 6px' }}>
                {isBusy ? `مشغولة (${money(t.activeOrder?.totalMinor)})` : 'متاحة (فارغة)'}
              </small>
            </button>
          );
        })}
      </div>

      {selectedTarget?.activeOrder && (
        <div style={{ marginTop: 14, padding: 12, background: '#f5f5f5', border: '1px solid #d9d9d9', borderRadius: 8 }}>
          <p style={{ margin: '0 0 6px', fontWeight: 600, color: '#1a1a1a' }}>
            تنبيه: طاولة «{selectedTarget.tableName}» مشغولة بطلب آخر ({money(selectedTarget.activeOrder.totalMinor)}).
          </p>
          <label className="row" style={{ cursor: 'pointer', fontSize: 14 }}>
            <input
              type="checkbox"
              checked={merge}
              onChange={(e) => setMerge(e.target.checked)}
            />
            <b>دمج أصناف الطلبين معاً على طاولة {selectedTarget.tableName}</b>
          </label>
        </div>
      )}
    </Modal>
  );
}

function OpenShiftGate({ onOpened, go }: { onOpened: () => void; go: () => void }) {
  const [cash, setCash] = useState('0');
  const { busy, error, run } = useAction();
  const { toast } = useApp();
  return (
    <div className="gate">
      <form className="card" onSubmit={(e) => {
        e.preventDefault();
        const m = toMinor(cash);
        if (m == null) return toast('أدخل مبلغًا صحيحًا', 'bad');
        run(async () => {
          await call('shifts.open', { openingCashMinor: m });
          onOpened();
          toast('تم فتح الوردية', 'ok');
        });
      }}>
        <h2>افتح الوردية للبدء بالبيع</h2>
        <p className="muted small">أدخل النقدية الموجودة في الدرج الآن. تُستخدم لحساب الفرق عند الإغلاق.</p>
        <ErrorBox msg={error} />
        <Field label="نقدية بداية الوردية">
          <input className="input num" inputMode="decimal" value={cash} onChange={(e) => setCash(e.target.value)} autoFocus />
        </Field>
        <div className="row">
          <button className="btn primary" disabled={busy}>فتح الوردية</button>
          <button type="button" className="btn" onClick={go}>صفحة الوردية</button>
        </div>
      </form>
    </div>
  );
}

function PayModal({ total, deliveryFee, methods, orderDetailsValid, hasPendingKitchenItems, onClose, onPrint, onPay }: {
  total: number;
  deliveryFee: number;
  methods: string[];
  orderDetailsValid: boolean;
  hasPendingKitchenItems: boolean;
  onClose: () => void;
  onPrint: (isKitchen: boolean) => Promise<{ ok: boolean; reason?: string }>;
  onPay: (payments: { method: string; amountMinor: number; reference: null }[]) => Promise<void>;
}) {
  const { money, toast } = useApp();
  const normalizedMethods = [...new Set(methods.filter((method) => ['CASH', 'CARD', 'WALLET', 'OTHER'].includes(method)))];
  const defaultMethod = normalizedMethods[0] ?? 'CASH';
  const [selectedMethods, setSelectedMethods] = useState<string[]>(normalizedMethods[0] ? [normalizedMethods[0]] : []);
  const [amounts, setAmounts] = useState<Record<string, string>>(() => ({
    [defaultMethod]: toPounds(total),
  }));
  const [given, setGiven] = useState('');
  const { busy, error, run } = useAction();
  const givenMinor = toMinor(given);
  const allocations = selectedMethods.map((method) => ({ method, amountMinor: toMinor(amounts[method] ?? '') ?? 0 }));
  const allocated = allocations.reduce((sum, entry) => sum + entry.amountMinor, 0);
  const remaining = total - allocated;
  const cashAmount = allocations.find((entry) => entry.method === 'CASH')?.amountMinor ?? 0;
  const change = givenMinor != null ? givenMinor - cashAmount : null;
  const quick = [cashAmount, ...[5000, 10000, 20000, 50000].filter((x) => x > cashAmount)].filter((x) => x > 0).slice(0, 4);
  const validAmounts = normalizedMethods.length > 0 && (total === 0
    ? allocations.length === 1 && allocations[0].amountMinor === 0
    : allocations.length > 0 && allocations.every((entry) => entry.amountMinor > 0) && allocated === total);
  const hasEmptyAmount = total > 0 && allocations.some((entry) => entry.amountMinor <= 0);
  return (
    <Modal title={`الدفع للكافيه — ${money(total)}`} onClose={onClose} footer={
      <>
        <button
          className="btn"
          disabled={busy || !orderDetailsValid}
          onClick={() => run(async () => {
            const r = await onPrint(false);
            if (!r.ok) throw new Error(r.reason || 'فشلت طباعة المعاينة');
            toast('تم إرسال فاتورة المعاينة للطباعة', 'ok');
          })}
        >
          طباعة قبل الدفع
        </button>
        <button
          className="btn"
          disabled={busy || !orderDetailsValid || !hasPendingKitchenItems}
          onClick={() => run(async () => {
            const r = await onPrint(true);
            if (!r.ok) throw new Error(r.reason || 'فشلت طباعة ورقة الشيف');
            toast('تم إرسال ورقة الشيف للطباعة', 'ok');
          })}
        >
          {hasPendingKitchenItems ? 'طباعة ورقة الشيف' : 'تمت طباعة الشيف ✓'}
        </button>
        <button
          className="btn primary lg"
          disabled={busy || !orderDetailsValid || !validAmounts || (cashAmount > 0 && givenMinor != null && givenMinor < cashAmount)}
          onClick={() => run(async () => {
            await onPay(allocations.map(({ method, amountMinor }) => ({ method, amountMinor, reference: null })));
          })}
        >
          تأكيد الدفع
        </button>
        <button className="btn" onClick={onClose}>رجوع</button>
      </>
    }>
      <ErrorBox msg={error} />
      {!normalizedMethods.length && <div className="err" role="alert">لا توجد وسائل دفع مفعلة في إعدادات النظام.</div>}
      {deliveryFee > 0 && <p className="muted">رسوم التوصيل {money(deliveryFee)} تُدفع للسائق منفصلة ولا تدخل في الدفع أو درج الكافيه.</p>}
      <div className="methods">
        {normalizedMethods.map((m) => (
          <button
            key={m}
            className={`method ${selectedMethods.includes(m) ? 'on' : ''}`}
            aria-pressed={selectedMethods.includes(m)}
            onClick={() => setSelectedMethods((current) => current.includes(m)
              ? current.length > 1 ? current.filter((method) => method !== m) : current
              : [...current, m])}
          >
            {PAYMENT_LABELS[m]}
          </button>
        ))}
      </div>
      {allocations.map(({ method, amountMinor }) => (
        <Field key={method} label={`المبلغ عبر ${PAYMENT_LABELS[method] ?? method}`}>
          <input
            className="input num"
            inputMode="decimal"
            value={amounts[method] ?? ''}
            onChange={(e) => setAmounts((current) => ({ ...current, [method]: e.target.value }))}
          />
          {method === 'CASH' && (
            <>
              <span className="muted small">المبلغ المستلم نقدًا (اختياري لحساب الباقي)</span>
              <input className="input num" inputMode="decimal" value={given} onChange={(e) => setGiven(e.target.value)} />
              <div className="quick">
                {quick.map((a) => (
                  <button key={a} className="btn sm" onClick={() => setGiven(toPounds(a))}>{toPounds(a)}</button>
                ))}
              </div>
              {change != null && (
                <p style={{ fontSize: 22, fontWeight: 700, color: change < 0 ? 'var(--bad)' : 'var(--ok)' }}>
                  {change < 0 ? `ناقص ${money(-change)}` : `الباقي ${money(change)}`}
                </p>
              )}
            </>
          )}
        </Field>
      ))}
      <p className="payment-remaining" style={{ color: remaining === 0 ? 'var(--ok)' : 'var(--bad)' }}>
        {hasEmptyAmount ? 'أدخل مبلغًا أكبر من صفر لكل وسيلة دفع محددة' : remaining === 0 ? 'تم توزيع كامل المبلغ' : remaining > 0 ? `المتبقي للتوزيع: ${money(remaining)}` : `زيادة عن المطلوب: ${money(-remaining)}`}
      </p>
    </Modal>
  );
}
