import { pbkdf2 as pbkdf2Callback, randomBytes, randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { sql, eq } from 'drizzle-orm';
import { priceCart } from '@darimac/shared';
import { app } from '../app.js';
import { db } from '../db/client.js';
import { runMigrations } from '../db/migrate.js';
import { devices, employeeSessions, employees, productVariants, stockLevels } from '../db/schema.js';
import { seedDatabase, sha256, type SeedResult } from '../db/seedData.js';

export const ADMIN_KEY = 'test-admin-key-1234567890';

let freshSchema = false;
const sessionByDeviceToken = new Map<string, string>();
const pbkdf2 = promisify(pbkdf2Callback);
const originalRequest = app.request.bind(app);
app.request = ((input, init, env) => {
  const headers = new Headers(init?.headers);
  const deviceToken = headers.get('authorization')?.replace(/^Bearer\s+/i, '').trim();
  const sessionToken = deviceToken ? sessionByDeviceToken.get(deviceToken) : undefined;
  if (sessionToken && !headers.has('X-Employee-Session')) headers.set('X-Employee-Session', sessionToken);
  return originalRequest(input, { ...init, headers }, env);
}) as typeof app.request;

export async function resetAndSeed(): Promise<SeedResult> {
  if (!freshSchema) {
    // Once per test run: start from an EMPTY database so the migrations are proven to
    // build the whole schema from scratch (and stale tables from older schemas can't hide).
    await db.execute(sql`DROP SCHEMA IF EXISTS public CASCADE`);
    await db.execute(sql`DROP SCHEMA IF EXISTS drizzle CASCADE`);
    await db.execute(sql`CREATE SCHEMA public`);
    freshSchema = true;
  }
  await runMigrations();
  await db.execute(sql`TRUNCATE TABLE employee_sessions, employees, return_items, returns, payments, receipt_items, receipts,
    loyalty_ledger, customers, promotions, stock_movements, stock_levels, product_variants,
    products, categories, sync_operations, devices, stores RESTART IDENTITY CASCADE`);
  sessionByDeviceToken.clear();
  const seed = await seedDatabase(db);
  const passwordSalt = randomBytes(16).toString('hex');
  const passwordHash = (await pbkdf2('TestPassword123!', passwordSalt, 210_000, 32, 'sha256')).toString('hex');
  for (const [code, token] of Object.entries(seed.tokens)) {
    const [device] = await db.select().from(devices).where(eq(devices.code, code));
    const [employee] = await db.insert(employees).values({
      storeId: seed.storeId,
      username: `test-admin-${code.toLowerCase()}`,
      displayName: 'Test Admin',
      passwordSalt,
      passwordHash,
      role: 'admin',
    }).returning();
    const sessionToken = randomBytes(32).toString('hex');
    await db.insert(employeeSessions).values({
      id: randomUUID(),
      employeeId: employee.id,
      deviceId: device.id,
      tokenHash: sha256(sessionToken),
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    });
    sessionByDeviceToken.set(token, sessionToken);
  }
  return seed;
}

export function registerTestSession(deviceToken: string, sessionToken: string) {
  sessionByDeviceToken.set(deviceToken, sessionToken);
}

export async function variantBySku(sku: string) {
  const [v] = await db.select().from(productVariants).where(eq(productVariants.sku, sku));
  return v;
}

export async function stockOf(sku: string): Promise<number> {
  const v = await variantBySku(sku);
  const [row] = await db.select().from(stockLevels).where(eq(stockLevels.variantId, v.id));
  return row.qtyOnHand;
}

let counter = 0;
const nextNo = (prefix: string) => `${prefix}-20261128-${String(++counter).padStart(4, '0')}`;

type Line = { sku: string; qty?: number; lineDiscountCents?: number };

/** Builds a valid sale op (totals computed with the shared pricing code, like the real till). */
export async function makeSaleOp(opts: {
  deviceCode: string; deviceSeq: number; sku?: string; qty?: number; lines?: Line[];
  customerId?: number; opId?: string; receiptUuid?: string;
  discount?: { type: 'percent' | 'fixed'; value: number };
  payMethod?: 'cash' | 'card';
}) {
  const lines: Line[] = opts.lines ?? [{ sku: opts.sku ?? 'TEE-NV-L', qty: opts.qty }];
  const variants = await Promise.all(lines.map((l) => variantBySku(l.sku)));
  const priced = priceCart(
    lines.map((l, i) => ({ unitPriceCents: variants[i].priceCents, qty: l.qty ?? 1, lineDiscountCents: l.lineDiscountCents ?? 0 })),
    opts.discount ?? { type: 'none' },
    1000,
  );
  const method = opts.payMethod ?? 'cash';
  return {
    opId: opts.opId ?? randomUUID(),
    type: 'sale' as const,
    deviceSeq: opts.deviceSeq,
    payload: {
      receiptUuid: opts.receiptUuid ?? randomUUID(),
      receiptNo: nextNo(opts.deviceCode),
      customerId: opts.customerId ?? null,
      cashierName: 'Test',
      subtotalCents: priced.subtotalCents,
      discountType: opts.discount?.type ?? ('none' as const),
      discountValue: opts.discount?.value ?? 0,
      discountCents: priced.discountCents,
      taxCents: priced.taxCents,
      totalCents: priced.totalCents,
      createdAtDevice: new Date().toISOString(),
      items: lines.map((l, i) => ({
        variantId: variants[i].id, skuSnapshot: variants[i].sku, nameSnapshot: `Item ${variants[i].sku}`,
        sizeSnapshot: variants[i].size, colorSnapshot: variants[i].color,
        qty: l.qty ?? 1, unitPriceCents: variants[i].priceCents,
        lineDiscountCents: l.lineDiscountCents ?? 0, lineTotalCents: priced.lineTotalsCents[i],
      })),
      payments: [method === 'cash'
        ? { method: 'cash' as const, amountCents: priced.totalCents, tenderedCents: priced.totalCents, changeCents: 0 }
        : { method: 'card' as const, amountCents: priced.totalCents, cardRef: 'AUTH123' }],
    },
  };
}

export async function makeReturnOp(opts: {
  deviceSeq: number; receiptUuid: string; sku?: string; qty?: number; refundCents: number;
  type?: 'return' | 'void'; opId?: string; returnUuid?: string; restock?: boolean;
  items?: { sku: string; qty: number; refundCents: number }[];
}) {
  const items = opts.items ?? [{ sku: opts.sku ?? 'TEE-NV-L', qty: opts.qty ?? 1, refundCents: opts.refundCents }];
  const variants = await Promise.all(items.map((i) => variantBySku(i.sku)));
  return {
    opId: opts.opId ?? randomUUID(),
    type: 'return' as const,
    deviceSeq: opts.deviceSeq,
    payload: {
      returnUuid: opts.returnUuid ?? randomUUID(),
      returnNo: nextNo('R'),
      receiptUuid: opts.receiptUuid,
      type: opts.type ?? 'return',
      reason: 'wrong size',
      refundMethod: 'cash' as const,
      refundCents: items.reduce((a, i) => a + i.refundCents, 0),
      createdAtDevice: new Date().toISOString(),
      items: items.map((i, idx) => ({
        variantId: variants[idx].id, qty: i.qty, refundCents: i.refundCents, restock: opts.restock ?? true,
      })),
    },
  };
}

export async function postSync(token: string, ops: unknown[]) {
  const res = await app.request('/api/sync', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ops }),
  });
  return { status: res.status, body: (await res.json()) as any };
}

export const get = (path: string, token?: string, adminKey?: string) =>
  app.request(path, {
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(adminKey ? { 'X-Admin-Key': adminKey } : {}),
    },
  });

export const adminReq = (path: string, method: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'X-Admin-Key': ADMIN_KEY, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
