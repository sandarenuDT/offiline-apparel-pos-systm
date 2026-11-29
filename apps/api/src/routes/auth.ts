import { Hono } from 'hono';
import { randomBytes, randomUUID, timingSafeEqual, pbkdf2 as pbkdf2Callback } from 'node:crypto';
import { promisify } from 'node:util';
import { and, count, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/client.js';
import { employeeSessions, employees, stores } from '../db/schema.js';
import { deviceAuth, type AuthEnv } from '../middleware/deviceAuth.js';
import { employeeAuth, requireAdmin } from '../middleware/employeeAuth.js';
import { sha256 } from '../db/seedData.js';

const pbkdf2 = promisify(pbkdf2Callback);
const ITERATIONS = 210_000;
const SESSION_MS = 12 * 60 * 60 * 1000;

async function passwordHash(password: string, salt: string) {
  const result = await pbkdf2(password, salt, ITERATIONS, 32, 'sha256');
  return result.toString('hex');
}

async function credentials(password: string) {
  const salt = randomBytes(16).toString('hex');
  return { salt, hash: await passwordHash(password, salt) };
}

function safeEmployee(employee: {
  id: number;
  username: string;
  displayName: string;
  role: string;
}) {
  return {
    id: employee.id,
    username: employee.username,
    displayName: employee.displayName,
    role: employee.role,
  };
}

async function issueSession(employeeId: number, deviceId: number) {
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + SESSION_MS);
  await db.insert(employeeSessions).values({
    id: randomUUID(),
    employeeId,
    deviceId,
    tokenHash: sha256(token),
    expiresAt,
  });
  return { token, expiresAt };
}

const Account = z.object({
  username: z.string().trim().min(3).max(64).regex(/^[a-zA-Z0-9._-]+$/),
  displayName: z.string().trim().min(1).max(120),
  password: z.string().min(12).max(256),
});

export const auth = new Hono<AuthEnv>();

auth.get('/status', deviceAuth, async (c) => {
  const device = c.get('device');
  const [store] = await db.select({ name: stores.name }).from(stores).where(eq(stores.id, device.storeId)).limit(1);
  const [result] = await db.select({ value: count() }).from(employees).where(eq(employees.storeId, device.storeId));
  return c.json({
    device: { id: device.id, code: device.code },
    store: { id: device.storeId, name: store?.name ?? '' },
    employeeCount: result.value,
    bootstrapAllowed: result.value === 0,
  });
});

