import { z } from 'zod';

export const uuidSchema = z.string().uuid();
export const nonNegIntSchema = z.number().int().min(0);
export const posIntSchema = z.number().int().positive();
export const taxRateBpSchema = z.number().int().min(0).max(10_000);

export const discountTypeSchema = z.enum(['none', 'percent', 'fixed']);
export const paymentMethodSchema = z.enum(['cash', 'card']);
export const refundMethodSchema = z.enum(['cash', 'card', 'store_credit']);
export const returnKindSchema = z.enum(['return', 'void']);

export const saleLineSchema = z
  .object({
    variantId: posIntSchema,
    skuSnapshot: z.string().min(1).max(128),
    nameSnapshot: z.string().min(1).max(255),
    sizeSnapshot: z.string().min(1).max(64),
    colorSnapshot: z.string().min(1).max(64),
    qty: posIntSchema,
    unitPriceCents: nonNegIntSchema,
    lineDiscountCents: nonNegIntSchema.default(0),
    promotionId: posIntSchema.nullable().optional(),
    lineTotalCents: nonNegIntSchema,
  })
  .superRefine((line, ctx) => {
    const gross = line.qty * line.unitPriceCents;
    if (line.lineDiscountCents > gross) {
      ctx.addIssue({
        code: 'custom',
        path: ['lineDiscountCents'],
        message: 'lineDiscountCents cannot exceed qty * unitPriceCents',
      });
    }
    if (line.lineTotalCents !== gross - line.lineDiscountCents) {
      ctx.addIssue({
        code: 'custom',
        path: ['lineTotalCents'],
        message: 'lineTotalCents must equal qty * unitPriceCents - lineDiscountCents',
      });
    }
  });

export const salePaymentSchema = z
  .object({
    method: paymentMethodSchema,
    amountCents: nonNegIntSchema,
    tenderedCents: nonNegIntSchema.nullable().optional(),
    changeCents: nonNegIntSchema.nullable().optional(),
    cardRef: z.string().max(128).nullable().optional(),
  })
  .superRefine((payment, ctx) => {
    if (payment.method !== 'cash') {
      if (payment.tenderedCents !== undefined && payment.tenderedCents !== null) {
        ctx.addIssue({
          code: 'custom',
          path: ['tenderedCents'],
          message: 'tenderedCents must be null/omitted for card payments',
        });
      }
      if (payment.changeCents !== undefined && payment.changeCents !== null) {
        ctx.addIssue({
          code: 'custom',
          path: ['changeCents'],
          message: 'changeCents must be null/omitted for card payments',
        });
      }
      return;
    }

    if (payment.tenderedCents !== undefined && payment.tenderedCents !== null) {
      if (payment.tenderedCents < payment.amountCents) {
        ctx.addIssue({
          code: 'custom',
          path: ['tenderedCents'],
          message: 'tenderedCents must be >= amountCents',
        });
      }
      if (
        payment.changeCents !== undefined &&
        payment.changeCents !== null &&
        payment.changeCents !== payment.tenderedCents - payment.amountCents
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['changeCents'],
          message: 'changeCents must equal tenderedCents - amountCents',
        });
      }
    }
  });

// export const salePayloadSchema = z
//   .object({
//     receiptUuid: uuidSchema,
//     receiptNo: z.string().min(1).max(64),
//     customerId: posIntSchema.nullable().optional(),
//     cashierName: z.string().max(120).nullable().optional(),
//     subtotalCents: nonNegIntSchema,
//     discountType: discountTypeSchema,
//     discountValue: nonNegIntSchema,
//     discountCents: nonNegIntSchema,
//     taxRateBp: taxRateBpSchema,
//     taxCents: nonNegIntSchema,
//     totalCents: nonNegIntSchema,
//     items: z.array(saleLineSchema).min(1),
//     payments: z.array(salePaymentSchema).min(1),
//   })
export const salePayloadSchema = z
  .object({
    receiptUuid: uuidSchema,
    receiptNo: z.string().min(1).max(64),
    customerId: posIntSchema.nullable().optional(),
    cashierName: z.string().max(120).nullable().optional(),
    subtotalCents: nonNegIntSchema,
    discountType: discountTypeSchema,
    discountValue: nonNegIntSchema,
    discountCents: nonNegIntSchema,
    taxRateBp: taxRateBpSchema.optional(),
    taxCents: nonNegIntSchema,
    totalCents: nonNegIntSchema,
    createdAtDevice: z.string().datetime({ offset: true }),
    items: z.array(saleLineSchema).min(1),
    payments: z.array(salePaymentSchema).min(1),
  })
  .superRefine((sale, ctx) => {
    if (sale.discountCents > sale.subtotalCents) {
      ctx.addIssue({
        code: 'custom',
        path: ['discountCents'],
        message: 'discountCents cannot exceed subtotalCents',
      });
    }
    if (
      sale.discountType === 'none' &&
      (sale.discountValue !== 0 || sale.discountCents !== 0)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['discountValue'],
        message: 'discountValue and discountCents must be 0 when discountType is none',
      });
    }
    if (sale.discountType === 'percent' && sale.discountValue > 10_000) {
      ctx.addIssue({
        code: 'custom',
        path: ['discountValue'],
        message: 'percent discountValue (basis points) must be <= 10000',
      });
    }

    const computedSubtotal = sale.items.reduce((sum, item) => sum + item.lineTotalCents, 0);
    if (computedSubtotal !== sale.subtotalCents) {
      ctx.addIssue({
        code: 'custom',
        path: ['subtotalCents'],
        message: `subtotalCents (${sale.subtotalCents}) does not match sum of item lineTotalCents (${computedSubtotal})`,
      });
    }

    const totalPaid = sale.payments.reduce((sum, p) => sum + p.amountCents, 0);
    if (totalPaid < sale.totalCents) {
      ctx.addIssue({
        code: 'custom',
        path: ['payments'],
        message: `Total payment amount (${totalPaid}) is less than totalCents (${sale.totalCents})`,
      });
    }
  });

