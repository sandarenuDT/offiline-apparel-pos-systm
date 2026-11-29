import { randomUUID } from 'node:crypto';
import { count, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../db/client.js';
import { app } from '../app.js';
import {
  loyaltyLedger, payments, receiptItems, receipts, returnItems, stockLevels, stockMovements,
  syncOperations, employeeSessions, employees,
} from '../db/schema.js';
import type { SeedResult } from '../db/seedData.js';
import {
  adminReq, get, makeReturnOp, makeSaleOp, postSync, registerTestSession, resetAndSeed, stockOf, variantBySku, ADMIN_KEY,
} from './helpers.js';

let seed: SeedResult;
let T1: string;
let T2: string;

beforeEach(async () => {
  seed = await resetAndSeed();
  T1 = seed.tokens.T1;
  T2 = seed.tokens.T2;
});

const n = async (table: any) => (await db.select({ c: count() }).from(table))[0].c;

describe('auth & catalog', () => {
  it('allows one first-admin bootstrap only while the store has no employee accounts', async () => {
    await db.delete(employeeSessions);
    await db.delete(employees);
    const status = await app.request('/api/auth/status', { headers: { Authorization: `Bearer ${T1}` } });
    expect((await status.json()).bootstrapAllowed).toBe(true);

    const input = {
      username: 'owner',
      displayName: 'Store Owner',
      password: 'StrongPassword123!',
    };
    const bootstrap = await app.request('/api/auth/bootstrap', {
      method: 'POST',
      headers: { Authorization: `Bearer ${T1}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    expect(bootstrap.status).toBe(201);
    const duplicate = await app.request('/api/auth/bootstrap', {
      method: 'POST',
      headers: { Authorization: `Bearer ${T1}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    expect(duplicate.status).toBe(409);
  });

  it('creates a register-bound employee session, accepts it, and revokes it on logout', async () => {
    const login = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { Authorization: `Bearer ${T1}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'test-admin-t1', password: 'TestPassword123!' }),
    });

    it('limits employee management to Admin sessions', async () => {
      const create = await app.request('/api/auth/employees', {
        method: 'POST',
        headers: { Authorization: `Bearer ${T1}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: 'cashier-one',
          displayName: 'Cashier One',
          password: 'CashierPassword123!',
          role: 'cashier',
        }),
      });
      expect(create.status).toBe(201);
      const login = await app.request('/api/auth/login', {
        method: 'POST',
        headers: { Authorization: `Bearer ${T1}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'cashier-one', password: 'CashierPassword123!' }),
      });
      const session: any = await login.json();
      expect((await app.request('/api/auth/employees', {
        headers: { Authorization: `Bearer ${T1}`, 'X-Employee-Session': session.sessionToken },
      })).status).toBe(403);
      expect((await app.request('/api/catalog', {
        headers: { Authorization: `Bearer ${T1}`, 'X-Employee-Session': session.sessionToken },
      })).status).toBe(200);
    });
    expect(login.status).toBe(200);
    const session: any = await login.json();
    const headers = { Authorization: `Bearer ${T1}`, 'X-Employee-Session': session.sessionToken };
    expect((await app.request('/api/auth/me', { headers })).status).toBe(200);
    expect((await app.request('/api/auth/me', {
      headers: { Authorization: `Bearer ${T2}`, 'X-Employee-Session': session.sessionToken },
    })).status).toBe(401);
    expect((await app.request('/api/catalog', { headers: { Authorization: `Bearer ${T1}`, 'X-Employee-Session': 'invalid' } })).status).toBe(401);
    expect((await app.request('/api/auth/logout', { method: 'POST', headers })).status).toBe(200);
    expect((await app.request('/api/auth/me', { headers })).status).toBe(401);
  });

  it('health works without a token', async () => {
    expect((await get('/api/health')).status).toBe(200);
    expect((await get('/api/health/db')).status).toBe(200);
  });

  it('catalog and sync reject missing / bad tokens', async () => {
    expect((await get('/api/catalog')).status).toBe(401);
    expect((await get('/api/catalog', 'nope')).status).toBe(401);
    expect((await postSync('nope', [{}])).status).toBe(401);
  });

  it('catalog returns the seeded variants, stock, store settings', async () => {
    const res = await get('/api/catalog', T1);
    const body: any = await res.json();
    expect(res.status).toBe(200);
    expect(body.variants.length).toBe(seed.variants);
    expect(body.stock.length).toBe(seed.variants);
    expect(body.store.taxRateBp).toBe(1000);
    const tee = body.variants.find((v: any) => v.sku === 'TEE-NV-L');
    expect(tee.priceCents).toBe(2500);
    expect(tee.productIsActive).toBe(true);
  });

  it('delta catalog returns only recently changed variants', async () => {
    const full: any = await (await get('/api/catalog', T1)).json();
    expect(full.full).toBe(true);

    const future = new Date(Date.now() + 3_600_000).toISOString();
    const delta: any = await (await get(`/api/catalog?since=${future}`, T1)).json();
    expect(delta.full).toBe(false);
    expect(delta.variants).toHaveLength(0);
    expect(delta.stock).toHaveLength(seed.variants);
    expect((await get('/api/catalog?since=not-a-date', T1)).status).toBe(400);
  });
});

describe('sale sync', () => {
  it('accepts a sale: receipt, items, payment saved, tax rate snapshotted, stock deducted', async () => {
    const before = await stockOf('TEE-NV-L');
    const op = await makeSaleOp({ deviceCode: 'T1', deviceSeq: 1, sku: 'TEE-NV-L', qty: 2 });
    const { status, body } = await postSync(T1, [op]);

    expect(status).toBe(200);
    expect(body.results[0].status).toBe('accepted');
    expect(body.results[0].warnings).toEqual([]);
    expect(await n(receipts)).toBe(1);
    expect(await n(receiptItems)).toBe(1);
    expect(await n(payments)).toBe(1);
    expect(await stockOf('TEE-NV-L')).toBe(before - 2);

    const [rec] = await db.select().from(receipts);
    expect(rec.taxRateBp).toBe(1000);
    expect(rec.status).toBe('completed');
    const [mv] = await db.select().from(stockMovements).where(eq(stockMovements.reason, 'sale'));
    expect(mv.opId).toBe(op.opId); // the movement is traceable to its sync operation
    expect(mv.qtyChange).toBe(-2);
  });

  it('ZERO DUPLICATES: sending the same op twice creates one receipt, one stock deduction', async () => {
    const before = await stockOf('TEE-NV-L');
    const op = await makeSaleOp({ deviceCode: 'T1', deviceSeq: 1, sku: 'TEE-NV-L' });

    const first = await postSync(T1, [op]);
    const second = await postSync(T1, [op]); // server committed, reply lost, client retries

    expect(first.body.results[0].status).toBe('accepted');
    expect(second.body.results[0].status).toBe('duplicate');
    expect(second.body.results[0].receiptNo).toBe(first.body.results[0].receiptNo);
    expect(await n(receipts)).toBe(1);
    expect(await n(syncOperations)).toBe(1);
    expect(await n(stockMovements)).toBe(seed.variants + 1); // opening rows + 1 sale
    expect(await stockOf('TEE-NV-L')).toBe(before - 1);
  });

  it('ZERO DUPLICATES under a race: 6 identical requests at the same instant', async () => {
    const before = await stockOf('TEE-NV-L');
    const op = await makeSaleOp({ deviceCode: 'T1', deviceSeq: 1, sku: 'TEE-NV-L' });

    const all = await Promise.all(Array.from({ length: 6 }, () => postSync(T1, [op])));
    const statuses = all.map((r) => r.body.results[0].status);

    expect(statuses.filter((s) => s === 'accepted')).toHaveLength(1);
    expect(statuses.filter((s) => s === 'duplicate')).toHaveLength(5);
    expect(await n(receipts)).toBe(1);
    expect(await stockOf('TEE-NV-L')).toBe(before - 1);
  });

  it('reusing an op id for DIFFERENT data is an error, not a silent duplicate (payload hash)', async () => {
    const opId = randomUUID();
    const a = await makeSaleOp({ deviceCode: 'T1', deviceSeq: 1, sku: 'TEE-NV-L', opId });
    const b = await makeSaleOp({ deviceCode: 'T1', deviceSeq: 1, sku: 'TEE-NV-S', opId });
    await postSync(T1, [a]);
    const r = await postSync(T1, [b]);
    expect(r.body.results[0]).toMatchObject({ status: 'error', code: 'op_id_conflict', retryable: false });
    expect(await n(receipts)).toBe(1);
  });

  it('a device sequence number can never be reused by a different op', async () => {
    const a = await makeSaleOp({ deviceCode: 'T1', deviceSeq: 5, sku: 'TEE-NV-L' });
    const b = await makeSaleOp({ deviceCode: 'T1', deviceSeq: 5, sku: 'TEE-NV-S' });
    await postSync(T1, [a]);
    const r = await postSync(T1, [b]);
    expect(r.body.results[0]).toMatchObject({ status: 'error', code: 'conflict' });
    expect(await n(receipts)).toBe(1);
    expect(await n(syncOperations)).toBe(1); // the failed op left nothing behind
  });

  it('same receipt under a NEW op id is still stored only once', async () => {
    const receiptUuid = randomUUID();
    const a = await makeSaleOp({ deviceCode: 'T1', deviceSeq: 1, sku: 'TEE-NV-L', receiptUuid });
    const b = await makeSaleOp({ deviceCode: 'T1', deviceSeq: 2, sku: 'TEE-NV-L', receiptUuid });
    const before = await stockOf('TEE-NV-L');
    await postSync(T1, [a]);
    const r = await postSync(T1, [b]);
    expect(r.body.results[0].status).toBe('duplicate');
    expect(await n(receipts)).toBe(1);
    expect(await stockOf('TEE-NV-L')).toBe(before - 1);
  });

  it('the same variant on two cart lines is merged (one line, one stock movement)', async () => {
    const before = await stockOf('TEE-NV-L');
    // e.g. a BOGO split: one full-price unit + one free unit of the same variant
    const op = await makeSaleOp({
      deviceCode: 'T1', deviceSeq: 1,
      lines: [{ sku: 'TEE-NV-L', qty: 1 }, { sku: 'TEE-NV-L', qty: 1, lineDiscountCents: 2500 }],
    });
    const { body } = await postSync(T1, [op]);

    expect(body.results[0].status).toBe('accepted');
    expect(body.results[0].warnings).toEqual([]);
    const [line] = await db.select().from(receiptItems);
    expect(await n(receiptItems)).toBe(1);
    expect(line).toMatchObject({ qty: 2, lineDiscountCents: 2500, lineTotalCents: 2500 });
    expect(await stockOf('TEE-NV-L')).toBe(before - 2);
  });

  it('a card payment is accepted without tender/change', async () => {
    const op = await makeSaleOp({ deviceCode: 'T1', deviceSeq: 1, sku: 'TEE-NV-L', payMethod: 'card' });
    expect((await postSync(T1, [op])).body.results[0].status).toBe('accepted');
  });

  it('one invalid op does not block the rest of the batch', async () => {
    const good = await makeSaleOp({ deviceCode: 'T1', deviceSeq: 2, sku: 'TEE-NV-L' });
    const bad = { opId: randomUUID(), type: 'sale', deviceSeq: 1, payload: { nonsense: true } };
    const { body } = await postSync(T1, [bad, good]);

    const byId = Object.fromEntries(body.results.map((r: any) => [r.opId, r]));
    expect(byId[bad.opId]).toMatchObject({ status: 'error', code: 'invalid_payload', retryable: false });
    expect(byId[good.opId].status).toBe('accepted');
  });

  it('rejects data the database rules forbid, with a clear message and nothing saved', async () => {
    const wrongLine = await makeSaleOp({ deviceCode: 'T1', deviceSeq: 1, sku: 'TEE-NV-L' });
    wrongLine.payload.items[0].lineTotalCents = 1; // != qty * price - discount
    const cardWithTender: any = await makeSaleOp({ deviceCode: 'T1', deviceSeq: 2, sku: 'TEE-NV-L', payMethod: 'card' });
    cardWithTender.payload.payments[0].tenderedCents = 5000;

    const { body } = await postSync(T1, [wrongLine, cardWithTender]);
    expect(body.results[0]).toMatchObject({ status: 'error', code: 'invalid_payload' });
    expect(body.results[0].message).toContain('lineTotalCents');
    expect(body.results[1]).toMatchObject({ status: 'error', code: 'invalid_payload' });
    expect(await n(receipts)).toBe(0);
    expect(await n(syncOperations)).toBe(0);
  });

  it('a sale for an unknown variant fails cleanly and leaves NOTHING behind', async () => {
    const op = await makeSaleOp({ deviceCode: 'T1', deviceSeq: 1, sku: 'TEE-NV-L' });
    op.payload.items[0].variantId = 999999;
    const { body } = await postSync(T1, [op]);

    expect(body.results[0]).toMatchObject({ status: 'error', code: 'invalid_reference' });
    expect(await n(receipts)).toBe(0);
    expect(await n(syncOperations)).toBe(0); // rolled back, so a corrected retry starts clean
  });

  it('wrong totals are ACCEPTED with warnings: a paid sale is never refused', async () => {
    const op = await makeSaleOp({ deviceCode: 'T1', deviceSeq: 1, sku: 'TEE-NV-L' });
    op.payload.totalCents = 2400;
    op.payload.payments[0].amountCents = 2400;
    op.payload.payments[0].tenderedCents = 2400;
    const { body } = await postSync(T1, [op]);
    expect(body.results[0].status).toBe('accepted');
    expect(body.results[0].warnings.some((w: string) => w.startsWith('total_mismatch'))).toBe(true);
  });
});

describe('conflict resolution: stock hits -1 without rejecting a paid sale', () => {
  it('two terminals sell the last Medium/Black Linen Shirt', async () => {
    expect(await stockOf('LIN-BK-M')).toBe(1);

    const a = await makeSaleOp({ deviceCode: 'T1', deviceSeq: 1, sku: 'LIN-BK-M' });
    const b = await makeSaleOp({ deviceCode: 'T2', deviceSeq: 1, sku: 'LIN-BK-M' });
    const [ra, rb] = await Promise.all([postSync(T1, [a]), postSync(T2, [b])]);

    // BOTH paid receipts are accepted, nothing is lost or rejected.
    expect(ra.body.results[0].status).toBe('accepted');
    expect(rb.body.results[0].status).toBe('accepted');
    expect(await n(receipts)).toBe(2);
    expect(await stockOf('LIN-BK-M')).toBe(-1);

    const warnings = [...ra.body.results[0].warnings, ...rb.body.results[0].warnings];
    expect(warnings.filter((w: string) => w.startsWith('negative_stock'))).toHaveLength(1);

    // The owner sees it on the discrepancy report ...
    const rep: any = await (await get('/api/admin/discrepancies', undefined, ADMIN_KEY)).json();
    expect(rep.count).toBe(1);
    expect(rep.discrepancies[0]).toMatchObject({ sku: 'LIN-BK-M', qtyOnHand: -1 });

    // ... and fixes it with an appended adjustment (history is never edited).
    const fix = await adminReq('/api/admin/stock-adjustments', 'POST', {
      storeId: seed.storeId, variantId: rep.discrepancies[0].variantId, qtyChange: 1, note: 'unscanned delivery',
    });
    expect(((await fix.json()) as any).qtyOnHand).toBe(0);
    const after: any = await (await get('/api/admin/discrepancies', undefined, ADMIN_KEY)).json();
    expect(after.count).toBe(0);
  });

  it('50 concurrent sales never lose a stock update (atomic increments)', async () => {
    const before = await stockOf('TEE-NV-L');
    const ops = await Promise.all(
      Array.from({ length: 50 }, (_, i) => makeSaleOp({ deviceCode: 'T1', deviceSeq: i + 1, sku: 'TEE-NV-L' })),
    );
    await Promise.all(ops.map((op) => postSync(T1, [op])));
    expect(await n(receipts)).toBe(50);
    expect(await stockOf('TEE-NV-L')).toBe(before - 50);
  });

  it('the stock ledger always adds up to the cached stock level', async () => {
    await postSync(T1, [
      await makeSaleOp({ deviceCode: 'T1', deviceSeq: 1, sku: 'LIN-BK-M' }),
      await makeSaleOp({ deviceCode: 'T1', deviceSeq: 2, sku: 'LIN-BK-M' }),
    ]);
    const v = await variantBySku('LIN-BK-M');
    const rows = await db.select().from(stockMovements).where(eq(stockMovements.variantId, v.id));
    const [lvl] = await db.select().from(stockLevels).where(eq(stockLevels.variantId, v.id));
    expect(rows.reduce((a, r) => a + r.qtyChange, 0)).toBe(lvl.qtyOnHand);
  });
});

describe('returns & voids', () => {
  it('a return arriving BEFORE its sale is retryable and leaves nothing behind', async () => {
    const sale = await makeSaleOp({ deviceCode: 'T1', deviceSeq: 1, sku: 'TEE-NV-L' });
    const ret = await makeReturnOp({ deviceSeq: 1, receiptUuid: sale.payload.receiptUuid, refundCents: 2500 });

    const early = await postSync(T2, [ret]);
    expect(early.body.results[0]).toMatchObject({ status: 'error', code: 'dependency_missing', retryable: true });
    expect(await n(syncOperations)).toBe(0);

    await postSync(T1, [sale]); // the sale finally syncs from the other terminal
    const retry = await postSync(T2, [ret]); // same op, retried
    expect(retry.body.results[0].status).toBe('accepted');
  });

  it('return restores stock once, tracks qty_returned, and a retry is a duplicate', async () => {
    const before = await stockOf('TEE-NV-L');
    const sale = await makeSaleOp({ deviceCode: 'T1', deviceSeq: 1, sku: 'TEE-NV-L', qty: 2 });
    await postSync(T1, [sale]);
    expect(await stockOf('TEE-NV-L')).toBe(before - 2);

    const ret = await makeReturnOp({ deviceSeq: 2, receiptUuid: sale.payload.receiptUuid, qty: 1, refundCents: 2500 });
    const r1 = await postSync(T1, [ret]);
    const r2 = await postSync(T1, [ret]);

    expect(r1.body.results[0]).toMatchObject({ status: 'accepted', warnings: [] });
    expect(r2.body.results[0].status).toBe('duplicate');
    expect(await stockOf('TEE-NV-L')).toBe(before - 1); // +1 once only

    const [rec] = await db.select().from(receipts);
    expect(rec.status).toBe('completed'); // partial return: receipt stays completed
    const [line] = await db.select().from(receiptItems);
    expect(line.qtyReturned).toBe(1);
    expect(await n(returnItems)).toBe(1);
  });

  it('damaged item (restock=false) is refunded but stock is NOT restored', async () => {
    const before = await stockOf('TEE-NV-L');
    const sale = await makeSaleOp({ deviceCode: 'T1', deviceSeq: 1, sku: 'TEE-NV-L' });
    await postSync(T1, [sale]);
    const ret = await makeReturnOp({ deviceSeq: 2, receiptUuid: sale.payload.receiptUuid, refundCents: 2500, restock: false });
    expect((await postSync(T1, [ret])).body.results[0].status).toBe('accepted');
    expect(await stockOf('TEE-NV-L')).toBe(before - 1);
  });

  it('rejects returning more than was sold (the same item returned on two terminals)', async () => {
    const sale = await makeSaleOp({ deviceCode: 'T1', deviceSeq: 1, sku: 'TEE-NV-L', qty: 1 });
    await postSync(T1, [sale]);

    const r1 = await makeReturnOp({ deviceSeq: 2, receiptUuid: sale.payload.receiptUuid, refundCents: 2500 });
    const r2 = await makeReturnOp({ deviceSeq: 1, receiptUuid: sale.payload.receiptUuid, refundCents: 2500 });
    expect((await postSync(T1, [r1])).body.results[0].status).toBe('accepted');
    const second = await postSync(T2, [r2]);

    expect(second.body.results[0]).toMatchObject({ status: 'error', code: 'over_return', retryable: false });
    const [line] = await db.select().from(receiptItems);
    expect(line.qtyReturned).toBe(1);
  });

  it('RACE: two terminals return the same single item at the same instant: exactly one wins', async () => {
    const before = await stockOf('TEE-NV-L');
    const sale = await makeSaleOp({ deviceCode: 'T1', deviceSeq: 1, sku: 'TEE-NV-L', qty: 1 });
    await postSync(T1, [sale]);
    const r1 = await makeReturnOp({ deviceSeq: 2, receiptUuid: sale.payload.receiptUuid, refundCents: 2500 });
    const r2 = await makeReturnOp({ deviceSeq: 1, receiptUuid: sale.payload.receiptUuid, refundCents: 2500 });

    const [a, b] = await Promise.all([postSync(T1, [r1]), postSync(T2, [r2])]);
    const statuses = [a.body.results[0], b.body.results[0]];
    expect(statuses.filter((r) => r.status === 'accepted')).toHaveLength(1);
    expect(statuses.filter((r) => r.code === 'over_return')).toHaveLength(1);
    expect(await stockOf('TEE-NV-L')).toBe(before); // restored exactly once
  });

  it('a void marks the receipt voided and restores all stock', async () => {
    const before = await stockOf('TEE-NV-L');
    const sale = await makeSaleOp({ deviceCode: 'T1', deviceSeq: 1, sku: 'TEE-NV-L', qty: 3 });
    await postSync(T1, [sale]);
    const voidOp = await makeReturnOp({
      deviceSeq: 2, receiptUuid: sale.payload.receiptUuid, qty: 3, refundCents: 7500, type: 'void',
    });
    expect((await postSync(T1, [voidOp])).body.results[0].status).toBe('accepted');

    const [rec] = await db.select().from(receipts);
    expect(rec.status).toBe('voided');
    expect(await stockOf('TEE-NV-L')).toBe(before);
  });

  it('a void that does not cover every remaining item is refused', async () => {
    const sale = await makeSaleOp({ deviceCode: 'T1', deviceSeq: 1, sku: 'TEE-NV-L', qty: 3 });
    await postSync(T1, [sale]);
    const partialVoid = await makeReturnOp({
      deviceSeq: 2, receiptUuid: sale.payload.receiptUuid, qty: 1, refundCents: 2500, type: 'void',
    });
    const r = await postSync(T1, [partialVoid]);
    expect(r.body.results[0]).toMatchObject({ status: 'error', code: 'invalid_payload' });
    const [rec] = await db.select().from(receipts);
    expect(rec.status).toBe('completed');
  });

  it('a variant that is not on the receipt is rejected', async () => {
    const sale = await makeSaleOp({ deviceCode: 'T1', deviceSeq: 1, sku: 'TEE-NV-L' });
    await postSync(T1, [sale]);
    const ret = await makeReturnOp({ deviceSeq: 2, receiptUuid: sale.payload.receiptUuid, sku: 'TEE-NV-S', refundCents: 100 });
    expect((await postSync(T1, [ret])).body.results[0].code).toBe('unknown_item');
  });

  it('refunds account for the cart discount: no warning when exact, warning when over-refunded', async () => {
    // 2 x Tee ($25) + 1 x Linen Shirt ($59) = $109.00, 10% cart discount = $10.90, total $98.10.
    // Tee line paid: $50.00 - $5.00 share = $45.00  ->  returning 1 of 2 refunds $22.50.
    const sale = await makeSaleOp({
      deviceCode: 'T1', deviceSeq: 1, discount: { type: 'percent', value: 1000 },
      lines: [{ sku: 'TEE-NV-L', qty: 2 }, { sku: 'LIN-SD-M' }],
    });
    expect((await postSync(T1, [sale])).body.results[0].warnings).toEqual([]);

    const exact = await makeReturnOp({ deviceSeq: 2, receiptUuid: sale.payload.receiptUuid, qty: 1, refundCents: 2250 });
    expect((await postSync(T1, [exact])).body.results[0]).toMatchObject({ status: 'accepted', warnings: [] });

    // Refunding the full shelf price ($25) ignores the discount the customer got.
    const generous = await makeReturnOp({ deviceSeq: 3, receiptUuid: sale.payload.receiptUuid, qty: 1, refundCents: 2500 });
    const r = await postSync(T1, [generous]);
    expect(r.body.results[0].status).toBe('accepted'); // cash already handed back: recorded, not refused
    expect(r.body.results[0].warnings[0]).toContain('refund_mismatch');
  });
});

describe('receipts pull & loyalty', () => {
  it('GET /api/receipts returns synced receipts with items for offline returns', async () => {
    const sale = await makeSaleOp({ deviceCode: 'T1', deviceSeq: 1, sku: 'TEE-NV-L' });
    await postSync(T1, [sale]);

    const body: any = await (await get('/api/receipts', T2)).json(); // other terminal, same store
    expect(body.receipts).toHaveLength(1);
    expect(body.receipts[0].receiptUuid).toBe(sale.payload.receiptUuid);
    expect(body.receipts[0].items[0]).toMatchObject({ sku: 'TEE-NV-L', size: 'L', qtyReturned: 0 });
    expect(body.receipts[0].taxRateBp).toBe(1000);
    expect(body.hasMore).toBe(false);
    expect(typeof body.nextSince).toBe('string');
  });

  it('a receipt changed by a return is re-sent to other terminals', async () => {
    const sale = await makeSaleOp({ deviceCode: 'T1', deviceSeq: 1, sku: 'TEE-NV-L', qty: 2 });
    await postSync(T1, [sale]);
    const first: any = await (await get('/api/receipts', T2)).json();

    await new Promise((r) => setTimeout(r, 30));
    const ret = await makeReturnOp({ deviceSeq: 2, receiptUuid: sale.payload.receiptUuid, qty: 1, refundCents: 2500 });
    await postSync(T1, [ret]);

    const second: any = await (await get(`/api/receipts?since=${first.nextSince}`, T2)).json();
    expect(second.receipts).toHaveLength(1);
    expect(second.receipts[0].items[0].qtyReturned).toBe(1);
  });

  it('loyalty points are earned exactly once even if the sale is retried', async () => {
    const sale = await makeSaleOp({ deviceCode: 'T1', deviceSeq: 1, sku: 'TEE-NV-L', qty: 2, customerId: 1 });
    await postSync(T1, [sale]);
    await postSync(T1, [sale]);

    const rows = await db.select().from(loyaltyLedger);
    expect(rows).toHaveLength(1);
    expect(rows[0].pointsChange).toBe(50); // $50.00 -> 50 points

    const cust: any = await (await get('/api/customers', T1)).json();
    expect(cust.customers[0].points).toBe(50);
  });

  it('returning an item reverses its loyalty points', async () => {
    const sale = await makeSaleOp({ deviceCode: 'T1', deviceSeq: 1, sku: 'TEE-NV-L', qty: 2, customerId: 1 });
    await postSync(T1, [sale]);
    await postSync(T1, [await makeReturnOp({ deviceSeq: 2, receiptUuid: sale.payload.receiptUuid, qty: 1, refundCents: 2500 })]);
    const cust: any = await (await get('/api/customers', T1)).json();
    expect(cust.customers[0].points).toBe(25);
  });

  it('customers: create, and duplicate email differing only by case is refused', async () => {
    const mk = (body: unknown) => import('../app.js').then(({ app }) => app.request('/api/customers', {
      method: 'POST', headers: { Authorization: `Bearer ${T1}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }));
    expect((await mk({ name: 'Ann', email: 'Ann@Example.com' })).status).toBe(201);
    expect((await mk({ name: 'Ann2', email: 'ann@example.com' })).status).toBe(409);
  });
});

describe('admin', () => {
  it('requires the admin key', async () => {
    expect((await get('/api/admin/discrepancies')).status).toBe(403);
    expect((await get('/api/admin/discrepancies', undefined, 'wrong-key-wrong-key')).status).toBe(403);
    expect((await get('/api/admin/discrepancies', undefined, ADMIN_KEY)).status).toBe(200);
  });

  it('creates a product with variants and opening stock (including 0); terminals see it', async () => {
    const res = await adminReq('/api/admin/products', 'POST', {
      name: 'Denim Jacket', category: 'Jackets', basePriceCents: 12900,
      variants: [
        { sku: 'JKT-BL-M', barcode: '9301111111111', size: 'M', color: 'Blue', openingQty: 4 },
        { sku: 'JKT-BL-L', size: 'L', color: 'Blue', openingQty: 0 },
      ],
    });
    expect(res.status).toBe(201);
    expect(await stockOf('JKT-BL-M')).toBe(4);
    expect(await stockOf('JKT-BL-L')).toBe(0);

    const cat: any = await (await get('/api/catalog', T1)).json();
    expect(cat.variants.find((v: any) => v.sku === 'JKT-BL-L').priceCents).toBe(12900);

    const dup = await adminReq('/api/admin/products', 'POST', {
      name: 'X', basePriceCents: 1, variants: [{ sku: 'JKT-BL-M', size: 'S', color: 'Red' }],
    });
    expect(dup.status).toBe(409);
  });

  it('patching a price is visible through the delta catalog', async () => {
    const cat: any = await (await get('/api/catalog', T1)).json();
    const v = cat.variants.find((x: any) => x.sku === 'TEE-NV-L');
    expect((await adminReq(`/api/admin/variants/${v.id}`, 'PATCH', { priceCents: 2700 })).status).toBe(200);
    const delta: any = await (await get(`/api/catalog?since=${cat.serverTime}`, T1)).json();
    expect(delta.variants.find((x: any) => x.sku === 'TEE-NV-L').priceCents).toBe(2700);
  });

  it('deactivating a PRODUCT reaches terminals through the delta catalog', async () => {
    const cat: any = await (await get('/api/catalog', T1)).json();
    const v = cat.variants.find((x: any) => x.sku === 'TEE-NV-L');
    expect((await adminReq(`/api/admin/products/${v.productId}`, 'PATCH', { isActive: false })).status).toBe(200);

    const future = new Date(Date.now() - 1000).toISOString(); // a moment ago (overlap window applies)
    const delta: any = await (await get(`/api/catalog?since=${future}`, T1)).json();
    const tee = delta.variants.find((x: any) => x.sku === 'TEE-NV-L');
    expect(tee.productIsActive).toBe(false);
  });

  it('stock adjustments must have the right sign for their reason', async () => {
    const v = await variantBySku('TEE-NV-L');
    const bad = await adminReq('/api/admin/stock-adjustments', 'POST', {
      storeId: seed.storeId, variantId: v.id, qtyChange: -3, reason: 'purchase',
    });
    expect(bad.status).toBe(400);
    const ok = await adminReq('/api/admin/stock-adjustments', 'POST', {
      storeId: seed.storeId, variantId: v.id, qtyChange: -3, reason: 'adjustment', note: 'damaged in storage',
    });
    expect(ok.status).toBe(200);
  });

  it('registers a new device and returns a working token once', async () => {
    const res = await adminReq('/api/admin/devices', 'POST', { storeId: seed.storeId, code: 'T3' });
    const body: any = await res.json();
    expect(res.status).toBe(201);
    const createEmployee = await import('../app.js').then(({ app }) => app.request('/api/auth/employees', {
      method: 'POST',
      headers: { Authorization: `Bearer ${T1}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin-t3', displayName: 'Admin T3', password: 'TestPassword123!', role: 'admin' }),
    }));
    expect(createEmployee.status).toBe(201);
    const login = await import('../app.js').then(({ app }) => app.request('/api/auth/login', {
      method: 'POST',
      headers: { Authorization: `Bearer ${body.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin-t3', password: 'TestPassword123!' }),
    }));
    const auth: any = await login.json();
    expect(login.status).toBe(200);
    registerTestSession(body.token, auth.sessionToken);
    expect((await get('/api/catalog', body.token)).status).toBe(200);
  });
});
