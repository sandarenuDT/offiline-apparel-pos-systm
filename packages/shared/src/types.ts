export type DiscountType = 'none' | 'percent' | 'fixed';
export type PaymentMethod = 'cash' | 'card';
export type RefundMethod = 'cash' | 'card' | 'store_credit';
export type ReturnKind = 'return' | 'void';
export type ReceiptStatus = 'completed' | 'voided';
export type SyncOpType = 'sale' | 'return';
export type PromotionType = 'percent' | 'fixed' | 'bogo' | 'bundle';
export type StockMovementReason =
  | 'sale'
  | 'return'
  | 'void'
  | 'purchase'
  | 'adjustment'
  | 'transfer_in'
  | 'transfer_out'
  | 'opening';
export type LoyaltyReason = 'earn' | 'redeem' | 'return_reversal' | 'adjustment';

export interface PromotionScope {
  categoryIds?: number[];
  productIds?: number[];
  variantIds?: number[];
}

export type PromotionRule =
  | (PromotionScope & {
      type: 'percent';
      discountBp: number;
      minQty?: number;
    })
  | (PromotionScope & {
      type: 'fixed';
      discountCents: number;
      minQty?: number;
    })
  | (PromotionScope & {
      type: 'bogo';
      buyQty: number;
      getQty: number;
      discountBp?: number;
    })
  | (PromotionScope & {
      type: 'bundle';
      bundleQty: number;
      bundlePriceCents: number;
    });

export interface CatalogStoreInfo {
  id: number;
  code: string;
  name: string;
  address: string | null;
  currency: string;
  taxRateBp: number;
}

export interface CatalogCategory {
  id: number;
  name: string;
  updatedAt: string;
}

export interface CatalogProduct {
  id: number;
  categoryId: number | null;
  name: string;
  brand: string | null;
  description: string | null;
  basePriceCents: number;
  isActive: boolean;
  updatedAt: string;
}

export interface CatalogVariant {
  id: number;
  productId: number;
  sku: string;
  barcode: string | null;
  size: string;
  color: string;
  priceCents: number;
  costCents: number | null;
  reorderLevel: number;
  qtyOnHand: number;
  isActive: boolean;
  updatedAt: string;
}

export interface CatalogPromotion {
  id: number;
  name: string;
  type: PromotionType;
  ruleJson: Record<string, unknown>;
  startsAt: string | null;
  endsAt: string | null;
  storeId: number | null;
  isActive: boolean;
  updatedAt: string;
}

export interface CatalogResponse {
  serverTime: string;
  store: CatalogStoreInfo;
  categories: CatalogCategory[];
  products: CatalogProduct[];
  variants: CatalogVariant[];
  promotions: CatalogPromotion[];
}

export interface CartLineInput {
  variantId: number;
  productId?: number;
  categoryId?: number | null;
  qty: number;
  unitPriceCents: number;
  explicitLineDiscountCents?: number;
  promotionId?: number | null;
}

export interface CartDiscountInput {
  type: DiscountType;
  value: number;
}

export interface CartCalculationInput {
  lines: CartLineInput[];
  discount?: CartDiscountInput;
  taxRateBp: number;
  promotions?: CatalogPromotion[];
  now?: Date;
}

export interface CalculatedLine {
  variantId: number;
  qty: number;
  unitPriceCents: number;
  grossCents: number;
  lineDiscountCents: number;
  promotionId: number | null;
  lineTotalCents: number;
}

export interface CartCalculationResult {
  lines: CalculatedLine[];
  subtotalCents: number;
  discountType: DiscountType;
  discountValue: number;
  discountCents: number;
  taxableCents: number;
  taxRateBp: number;
  taxCents: number;
  totalCents: number;
}

export interface SaleLinePayload {
  variantId: number;
  skuSnapshot: string;
  nameSnapshot: string;
  sizeSnapshot: string;
  colorSnapshot: string;
  qty: number;
  unitPriceCents: number;
  lineDiscountCents: number;
  promotionId?: number | null;
  lineTotalCents: number;
}

export interface SalePaymentPayload {
  method: PaymentMethod;
  amountCents: number;
  tenderedCents?: number | null;
  changeCents?: number | null;
  cardRef?: string | null;
}