auth.post('/bootstrap', deviceAuth, async (c) => {
  const parsed = Account.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'invalid_request', details: parsed.error.issues }, 400);
  const device = c.get('device');
  const { salt, hash } = await credentials(parsed.data.password);

  const employee = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(746291, ${device.storeId})`);
    const [existing] = await tx.select({ value: count() }).from(employees)
      .where(eq(employees.storeId, device.storeId));
    if (existing.value !== 0) return null;
    const [created] = await tx.insert(employees).values({
      storeId: device.storeId,
      username: parsed.data.username,
      displayName: parsed.data.displayName,
      passwordSalt: salt,
      passwordHash: hash,
      role: 'admin',
    }).returning();
    return created;
  });

  if (!employee) return c.json({ error: 'bootstrap_unavailable' }, 409);
  const session = await issueSession(employee.id, device.id);
  return c.json({ employee: safeEmployee(employee), sessionToken: session.token, expiresAt: session.expiresAt }, 201);
});

auth.post('/login', deviceAuth, async (c) => {
  const parsed = z.object({
    username: z.string().trim().min(1).max(64),
    password: z.string().min(1).max(256),
  }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'invalid_credentials' }, 401);

  const device = c.get('device');
  const [employee] = await db.select().from(employees).where(and(
    eq(employees.storeId, device.storeId),
    sql`lower(${employees.username}) = ${parsed.data.username.toLowerCase()}`,
    eq(employees.isActive, true),
  )).limit(1);
  const salt = employee?.passwordSalt ?? '00000000000000000000000000000000';
  const calculated = await passwordHash(parsed.data.password, salt);
  const expected = employee?.passwordHash ?? '0000000000000000000000000000000000000000000000000000000000000000';
  const valid = timingSafeEqual(Buffer.from(calculated, 'hex'), Buffer.from(expected, 'hex'));
  if (!employee || !valid) return c.json({ error: 'invalid_credentials' }, 401);

  const session = await issueSession(employee.id, device.id);
  return c.json({ employee: safeEmployee(employee), sessionToken: session.token, expiresAt: session.expiresAt });
});

auth.get('/me', deviceAuth, employeeAuth, async (c) => {
  const employee = c.get('employee');
  return c.json({ employee: safeEmployee(employee), expiresAt: employee.expiresAt });
});

auth.post('/logout', deviceAuth, employeeAuth, async (c) => {
  const token = c.req.header('x-employee-session');
  if (!token) return c.json({ error: 'missing_employee_session' }, 401);
  await db.update(employeeSessions).set({ revokedAt: new Date() })
    .where(and(
      eq(employeeSessions.tokenHash, sha256(token)),
      eq(employeeSessions.deviceId, c.get('device').id),
      isNull(employeeSessions.revokedAt),
    ));
  return c.json({ ok: true });
});

auth.get('/employees', deviceAuth, employeeAuth, requireAdmin, async (c) => {
  const employeesInStore = await db.select({
    id: employees.id,
    username: employees.username,
    displayName: employees.displayName,
    role: employees.role,
    isActive: employees.isActive,
    createdAt: employees.createdAt,
  }).from(employees).where(eq(employees.storeId, c.get('device').storeId))
    .orderBy(employees.displayName);
  return c.json({ employees: employeesInStore });
});

auth.post('/employees', deviceAuth, employeeAuth, requireAdmin, async (c) => {
  const parsed = Account.extend({ role: z.enum(['admin', 'cashier']) })
    .safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'invalid_request', details: parsed.error.issues }, 400);
  const { salt, hash } = await credentials(parsed.data.password);
  try {
    const [employee] = await db.insert(employees).values({
      storeId: c.get('device').storeId,
      username: parsed.data.username,
      displayName: parsed.data.displayName,
      passwordSalt: salt,
      passwordHash: hash,
      role: parsed.data.role,
    }).returning();
    return c.json({ employee: safeEmployee(employee) }, 201);
  } catch (error) {
    if ((error as { code?: string }).code === '23505') return c.json({ error: 'username_already_exists' }, 409);
    throw error;
  }
});

auth.patch('/employees/:id', deviceAuth, employeeAuth, requireAdmin, async (c) => {
  const parsed = z.object({
    displayName: z.string().trim().min(1).max(120).optional(),
    role: z.enum(['admin', 'cashier']).optional(),
    isActive: z.boolean().optional(),
    password: z.string().min(12).max(256).optional(),
  }).refine((value) => Object.keys(value).length > 0).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'invalid_request', details: parsed.error.issues }, 400);

  const id = Number(c.req.param('id'));
  if (!Number.isSafeInteger(id) || id < 1) return c.json({ error: 'bad_id' }, 400);
  const storeId = c.get('device').storeId;
  const credentialsUpdate = parsed.data.password ? await credentials(parsed.data.password) : null;
  const update: Partial<typeof employees.$inferInsert> = {};
  if (parsed.data.displayName !== undefined) update.displayName = parsed.data.displayName;
  if (parsed.data.role !== undefined) update.role = parsed.data.role;
  if (parsed.data.isActive !== undefined) update.isActive = parsed.data.isActive;
  if (credentialsUpdate) {
    update.passwordSalt = credentialsUpdate.salt;
    update.passwordHash = credentialsUpdate.hash;
  }
  const outcome = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(746291, ${storeId})`);
    const [target] = await tx.select().from(employees)
      .where(and(eq(employees.id, id), eq(employees.storeId, storeId))).limit(1);
    if (!target) return { error: 'employee_not_found' as const };

    const willBeAdmin = (parsed.data.role ?? target.role) === 'admin';
    const willBeActive = parsed.data.isActive ?? target.isActive;
    if (target.role === 'admin' && target.isActive && (!willBeAdmin || !willBeActive)) {
      const [admins] = await tx.select({ value: count() }).from(employees).where(and(
        eq(employees.storeId, storeId), eq(employees.role, 'admin'), eq(employees.isActive, true),
      ));
      if (admins.value <= 1) return { error: 'cannot_remove_last_admin' as const };
    }

    const [updated] = await tx.update(employees).set(update)
      .where(and(eq(employees.id, id), eq(employees.storeId, storeId))).returning();
    if (!updated.isActive || updated.passwordHash !== target.passwordHash || updated.role !== target.role) {
      await tx.update(employeeSessions).set({ revokedAt: new Date() }).where(and(
        eq(employeeSessions.employeeId, updated.id),
        isNull(employeeSessions.revokedAt),
      ));
    }
    return { employee: updated };
  });
  if ('error' in outcome) {
    const status = outcome.error === 'employee_not_found' ? 404 : 409;
    return c.json({ error: outcome.error }, status);
  }
  return c.json({ employee: safeEmployee(outcome.employee) });
});
