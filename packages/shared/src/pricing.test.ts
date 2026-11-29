import { describe, expect, it } from 'vitest';
import {
  formatCurrency,
  parseCurrencyToCents,
  percentOfCents,
} from './money.js';
import {
  allocateProportionally,
  calculateCartTotals,
  calculateCashChange,
  calculateProportionalRefundCents,
  expectedRefundCents,
  mergeSaleItems,
  priceCart,
} from './pricing.js';
import { SyncOpSchema, SyncRequestSchema, syncBatchRequestSchema } from './schemas.js';
import type { CatalogPromotion } from './types.js';

describe('money helpers', () => {
  it('computes basis-point percentages using integer math', () => {
    expect(percentOfCents(2500, 1000)).toBe(250);
    expect(percentOfCents(1999, 1000)).toBe(200);
    expect(percentOfCents(0, 1000)).toBe(0);
  });

  it('formats and parses currency cents accurately', () => {
    expect(formatCurrency(2500, 'AUD', 'en-AU')).toContain('25.00');
    expect(parseCurrencyToCents('$25.00')).toBe(2500);
    expect(parseCurrencyToCents(19.99)).toBe(1999);
  });
});

describe('pricing engine', () => {
  it('allocates proportional cents without losing the total', () => {
    expect(allocateProportionally(10, [1, 1, 1])).toEqual([4, 3, 3]);
    expect(allocateProportionally(7, [1, 2])).toEqual([2, 5]);
    expect(() => allocateProportionally(1, [0, 0])).toThrow();
  });

  it('prices cart lines after line discounts and reports each line total', () => {
    expect(
      priceCart(
        [{ unitPriceCents: 2500, qty: 2, lineDiscountCents: 500 }],
        { type: 'percent', value: 1000 },
        1000,
      ),
    ).toEqual({
      subtotalCents: 4500,
      discountCents: 450,
      taxCents: 405,
      totalCents: 4455,
      lineTotalsCents: [4500],
    });
  });

  it('merges compatible sale lines for the same variant', () => {
    const line = {
      variantId: 1,
      skuSnapshot: 'TEE-NV-L',
      nameSnapshot: 'Summer Tee',
      sizeSnapshot: 'L',
      colorSnapshot: 'Navy',
      qty: 1,
      unitPriceCents: 2500,
      lineDiscountCents: 0,
      lineTotalCents: 2500,
    };
    expect(mergeSaleItems([line, { ...line, lineDiscountCents: 2500, lineTotalCents: 0 }])).toEqual({
      ok: true,
      items: [{ ...line, qty: 2, lineDiscountCents: 2500, lineTotalCents: 2500 }],
    });
  });

  it('calculates incremental refunds without losing cents across partial returns', () => {
    const params = { paidCents: 100, qty: 3, qtyAlreadyReturned: 0, returningQty: 1, refundedSoFarCents: 0 };
    expect(expectedRefundCents(params)).toBe(33);
    expect(expectedRefundCents({ ...params, qtyAlreadyReturned: 1, refundedSoFarCents: 33 })).toBe(34);
    expect(expectedRefundCents({ ...params, qtyAlreadyReturned: 2, refundedSoFarCents: 67 })).toBe(33);
  });

  it('calculates cart totals with 10% GST and no discount', () => {
    const result = calculateCartTotals({
      lines: [
        { variantId: 1, qty: 2, unitPriceCents: 2500 },
        { variantId: 2, qty: 1, unitPriceCents: 5000 },
      ],
      taxRateBp: 1000,
    });

    expect(result.subtotalCents).toBe(10000);
    expect(result.discountCents).toBe(0);
    expect(result.taxableCents).toBe(10000);
    expect(result.taxCents).toBe(1000);
    expect(result.totalCents).toBe(11000);
  });

  it('applies percentage cart discount before GST', () => {
    const result = calculateCartTotals({
      lines: [{ variantId: 1, qty: 2, unitPriceCents: 2500 }],
      discount: { type: 'percent', value: 1000 }, // 10%
      taxRateBp: 1000, // 10% GST
    });

    expect(result.subtotalCents).toBe(5000);
    expect(result.discountCents).toBe(500);
    expect(result.taxableCents).toBe(4500);
    expect(result.taxCents).toBe(450);
    expect(result.totalCents).toBe(4950);
  });

  it('clamps fixed cart discount to subtotal', () => {
    const result = calculateCartTotals({
      lines: [{ variantId: 1, qty: 1, unitPriceCents: 2000 }],
      discount: { type: 'fixed', value: 5000 },
      taxRateBp: 1000,
    });

    expect(result.discountCents).toBe(2000);
    expect(result.taxableCents).toBe(0);
    expect(result.taxCents).toBe(0);
    expect(result.totalCents).toBe(0);
  });

  it('applies BOGO promotion automatically to matching items', () => {
    const now = new Date('2026-11-28T10:00:00Z');
    const promos: CatalogPromotion[] = [
      {
        id: 1,
        name: 'Buy 1 Get 1 Free Summer Tee',
        type: 'bogo',
        ruleJson: { buyQty: 1, getQty: 1, discountBp: 10000, productIds: [10] },
        startsAt: '2026-11-01T00:00:00Z',
        endsAt: '2026-12-31T23:59:59Z',
        storeId: null,
        isActive: true,
        updatedAt: '2026-11-01T00:00:00Z',
      },
    ];

    const result = calculateCartTotals({
      lines: [{ variantId: 1, productId: 10, qty: 3, unitPriceCents: 2500 }],
      taxRateBp: 1000,
      promotions: promos,
      now,
    });

    expect(result.lines[0]?.lineDiscountCents).toBe(2500);
    expect(result.lines[0]?.lineTotalCents).toBe(5000);
    expect(result.lines[0]?.promotionId).toBe(1);
    expect(result.taxCents).toBe(500);
    expect(result.totalCents).toBe(5500);
  });

  it('applies bundle promotion accurately', () => {
    const now = new Date('2026-11-28T10:00:00Z');
    const promos: CatalogPromotion[] = [
      {
        id: 2,
        name: '2 Tees for $40',
        type: 'bundle',
        ruleJson: { bundleQty: 2, bundlePriceCents: 4000, categoryIds: [1] },
        startsAt: null,
        endsAt: null,
        storeId: null,
        isActive: true,
        updatedAt: '2026-11-01T00:00:00Z',
      },
    ];

    const result = calculateCartTotals({
      lines: [{ variantId: 1, categoryId: 1, qty: 3, unitPriceCents: 2500 }],
      taxRateBp: 0,
      promotions: promos,
      now,
    });

    expect(result.lines[0]?.lineDiscountCents).toBe(1000);
    expect(result.lines[0]?.lineTotalCents).toBe(6500);
  });

  it('calculates cash change and rejects underpayment', () => {
    expect(calculateCashChange(4950, 5000)).toBe(50);
    expect(() => calculateCashChange(4950, 4000)).toThrow();
  });

  it('calculates proportional return refund including discount and GST', () => {
    const refund = calculateProportionalRefundCents({
      lineTotalCents: 5000,
      lineQty: 2,
      returnQty: 1,
      receiptSubtotalCents: 5000,
      receiptDiscountCents: 500,
      taxRateBp: 1000,
    });
    expect(refund).toBe(2475);
  });
});

