import {
  BASIS_POINTS_SCALE,
  addCents,
  assertNonNegativeInt,
  assertPositiveInt,
  clampCents,
  multiplyCents,
  percentOfCents,
  subtractCents,
} from './money.js';
import type {
  CalculatedLine,
  CartCalculationInput,
  CartCalculationResult,
  CartLineInput,
  CatalogPromotion,
  PromotionScope,
  SaleLinePayload,
} from './types.js';

export function allocateProportionally(total: number, weights: number[]): number[] {
  assertNonNegativeInt(total, 'total');
  weights.forEach((weight, index) => assertNonNegativeInt(weight, `weights[${index}]`));

  const weightTotal = addCents(...weights);
  if (total === 0 || weightTotal === 0) {
    if (total > 0) throw new RangeError('Cannot allocate a positive total across zero weights');
    return weights.map(() => 0);
  }

  const bigTotal = BigInt(total);
  const bigWeightTotal = BigInt(weightTotal);
  const allocations = weights.map((weight) =>
    Number((bigTotal * BigInt(weight)) / bigWeightTotal),
  );
  const remainder = total - addCents(...allocations);
  const byLargestRemainder = weights
    .map((weight, index) => ({
      index,
      remainder: (bigTotal * BigInt(weight)) % bigWeightTotal,
    }))
    .sort((a, b) =>
      a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1,
    );

  for (let i = 0; i < remainder; i += 1) {
    allocations[byLargestRemainder[i]!.index] += 1;
  }
  return allocations;
}

export function mergeSaleItems(items: SaleLinePayload[]):
  | { ok: true; items: SaleLinePayload[] }
  | { ok: false; error: string } {
  const merged = new Map<number, SaleLinePayload>();

  for (const item of items) {
    const current = merged.get(item.variantId);
    if (!current) {
      merged.set(item.variantId, { ...item });
      continue;
    }

    if (
      current.skuSnapshot !== item.skuSnapshot ||
      current.nameSnapshot !== item.nameSnapshot ||
      current.sizeSnapshot !== item.sizeSnapshot ||
      current.colorSnapshot !== item.colorSnapshot ||
      current.unitPriceCents !== item.unitPriceCents ||
      (current.promotionId ?? null) !== (item.promotionId ?? null)
    ) {
      return {
        ok: false,
        error: `Variant ${item.variantId} has conflicting sale-line details`,
      };
    }

    current.qty = addCents(current.qty, item.qty);
    current.lineDiscountCents = addCents(current.lineDiscountCents, item.lineDiscountCents);
    current.lineTotalCents = addCents(current.lineTotalCents, item.lineTotalCents);
  }

  return { ok: true, items: [...merged.values()] };
}

export function priceCart(
  lines: Array<{ unitPriceCents: number; qty: number; lineDiscountCents?: number }>,
  discount: { type: 'none' } | { type: 'percent' | 'fixed'; value: number },
  taxRateBp: number,
): {
  subtotalCents: number;
  discountCents: number;
  taxCents: number;
  totalCents: number;
  lineTotalsCents: number[];
} {
  const result = calculateCartTotals({
    lines: lines.map((line, index) => ({
      variantId: index + 1,
      qty: line.qty,
      unitPriceCents: line.unitPriceCents,
      explicitLineDiscountCents: line.lineDiscountCents,
    })),
    discount: discount.type === 'none' ? { type: 'none', value: 0 } : discount,
    taxRateBp,
  });
  return {
    subtotalCents: result.subtotalCents,
    discountCents: result.discountCents,
    taxCents: result.taxCents,
    totalCents: result.totalCents,
    lineTotalsCents: result.lines.map((line) => line.lineTotalCents),
  };
}

export function expectedRefundCents(params: {
  paidCents: number;
  qty: number;
  qtyAlreadyReturned: number;
  returningQty: number;
  refundedSoFarCents: number;
}): number {
  const { paidCents, qty, qtyAlreadyReturned, returningQty, refundedSoFarCents } = params;
  assertNonNegativeInt(paidCents, 'paidCents');
  assertPositiveInt(qty, 'qty');
  assertNonNegativeInt(qtyAlreadyReturned, 'qtyAlreadyReturned');
  assertPositiveInt(returningQty, 'returningQty');
  assertNonNegativeInt(refundedSoFarCents, 'refundedSoFarCents');
  if (qtyAlreadyReturned > qty || returningQty > qty - qtyAlreadyReturned) {
    throw new RangeError('Returned quantity cannot exceed the original quantity');
  }
  if (refundedSoFarCents > paidCents) {
    throw new RangeError('Refunded amount cannot exceed the amount originally paid');
  }

  const cumulativeQty = BigInt(qtyAlreadyReturned) + BigInt(returningQty);
  const numerator = BigInt(paidCents) * cumulativeQty;
  const denominator = BigInt(qty);
  const expectedCumulative = Number((2n * numerator + denominator) / (2n * denominator));
  return clampCents(expectedCumulative - refundedSoFarCents, 0, paidCents - refundedSoFarCents);
}

