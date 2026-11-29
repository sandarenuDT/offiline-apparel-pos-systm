import { Hono } from 'hono';
import { randomBytes, randomUUID } from 'node:crypto';
import { and, eq, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/client.js';
import {
  categories, devices, productVariants, products, stockLevels, stores,
} from '../db/schema.js';
import { sha256 } from '../db/seedData.js';
import { adminAuth } from '../middleware/adminAuth.js';
import { applyMovements } from '../services/stockService.js';

export const admin = new Hono();
admin.use('*', adminAuth);

const bad = (c: { json: (b: unknown, s: 400) => Response }, issues: unknown) =>
  c.json({ error: 'invalid_request', details: issues }, 400);

/* ----------------------------- STOCK DISCREPANCIES ----------------------------- */

/** Variants whose stock is negative (e.g. two counters sold the last item offline). */
admin.get('/discrepancies', async (c) => {
  const storeId = c.req.query('storeId') ? Number(c.req.query('storeId')) : undefined;
  const rows = await db
    .select({
      storeId: stockLevels.storeId, variantId: stockLevels.variantId,
      sku: productVariants.sku, name: products.name,
      size: productVariants.size, color: productVariants.color,
      qtyOnHand: stockLevels.qtyOnHand,
    })
    .from(stockLevels)
    .innerJoin(productVariants, eq(productVariants.id, stockLevels.variantId))
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(storeId ? and(lt(stockLevels.qtyOnHand, 0), eq(stockLevels.storeId, storeId))
                   : lt(stockLevels.qtyOnHand, 0));
  return c.json({ count: rows.length, discrepancies: rows });
});

/* ------------------------------ STOCK ADJUSTMENTS ------------------------------ */

const Adjustment = z.object({
  storeId: z.number().int().positive(),
  variantId: z.number().int().positive(),
  qtyChange: z.number().int().refine((n) => n !== 0, 'qtyChange cannot be 0'),
  reason: z.enum(['adjustment', 'purchase', 'opening', 'transfer_in', 'transfer_out']).default('adjustment'),
  note: z.string().max(255).optional(),
}).superRefine((a, ctx) => {
  // Mirrors the DB rule chk_stock_movement_sign so the caller gets a clear message.
  if ((a.reason === 'purchase' || a.reason === 'transfer_in') && a.qtyChange < 0) {
    ctx.addIssue({ code: 'custom', message: `${a.reason} must add stock (qtyChange > 0)` });
  }
  if (a.reason === 'transfer_out' && a.qtyChange > 0) {
    ctx.addIssue({ code: 'custom', message: 'transfer_out must remove stock (qtyChange < 0)' });
  }
});

/** Corrects stock by APPENDING a movement (history is never edited or deleted). */
admin.post('/stock-adjustments', async (c) => {
  const parsed = Adjustment.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return bad(c, parsed.error.issues);
  const a = parsed.data;

  try {
    const applied = await db.transaction((tx) =>
      applyMovements(tx, { storeId: a.storeId, deviceId: null }, [{
        movementUuid: randomUUID(), variantId: a.variantId, qtyChange: a.qtyChange,
        reason: a.reason, note: a.note, occurredAt: new Date(),
      }]),
    );
    return c.json({ ok: true, qtyOnHand: applied[0]?.qtyOnHand ?? null });
  } catch (e) {
    if ((e as { code?: string }).code === '23503') return c.json({ error: 'unknown_store_or_variant' }, 400);
    throw e;
  }
});

/* ---------------------------- PRODUCTS & VARIANTS ---------------------------- */

const NewProduct = z.object({
  name: z.string().min(1).max(160),
  category: z.string().min(1).max(80).optional(),
  brand: z.string().max(80).optional(),
  description: z.string().max(2000).optional(),
  basePriceCents: z.number().int().nonnegative(),
  variants: z.array(z.object({
    sku: z.string().min(1).max(40),
    barcode: z.string().max(40).optional(),
    size: z.string().min(1).max(20),
    color: z.string().min(1).max(40),
    priceCents: z.number().int().nonnegative().optional(), // defaults to basePriceCents
    costCents: z.number().int().nonnegative().optional(),
    openingQty: z.number().int().nonnegative().default(0),
  })).min(1).max(200),
  storeId: z.number().int().positive().optional(), // where opening stock goes (default: first store)
});

/** Creates a parent product with its size/colour variants and opening stock. */
admin.post('/products', async (c) => {
  const parsed = NewProduct.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return bad(c, parsed.error.issues);
  const body = parsed.data;

  try {
    const result = await db.transaction(async (tx) => {
      let storeId = body.storeId;
      if (!storeId) {
        const [st] = await tx.select({ id: stores.id }).from(stores).orderBy(stores.id).limit(1);
        storeId = st?.id;
      }

      let categoryId: number | null = null;
      if (body.category) {
        await tx.insert(categories).values({ name: body.category }).onConflictDoNothing();
        const [cat] = await tx.select().from(categories).where(eq(categories.name, body.category));
        categoryId = cat.id;
      }

      const [prod] = await tx.insert(products).values({
        name: body.name, brand: body.brand, description: body.description,
        categoryId, basePriceCents: body.basePriceCents,
      }).returning();

      const created = [];
      for (const v of body.variants) {
        const [row] = await tx.insert(productVariants).values({
          productId: prod.id, sku: v.sku, barcode: v.barcode ?? null,
          size: v.size, color: v.color,
          priceCents: v.priceCents ?? body.basePriceCents, costCents: v.costCents ?? null,
        }).returning();
        created.push(row);

        if (storeId) {
          if (v.openingQty > 0) {
            await applyMovements(tx, { storeId, deviceId: null }, [{
              movementUuid: randomUUID(), variantId: row.id, qtyChange: v.openingQty,
              reason: 'opening', occurredAt: new Date(),
            }]);
          } else {
            // A 0-quantity movement is not allowed; just make sure the stock row exists.
            await tx.insert(stockLevels)
              .values({ storeId, variantId: row.id, qtyOnHand: 0 }).onConflictDoNothing();
          }
        }
      }
      return { product: prod, variants: created };
    });
    return c.json(result, 201);
  } catch (e) {
    if ((e as { code?: string }).code === '23505') {
      return c.json({ error: 'duplicate_sku_barcode_or_variant' }, 409);
    }
    throw e;
  }
});

admin.get('/products', async (c) => {
  const rows = await db
    .select({
      variantId: productVariants.id, product: products.name, category: categories.name,
      sku: productVariants.sku, barcode: productVariants.barcode,
      size: productVariants.size, color: productVariants.color,
      priceCents: productVariants.priceCents, isActive: productVariants.isActive,
      qtyOnHand: sql<number>`coalesce(sum(${stockLevels.qtyOnHand}), 0)::int`,
    })
    .from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .leftJoin(categories, eq(categories.id, products.categoryId))
    .leftJoin(stockLevels, eq(stockLevels.variantId, productVariants.id))
    .groupBy(productVariants.id, products.name, categories.name)
    .orderBy(products.name, productVariants.sku);
  return c.json({ count: rows.length, variants: rows });
});

const ProductPatch = z.object({
  name: z.string().min(1).max(160).optional(),
  brand: z.string().max(80).nullable().optional(),
  description: z.string().max(2000).nullable().optional(),
  category: z.string().min(1).max(80).optional(),
  basePriceCents: z.number().int().nonnegative().optional(),
  isActive: z.boolean().optional(),
}).refine((o) => Object.keys(o).length > 0, 'Nothing to update');

/** Renames / deactivates a parent product. Terminals pick it up via the delta catalog. */
admin.patch('/products/:id', async (c) => {
  const id = Number(c.req.param('id'));
  if (!Number.isInteger(id)) return c.json({ error: 'bad_id' }, 400);
  const parsed = ProductPatch.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return bad(c, parsed.error.issues);
  const { category, ...rest } = parsed.data;

  const row = await db.transaction(async (tx) => {
    const set: Record<string, unknown> = { ...rest };
    if (category) {
      await tx.insert(categories).values({ name: category }).onConflictDoNothing();
      const [cat] = await tx.select().from(categories).where(eq(categories.name, category));
      set.categoryId = cat.id;
    }
    const [r] = await tx.update(products).set(set).where(eq(products.id, id)).returning();
    return r;
  });
  return row ? c.json(row) : c.json({ error: 'not_found' }, 404);
});

const VariantPatch = z.object({
  priceCents: z.number().int().nonnegative().optional(),
  barcode: z.string().max(40).nullable().optional(),
  isActive: z.boolean().optional(),
}).refine((o) => Object.keys(o).length > 0, 'Nothing to update');

/** Terminals pick the change up through the delta catalog sync (updated_at is bumped). */
admin.patch('/variants/:id', async (c) => {
  const id = Number(c.req.param('id'));
  if (!Number.isInteger(id)) return c.json({ error: 'bad_id' }, 400);
  const parsed = VariantPatch.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return bad(c, parsed.error.issues);

  try {
    const [row] = await db.update(productVariants).set(parsed.data)
      .where(eq(productVariants.id, id)).returning();
    return row ? c.json(row) : c.json({ error: 'not_found' }, 404);
  } catch (e) {
    if ((e as { code?: string }).code === '23505') return c.json({ error: 'barcode_exists' }, 409);
    throw e;
  }
});

/* ------------------------------------ DEVICES ------------------------------------ */

const NewDevice = z.object({
  storeId: z.number().int().positive(),
  code: z.string().min(1).max(20),
});

/** Registers a terminal and returns its token ONCE (only the hash is stored). */
admin.post('/devices', async (c) => {
  const parsed = NewDevice.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return bad(c, parsed.error.issues);

  const token = randomBytes(24).toString('hex');
  try {
    const [d] = await db.insert(devices)
      .values({ storeId: parsed.data.storeId, code: parsed.data.code, tokenHash: sha256(token) })
      .returning({ id: devices.id, code: devices.code, storeId: devices.storeId });
    return c.json({ device: d, token, note: 'Save this token now. It cannot be shown again.' }, 201);
  } catch (e) {
    const code = (e as { code?: string }).code;
    if (code === '23505') return c.json({ error: 'device_code_exists' }, 409);
    if (code === '23503') return c.json({ error: 'unknown_store' }, 400);
    throw e;
  }
});
