import { all, get, run, type DB } from '../db/connection';
import { AppError, nowIso } from '../util';
import { percentOf, round3 } from '../../shared/calc';
import type { Ctx } from './ctx';
import { audit } from './audit';

export type PromotionType = 'BUNDLE' | 'THRESHOLD_QTY' | 'THRESHOLD_AMOUNT' | 'FREE_ITEM';

export interface PromotionInput {
  id?: number;
  name: string;
  code: string | null;
  type: PromotionType;
  productIds: number[];
  minQuantity: number | null;
  minAmountMinor: number | null;
  bundlePriceMinor: number | null;
  weekday?: number | null;
  discountType: 'FIXED' | 'PERCENT' | null;
  discountValue: number | null;
  rewardProductId: number | null;
  rewardQuantity: number | null;
  usageLimit: number | null;
  isActive: boolean;
}

export interface PromotionEvaluation {
  promotionId: number;
  promotionName: string;
  promoCode: string | null;
  promotionType: PromotionType;
  subtotalMinor: number;
  discountMinor: number;
  discountType: 'FIXED' | 'PERCENT';
  discountValue: number;
  reward: { productId: number; productName: string; unitPriceMinor: number; quantity: number } | null;
  rewards: { productId: number; productName: string; unitPriceMinor: number; quantity: number }[];
}

export function listPromotions({ db }: Ctx) {
  return all(db, `SELECT p.*, (SELECT GROUP_CONCAT(name, '، ') FROM products
                  WHERE id IN (SELECT value FROM json_each(p.product_ids_json))) AS product_names,
                  r.name AS reward_product_name,
                  (SELECT COUNT(*) FROM orders o WHERE o.promo_code=p.code COLLATE NOCASE) AS used_count
                  FROM promotions p LEFT JOIN products r ON r.id=p.reward_product_id ORDER BY p.id DESC`);
}

