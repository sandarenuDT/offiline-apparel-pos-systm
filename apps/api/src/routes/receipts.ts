import { Hono } from 'hono';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { payments, receiptItems, receipts, returns } from '../db/schema.js';
import { deviceAuth, type AuthEnv } from '../middleware/deviceAuth.js';
import { employeeAuth } from '../middleware/employeeAuth.js';

export const receiptsRoute = new Hono<AuthEnv>();
receiptsRoute.use('*', deviceAuth, employeeAuth);

const WINDOW_DAYS = 90;
const PAGE = 500;

/**
 * "When did this receipt last change?" = the later of its own arrival time and the arrival
 * time of its latest return. (The schema has no receipts.updated_at; returns are the only
 * thing that changes a receipt after the fact.)
 */
const changedAt = sql`greatest(${receipts.receivedAt}, coalesce(
  (select max(${returns.receivedAt}) from ${returns} where ${returns.receiptId} = ${receipts.id}),
  ${receipts.receivedAt}))`;

/**
 * GET /api/receipts?since=<ISO>
 * Receipts for this store from the last 90 days (so the terminal can look them up and
 * process returns while offline). A receipt that changed because of a return on another
 * terminal is re-sent. Page through with `nextSince` while `hasMore`.
 */
receiptsRoute.get('/', async (c) => {
  const device = c.get('device');
  const since = c.req.query('since');
  const floor = new Date(Date.now() - WINDOW_DAYS * 86_400_000);
  let sinceDate = floor;
  if (since) {
    const d = new Date(since);
    if (Number.isNaN(d.getTime())) return c.json({ error: 'bad_since' }, 400);
    sinceDate = d > floor ? d : floor;
  }

  const rows = await db
    .select({
      r: receipts,
      changedAtMs: sql<number>`(extract(epoch from ${changedAt}) * 1000)::float8`,
    })
    .from(receipts)
    .where(and(eq(receipts.storeId, device.storeId), sql`${changedAt} >= ${sinceDate.toISOString()}::timestamptz`))
    .orderBy(asc(changedAt), asc(receipts.id))
    .limit(PAGE + 1);

  const hasMore = rows.length > PAGE;
  const page = hasMore ? rows.slice(0, PAGE) : rows;
  const ids = page.map((x) => x.r.id);

  const items = ids.length
    ? await db.select().from(receiptItems).where(inArray(receiptItems.receiptId, ids)).orderBy(asc(receiptItems.id))
    : [];
  const pays = ids.length
    ? await db.select().from(payments).where(inArray(payments.receiptId, ids))
    : [];

  const out = page.map(({ r }) => ({
    receiptUuid: r.receiptUuid,
    receiptNo: r.receiptNo,
    status: r.status,
    cashierName: r.cashierName,
    customerId: r.customerId,
    subtotalCents: r.subtotalCents,
    discountType: r.discountType,
    discountValue: r.discountValue,
    discountCents: r.discountCents,
    taxRateBp: r.taxRateBp,
    taxCents: r.taxCents,
    totalCents: r.totalCents,
    createdAtDevice: r.createdAtDevice,
    items: items.filter((i) => i.receiptId === r.id).map((i) => ({
      variantId: i.variantId, sku: i.skuSnapshot, name: i.nameSnapshot,
      size: i.sizeSnapshot, color: i.colorSnapshot,
      qty: i.qty, unitPriceCents: i.unitPriceCents, lineDiscountCents: i.lineDiscountCents,
      promotionId: i.promotionId, lineTotalCents: i.lineTotalCents, qtyReturned: i.qtyReturned,
    })),
    payments: pays.filter((p) => p.receiptId === r.id).map((p) => ({
      method: p.method, amountCents: p.amountCents,
      tenderedCents: p.tenderedCents, changeCents: p.changeCents,
    })),
  }));

  const last = page[page.length - 1];
  return c.json({
    serverTime: new Date().toISOString(),
    hasMore,
    nextSince: last ? new Date(Number(last.changedAtMs)).toISOString() : null,
    receipts: out,
  });
});