export function isPromotionActiveAt(
  promo: Pick<CatalogPromotion, 'isActive' | 'startsAt' | 'endsAt'>,
  now: Date = new Date(),
): boolean {
  if (!promo.isActive) return false;
  const nowMs = now.getTime();
  if (promo.startsAt && nowMs < new Date(promo.startsAt).getTime()) return false;
  if (promo.endsAt && nowMs > new Date(promo.endsAt).getTime()) return false;
  return true;
}

function matchesScope(scope: PromotionScope, line: CartLineInput): boolean {
  const { variantIds, productIds, categoryIds } = scope;
  const hasAnyScope =
    (variantIds && variantIds.length > 0) ||
    (productIds && productIds.length > 0) ||
    (categoryIds && categoryIds.length > 0);

  if (!hasAnyScope) return true;
  if (variantIds?.includes(line.variantId)) return true;
  if (line.productId !== undefined && productIds?.includes(line.productId)) return true;
  if (
    line.categoryId !== undefined &&
    line.categoryId !== null &&
    categoryIds?.includes(line.categoryId)
  ) {
    return true;
  }
  return false;
}

export function calculatePromotionDiscountForLine(
  line: CartLineInput,
  promo: CatalogPromotion,
): number {
  const grossCents = multiplyCents(line.unitPriceCents, line.qty);
  const rule = promo.ruleJson as Record<string, unknown>;
  const scope: PromotionScope = {
    variantIds: Array.isArray(rule.variantIds) ? (rule.variantIds as number[]) : undefined,
    productIds: Array.isArray(rule.productIds) ? (rule.productIds as number[]) : undefined,
    categoryIds: Array.isArray(rule.categoryIds) ? (rule.categoryIds as number[]) : undefined,
  };

  if (!matchesScope(scope, line)) return 0;

  switch (promo.type) {
    case 'percent': {
      const minQty = typeof rule.minQty === 'number' ? rule.minQty : 1;
      const discountBp = typeof rule.discountBp === 'number' ? rule.discountBp : 0;
      if (line.qty < minQty || discountBp <= 0) return 0;
      return clampCents(percentOfCents(grossCents, discountBp), 0, grossCents);
    }
    case 'fixed': {
      const minQty = typeof rule.minQty === 'number' ? rule.minQty : 1;
      const discountCents = typeof rule.discountCents === 'number' ? rule.discountCents : 0;
      if (line.qty < minQty || discountCents <= 0) return 0;
      return clampCents(discountCents, 0, grossCents);
    }
    case 'bogo': {
      const buyQty = typeof rule.buyQty === 'number' ? rule.buyQty : 1;
      const getQty = typeof rule.getQty === 'number' ? rule.getQty : 1;
      const discountBp =
        typeof rule.discountBp === 'number' ? rule.discountBp : BASIS_POINTS_SCALE;
      if (buyQty <= 0 || getQty <= 0 || discountBp <= 0) return 0;

      const groupSize = buyQty + getQty;
      const freeUnits = Math.floor(line.qty / groupSize) * getQty;
      if (freeUnits <= 0) return 0;

      const perUnitDiscount = percentOfCents(line.unitPriceCents, discountBp);
      return clampCents(freeUnits * perUnitDiscount, 0, grossCents);
    }
    case 'bundle': {
      const bundleQty = typeof rule.bundleQty === 'number' ? rule.bundleQty : 0;
      const bundlePriceCents =
        typeof rule.bundlePriceCents === 'number' ? rule.bundlePriceCents : 0;
      if (bundleQty <= 1 || bundlePriceCents < 0) return 0;

      const bundleCount = Math.floor(line.qty / bundleQty);
      if (bundleCount <= 0) return 0;

      const regularBundleCents = bundleQty * line.unitPriceCents;
      if (bundlePriceCents >= regularBundleCents) return 0;

      const discount = bundleCount * (regularBundleCents - bundlePriceCents);
      return clampCents(discount, 0, grossCents);
    }
    default:
      return 0;
  }
}

