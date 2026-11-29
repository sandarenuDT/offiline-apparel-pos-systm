import { Hono } from 'hono';
import { and, eq, gt, gte, isNull, lte, or } from 'drizzle-orm';
import { db } from '../db/client.js';
import {
  categories, products, productVariants, promotions, stockLevels, stores,
} from '../db/schema.js';
import { deviceAuth, type AuthEnv } from '../middleware/deviceAuth.js';
import { employeeAuth } from '../middleware/employeeAuth.js';

export const catalog = new Hono<AuthEnv>();
catalog.use('*', deviceAuth, employeeAuth);

const OVERLAP_MS = 60_000; // re-send the last minute so a row is never missed; client upserts by id

/**
 * GET /api/catalog?since=<ISO serverTime from the previous call>
 * Returns changed variants (including deactivated ones, so the till can hide them: hide when
 * isActive is false OR productIsActive is false),
 * ALL stock rows for this device's store, active promotions and store settings.
 */
catalog.get('/', async (c) => {
  const device = c.get('device');
  const since = c.req.query('since');
  let sinceDate = new Date(0);
  if (since) {
    sinceDate = new Date(since);
    if (Number.isNaN(sinceDate.getTime())) return c.json({ error: 'bad_since' }, 400);
    sinceDate = new Date(sinceDate.getTime() - OVERLAP_MS);
  }
  const serverTime = new Date();

  const variants = await db
    .select({
      id: productVariants.id,
      productId: productVariants.productId,
      productName: products.name,
      brand: products.brand,
      category: categories.name,
      productIsActive: products.isActive,
      sku: productVariants.sku,
      barcode: productVariants.barcode,
      size: productVariants.size,
      color: productVariants.color,
      priceCents: productVariants.priceCents,
      isActive: productVariants.isActive,
      updatedAt: productVariants.updatedAt,
    })
    .from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .leftJoin(categories, eq(categories.id, products.categoryId))
    // A variant is "changed" if it, its parent product or its category changed
    // (renames, category moves, product deactivation).
    .where(or(
      gt(productVariants.updatedAt, sinceDate),
      gt(products.updatedAt, sinceDate),
      gt(categories.updatedAt, sinceDate),
    ));

  const stock = await db
    .select({ variantId: stockLevels.variantId, qtyOnHand: stockLevels.qtyOnHand })
    .from(stockLevels)
    .where(eq(stockLevels.storeId, device.storeId));

  const promos = await db.select().from(promotions).where(and(
    eq(promotions.isActive, true),
    or(isNull(promotions.storeId), eq(promotions.storeId, device.storeId)),
    or(isNull(promotions.startsAt), lte(promotions.startsAt, serverTime)),
    or(isNull(promotions.endsAt), gte(promotions.endsAt, serverTime)),
  ));

  const [store] = await db.select({
    id: stores.id, code: stores.code, name: stores.name,
    currency: stores.currency, taxRateBp: stores.taxRateBp,
  }).from(stores).where(eq(stores.id, device.storeId)).limit(1);

  return c.json({
    serverTime: serverTime.toISOString(), // store this as the next `since`
    full: !since,
    store,
    device: { id: device.id, code: device.code },
    variants,
    stock,
    promotions: promos,
  });
});
