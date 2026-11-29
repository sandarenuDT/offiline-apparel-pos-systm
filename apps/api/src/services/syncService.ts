import { asc, eq, inArray, sql } from 'drizzle-orm';
import {
  allocateProportionally,
  expectedRefundCents,
  mergeSaleItems,
  priceCart,
  SyncOpSchema,
  type OpResult,
  type ReturnOp,
  type SaleOp,
} from '@darimac/shared';
import type { Db, Tx } from '../db/client.js';
import {
  payments, receiptItems, receipts, returnItems, returns, stores, syncOperations,
} from '../db/schema.js';
import type { Device } from '../middleware/deviceAuth.js';
import { deterministicUuid, hashOf } from './ids.js';
import { customerExists, earnPoints, reversePoints } from './loyaltyService.js';
import { applyMovements } from './stockService.js';

/* ------- control-flow errors thrown INSIDE a transaction (they force a rollback) ------- */
type ErrCode = Extract<OpResult, { status: 'error' }>['code'];
class OpError extends Error {
  constructor(public code: ErrCode, message: string, public retryable = false) {
    super(message);
  }
}

type Applied = { receiptNo?: string; returnNo?: string; warnings: string[]; duplicate?: boolean };

/**
 * Process ONE outbox operation in ITS OWN transaction.
 *
 * Idempotency gate: INSERT INTO sync_operations ... ON CONFLICT (op_id) DO NOTHING.
 *  - row inserted  -> first time we see this op: apply it.
 *  - row existed   -> already applied. If the payload hash matches it is a harmless
 *                     `duplicate` (a retry); if it differs the client reused an op_id
 *                     for different data, which is an `op_id_conflict` error.
 * If anything fails, the whole transaction (including the gate row) rolls back, so a
 * later retry starts clean.
 */
export async function processOperation(db: Db, device: Device, rawOp: unknown): Promise<OpResult> {
  const rawId = (rawOp as { opId?: unknown } | null)?.opId;
  const opIdForError = typeof rawId === 'string' ? rawId : 'unknown';

  const parsed = SyncOpSchema.safeParse(rawOp);
  if (!parsed.success) {
    const msg = parsed.error.issues.slice(0, 3)
      .map((i) => `${i.path.join('.') || 'op'}: ${i.message}`).join('; ');
    return { opId: opIdForError, status: 'error', code: 'invalid_payload', message: msg, retryable: false };
  }
  const op = parsed.data;
  const payloadHash = hashOf(op);

  try {
    const result = await db.transaction(async (tx) => {
      const gate = await tx
        .insert(syncOperations)
        .values({
          opId: op.opId, deviceId: device.id, deviceSeq: op.deviceSeq,
          opType: op.type, payloadHash,
        })
        .onConflictDoNothing({ target: syncOperations.opId })
        .returning({ opId: syncOperations.opId });

      if (gate.length === 0) {
        const [existing] = await tx.select().from(syncOperations)
          .where(eq(syncOperations.opId, op.opId)).limit(1);
        if (existing.deviceId !== device.id || existing.payloadHash.trim() !== payloadHash) {
          throw new OpError('op_id_conflict', 'op_id was already used for a different operation');
        }
        const stored = (existing.resultJson ?? {}) as Partial<Applied>;
        return { ...stored, warnings: stored.warnings ?? [], duplicate: true } as Applied;
      }

      const applied = op.type === 'sale'
        ? await applySale(tx, device, op)
        : await applyReturn(tx, device, op);

      await tx.update(syncOperations)
        .set({ resultJson: applied })
        .where(eq(syncOperations.opId, op.opId));
      return applied;
    });

    return {
      opId: op.opId,
      status: result.duplicate ? 'duplicate' : 'accepted',
      receiptNo: result.receiptNo,
      returnNo: result.returnNo,
      warnings: result.warnings,
    };
  } catch (err) {
    return toErrorResult(op.opId, err);
  }
}

/* ================================== SALE ================================== */