export function savePromotion({ db, user }: Ctx, input: PromotionInput) {
  validatePromotion(db, input);
  const now = nowIso();
  const fields = [
    input.name.trim(), input.code?.trim().toUpperCase() || null, input.type, JSON.stringify(input.productIds),
    input.minQuantity, input.minAmountMinor, input.bundlePriceMinor, input.discountType, input.discountValue,
    input.rewardProductId, input.rewardQuantity, input.usageLimit ?? null, input.isActive ? 1 : 0,
    input.weekday ?? null, now,
  ];
  try {
    if (input.id) {
      run(db, `UPDATE promotions SET name=?,code=?,promotion_type=?,product_ids_json=?,min_quantity=?,
        min_amount_minor=?,bundle_price_minor=?,discount_type=?,discount_value=?,reward_product_id=?,
        reward_quantity=?,usage_limit=?,is_active=?,weekday=?,updated_at=? WHERE id=?`, ...fields, input.id);
      if (!get(db, 'SELECT id FROM promotions WHERE id=?', input.id)) throw new AppError('NOT_FOUND', 'العرض غير موجود');
      audit(db, user.id, 'PROMOTION_UPDATED', 'promotion', input.id, { name: input.name, type: input.type, code: input.code, usageLimit: input.usageLimit ?? null, weekday: input.weekday ?? null });
      return { id: input.id };
    }
    const result = run(db, `INSERT INTO promotions(name,code,promotion_type,product_ids_json,min_quantity,min_amount_minor,
      bundle_price_minor,discount_type,discount_value,reward_product_id,reward_quantity,usage_limit,is_active,weekday,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, ...fields.slice(0, 14), now, now);
    audit(db, user.id, 'PROMOTION_CREATED', 'promotion', result.id, { name: input.name, type: input.type, code: input.code, usageLimit: input.usageLimit ?? null, weekday: input.weekday ?? null });
    return result;
  } catch (e) {
    if (String((e as Error)?.message ?? e).includes('UNIQUE'))
      throw new AppError('DUPLICATE', 'كود العرض مستخدم بالفعل');
    throw e;
  }
}

function validatePromotion(db: DB, input: PromotionInput) {
  if (!input.name.trim()) throw new AppError('PROMOTION_INVALID', 'اسم العرض مطلوب');
  if (input.code && !/^[A-Z0-9_-]{3,30}$/i.test(input.code.trim()))
    throw new AppError('PROMOTION_INVALID', 'كود العرض يجب أن يكون من 3 إلى 30 حرفًا أو رقمًا');
  if (input.usageLimit != null && (!input.code?.trim() || !Number.isInteger(input.usageLimit) || input.usageLimit < 1))
    throw new AppError('PROMOTION_INVALID', 'حد الاستخدام يجب أن يكون عددًا صحيحًا موجبًا مع كود برومو');
  if (input.weekday != null && (!Number.isInteger(input.weekday) || input.weekday < 0 || input.weekday > 6))
    throw new AppError('PROMOTION_INVALID', 'اختر يومًا صحيحًا لتطبيق العرض');
  if (new Set(input.productIds).size !== input.productIds.length)
    throw new AppError('PROMOTION_INVALID', 'لا يمكن تكرار المنتج في العرض');
  for (const id of input.productIds)
    if (!get(db, 'SELECT id FROM products WHERE id=? AND is_active=1', id))
      throw new AppError('PRODUCT_UNAVAILABLE', 'اختر منتجات نشطة فقط');

  if (input.type === 'BUNDLE' && (input.productIds.length < 1 || input.productIds.length > 10 ||
      input.bundlePriceMinor == null || input.bundlePriceMinor < 0))
    throw new AppError('PROMOTION_INVALID', 'عرض الباقة يحتاج من منتج إلى 10 منتجات وسعرًا للباقة');
  if (input.type === 'THRESHOLD_QTY' && (!input.minQuantity || input.minQuantity < 1 ||
      !input.discountType || !input.discountValue || input.discountValue < 1))
    throw new AppError('PROMOTION_INVALID', 'حدد أقل كمية ونوع وقيمة الخصم');
  if (input.type === 'THRESHOLD_AMOUNT' && (!input.minAmountMinor || input.minAmountMinor < 1 ||
      !input.discountType || !input.discountValue || input.discountValue < 1))
    throw new AppError('PROMOTION_INVALID', 'حدد أقل مبلغ ونوع وقيمة الخصم');
  if ((input.type === 'THRESHOLD_QTY' || input.type === 'THRESHOLD_AMOUNT') &&
      input.discountType === 'PERCENT' && input.discountValue! > 100)
    throw new AppError('PROMOTION_INVALID', 'نسبة الخصم لا يمكن أن تتجاوز 100%');
  if (input.type === 'FREE_ITEM' && (input.productIds.length < 1 || input.rewardProductId == null ||
      !input.rewardQuantity || input.rewardQuantity < 1 || round3(input.rewardQuantity) !== input.rewardQuantity))
    throw new AppError('PROMOTION_INVALID', 'حدد المنتجات المطلوبة والمنتج المجاني وكميته');
  if (input.rewardProductId != null && !get(db, 'SELECT id FROM products WHERE id=? AND is_active=1', input.rewardProductId))
    throw new AppError('PRODUCT_UNAVAILABLE', 'المنتج المجاني غير متاح');
}

function promoMatches(
  p: any,
  quantities: Map<number, number>,
  quantityTotal: number,
  subtotalMinor: number,
  products: Map<number, any>,
) {
  const productIds = JSON.parse(p.product_ids_json) as number[];
  const groupedCount = productIds.length
    ? Math.min(...productIds.map((id) => Math.floor(quantities.get(id) ?? 0)))
    : 0;
  if (p.promotion_type === 'BUNDLE') return groupedCount > 0;
  if (p.promotion_type === 'FREE_ITEM') return groupedCount > 0;
  if (p.promotion_type === 'THRESHOLD_QTY') {
    const selectedQuantity = productIds.length
      ? productIds.reduce((sum, id) => sum + (quantities.get(id) ?? 0), 0)
      : quantityTotal;
    return selectedQuantity >= p.min_quantity;
  }
  const selectedSubtotal = productIds.length
    ? productIds.reduce((sum, id) => sum + Math.round((products.get(id)?.price_minor ?? 0) * (quantities.get(id) ?? 0)), 0)
    : subtotalMinor;
  return selectedSubtotal >= p.min_amount_minor;
}

export function evaluatePromotion(db: DB, items: { productId: number; quantity: number }[], code?: string | null): PromotionEvaluation | null {
  const quantities = new Map<number, number>();
  const products = new Map<number, any>();
  for (const item of items) {
    const product = get(db, 'SELECT id,name,price_minor,is_active FROM products WHERE id=?', item.productId);
    if (!product || !product.is_active) throw new AppError('PRODUCT_UNAVAILABLE', 'يوجد منتج غير متاح للبيع');
    quantities.set(item.productId, (quantities.get(item.productId) ?? 0) + round3(item.quantity));
    products.set(item.productId, product);
  }
  const subtotalMinor = items.reduce((sum, item) =>
    sum + Math.round(products.get(item.productId).price_minor * round3(item.quantity)), 0);
  const quantityTotal = [...quantities.values()].reduce((sum, quantity) => sum + quantity, 0);
  const offers = code?.trim()
    ? all(db, 'SELECT * FROM promotions WHERE is_active=1 AND code=? COLLATE NOCASE', code.trim())
    : all(db, 'SELECT * FROM promotions WHERE is_active=1 AND code IS NULL ORDER BY id');
  if (code?.trim() && !offers.length) throw new AppError('PROMO_CODE_INVALID', 'كود العرض غير صحيح أو غير نشط');
  if (code?.trim() && offers[0].usage_limit != null) {
    const used = get<{ count: number }>(db,
      'SELECT COUNT(*) AS count FROM orders WHERE promo_code=? COLLATE NOCASE', offers[0].code)!.count;
    if (used >= offers[0].usage_limit)
      throw new AppError('PROMO_CODE_EXHAUSTED', 'تم استنفاد عدد مرات استخدام كود العرض');
  }

  const weekday = new Date().getDay();
  const eligible = offers.filter((p) => (p.weekday == null || p.weekday === weekday) &&
    promoMatches(p, quantities, quantityTotal, subtotalMinor, products)).map((p): PromotionEvaluation | null => {
    const ids = JSON.parse(p.product_ids_json) as number[];
    const groups = ids.length ? Math.min(...ids.map((id) => Math.floor(quantities.get(id) ?? 0))) : 0;
    let reward: PromotionEvaluation['reward'] = null;
    let discountMinor = 0;
    let adjustedSubtotal = subtotalMinor;
    if (p.promotion_type === 'BUNDLE') {
      const regularPrice = ids.reduce((sum, id) => sum + products.get(id).price_minor, 0);
      discountMinor = Math.max(0, (regularPrice - p.bundle_price_minor) * groups);
    } else if (p.promotion_type === 'FREE_ITEM') {
      const gift = get(db, 'SELECT id,name,price_minor,is_active FROM products WHERE id=?', p.reward_product_id);
      if (!gift || !gift.is_active) return null;
      const quantity = p.reward_quantity * groups;
      const giftValue = Math.round(gift.price_minor * quantity);
      adjustedSubtotal += giftValue;
      discountMinor = giftValue;
      reward = { productId: gift.id, productName: gift.name, unitPriceMinor: gift.price_minor, quantity };
    } else {
      const selectedSubtotal = ids.length
        ? ids.reduce((sum, id) => sum + Math.round((products.get(id)?.price_minor ?? 0) * (quantities.get(id) ?? 0)), 0)
        : subtotalMinor;
      discountMinor = p.discount_type === 'PERCENT'
        ? percentOf(selectedSubtotal, p.discount_value)
        : Math.min(selectedSubtotal, p.discount_value);
    }
    if (discountMinor <= 0) return null;
    return {
      promotionId: p.id, promotionName: p.name, promoCode: p.code, promotionType: p.promotion_type,
      subtotalMinor: adjustedSubtotal, discountMinor, discountType: 'FIXED' as const,
      discountValue: discountMinor, reward, rewards: reward ? [reward] : [],
    };
  }).filter((p): p is PromotionEvaluation => p !== null);
  if (!eligible.length) {
    if (code?.trim()) throw new AppError('PROMO_NOT_ELIGIBLE', 'الطلب لا يحقق شروط هذا العرض');
    return null;
  }
  eligible.sort((a, b) => a.promotionId - b.promotionId);
  const combinedSubtotal = Math.max(subtotalMinor, ...eligible.map((p) => p.subtotalMinor));
  const combinedDiscount = Math.min(
    combinedSubtotal,
    eligible.reduce((sum, p) => sum + p.discountMinor, 0),
  );
  const rewards = eligible.flatMap((p) => p.rewards);
  const mergedRewards = new Map<number, typeof rewards[number]>();
  for (const reward of rewards) {
    const existing = mergedRewards.get(reward.productId);
    if (existing) existing.quantity = round3(existing.quantity + reward.quantity);
    else mergedRewards.set(reward.productId, { ...reward });
  }
  const combinedRewards = [...mergedRewards.values()];
  const first = eligible[0];
  return {
    ...first,
    promotionId: eligible.length === 1 ? first.promotionId : 0,
    promotionName: eligible.length === 1 ? first.promotionName : eligible.map((p) => p.promotionName).join(' + '),
    promoCode: eligible.length === 1 ? first.promoCode : null,
    subtotalMinor: combinedSubtotal,
    discountMinor: combinedDiscount,
    discountValue: combinedDiscount,
    reward: combinedRewards[0] ?? null,
    rewards: combinedRewards,
  };
}

export function evaluateForOrder({ db }: Ctx, input: { items: { productId: number; quantity: number }[]; code?: string | null }) {
  return evaluatePromotion(db, input.items, input.code);
}
