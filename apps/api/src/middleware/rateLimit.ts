import { createMiddleware } from 'hono/factory';

/** Small in-memory fixed-window limiter (fine for a single API instance). */
export function rateLimit(maxPerMinute: number) {
  const hits = new Map<string, { count: number; resetAt: number }>();

  setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k);
  }, 60_000).unref();

  return createMiddleware(async (c, next) => {
    const key =
      c.req.header('authorization') ??
      c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ??
      'anonymous';
    const now = Date.now();
    let entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + 60_000 };
      hits.set(key, entry);
    }
    entry.count++;
    if (entry.count > maxPerMinute) {
      c.header('Retry-After', String(Math.ceil((entry.resetAt - now) / 1000)));
      return c.json({ error: 'rate_limited' }, 429);
    }
    await next();
  });
}
