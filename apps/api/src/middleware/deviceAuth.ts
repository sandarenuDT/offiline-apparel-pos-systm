import { createMiddleware } from 'hono/factory';
import { and, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { devices } from '../db/schema.js';
import { sha256 } from '../db/seedData.js';

export type Device = { id: number; storeId: number; code: string };
export type AuthEnv = { Variables: { device: Device } };

export const deviceAuth = createMiddleware<AuthEnv>(async (c, next) => {
  const token = c.req.header('authorization')?.replace(/^Bearer\s+/i, '').trim();
  if (!token) return c.json({ error: 'missing_token' }, 401);

  const [d] = await db.select().from(devices)
    .where(and(eq(devices.tokenHash, sha256(token)), eq(devices.isActive, true)))
    .limit(1);
  if (!d) return c.json({ error: 'invalid_token' }, 401);

  c.set('device', { id: d.id, storeId: d.storeId, code: d.code });
  await next();
});