export function calculateCartTotals(input: CartCalculationInput): CartCalculationResult {
  const now = input.now ?? new Date();
  assertNonNegativeInt(input.taxRateBp, 'taxRateBp');
  if (input.taxRateBp > BASIS_POINTS_SCALE) {
    throw new RangeError(`taxRateBp must be <= ${BASIS_POINTS_SCALE}`);
  }

  const activePromotions = (input.promotions ?? []).filter((p) => isPromotionActiveAt(p, now));

  const calculatedLines: CalculatedLine[] = input.lines.map((line) => {
    const qty = assertPositiveInt(line.qty, 'line.qty');
    const unitPriceCents = assertNonNegativeInt(line.unitPriceCents, 'line.unitPriceCents');
    const grossCents = multiplyCents(unitPriceCents, qty);

    let lineDiscountCents = 0;
    let promotionId: number | null = line.promotionId ?? null;

    if (line.explicitLineDiscountCents !== undefined) {
      assertNonNegativeInt(line.explicitLineDiscountCents, 'explicitLineDiscountCents');
      lineDiscountCents = clampCents(line.explicitLineDiscountCents, 0, grossCents);
    } else if (activePromotions.length > 0) {
      for (const promo of activePromotions) {
        const candidate = calculatePromotionDiscountForLine(line, promo);
        if (candidate > lineDiscountCents) {
          lineDiscountCents = candidate;
          promotionId = promo.id;
        }
      }
    }

    const lineTotalCents = subtractCents(grossCents, lineDiscountCents);
    return {
      variantId: line.variantId,
      qty,
      unitPriceCents,
      grossCents,
      lineDiscountCents,
      promotionId,
      lineTotalCents,
    };
  });

  const subtotalCents = addCents(...calculatedLines.map((l) => l.lineTotalCents));

  const discountType = input.discount?.type ?? 'none';
  let discountValue = discountType === 'none' ? 0 : assertNonNegativeInt(input.discount?.value ?? 0, 'discount.value');

  let discountCents = 0;
  if (discountType === 'percent') {
    if (discountValue > BASIS_POINTS_SCALE) {
      throw new RangeError(`Percent discount basis points must be <= ${BASIS_POINTS_SCALE}`);
    }
    discountCents = percentOfCents(subtotalCents, discountValue);
  } else if (discountType === 'fixed') {
    discountCents = clampCents(discountValue, 0, subtotalCents);
  } else {
    discountValue = 0;
    discountCents = 0;
  }

  const taxableCents = subtractCents(subtotalCents, discountCents);
  const taxCents = percentOfCents(taxableCents, input.taxRateBp);
  const totalCents = addCents(taxableCents, taxCents);

  return {
    lines: calculatedLines,
    subtotalCents,
    discountType,
    discountValue,
    discountCents,
    taxableCents,
    taxRateBp: input.taxRateBp,
    taxCents,
    totalCents,
  };
}

export function calculateCashChange(totalCents: number, tenderedCents: number): number {
  assertNonNegativeInt(totalCents, 'totalCents');
  assertNonNegativeInt(tenderedCents, 'tenderedCents');
  if (tenderedCents < totalCents) {
    throw new RangeError(
      `Tendered amount (${tenderedCents}) cannot be less than total (${totalCents})`,
    );
  }
  return subtractCents(tenderedCents, totalCents);
}

/**
 * Computes the proportional refund in cents for returning `returnQty` of a receipt line,
 * accounting for any receipt-level discount and the tax rate originally charged.
 */
export function calculateProportionalRefundCents(params: {
  lineTotalCents: number;
  lineQty: number;
  returnQty: number;
  receiptSubtotalCents: number;
  receiptDiscountCents: number;
  taxRateBp: number;
}): number {
  const {
    lineTotalCents,
    lineQty,
    returnQty,
    receiptSubtotalCents,
    receiptDiscountCents,
    taxRateBp,
  } = params;

  assertNonNegativeInt(lineTotalCents, 'lineTotalCents');
  assertPositiveInt(lineQty, 'lineQty');
  assertPositiveInt(returnQty, 'returnQty');
  if (returnQty > lineQty) {
    throw new RangeError(`returnQty (${returnQty}) cannot exceed lineQty (${lineQty})`);
  }

  const grossReturnCents = Math.round((lineTotalCents * returnQty) / lineQty);
  const proportionalDiscountCents =
    receiptSubtotalCents > 0
      ? Math.round((grossReturnCents * receiptDiscountCents) / receiptSubtotalCents)
      : 0;
  const netReturnCents = clampCents(
    grossReturnCents - proportionalDiscountCents,
    0,
    grossReturnCents,
  );
  const taxCents = percentOfCents(netReturnCents, taxRateBp);
  return addCents(netReturnCents, taxCents);
}