async function applySale(tx: Tx, device: Device, op: SaleOp): Promise<Applied> {
  const p = op.payload;
  const warnings: string[] = [];

  const merged = mergeSaleItems(p.items);
  if (!merged.ok) throw new OpError('invalid_payload', merged.error);
  const items = merged.items;

  const [store] = await tx.select().from(stores).where(eq(stores.id, device.storeId)).limit(1);

  // AUDIT the totals with the SAME shared code the till uses. Mismatches are reported,
  // never rejected: the customer already paid.
  const priced = priceCart(
    items,
    p.discountType === 'none' ? { type: 'none' } : { type: p.discountType, value: p.discountValue },
    store.taxRateBp,
  );
  if (priced.subtotalCents !== p.subtotalCents) {
    warnings.push(`subtotal_mismatch: terminal=${p.subtotalCents} server=${priced.subtotalCents}`);
  }
  if (priced.totalCents !== p.totalCents) {
    warnings.push(`total_mismatch: terminal=${p.totalCents} server=${priced.totalCents}`);
  }
  if (priced.taxCents !== p.taxCents) {
    warnings.push(`tax_mismatch: terminal=${p.taxCents} server=${priced.taxCents}`);
  }
  const paid = p.payments.reduce((a, x) => a + x.amountCents, 0);
  if (paid !== p.totalCents) warnings.push(`payment_mismatch: paid=${paid} total=${p.totalCents}`);

  let customerId = p.customerId ?? null;
  if (customerId && !(await customerExists(tx, customerId))) {
    warnings.push(`unknown_customer:${customerId}`);
    customerId = null;
  }

  const inserted = await tx
    .insert(receipts)
    .values({
      opId: op.opId,
      receiptUuid: p.receiptUuid,
      receiptNo: p.receiptNo,
      storeId: device.storeId,
      deviceId: device.id,
      customerId,
      cashierName: p.cashierName ?? null,
      subtotalCents: p.subtotalCents,
      discountType: p.discountType,
      discountValue: p.discountValue,
      discountCents: p.discountCents,
      taxRateBp: store.taxRateBp, // snapshot of the rate in force
      taxCents: p.taxCents,
      totalCents: p.totalCents,
      createdAtDevice: new Date(p.createdAtDevice),
    })
    .onConflictDoNothing({ target: receipts.receiptUuid })
    .returning({ id: receipts.id });

  // Same receipt_uuid already stored (under another op_id): nothing more to do.
  if (inserted.length === 0) {
    return { receiptNo: p.receiptNo, warnings: ['receipt_already_existed'], duplicate: true };
  }
  const receiptId = inserted[0].id;

  await tx.insert(receiptItems).values(
    items.map((it) => ({
      receiptId,
      variantId: it.variantId,
      skuSnapshot: it.skuSnapshot,
      nameSnapshot: it.nameSnapshot,
      sizeSnapshot: it.sizeSnapshot,
      colorSnapshot: it.colorSnapshot,
      qty: it.qty,
      unitPriceCents: it.unitPriceCents,
      lineDiscountCents: it.lineDiscountCents,
      promotionId: it.promotionId ?? null,
      lineTotalCents: it.lineTotalCents,
    })),
  );

  await tx.insert(payments).values(
    p.payments.map((pm) => ({
      receiptId,
      method: pm.method,
      amountCents: pm.amountCents,
      tenderedCents: pm.tenderedCents ?? null,
      changeCents: pm.changeCents ?? null,
      cardRef: pm.cardRef ?? null,
    })),
  );

  // Stock: deduct, NEVER reject. Negative stock is flagged, not refused.
  const applied = await applyMovements(
    tx,
    { storeId: device.storeId, deviceId: device.id },
    items.map((it) => ({
      movementUuid: deterministicUuid(`${op.opId}:${it.variantId}`),
      opId: op.opId,
      variantId: it.variantId,
      qtyChange: -it.qty,
      reason: 'sale' as const,
      refUuid: p.receiptUuid,
      occurredAt: new Date(p.createdAtDevice),
    })),
  );
  for (const a of applied) {
    if (a.qtyOnHand < 0) warnings.push(`negative_stock: variant=${a.variantId} qty=${a.qtyOnHand}`);
  }

  if (customerId) await earnPoints(tx, customerId, p.receiptUuid, p.totalCents);

  return { receiptNo: p.receiptNo, warnings };
}

/* ================================= RETURN ================================= */

