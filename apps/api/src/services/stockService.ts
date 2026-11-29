import { sql } from 'drizzle-orm';
import type { DbOrTx } from '../db/client.js';
import { stockLevels, stockMovements } from '../db/schema.js';

export type MovementReason =
  | 'sale' | 'return' | 'void' | 'purchase' | 'adjustment'
  | 'transfer_in' | 'transfer_out' | 'opening';

export type NewMovement = {
  movementUuid: string;
  /** The sync operation that caused this movement (null for back-office adjustments). */
  opId?: string | null;
  variantId: number;
  /** Must be non-zero, and its sign must match the reason (the DB enforces both). */
  qtyChange: number;
  reason: MovementReason;
  refUuid?: string | null;
  note?: string | null;
  occurredAt: Date;
};

export type AppliedMovement = { variantId: number; qtyOnHand: number; qtyChange: number };

/**
 * Writes stock movements (append-only ledger) AND updates the cached stock_levels
 * in the SAME transaction.
 *
 *  - Idempotent: a movement_uuid that already exists is skipped (UNIQUE).
 *  - One movement per (operation, variant): uq_stock_operation_variant. Callers pass
 *    movements already aggregated per variant.
 *  - Atomic: qty_on_hand = qty_on_hand + delta (never read-modify-write), so two
 *    simultaneous syncs cannot overwrite each other.
 *  - Negative stock is ALLOWED. A paid sale is a fact; the owner resolves the
 *    discrepancy later (GET /api/admin/discrepancies).
 *  - Variants are processed in ascending id order so concurrent transactions lock
 *    rows in the same order (prevents deadlocks).
 */
export async function applyMovements(
  tx: DbOrTx,
  ctx: { storeId: number; deviceId: number | null },
  movements: NewMovement[],
): Promise<AppliedMovement[]> {
  const applied: AppliedMovement[] = [];
  const ordered = [...movements].sort((a, b) => a.variantId - b.variantId);

  for (const m of ordered) {
    const inserted = await tx
      .insert(stockMovements)
      .values({
        movementUuid: m.movementUuid,
        opId: m.opId ?? null,
        storeId: ctx.storeId,
        variantId: m.variantId,
        qtyChange: m.qtyChange,
        reason: m.reason,
        refUuid: m.refUuid ?? null,
        note: m.note ?? null,
        deviceId: ctx.deviceId,
        occurredAt: m.occurredAt,
      })
      .onConflictDoNothing({ target: stockMovements.movementUuid })
      .returning({ id: stockMovements.id });

    if (inserted.length === 0) continue; // already applied earlier

    const [level] = await tx
      .insert(stockLevels)
      .values({ storeId: ctx.storeId, variantId: m.variantId, qtyOnHand: m.qtyChange })
      .onConflictDoUpdate({
        target: [stockLevels.storeId, stockLevels.variantId],
        set: {
          qtyOnHand: sql`${stockLevels.qtyOnHand} + ${m.qtyChange}`,
          updatedAt: sql`now()`,
        },
      })
      .returning({ qtyOnHand: stockLevels.qtyOnHand });

    applied.push({ variantId: m.variantId, qtyOnHand: level.qtyOnHand, qtyChange: m.qtyChange });
  }
  return applied;
}
