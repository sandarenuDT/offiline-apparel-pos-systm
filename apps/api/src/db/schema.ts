import {
  pgTable, integer, bigint, text, boolean, timestamp, uuid, char, jsonb,
  unique, uniqueIndex, index, primaryKey, check, foreignKey,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';


const id = () => integer('id').primaryKey().generatedAlwaysAsIdentity();
const bigId = () => bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity();
const ts = (name: string) => timestamp(name, { withTimezone: true });
const updatedAt = () => ts('updated_at').notNull().defaultNow().$onUpdate(() => new Date());


export const stores = pgTable('stores', {
  id: id(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  address: text('address'),
  currency: char('currency', { length: 3 }).notNull().default('AUD'),
  taxRateBp: integer('tax_rate_bp').notNull().default(1000),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [
  check('chk_store_tax_rate', sql`${t.taxRateBp} BETWEEN 0 AND 10000`),
]);

export const devices = pgTable('devices', {
  id: id(),
  storeId: integer('store_id').notNull().references(() => stores.id),
  code: text('code').notNull().unique(),
  tokenHash: char('token_hash', { length: 64 }).notNull(),
  isActive: boolean('is_active').notNull().default(true),
  lastSeenAt: ts('last_seen_at'),
}, (t) => [
  index('idx_devices_store').on(t.storeId),
  unique('uq_device_store').on(t.id, t.storeId),
]);

export const employees = pgTable('employees', {
  id: id(),
  storeId: integer('store_id').notNull().references(() => stores.id),
  username: text('username').notNull(),
  displayName: text('display_name').notNull(),
  passwordSalt: char('password_salt', { length: 32 }).notNull(),
  passwordHash: char('password_hash', { length: 64 }).notNull(),
  role: text('role').notNull(),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [
  uniqueIndex('uq_employees_store_username').on(t.storeId, sql`lower(${t.username})`),
  check('chk_employees_role', sql`${t.role} IN ('admin', 'cashier')`),
  index('idx_employees_store').on(t.storeId),
]);

export const employeeSessions = pgTable('employee_sessions', {
  id: uuid('id').primaryKey(),
  employeeId: integer('employee_id').notNull().references(() => employees.id),
  deviceId: integer('device_id').notNull().references(() => devices.id),
  tokenHash: char('token_hash', { length: 64 }).notNull().unique(),
  expiresAt: ts('expires_at').notNull(),
  revokedAt: ts('revoked_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [
  index('idx_employee_sessions_employee').on(t.employeeId),
  index('idx_employee_sessions_expiry').on(t.expiresAt),
]);


export const categories = pgTable('categories', {
  id: id(),
  name: text('name').notNull().unique(),
  updatedAt: updatedAt(),
});

export const products = pgTable('products', {
  id: id(),
  categoryId: integer('category_id').references(() => categories.id),
  name: text('name').notNull(),
  brand: text('brand'),
  description: text('description'),
  basePriceCents: integer('base_price_cents').notNull(),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: updatedAt(),
}, (t) => [
  check('chk_product_base_price', sql`${t.basePriceCents} >= 0`),
  index('idx_products_updated').on(t.updatedAt),
  index('idx_products_category').on(t.categoryId),
]);

export const productVariants = pgTable('product_variants', {
  id: id(),
  productId: integer('product_id').notNull().references(() => products.id),
  sku: text('sku').notNull().unique(),
  barcode: text('barcode').unique(),
  size: text('size').notNull(),
  color: text('color').notNull(),
  priceCents: integer('price_cents').notNull(),
  costCents: integer('cost_cents'),
  reorderLevel: integer('reorder_level').notNull().default(0),
  isActive: boolean('is_active').notNull().default(true),
  updatedAt: updatedAt(),
}, (t) => [
  unique('uq_variant_combo').on(t.productId, t.size, t.color),
  check('chk_variant_price', sql`${t.priceCents} >= 0`),
  check('chk_variant_cost', sql`${t.costCents} IS NULL OR ${t.costCents} >= 0`),
  check('chk_variant_reorder', sql`${t.reorderLevel} >= 0`),
  index('idx_variants_updated').on(t.updatedAt),
  index('idx_variants_product').on(t.productId),
]);

export const promotions = pgTable('promotions', {
  id: id(),
  name: text('name').notNull(),
  type: text('type').notNull(), 
  ruleJson: jsonb('rule_json').notNull(),
  startsAt: ts('starts_at'),
  endsAt: ts('ends_at'),
  storeId: integer('store_id').references(() => stores.id),
  isActive: boolean('is_active').notNull().default(true),
  updatedAt: updatedAt(), 
}, (t) => [
  check('chk_promotion_type', sql`${t.type} IN ('percent', 'fixed', 'bogo', 'bundle')`),
  check('chk_promotion_window', sql`${t.startsAt} IS NULL OR ${t.endsAt} IS NULL OR ${t.endsAt} > ${t.startsAt}`),
  index('idx_promotions_store').on(t.storeId),
  index('idx_promotions_updated').on(t.updatedAt),
]);

export const customers = pgTable('customers', {
  id: id(),
  name: text('name').notNull(),
  phone: text('phone').unique(), 
  email: text('email'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: updatedAt(),
}, (t) => [
  uniqueIndex('uq_customers_email_lower').on(sql`lower(${t.email})`),
]);



export const syncOperations = pgTable('sync_operations', {
  opId: uuid('op_id').primaryKey(),
  deviceId: integer('device_id').notNull().references(() => devices.id),
  deviceSeq: bigint('device_seq', { mode: 'number' }).notNull(),
  opType: text('op_type').notNull(),
  payloadHash: char('payload_hash', { length: 64 }).notNull(),
  resultJson: jsonb('result_json'),
  appliedAt: ts('applied_at').notNull().defaultNow(),
}, (t) => [
  unique('uq_sync_device_seq').on(t.deviceId, t.deviceSeq),
  check('chk_sync_device_seq', sql`${t.deviceSeq} > 0`),
  check('chk_sync_op_type', sql`${t.opType} IN ('sale', 'return')`),
  index('idx_sync_device').on(t.deviceId),
  index('idx_sync_applied').on(t.appliedAt),
]);



export const stockMovements = pgTable('stock_movements', {
  id: bigId(),
  movementUuid: uuid('movement_uuid').notNull().unique(),
  opId: uuid('op_id').references(() => syncOperations.opId),
  storeId: integer('store_id').notNull().references(() => stores.id),
  variantId: integer('variant_id').notNull().references(() => productVariants.id),
  qtyChange: integer('qty_change').notNull(),
  reason: text('reason').notNull(),
  refUuid: uuid('ref_uuid'),
  note: text('note'),
  deviceId: integer('device_id'),
  occurredAt: ts('occurred_at').notNull(),
  recordedAt: ts('recorded_at').notNull().defaultNow(),
}, (t) => [
  check('chk_stock_movement_qty', sql`${t.qtyChange} <> 0`),
  check('chk_stock_movement_reason', sql`${t.reason} IN (
    'sale', 'return', 'void', 'purchase', 'adjustment',
    'transfer_in', 'transfer_out', 'opening'
  )`),
  check('chk_stock_movement_sign', sql`CASE
    WHEN ${t.reason} IN ('sale', 'transfer_out') THEN ${t.qtyChange} < 0
    WHEN ${t.reason} IN ('return', 'void', 'purchase', 'transfer_in') THEN ${t.qtyChange} > 0
    ELSE true END`),
  foreignKey({
    name: 'fk_mov_device_store',
    columns: [t.deviceId, t.storeId],
    foreignColumns: [devices.id, devices.storeId],
  }),
  unique('uq_stock_operation_variant').on(t.opId, t.variantId),
  index('idx_mov_store_variant').on(t.storeId, t.variantId),
  index('idx_mov_occurred').on(t.occurredAt),
]);

export const stockLevels = pgTable('stock_levels', {
  storeId: integer('store_id').notNull().references(() => stores.id),
  variantId: integer('variant_id').notNull().references(() => productVariants.id),
  qtyOnHand: integer('qty_on_hand').notNull().default(0),
  updatedAt: updatedAt(),
}, (t) => [
  primaryKey({ columns: [t.storeId, t.variantId] }),
  index('idx_levels_variant').on(t.variantId),
]);

//loyalty ledger 

export const loyaltyLedger = pgTable('loyalty_ledger', {
  id: bigId(),
  customerId: integer('customer_id').notNull().references(() => customers.id),
  pointsChange: integer('points_change').notNull(),
  reason: text('reason').notNull(), // earn | redeem | return_reversal | adjustment
  refUuid: uuid('ref_uuid'),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [
  unique('uq_loyalty_once').on(t.refUuid, t.reason),
  check('chk_loyalty_reason', sql`${t.reason} IN ('earn', 'redeem', 'return_reversal', 'adjustment')`),
  check('chk_loyalty_points', sql`${t.pointsChange} <> 0`),
  index('idx_loyalty_customer').on(t.customerId),
]);

// SALES

export const receipts = pgTable('receipts', {
  id: bigId(),
  opId: uuid('op_id').notNull().unique().references(() => syncOperations.opId),
  receiptUuid: uuid('receipt_uuid').notNull().unique(),
  receiptNo: text('receipt_no').notNull().unique(),
  storeId: integer('store_id').notNull().references(() => stores.id),
  deviceId: integer('device_id').notNull(),
  customerId: integer('customer_id').references(() => customers.id),
  cashierName: text('cashier_name'),
  subtotalCents: integer('subtotal_cents').notNull(),
  discountType: text('discount_type').notNull().default('none'),
  discountValue: integer('discount_value').notNull().default(0),
  discountCents: integer('discount_cents').notNull().default(0),
  taxRateBp: integer('tax_rate_bp').notNull(), // snapshot of the rate used
  taxCents: integer('tax_cents').notNull(),
  totalCents: integer('total_cents').notNull(),
  status: text('status').notNull().default('completed'),
  createdAtDevice: ts('created_at_device').notNull(),
  receivedAt: ts('received_at').notNull().defaultNow(),
}, (t) => [
  foreignKey({
    name: 'fk_receipt_device_store',
    columns: [t.deviceId, t.storeId],
    foreignColumns: [devices.id, devices.storeId],
  }),
  check('chk_receipt_amounts', sql`
    ${t.subtotalCents} >= 0
    AND ${t.discountValue} >= 0
    AND ${t.discountCents} >= 0
    AND ${t.discountCents} <= ${t.subtotalCents}
    AND ${t.taxRateBp} BETWEEN 0 AND 10000
    AND ${t.taxCents} >= 0
    AND ${t.totalCents} >= 0
  `),
  check('chk_receipt_discount_type', sql`${t.discountType} IN ('none', 'percent', 'fixed')`),
  check('chk_receipt_discount_consistency', sql`
    (${t.discountType} = 'none' AND ${t.discountValue} = 0 AND ${t.discountCents} = 0)
    OR ${t.discountType} <> 'none'
  `),
  check('chk_receipt_percent', sql`${t.discountType} <> 'percent' OR ${t.discountValue} <= 10000`),
  check('chk_receipt_status', sql`${t.status} IN ('completed', 'voided')`),
  index('idx_receipts_store_date').on(t.storeId, t.createdAtDevice),
  index('idx_receipts_device').on(t.deviceId),
  index('idx_receipts_customer').on(t.customerId),
]);

export const receiptItems = pgTable('receipt_items', {
  id: bigId(),
  receiptId: bigint('receipt_id', { mode: 'number' }).notNull().references(() => receipts.id),
  variantId: integer('variant_id').notNull().references(() => productVariants.id),
  skuSnapshot: text('sku_snapshot').notNull(),
  nameSnapshot: text('name_snapshot').notNull(),
  sizeSnapshot: text('size_snapshot').notNull(),
  colorSnapshot: text('color_snapshot').notNull(),
  qty: integer('qty').notNull(),
  unitPriceCents: integer('unit_price_cents').notNull(),
  lineDiscountCents: integer('line_discount_cents').notNull().default(0),
  promotionId: integer('promotion_id').references(() => promotions.id),
  lineTotalCents: integer('line_total_cents').notNull(),
  qtyReturned: integer('qty_returned').notNull().default(0),
}, (t) => [
  check('chk_receipt_item_qty', sql`${t.qty} > 0`),
  check('chk_receipt_item_prices', sql`
    ${t.unitPriceCents} >= 0
    AND ${t.lineDiscountCents} >= 0
    AND ${t.lineDiscountCents} <= ${t.qty} * ${t.unitPriceCents}
    AND ${t.lineTotalCents} = ${t.qty} * ${t.unitPriceCents} - ${t.lineDiscountCents}
  `),
  check('chk_receipt_item_returned', sql`${t.qtyReturned} >= 0 AND ${t.qtyReturned} <= ${t.qty}`),
  index('idx_items_receipt').on(t.receiptId),
  index('idx_items_variant').on(t.variantId),
]);

export const payments = pgTable('payments', {
  id: bigId(),
  receiptId: bigint('receipt_id', { mode: 'number' }).notNull().references(() => receipts.id),
  method: text('method').notNull(), // cash | card
  amountCents: integer('amount_cents').notNull(),
  tenderedCents: integer('tendered_cents'),
  changeCents: integer('change_cents'),
  cardRef: text('card_ref'),
}, (t) => [
  check('chk_payment_method', sql`${t.method} IN ('cash', 'card')`),
  check('chk_payment_amount', sql`${t.amountCents} >= 0`),
  // Tender/change only make sense for cash, and must reconcile.
  check('chk_payment_cash_fields', sql`
    ${t.method} = 'cash'
    OR (${t.tenderedCents} IS NULL AND ${t.changeCents} IS NULL)
  `),
  check('chk_payment_tender', sql`
    ${t.tenderedCents} IS NULL
    OR (
      ${t.tenderedCents} >= ${t.amountCents}
      AND (${t.changeCents} IS NULL OR ${t.changeCents} = ${t.tenderedCents} - ${t.amountCents})
    )
  `),
  check('chk_payment_change', sql`${t.changeCents} IS NULL OR ${t.changeCents} >= 0`),
  index('idx_payments_receipt').on(t.receiptId),
]);

export const returns = pgTable('returns', {
  id: bigId(),
  opId: uuid('op_id').notNull().unique().references(() => syncOperations.opId),
  returnUuid: uuid('return_uuid').notNull().unique(),
  returnNo: text('return_no').notNull().unique(),
  receiptId: bigint('receipt_id', { mode: 'number' }).notNull().references(() => receipts.id),
  storeId: integer('store_id').notNull().references(() => stores.id),
  deviceId: integer('device_id').notNull(),
  type: text('type').notNull(), // return | void
  reason: text('reason'),
  refundMethod: text('refund_method').notNull(), 
  refundCents: integer('refund_cents').notNull(),
  createdAtDevice: ts('created_at_device').notNull(),
  receivedAt: ts('received_at').notNull().defaultNow(),
}, (t) => [
  foreignKey({
    name: 'fk_return_device_store',
    columns: [t.deviceId, t.storeId],
    foreignColumns: [devices.id, devices.storeId],
  }),
  check('chk_return_type', sql`${t.type} IN ('return', 'void')`),
  check('chk_return_refund_method', sql`${t.refundMethod} IN ('cash', 'card', 'store_credit')`),
  check('chk_return_refund', sql`${t.refundCents} >= 0`),
  index('idx_returns_receipt').on(t.receiptId),
  index('idx_returns_store_date').on(t.storeId, t.createdAtDevice),
]);

export const returnItems = pgTable('return_items', {
  id: bigId(),
  returnId: bigint('return_id', { mode: 'number' }).notNull().references(() => returns.id),
  receiptItemId: bigint('receipt_item_id', { mode: 'number' }).notNull().references(() => receiptItems.id),
  variantId: integer('variant_id').notNull().references(() => productVariants.id),
  qty: integer('qty').notNull(),
  refundCents: integer('refund_cents').notNull(),
  restock: boolean('restock').notNull().default(true),
}, (t) => [
  unique('uq_return_receipt_item').on(t.returnId, t.receiptItemId),
  check('chk_return_item_qty', sql`${t.qty} > 0`),
  check('chk_return_item_refund', sql`${t.refundCents} >= 0`),
  index('idx_return_items_receipt_item').on(t.receiptItemId),
]);