describe('shared zod schemas', () => {
  it('validates sync API requests using the ops property', () => {
    const parsed = SyncRequestSchema.safeParse({
      ops: [
        {
          opId: '550e8400-e29b-41d4-a716-446655440000',
          deviceSeq: 1,
          type: 'sale',
          payload: {
            receiptUuid: '550e8400-e29b-41d4-a716-446655440001',
            receiptNo: 'POS01-000001',
            createdAtDevice: '2026-11-28T10:00:00.000Z',
            subtotalCents: 5000,
            discountType: 'none',
            discountValue: 0,
            discountCents: 0,
            taxCents: 500,
            totalCents: 5500,
            items: [
              {
                variantId: 1,
                skuSnapshot: 'TEE-NV-L',
                nameSnapshot: 'Summer Tee',
                sizeSnapshot: 'L',
                colorSnapshot: 'Navy',
                qty: 2,
                unitPriceCents: 2500,
                lineDiscountCents: 0,
                lineTotalCents: 5000,
              },
            ],
            payments: [{ method: 'cash', amountCents: 5500 }],
          },
        },
      ],
    });

    expect(parsed.success).toBe(true);
  });

  it('validates a valid sale sync batch', () => {
    const parsed = syncBatchRequestSchema.safeParse({
      operations: [
        {
          opId: '550e8400-e29b-41d4-a716-446655440000',
          deviceSeq: 1,
          type: 'sale',
          payload: {
            receiptUuid: '550e8400-e29b-41d4-a716-446655440001',
            receiptNo: 'POS01-000001',
            createdAtDevice: '2026-11-28T10:00:00.000Z',
            subtotalCents: 5000,
            discountType: 'none',
            discountValue: 0,
            discountCents: 0,
            taxRateBp: 1000,
            taxCents: 500,
            totalCents: 5500,
            items: [
              {
                variantId: 1,
                skuSnapshot: 'TEE-NV-L',
                nameSnapshot: 'Summer Tee',
                sizeSnapshot: 'L',
                colorSnapshot: 'Navy',
                qty: 2,
                unitPriceCents: 2500,
                lineDiscountCents: 0,
                lineTotalCents: 5000,
              },
            ],
            payments: [
              {
                method: 'cash',
                amountCents: 5500,
                tenderedCents: 6000,
                changeCents: 500,
              },
            ],
          },
        },
      ],
    });
    expect(parsed.success).toBe(true);
  });

  it('preserves the return/void type expected by the API', () => {
    const parsed = SyncOpSchema.safeParse({
      opId: '550e8400-e29b-41d4-a716-446655440000',
      deviceSeq: 1,
      type: 'return',
      payload: {
        returnUuid: '550e8400-e29b-41d4-a716-446655440001',
        returnNo: 'R-000001',
        receiptUuid: '550e8400-e29b-41d4-a716-446655440002',
        type: 'void',
        refundMethod: 'cash',
        refundCents: 5000,
        createdAtDevice: '2026-11-28T10:00:00.000Z',
        items: [{ variantId: 1, qty: 1, refundCents: 5000, restock: true }],
      },
    });

    expect(parsed.success).toBe(true);
    if (parsed.success && parsed.data.type === 'return') {
      expect(parsed.data.payload.type).toBe('void');
    }
  });
});
