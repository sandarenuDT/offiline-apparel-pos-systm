import { db, pool } from './client.js';
import * as s from './schema.js';
import { seedDatabase } from './seedData.js';

async function main() {
  const existing = await db.select().from(s.stores).limit(1);
  if (existing.length) {
    console.log('Database already seeded. Skipping.');
    return;
  }
  const r = await seedDatabase(db);
  console.log(`Seeded ${r.variants} variants.`);
  console.log('SAVE THESE DEVICE TOKENS (shown only once; only hashes are stored):');
  console.log(r.tokens);
}

main()
  .catch((e) => { console.error(e); process.exit(1); })
  .finally(() => pool.end());
