import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Db } from './client.js';
import * as s from './schema.js';

export const sha256 = (x: string) => createHash('sha256').update(x).digest('hex');

type Item = {
  name: string; cat: string; code: string; price: number;
  colors: [string, string][]; sizes: string[];
};

const catalog: Item[] = [
  { name: 'Summer Tee',     cat: 'Shirts',      code: 'TEE', price: 2500, colors: [['Navy','NV'],['White','WH'],['Black','BK']], sizes: ['S','M','L','XL'] },
  { name: 'Linen Shirt',    cat: 'Shirts',      code: 'LIN', price: 5900, colors: [['Black','BK'],['Sand','SD']],               sizes: ['S','M','L'] },
  { name: 'Wrap Dress',     cat: 'Dresses',     code: 'DRS', price: 8900, colors: [['Floral','FL'],['Emerald','EM']],           sizes: ['S','M','L'] },
  { name: 'Chino Trousers', cat: 'Trousers',    code: 'CHN', price: 6900, colors: [['Khaki','KH'],['Navy','NV']],               sizes: ['30','32','34','36'] },
  { name: 'Leather Belt',   cat: 'Accessories', code: 'BLT', price: 3500, colors: [['Brown','BR'],['Black','BK']],              sizes: ['One Size'] },
  { name: 'Cotton Scarf',   cat: 'Accessories', code: 'SCF', price: 2900, colors: [['Grey','GY']],                              sizes: ['One Size'] },
];

export type SeedResult = { storeId: number; tokens: Record<string, string>; variants: number };

/** Inserts 1 store, 2 terminals (T1, T2), categories, products, variants and opening stock. */
export async function seedDatabase(db: Db): Promise<SeedResult> {
  return db.transaction(async (tx) => {
    const [store] = await tx.insert(s.stores)
      .values({ code: 'MAIN', name: 'Darimac Boutique' }).returning();

    const tokens: Record<string, string> = {};
    for (const code of ['T1', 'T2']) {
      const token = randomBytes(24).toString('hex');
      tokens[code] = token;
      await tx.insert(s.devices).values({ storeId: store.id, code, tokenHash: sha256(token) });
    }

    const catNames = [...new Set(catalog.map((p) => p.cat))];
    const cats = await tx.insert(s.categories).values(catNames.map((name) => ({ name }))).returning();
    const catId = Object.fromEntries(cats.map((c) => [c.name, c.id]));

    let n = 0;
    for (const p of catalog) {
      const [prod] = await tx.insert(s.products)
        .values({ categoryId: catId[p.cat], name: p.name, basePriceCents: p.price })
        .returning();

      for (const [color, cc] of p.colors) {
        for (const size of p.sizes) {
          n++;
          const sku = `${p.code}-${cc}-${size === 'One Size' ? 'OS' : size}`;
          // TEE-NV-L = 12 (matches the brief). LIN-BK-M = exactly 1 (demo for the -1 stock conflict).
          const qty = sku === 'TEE-NV-L' ? 12 : sku === 'LIN-BK-M' ? 1 : 3 + (n % 10);

          const [v] = await tx.insert(s.productVariants).values({
            productId: prod.id, sku, barcode: `9300${String(n).padStart(9, '0')}`,
            size, color, priceCents: p.price,
          }).returning();

          await tx.insert(s.stockMovements).values({
            movementUuid: randomUUID(), storeId: store.id, variantId: v.id,
            qtyChange: qty, reason: 'opening', occurredAt: new Date(),
          });
          await tx.insert(s.stockLevels).values({ storeId: store.id, variantId: v.id, qtyOnHand: qty });
        }
      }
    }

    // A sample BOGO promotion + sample customer, so the front-end has something to show.
    await tx.insert(s.promotions).values({
      name: 'Buy 1 Get 1 Free – Accessories', type: 'bogo',
      ruleJson: { buy: 1, get: 1, discountPct: 100, scope: { categoryId: catId['Accessories'] } },
      isActive: false, // switch on later; it is here to show the data model
    });
    await tx.insert(s.customers).values({ name: 'Sample Customer', phone: '0400000000' });

    return { storeId: store.id, tokens, variants: n };
  });
}
