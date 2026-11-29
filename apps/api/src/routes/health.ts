import { Hono } from 'hono';
import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';

export const health = new Hono();

/** Tiny and fast: the front-end pings this to decide whether it is REALLY online. */
health.get('/', (c) => c.json({ ok: true, time: new Date().toISOString() }));

/** Deeper check (also touches the database), for uptime monitors. */
health.get('/db', async (c) => {
  try {
    await db.execute(sql`select 1`);
    return c.json({ ok: true, db: 'up' });
  } catch {
    return c.json({ ok: false, db: 'down' }, 503);
  }
});