export const returnItemSchema = z.object({
  receiptItemId: posIntSchema.optional(),
  variantId: posIntSchema,
  qty: posIntSchema,
  refundCents: nonNegIntSchema,
  restock: z.boolean().default(true),
});

// export const returnPayloadSchema = z.object({
//   returnUuid: uuidSchema,
//   returnNo: z.string().min(1).max(64),
//   receiptUuid: uuidSchema,
//   type: returnKindSchema,
//   reason: z.string().max(500).nullable().optional(),
//   refundMethod: refundMethodSchema,
//   refundCents: nonNegIntSchema,
//   items: z.array(returnItemSchema).min(1),
// });

// export const syncOperationSchema = z.discriminatedUnion('opType', [
//   z.object({
//     opId: uuidSchema,
//     deviceSeq: posIntSchema,
//     opType: z.literal('sale'),
//     createdAtDevice: z.string().datetime({ offset: true }),
//     payload: salePayloadSchema,
//   }),
//   z.object({
//     opId: uuidSchema,
//     deviceSeq: posIntSchema,
//     opType: z.literal('return'),
//     createdAtDevice: z.string().datetime({ offset: true }),
//     payload: returnPayloadSchema,
//   }),
// ]);
export const returnPayloadSchema = z.object({
  returnUuid: uuidSchema,
  returnNo: z.string().min(1).max(64),
  receiptUuid: uuidSchema,
  type: returnKindSchema.default('return'),
  reason: z.string().max(500).nullable().optional(),
  refundMethod: refundMethodSchema,
  refundCents: nonNegIntSchema,
  createdAtDevice: z.string().datetime({ offset: true }),
  items: z.array(returnItemSchema).min(1),
});

export const syncOperationSchema = z.discriminatedUnion('type', [
  z.object({
    opId: uuidSchema,
    deviceSeq: posIntSchema,
    type: z.literal('sale'),
    payload: salePayloadSchema,
  }),
  z.object({
    opId: uuidSchema,
    deviceSeq: posIntSchema,
    type: z.literal('return'),
    payload: returnPayloadSchema,
  }),
]);

export const SyncOpSchema = syncOperationSchema;

export type SaleOp = Extract<z.infer<typeof SyncOpSchema>, { type: 'sale' }>;
export type ReturnOp = Extract<z.infer<typeof SyncOpSchema>, { type: 'return' }>;
export type OpResult =
  | {
      opId: string;
      status: 'accepted' | 'duplicate';
      receiptNo?: string;
      returnNo?: string;
      warnings: string[];
    }
  | {
      opId: string;
      status: 'error';
      code:
        | 'invalid_payload'
        | 'op_id_conflict'
        | 'dependency_missing'
        | 'invalid_reference'
        | 'unknown_item'
        | 'over_return'
        | 'conflict'
        | 'server_error';
      message: string;
      retryable: boolean;
    };

export const syncBatchRequestSchema = z.object({
  operations: z.array(syncOperationSchema).min(1).max(100),
});

export const SyncRequestSchema = z.object({
  ops: z.array(syncOperationSchema).min(1).max(100),
});

export type SyncResponse = {
  serverTime: string;
  results: OpResult[];
};

export const catalogQuerySchema = z.object({
  since: z.string().datetime({ offset: true }).optional(),
  search: z.string().max(120).optional(),
  includeInactive: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
});

export const receiptsQuerySchema = z.object({
  since: z.string().datetime({ offset: true }).optional(),
  receiptNo: z.string().max(64).optional(),
  q: z.string().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export const stockAdjustmentSchema = z
  .object({
    storeId: posIntSchema.optional(),
    variantId: posIntSchema,
    qtyChange: z.number().int().refine((n) => n !== 0, {
      message: 'qtyChange must be non-zero',
    }),
    reason: z.enum(['adjustment', 'purchase', 'transfer_in', 'transfer_out', 'opening']),
    note: z.string().max(500).nullable().optional(),
  })
  .superRefine((val, ctx) => {
    if (val.reason === 'purchase' || val.reason === 'transfer_in') {
      if (val.qtyChange <= 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['qtyChange'],
          message: `qtyChange must be > 0 for reason "${val.reason}"`,
        });
      }
    }
    if (val.reason === 'transfer_out' && val.qtyChange >= 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['qtyChange'],
        message: 'qtyChange must be < 0 for reason "transfer_out"',
      });
    }
  });