async function applyReturn(tx: Tx, device: Device, op: ReturnOp): Promise<Applied> {
  const p = op.payload;
  const warnings: string[] = [];

  const [receipt] = await tx.select().from(receipts)
    .where(eq(receipts.receiptUuid, p.receiptUuid)).limit(1);

  // The sale may still be queued on ANOTHER terminal: roll back, let the client retry later.
  if (!receipt) {
    throw new OpError('dependency_missing', 'Original receipt has not been synced yet', true);
  }
  if (receipt.storeId !== device.storeId) {
    throw new OpError('invalid_reference', 'Receipt belongs to a different store');
  }

  // Lock the receipt's lines so two terminals returning the same item at the same moment
  // are serialised (the second one then sees the first one's qty_returned).
  const lines = await tx.select().from(receiptItems)
    .where(eq(receiptItems.receiptId, receipt.id))
    .orderBy(asc(receiptItems.id))
    .for('update');
  const byVariant = new Map(lines.map((l) => [l.variantId, l]));

  // What the customer really paid per line = line total - its share of the cart discount.
  const shares = allocateProportionally(receipt.discountCents, lines.map((l) => l.lineTotalCents));
  const paidByVariant = new Map(lines.map((l, i) => [l.variantId, l.lineTotalCents - shares[i]]));

  const prior = lines.length
    ? await tx.select({
        receiptItemId: returnItems.receiptItemId,
        refunded: sql<number>`coalesce(sum(${returnItems.refundCents}), 0)::int`,
      })
        .from(returnItems)
        .where(inArray(returnItems.receiptItemId, lines.map((l) => l.id)))
        .groupBy(returnItems.receiptItemId)
    : [];
  const refundedByItem = new Map(prior.map((r) => [r.receiptItemId, r.refunded]));

  for (const it of p.items) {
    const line = byVariant.get(it.variantId);
    if (!line) throw new OpError('unknown_item', `Variant ${it.variantId} is not on this receipt`);
    if (line.qtyReturned + it.qty > line.qty) {
      throw new OpError('over_return',
        `Variant ${it.variantId}: ${line.qtyReturned} of ${line.qty} already returned, ${it.qty} more is too many`);
    }
    // Audit the refund. We record what the terminal actually handed back.
    const expected = expectedRefundCents({
      paidCents: paidByVariant.get(it.variantId)!,
      qty: line.qty,
      qtyAlreadyReturned: line.qtyReturned,
      returningQty: it.qty,
      refundedSoFarCents: refundedByItem.get(line.id) ?? 0,
    });
    if (expected !== it.refundCents) {
      warnings.push(`refund_mismatch: variant=${it.variantId} terminal=${it.refundCents} server=${expected}`);
    }
  }
  const itemSum = p.items.reduce((a, x) => a + x.refundCents, 0);
  if (itemSum !== p.refundCents) warnings.push(`refund_total_mismatch: items=${itemSum} total=${p.refundCents}`);

  // A void cancels the WHOLE receipt: every remaining unit must be in this operation.
  if (p.type === 'void') {
    const incoming = new Map(p.items.map((i) => [i.variantId, i.qty]));
    const coversAll = lines.every((l) => l.qtyReturned + (incoming.get(l.variantId) ?? 0) === l.qty);
    if (!coversAll) throw new OpError('invalid_payload', 'A void must return every remaining item');
  }

  const [ret] = await tx.insert(returns).values({
    opId: op.opId,
    returnUuid: p.returnUuid,
    returnNo: p.returnNo,
    receiptId: receipt.id,
    storeId: receipt.storeId,
    deviceId: device.id,
    type: p.type,
    reason: p.reason ?? null,
    refundMethod: p.refundMethod,
    refundCents: p.refundCents,
    createdAtDevice: new Date(p.createdAtDevice),
  }).returning({ id: returns.id });

  await tx.insert(returnItems).values(
    p.items.map((it) => ({
      returnId: ret.id,
      receiptItemId: byVariant.get(it.variantId)!.id,
      variantId: it.variantId,
      qty: it.qty,
      refundCents: it.refundCents,
      restock: it.restock,
    })),
  );

  for (const it of p.items) {
    await tx.update(receiptItems)
      .set({ qtyReturned: sql`${receiptItems.qtyReturned} + ${it.qty}` })
      .where(eq(receiptItems.id, byVariant.get(it.variantId)!.id));
  }

  // Restore stock (+qty) for restockable lines. One movement per variant.
  await applyMovements(
    tx,
    { storeId: receipt.storeId, deviceId: device.id },
    p.items
      .filter((it) => it.restock)
      .map((it) => ({
        movementUuid: deterministicUuid(`${op.opId}:${it.variantId}`),
        opId: op.opId,
        variantId: it.variantId,
        qtyChange: it.qty,
        reason: (p.type === 'void' ? 'void' : 'return') as 'void' | 'return',
        refUuid: p.returnUuid,
        occurredAt: new Date(p.createdAtDevice),
      })),
  );

  // Receipt status is only 'completed' | 'voided'. Partial returns show in qty_returned.
  if (p.type === 'void') {
    await tx.update(receipts).set({ status: 'voided' }).where(eq(receipts.id, receipt.id));
  }

  if (receipt.customerId) await reversePoints(tx, receipt.customerId, p.returnUuid, p.refundCents);

  return { returnNo: p.returnNo, warnings };
}

/* ============================== error mapping ============================== */

function pgInfo(err: unknown): { code?: string; constraint?: string } {
  const e = err as { code?: string; constraint?: string; cause?: { code?: string; constraint?: string } };
  return { code: e?.code ?? e?.cause?.code, constraint: e?.constraint ?? e?.cause?.constraint };
}

function toErrorResult(opId: string, err: unknown): OpResult {
  if (err instanceof OpError) {
    return { opId, status: 'error', code: err.code, message: err.message, retryable: err.retryable };
  }
  const { code, constraint } = pgInfo(err);

  if (code === '23514') { // CHECK constraint: the data breaks a business rule
    return { opId, status: 'error', code: 'invalid_payload',
      message: `Data rule violated (${constraint ?? 'check constraint'})`, retryable: false };
  }
  if (code === '23503') { // FOREIGN KEY
    return { opId, status: 'error', code: 'invalid_reference',
      message: `Refers to something that does not exist (${constraint ?? 'foreign key'})`, retryable: false };
  }
  if (code === '23505') { // UNIQUE
    return { opId, status: 'error', code: 'conflict',
      message: `Already used by another record (${constraint ?? 'unique constraint'})`, retryable: false };
  }
  console.error(`[sync] op ${opId} failed:`, err);
  return { opId, status: 'error', code: 'server_error', message: 'Internal error, will retry', retryable: true };
}