export interface SaleOperationPayload {
  receiptUuid: string;
  receiptNo: string;
  customerId?: number | null;
  cashierName?: string | null;
  subtotalCents: number;
  discountType: DiscountType;
  discountValue: number;
  discountCents: number;
  taxRateBp: number;
  taxCents: number;
  totalCents: number;
  items: SaleLinePayload[];
  payments: SalePaymentPayload[];
}

export interface ReturnItemPayload {
  receiptItemId?: number;
  variantId: number;
  qty: number;
  refundCents: number;
  restock: boolean;
}

export interface ReturnOperationPayload {
  returnUuid: string;
  returnNo: string;
  receiptUuid: string;
  type: ReturnKind;
  reason?: string | null;
  refundMethod: RefundMethod;
  refundCents: number;
  items: ReturnItemPayload[];
}

export type SyncOperationEnvelope =
  | {
      opId: string;
      deviceSeq: number;
      opType: 'sale';
      createdAtDevice: string;
      payload: SaleOperationPayload;
    }
  | {
      opId: string;
      deviceSeq: number;
      opType: 'return';
      createdAtDevice: string;
      payload: ReturnOperationPayload;
    };

export interface SyncBatchRequest {
  operations: SyncOperationEnvelope[];
}

export interface SyncWarning {
  type: 'NEGATIVE_STOCK' | 'PRICE_MISMATCH' | 'TAX_RATE_MISMATCH';
  message: string;
  variantId?: number;
  qtyOnHand?: number;
}

export type SyncOpStatus = 'applied' | 'duplicate' | 'conflict' | 'rejected';

export interface SyncOperationResult {
  opId: string;
  deviceSeq: number;
  opType: SyncOpType;
  status: SyncOpStatus;
  result?: Record<string, unknown>;
  error?: string;
  warnings?: SyncWarning[];
}

export interface SyncBatchResponse {
  serverTime: string;
  results: SyncOperationResult[];
}

export interface ReceiptItemDetail {
  id: number;
  variantId: number;
  skuSnapshot: string;
  nameSnapshot: string;
  sizeSnapshot: string;
  colorSnapshot: string;
  qty: number;
  unitPriceCents: number;
  lineDiscountCents: number;
  promotionId: number | null;
  lineTotalCents: number;
  qtyReturned: number;
}

export interface ReceiptPaymentDetail {
  id: number;
  method: PaymentMethod;
  amountCents: number;
  tenderedCents: number | null;
  changeCents: number | null;
  cardRef: string | null;
}

export interface ReturnItemDetail {
  id: number;
  receiptItemId: number;
  variantId: number;
  qty: number;
  refundCents: number;
  restock: boolean;
}

export interface ReturnDetail {
  id: number;
  returnUuid: string;
  returnNo: string;
  type: ReturnKind;
  reason: string | null;
  refundMethod: RefundMethod;
  refundCents: number;
  createdAtDevice: string;
  receivedAt: string;
  items: ReturnItemDetail[];
}

export interface ReceiptDetail {
  id: number;
  receiptUuid: string;
  receiptNo: string;
  storeId: number;
  deviceId: number;
  customerId: number | null;
  cashierName: string | null;
  subtotalCents: number;
  discountType: DiscountType;
  discountValue: number;
  discountCents: number;
  taxRateBp: number;
  taxCents: number;
  totalCents: number;
  status: ReceiptStatus;
  createdAtDevice: string;
  receivedAt: string;
  items: ReceiptItemDetail[];
  payments: ReceiptPaymentDetail[];
  returns: ReturnDetail[];
}

export interface StockDiscrepancy {
  storeId: number;
  storeCode: string;
  variantId: number;
  sku: string;
  productName: string;
  size: string;
  color: string;
  qtyOnHand: number;
  reorderLevel: number;
  severity: 'negative' | 'low_stock';
  updatedAt: string;
}

export interface StockAdjustmentInput {
  storeId?: number;
  variantId: number;
  qtyChange: number;
  reason: 'adjustment' | 'purchase' | 'transfer_in' | 'transfer_out' | 'opening';
  note?: string | null;
}
