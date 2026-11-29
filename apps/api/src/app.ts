import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { logger } from 'hono/logger';
import { env } from './env.js';
import { rateLimit } from './middleware/rateLimit.js';
import { admin } from './routes/admin.js';
import { auth } from './routes/auth.js';
import { catalog } from './routes/catalog.js';
import { customersRoute } from './routes/customers.js';
import { health } from './routes/health.js';
import { receiptsRoute } from './routes/receipts.js';
import { sync } from './routes/sync.js';

export const app = new Hono();

const origins = env.CORS_ORIGIN.split(',').map((s) => s.trim());
app.use('/api/*', cors({
  origin: origins.includes('*') ? '*' : origins,
  allowHeaders: ['Authorization', 'Content-Type', 'X-Admin-Key', 'X-Employee-Session'],
  allowMethods: ['GET', 'POST', 'PATCH', 'OPTIONS'],
  maxAge: 86400,
}));

if (process.env.NODE_ENV !== 'test') app.use('*', logger());
app.use('/api/*', rateLimit(env.RATE_LIMIT_PER_MIN));

app.route('/api/health', health);
app.route('/api/auth', auth);
app.route('/api/catalog', catalog);
app.route('/api/sync', sync);
app.route('/api/receipts', receiptsRoute);
app.route('/api/customers', customersRoute);
app.route('/api/admin', admin);

app.notFound((c) => c.json({ error: 'not_found' }, 404));
app.onError((err, c) => {
  console.error(err);
  return c.json({ error: 'internal_error' }, 500);
});
