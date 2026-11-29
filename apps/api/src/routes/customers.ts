import { Hono } from 'hono';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/client.js';
import { customers, loyaltyLedger } from '../db/schema.js';
import { deviceAuth, type AuthEnv } from '../middleware/deviceAuth.js';
import { employeeAuth } from '../middleware/employeeAuth.js';

export const customersRoute = new Hono<AuthEnv>();
customersRoute.use('*', deviceAuth, employeeAuth);

/** GET /api/customers: cached on the terminal for offline lookup by phone. */
customersRoute.get('/', async (c) => {
  const rows = await db
    .select({
      id: customers.id, name: customers.name, phone: customers.phone, email: customers.email,
      points: sql<number>`coalesce(sum(${loyaltyLedger.pointsChange}), 0)::int`,
    })
    .from(customers)
    .leftJoin(loyaltyLedger, eq(loyaltyLedger.customerId, customers.id))
    .groupBy(customers.id);
  return c.json({ serverTime: new Date().toISOString(), customers: rows });
});

const NewCustomer = z.object({
  name: z.string().min(1).max(120),
  phone: z.string().min(6).max(30).optional(),
  email: z.string().email().optional(),
});

/** POST /api/customers: online only (needs a server-issued id). */
customersRoute.post('/', async (c) => {
  const parsed = NewCustomer.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'invalid_request', details: parsed.error.issues }, 400);
  try {
    const [row] = await db.insert(customers).values(parsed.data).returning();
    return c.json(row, 201);
  } catch (e) {
    if ((e as { code?: string }).code === '23505') return c.json({ error: 'phone_or_email_exists' }, 409);
    throw e;
  }
});
