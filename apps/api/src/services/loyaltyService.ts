import { eq } from 'drizzle-orm';
import type { DbOrTx } from '../db/client.js';
import { customers, loyaltyLedger } from '../db/schema.js';

/** MVP rule: 1 point per whole dollar paid. Easy to swap for tiers later. */
export const pointsForTotal = (totalCents: number) => Math.floor(totalCents / 100);

export async function customerExists(tx: DbOrTx, customerId: number): Promise<boolean> {
  const rows = await tx.select({ id: customers.id }).from(customers)
    .where(eq(customers.id, customerId)).limit(1);
  return rows.length > 0;
}

/** Idempotent via UNIQUE(ref_uuid, reason): a retry never awards points twice. */
export async function earnPoints(tx: DbOrTx, customerId: number, receiptUuid: string, totalCents: number) {
  const pts = pointsForTotal(totalCents);
  if (pts <= 0) return;
  await tx.insert(loyaltyLedger)
    .values({ customerId, pointsChange: pts, reason: 'earn', refUuid: receiptUuid })
    .onConflictDoNothing();
}

export async function reversePoints(tx: DbOrTx, customerId: number, returnUuid: string, refundCents: number) {
  const pts = pointsForTotal(refundCents);
  if (pts <= 0) return;
  await tx.insert(loyaltyLedger)
    .values({ customerId, pointsChange: -pts, reason: 'return_reversal', refUuid: returnUuid })
    .onConflictDoNothing();
}
