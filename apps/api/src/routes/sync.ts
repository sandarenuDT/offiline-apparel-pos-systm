import { Hono } from 'hono';
import { eq } from 'drizzle-orm';
import { SyncRequestSchema, type OpResult, type SyncResponse } from '@darimac/shared';
import { db } from '../db/client.js';
import { devices } from '../db/schema.js';
import { deviceAuth, type AuthEnv } from '../middleware/deviceAuth.js';
import { employeeAuth } from '../middleware/employeeAuth.js';
import { processOperation } from '../services/syncService.js';

export const sync = new Hono<AuthEnv>();
sync.use('*', deviceAuth, employeeAuth);

/**
 * POST /api/sync   { ops: [ {opId, type, deviceSeq, payload}, ... ] }
 *
 * Operations are applied in ascending deviceSeq (chronological), each in its OWN
 * transaction. The response has one result per op:
 *   accepted | duplicate  -> client marks the outbox row `synced`
 *   error (retryable)     -> client keeps it queued (dependency_missing / server_error)
 *   error (not retryable) -> client marks it `failed` ("needs attention")
 */
sync.post('/', async (c) => {
  const device = c.get('device');

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'invalid_json' }, 400);
  }
  const parsed = SyncRequestSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: 'invalid_request', details: parsed.error.issues }, 400);

  const seqOf = (o: unknown) => {
    const n = (o as { deviceSeq?: unknown })?.deviceSeq;
    return typeof n === 'number' ? n : Number.MAX_SAFE_INTEGER;
  };
  const ordered = [...parsed.data.ops].sort((a, b) => seqOf(a) - seqOf(b));

  const results: OpResult[] = [];
  for (const op of ordered) {
    results.push(await processOperation(db, device, op));
  }

  await db.update(devices).set({ lastSeenAt: new Date() }).where(eq(devices.id, device.id));

  const response: SyncResponse = { serverTime: new Date().toISOString(), results };
  return c.json(response);
});
