import { createMiddleware } from 'hono/factory';
import { timingSafeEqual } from 'node:crypto';
import { env } from '../env.js';

/** Back-office routes are protected by a shared secret in the x-admin-key header. */
export const adminAuth = createMiddleware(async (c, next) => {
  if (!env.ADMIN_API_KEY) return c.json({ error: 'admin_disabled' }, 503);

  const given = Buffer.from(c.req.header('x-admin-key') ?? '');
  const expected = Buffer.from(env.ADMIN_API_KEY);
  const ok = given.length === expected.length && timingSafeEqual(given, expected);
  if (!ok) return c.json({ error: 'forbidden' }, 403);

  await next();
});
