CREATE TABLE IF NOT EXISTS "categories" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "categories_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"name" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "categories_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "customers" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "customers_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"name" text NOT NULL,
	"phone" text,
	"email" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customers_phone_unique" UNIQUE("phone")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "devices" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "devices_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"store_id" integer NOT NULL,
	"code" text NOT NULL,
	"token_hash" char(64) NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"last_seen_at" timestamp with time zone,
	CONSTRAINT "devices_code_unique" UNIQUE("code"),
	CONSTRAINT "uq_device_store" UNIQUE("id","store_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "loyalty_ledger" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "loyalty_ledger_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"customer_id" integer NOT NULL,
	"points_change" integer NOT NULL,
	"reason" text NOT NULL,
	"ref_uuid" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_loyalty_once" UNIQUE("ref_uuid","reason"),
	CONSTRAINT "chk_loyalty_reason" CHECK ("loyalty_ledger"."reason" IN ('earn', 'redeem', 'return_reversal', 'adjustment')),
	CONSTRAINT "chk_loyalty_points" CHECK ("loyalty_ledger"."points_change" <> 0)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "payments" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "payments_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"receipt_id" bigint NOT NULL,
	"method" text NOT NULL,
	"amount_cents" integer NOT NULL,
	"tendered_cents" integer,
	"change_cents" integer,
	"card_ref" text,
	CONSTRAINT "chk_payment_method" CHECK ("payments"."method" IN ('cash', 'card')),
	CONSTRAINT "chk_payment_amount" CHECK ("payments"."amount_cents" >= 0),
	CONSTRAINT "chk_payment_cash_fields" CHECK (
    "payments"."method" = 'cash'
    OR ("payments"."tendered_cents" IS NULL AND "payments"."change_cents" IS NULL)
  ),
	CONSTRAINT "chk_payment_tender" CHECK (
    "payments"."tendered_cents" IS NULL
    OR (
      "payments"."tendered_cents" >= "payments"."amount_cents"
      AND ("payments"."change_cents" IS NULL OR "payments"."change_cents" = "payments"."tendered_cents" - "payments"."amount_cents")
    )
  ),
	CONSTRAINT "chk_payment_change" CHECK ("payments"."change_cents" IS NULL OR "payments"."change_cents" >= 0)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "product_variants" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "product_variants_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"product_id" integer NOT NULL,
	"sku" text NOT NULL,
	"barcode" text,
	"size" text NOT NULL,
	"color" text NOT NULL,
	"price_cents" integer NOT NULL,
	"cost_cents" integer,
	"reorder_level" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_variants_sku_unique" UNIQUE("sku"),
	CONSTRAINT "product_variants_barcode_unique" UNIQUE("barcode"),
	CONSTRAINT "uq_variant_combo" UNIQUE("product_id","size","color"),
	CONSTRAINT "chk_variant_price" CHECK ("product_variants"."price_cents" >= 0),
	CONSTRAINT "chk_variant_cost" CHECK ("product_variants"."cost_cents" IS NULL OR "product_variants"."cost_cents" >= 0),
	CONSTRAINT "chk_variant_reorder" CHECK ("product_variants"."reorder_level" >= 0)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "products" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "products_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"category_id" integer,
	"name" text NOT NULL,
	"brand" text,
	"description" text,
	"base_price_cents" integer NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_product_base_price" CHECK ("products"."base_price_cents" >= 0)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "promotions" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "promotions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"name" text NOT NULL,
	"type" text NOT NULL,
	"rule_json" jsonb NOT NULL,
	"starts_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"store_id" integer,
	"is_active" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_promotion_type" CHECK ("promotions"."type" IN ('percent', 'fixed', 'bogo', 'bundle')),
	CONSTRAINT "chk_promotion_window" CHECK ("promotions"."starts_at" IS NULL OR "promotions"."ends_at" IS NULL OR "promotions"."ends_at" > "promotions"."starts_at")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "receipt_items" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "receipt_items_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"receipt_id" bigint NOT NULL,
	"variant_id" integer NOT NULL,
	"sku_snapshot" text NOT NULL,
	"name_snapshot" text NOT NULL,
	"size_snapshot" text NOT NULL,
	"color_snapshot" text NOT NULL,
	"qty" integer NOT NULL,
	"unit_price_cents" integer NOT NULL,
	"line_discount_cents" integer DEFAULT 0 NOT NULL,
	"promotion_id" integer,
	"line_total_cents" integer NOT NULL,
	"qty_returned" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "chk_receipt_item_qty" CHECK ("receipt_items"."qty" > 0),
	CONSTRAINT "chk_receipt_item_prices" CHECK (
    "receipt_items"."unit_price_cents" >= 0
    AND "receipt_items"."line_discount_cents" >= 0
    AND "receipt_items"."line_discount_cents" <= "receipt_items"."qty" * "receipt_items"."unit_price_cents"
    AND "receipt_items"."line_total_cents" = "receipt_items"."qty" * "receipt_items"."unit_price_cents" - "receipt_items"."line_discount_cents"
  ),
	CONSTRAINT "chk_receipt_item_returned" CHECK ("receipt_items"."qty_returned" >= 0 AND "receipt_items"."qty_returned" <= "receipt_items"."qty")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "receipts" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "receipts_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"op_id" uuid NOT NULL,
	"receipt_uuid" uuid NOT NULL,
	"receipt_no" text NOT NULL,
	"store_id" integer NOT NULL,
	"device_id" integer NOT NULL,
	"customer_id" integer,
	"cashier_name" text,
	"subtotal_cents" integer NOT NULL,
	"discount_type" text DEFAULT 'none' NOT NULL,
	"discount_value" integer DEFAULT 0 NOT NULL,
	"discount_cents" integer DEFAULT 0 NOT NULL,
	"tax_rate_bp" integer NOT NULL,
	"tax_cents" integer NOT NULL,
	"total_cents" integer NOT NULL,
	"status" text DEFAULT 'completed' NOT NULL,
	"created_at_device" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "receipts_op_id_unique" UNIQUE("op_id"),
	CONSTRAINT "receipts_receipt_uuid_unique" UNIQUE("receipt_uuid"),
	CONSTRAINT "receipts_receipt_no_unique" UNIQUE("receipt_no"),
	CONSTRAINT "chk_receipt_amounts" CHECK (
    "receipts"."subtotal_cents" >= 0
    AND "receipts"."discount_value" >= 0
    AND "receipts"."discount_cents" >= 0
    AND "receipts"."discount_cents" <= "receipts"."subtotal_cents"
    AND "receipts"."tax_rate_bp" BETWEEN 0 AND 10000
    AND "receipts"."tax_cents" >= 0
    AND "receipts"."total_cents" >= 0
  ),
	CONSTRAINT "chk_receipt_discount_type" CHECK ("receipts"."discount_type" IN ('none', 'percent', 'fixed')),
	CONSTRAINT "chk_receipt_discount_consistency" CHECK (
    ("receipts"."discount_type" = 'none' AND "receipts"."discount_value" = 0 AND "receipts"."discount_cents" = 0)
    OR "receipts"."discount_type" <> 'none'
  ),
	CONSTRAINT "chk_receipt_percent" CHECK ("receipts"."discount_type" <> 'percent' OR "receipts"."discount_value" <= 10000),
	CONSTRAINT "chk_receipt_status" CHECK ("receipts"."status" IN ('completed', 'voided'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "return_items" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "return_items_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"return_id" bigint NOT NULL,
	"receipt_item_id" bigint NOT NULL,
	"variant_id" integer NOT NULL,
	"qty" integer NOT NULL,
	"refund_cents" integer NOT NULL,
	"restock" boolean DEFAULT true NOT NULL,
	CONSTRAINT "uq_return_receipt_item" UNIQUE("return_id","receipt_item_id"),
	CONSTRAINT "chk_return_item_qty" CHECK ("return_items"."qty" > 0),
	CONSTRAINT "chk_return_item_refund" CHECK ("return_items"."refund_cents" >= 0)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "returns" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "returns_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"op_id" uuid NOT NULL,
	"return_uuid" uuid NOT NULL,
	"return_no" text NOT NULL,
	"receipt_id" bigint NOT NULL,
	"store_id" integer NOT NULL,
	"device_id" integer NOT NULL,
	"type" text NOT NULL,
	"reason" text,
	"refund_method" text NOT NULL,
	"refund_cents" integer NOT NULL,
	"created_at_device" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "returns_op_id_unique" UNIQUE("op_id"),
	CONSTRAINT "returns_return_uuid_unique" UNIQUE("return_uuid"),
	CONSTRAINT "returns_return_no_unique" UNIQUE("return_no"),
	CONSTRAINT "chk_return_type" CHECK ("returns"."type" IN ('return', 'void')),
	CONSTRAINT "chk_return_refund_method" CHECK ("returns"."refund_method" IN ('cash', 'card', 'store_credit')),
	CONSTRAINT "chk_return_refund" CHECK ("returns"."refund_cents" >= 0)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "stock_levels" (
	"store_id" integer NOT NULL,
	"variant_id" integer NOT NULL,
	"qty_on_hand" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_levels_store_id_variant_id_pk" PRIMARY KEY("store_id","variant_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "stock_movements" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "stock_movements_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"movement_uuid" uuid NOT NULL,
	"op_id" uuid,
	"store_id" integer NOT NULL,
	"variant_id" integer NOT NULL,
	"qty_change" integer NOT NULL,
	"reason" text NOT NULL,
	"ref_uuid" uuid,
	"note" text,
	"device_id" integer,
	"occurred_at" timestamp with time zone NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_movements_movement_uuid_unique" UNIQUE("movement_uuid"),
	CONSTRAINT "uq_stock_operation_variant" UNIQUE("op_id","variant_id"),
	CONSTRAINT "chk_stock_movement_qty" CHECK ("stock_movements"."qty_change" <> 0),
	CONSTRAINT "chk_stock_movement_reason" CHECK ("stock_movements"."reason" IN (
    'sale', 'return', 'void', 'purchase', 'adjustment',
    'transfer_in', 'transfer_out', 'opening'
  )),
	CONSTRAINT "chk_stock_movement_sign" CHECK (CASE
    WHEN "stock_movements"."reason" IN ('sale', 'transfer_out') THEN "stock_movements"."qty_change" < 0
    WHEN "stock_movements"."reason" IN ('return', 'void', 'purchase', 'transfer_in') THEN "stock_movements"."qty_change" > 0
    ELSE true END)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "stores" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "stores_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"code" text NOT NULL,
	"name" text NOT NULL,
	"address" text,
	"currency" char(3) DEFAULT 'AUD' NOT NULL,
	"tax_rate_bp" integer DEFAULT 1000 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stores_code_unique" UNIQUE("code"),
	CONSTRAINT "chk_store_tax_rate" CHECK ("stores"."tax_rate_bp" BETWEEN 0 AND 10000)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "sync_operations" (
	"op_id" uuid PRIMARY KEY NOT NULL,
	"device_id" integer NOT NULL,
	"device_seq" bigint NOT NULL,
	"op_type" text NOT NULL,
	"payload_hash" char(64) NOT NULL,
	"result_json" jsonb,
	"applied_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_sync_device_seq" UNIQUE("device_id","device_seq"),
	CONSTRAINT "chk_sync_device_seq" CHECK ("sync_operations"."device_seq" > 0),
	CONSTRAINT "chk_sync_op_type" CHECK ("sync_operations"."op_type" IN ('sale', 'return'))
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "devices" ADD CONSTRAINT "devices_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "loyalty_ledger" ADD CONSTRAINT "loyalty_ledger_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "payments" ADD CONSTRAINT "payments_receipt_id_receipts_id_fk" FOREIGN KEY ("receipt_id") REFERENCES "public"."receipts"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "products" ADD CONSTRAINT "products_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "promotions" ADD CONSTRAINT "promotions_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "receipt_items" ADD CONSTRAINT "receipt_items_receipt_id_receipts_id_fk" FOREIGN KEY ("receipt_id") REFERENCES "public"."receipts"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "receipt_items" ADD CONSTRAINT "receipt_items_variant_id_product_variants_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variants"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "receipt_items" ADD CONSTRAINT "receipt_items_promotion_id_promotions_id_fk" FOREIGN KEY ("promotion_id") REFERENCES "public"."promotions"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "receipts" ADD CONSTRAINT "receipts_op_id_sync_operations_op_id_fk" FOREIGN KEY ("op_id") REFERENCES "public"."sync_operations"("op_id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "receipts" ADD CONSTRAINT "receipts_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "receipts" ADD CONSTRAINT "receipts_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "receipts" ADD CONSTRAINT "fk_receipt_device_store" FOREIGN KEY ("device_id","store_id") REFERENCES "public"."devices"("id","store_id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "return_items" ADD CONSTRAINT "return_items_return_id_returns_id_fk" FOREIGN KEY ("return_id") REFERENCES "public"."returns"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "return_items" ADD CONSTRAINT "return_items_receipt_item_id_receipt_items_id_fk" FOREIGN KEY ("receipt_item_id") REFERENCES "public"."receipt_items"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "return_items" ADD CONSTRAINT "return_items_variant_id_product_variants_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variants"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "returns" ADD CONSTRAINT "returns_op_id_sync_operations_op_id_fk" FOREIGN KEY ("op_id") REFERENCES "public"."sync_operations"("op_id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "returns" ADD CONSTRAINT "returns_receipt_id_receipts_id_fk" FOREIGN KEY ("receipt_id") REFERENCES "public"."receipts"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "returns" ADD CONSTRAINT "returns_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "returns" ADD CONSTRAINT "fk_return_device_store" FOREIGN KEY ("device_id","store_id") REFERENCES "public"."devices"("id","store_id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "stock_levels" ADD CONSTRAINT "stock_levels_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "stock_levels" ADD CONSTRAINT "stock_levels_variant_id_product_variants_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variants"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_op_id_sync_operations_op_id_fk" FOREIGN KEY ("op_id") REFERENCES "public"."sync_operations"("op_id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_variant_id_product_variants_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variants"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "stock_movements" ADD CONSTRAINT "fk_mov_device_store" FOREIGN KEY ("device_id","store_id") REFERENCES "public"."devices"("id","store_id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "sync_operations" ADD CONSTRAINT "sync_operations_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_customers_email_lower" ON "customers" USING btree (lower("email"));--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_devices_store" ON "devices" USING btree ("store_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_loyalty_customer" ON "loyalty_ledger" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_payments_receipt" ON "payments" USING btree ("receipt_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_variants_updated" ON "product_variants" USING btree ("updated_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_variants_product" ON "product_variants" USING btree ("product_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_products_updated" ON "products" USING btree ("updated_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_products_category" ON "products" USING btree ("category_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_promotions_store" ON "promotions" USING btree ("store_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_promotions_updated" ON "promotions" USING btree ("updated_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_items_receipt" ON "receipt_items" USING btree ("receipt_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_items_variant" ON "receipt_items" USING btree ("variant_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_receipts_store_date" ON "receipts" USING btree ("store_id","created_at_device");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_receipts_device" ON "receipts" USING btree ("device_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_receipts_customer" ON "receipts" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_return_items_receipt_item" ON "return_items" USING btree ("receipt_item_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_returns_receipt" ON "returns" USING btree ("receipt_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_returns_store_date" ON "returns" USING btree ("store_id","created_at_device");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_levels_variant" ON "stock_levels" USING btree ("variant_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_mov_store_variant" ON "stock_movements" USING btree ("store_id","variant_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_mov_occurred" ON "stock_movements" USING btree ("occurred_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_sync_device" ON "sync_operations" USING btree ("device_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_sync_applied" ON "sync_operations" USING btree ("applied_at");