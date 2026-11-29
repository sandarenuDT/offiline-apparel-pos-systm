import { createMiddleware } from 'hono/factory';
import { and, eq, gt, isNull } from 'drizzle-orm';
import { db } from '../db/client.js';
import { employeeSessions, employees } from '../db/schema.js';
import { sha256 } from '../db/seedData.js';
import type { AuthEnv } from './deviceAuth.js';

export type Employee = {
  id: number;
  storeId: number;
  username: string;
  displayName: string;
  role: 'admin' | 'cashier';
  expiresAt: Date;
};

declare module 'hono' {
  interface ContextVariableMap {
    employee: Employee;
  }
}

export const employeeAuth = createMiddleware<AuthEnv>(async (c, next) => {
  const device = c.get('device');
  const token = c.req.header('x-employee-session');
  if (!token) return c.json({ error: 'missing_employee_session' }, 401);

  const [row] = await db.select({
    id: employees.id,
    storeId: employees.storeId,
    username: employees.username,
    displayName: employees.displayName,
    role: employees.role,
    expiresAt: employeeSessions.expiresAt,
  }).from(employeeSessions)
    .innerJoin(employees, eq(employees.id, employeeSessions.employeeId))
    .where(and(
      eq(employeeSessions.tokenHash, sha256(token)),
      eq(employeeSessions.deviceId, device.id),
      eq(employees.storeId, device.storeId),
      eq(employees.isActive, true),
      isNull(employeeSessions.revokedAt),
      gt(employeeSessions.expiresAt, new Date()),
    )).limit(1);

  if (!row) return c.json({ error: 'invalid_employee_session' }, 401);
  if (row.role !== 'admin' && row.role !== 'cashier') return c.json({ error: 'invalid_employee_role' }, 403);
  c.set('employee', { ...row, role: row.role });
  await next();
});

export const requireAdmin = createMiddleware<AuthEnv>(async (c, next) => {
  if (c.get('employee').role !== 'admin') return c.json({ error: 'admin_required' }, 403);
  await next();
});
