# Darimac POS – Architecture, Schema & Cost Document

**Project:** Offline-first Point of Sale for a boutique clothing shop
**Stack:** TypeScript · React + Vite (PWA) · IndexedDB (Dexie.js) · Node.js (Hono) · PostgreSQL · Drizzle ORM
**Scope:** 1 store · 2 POS terminals · ~4,000 product variants

---

## 0. Design Principles

1. **The shop must never stop selling.** A checkout never waits for the server. Every sale is committed to the device (IndexedDB) first; the cloud is updated afterwards.
2. **A paid sale is a fact.** The customer has already paid, so the server records every sale and never rejects it because of stock levels.
3. **Every write is idempotent.** Any request can be retried any number of times with the same result.
4. **Append-only ledgers over editable numbers.** Stock and loyalty points are sums of immutable movements, so concurrent offline activity can never overwrite each other.
5. **One source of truth for money logic.** Cart, discount, GST and promotion calculations live in a single shared TypeScript package used by both the browser and the server.
6. **Money is stored as integer cents.** No floating-point rounding errors.

---

## 1. Tech Stack & Offline Sync Engine

### 1.1 Technology choices and why

| Layer | Choice | Reason |
|---|---|---|
| Language | **TypeScript (everywhere)** | One language and one set of types across browser and server. Pricing, GST and promotion rules are written **once** and imported by both sides, so the till and the server can never disagree by a cent. |
| Front-end | **React + Vite**, installable **PWA** (`vite-plugin-pwa` / Workbox) | Fast to build, small bundle, works on any non-Windows device (tablet, Mac, Linux, Chromebook). The service worker pre-caches the app shell so the POS **reloads cleanly with Wi-Fi off**. |
| Local storage | **IndexedDB via Dexie.js** | Handles 4,000+ variants and thousands of receipts, supports indexes (SKU, barcode, name) for instant search, and supports multi-table transactions so a sale + stock deduction + outbox entry are saved atomically. `localStorage` was rejected (≈5 MB limit, synchronous, no transactions or indexes). |
| Backend API | **Node.js + Hono** (TypeScript) | Tiny, fast, runs on any cheap container host. The API surface is small: catalog download, sync upload, health check, and a few admin endpoints. Validation with **Zod** schemas shared with the client. |
| Cloud database | **PostgreSQL** (managed, e.g. Neon or Supabase) with **Drizzle ORM** | ACID transactions, `UNIQUE` constraints and `INSERT … ON CONFLICT` are exactly what the "zero duplicate receipts" guarantee needs, enforced **in the database**, not just in application code. Row-level locking makes concurrent stock updates safe. |
| Testing | **Vitest** | Unit tests on the shared pricing module and integration tests proving idempotent sync (the same operation sent twice creates one receipt). |

**Alternatives considered**

- *CodeIgniter/PHP + MySQL:* workable, but it renders on the server and cannot work offline by itself, and the cart/GST logic would have to be written twice (PHP and JS), creating a risk of mismatch.
- *Firebase/Firestore:* has built-in offline sync, but it is a black box: unique-receipt guarantees, ledger-style stock, and exactly how conflicts resolve are harder to control and to explain.
- *Supabase-only (no custom API):* possible, but a custom sync endpoint gives full control over idempotency and per-operation transactions.

### 1.2 Repository layout (monorepo)

```
darimac-pos/
├── ARCHITECTURE.md
├── README.md
├── package.json                 # npm workspaces
├── packages/
│   └── shared/                  # used by BOTH web and api
│       └── src/
│           ├── money.ts         # cents helpers, GST maths
│           ├── pricing.ts       # cart totals, discounts, promotions engine
│           ├── schemas.ts       # Zod: SaleOp, ReturnOp, SyncRequest/Response
│           └── pricing.test.ts
├── apps/
│   ├── web/                     # React + Vite PWA
│   │   ├── src/
│   │   │   ├── db/              # Dexie schema, seed, queries
│   │   │   ├── sync/            # outbox, sync loop, network detection
│   │   │   ├── features/        # catalog, cart, checkout, receipt, returns
│   │   │   └── components/      # SyncBadge, ScanInput, TenderPanel ...
│   │   └── vite.config.ts       # PWA / service worker config
│   └── api/                     # Hono + Drizzle
│       ├── src/
│       │   ├── routes/          # catalog.ts, sync.ts, health.ts, admin.ts
│       │   ├── services/        # syncService.ts, stockService.ts
│       │   ├── db/              # schema.ts, migrations/, seed.ts
│       │   └── middleware/      # deviceAuth.ts
│       └── Dockerfile
└── scripts/
    └── backup.sh                # pg_dump → object storage
```

### 1.3 High-level flow

```
 ┌───────────────────────── POS Terminal (browser PWA) ─────────────────────────┐
 │  Scan/Search → Cart → Checkout                                               │
 │        │                                                                     │
 │        ▼  ONE IndexedDB transaction (atomic)                                 │
 │  receipt + items + payment + local stock deduction + OUTBOX entry            │
 │        │                                                                     │
 │        ▼                                                                     │
 │  Sync loop (on 'online', every 15 s, on app start)                           │
 └────────┬─────────────────────────────────────────────────────────────────────┘
          │  POST /api/sync   { ops: [...] }   (ordered, idempotent by op_id)
          ▼
 ┌──────────── Hono API ────────────┐         ┌────────── PostgreSQL ──────────┐
 │ deviceAuth → Zod validate        │  ─────▶ │ receipts, receipt_items,       │
 │ syncService: 1 TX per operation  │         │ stock_movements, stock_levels, │
 │ → accepted | duplicate | error   │         │ sync_operations ...            │
 └──────────────────────────────────┘         └────────────────────────────────┘
```

**Service-worker strategy.** The app shell (HTML, JS, CSS, fonts, icons) is **precached**, with an SPA navigation fallback to `index.html`, so a hard reload offline works. `/api/*` calls are never cached by the service worker: data lives in IndexedDB, and the application code decides when to talk to the server. The app also calls `navigator.storage.persist()` so the browser is much less likely to evict the IndexedDB data under storage pressure.

**Detecting "online" correctly.** `navigator.onLine` only says whether there is *a network*, not whether the server is *reachable* (captive portals, dead Wi-Fi). The app therefore treats "online" as "`GET /api/health` answered within 3 seconds", checked on the browser `online`/`offline` events and every 15 seconds.

**Why a sync loop instead of Background Sync API?** The Background Sync API is not supported in Safari/iOS. An app-driven loop works on every browser, and the data is safe in IndexedDB regardless.

### 1.4 Sync architecture: how offline sales are queued

**Local (IndexedDB) tables**

| Table | Purpose |
|---|---|
| `variants` | Local copy of the catalog (indexes: `sku`, `barcode`, `name`) plus `localStock`. |
| `receipts`, `receiptItems`, `payments` | Every sale made on this device, plus the last 90 days of receipts pulled from the server so returns can be looked up offline. |
| `returns` | Returns/voids created on this device. |
| `outbox` | The sync queue: `{ opId, type: 'sale' \| 'return', payload, deviceSeq, status: 'pending' \| 'sending' \| 'synced' \| 'failed', attempts, lastError, createdAt }`. |
| `meta` | `deviceId`, `storeId`, `nextDeviceSeq`, `catalogCursor`, `deviceToken`. |

**Checkout, the critical atomic step.** When the cashier taps Pay, the terminal generates:

- `receiptUuid` (UUID v4): the globally unique identity of the sale,
- `opId` (UUID v4): the identity of the sync operation,
- `deviceSeq`: a per-device, strictly increasing counter (guarantees chronological order),
- a human-readable `receiptNo` such as `T1-20261127-0042` (device code + date + sequence).

In **one Dexie transaction** it writes the receipt, line items, payment, deducts local stock, and appends an `outbox` row (`status = 'pending'`). Either everything is saved or nothing is, so a crash or battery death can never leave a half-recorded sale.

**Pushing the queue**

1. The sync loop reads `pending` rows ordered by `deviceSeq` ascending (chronological), marks them `sending`, and POSTs a batch of up to 20 operations.
2. The server processes each operation in **its own database transaction** and returns a result per operation: `accepted`, `duplicate`, or `error` (with a code).
3. The client marks a row `synced` **only** after `accepted` or `duplicate`.
4. **Network or server failure (timeout, 5xx):** stop the batch, leave the rows `pending`, and retry with exponential backoff (2 s, 4 s, 8 s … capped at 60 s).
5. **Return whose original sale is not yet on the server** (e.g. sold on the other terminal): the server answers `dependency_missing`. This is the **only** error the client skips past: it keeps that return in the queue and retries later, while continuing with other independent sales so one blocked item cannot stall the whole queue.
6. **Validation error (4xx, bad data):** the row is marked `failed`, shown in the badge as "needs attention", and never silently dropped.
7. After a successful push, the terminal **pulls** catalog deltas and refreshed stock, then recalculates local stock as `serverStock + pending local deltas`.

The **Sync Status Badge** is driven live from the outbox and network state:
`● Online · All synced` · `● Online · Syncing 4…` · `○ Offline` · `○ Offline · 4 unsynced receipts` · `⚠ 1 needs attention`.

### 1.5 Guaranteeing zero duplicate receipts

Duplicates are prevented at **three independent layers**:

| Layer | Mechanism |
|---|---|
| **Client** | `receiptUuid` and `opId` are generated **once, at checkout, and persisted** in IndexedDB. A page refresh, re-render, or retry reuses the same IDs, so a retry is never a "new" sale. The Pay button is disabled the instant it is tapped to stop double-taps. On app start, any outbox rows left in `sending` (a crash mid-sync) are reset to `pending`. |
| **API** | `sync_operations` has `op_id UUID PRIMARY KEY`. Inside the operation's transaction the server first runs `INSERT INTO sync_operations … ON CONFLICT (op_id) DO NOTHING RETURNING op_id`. If nothing is returned, the operation was already applied: the server replies `duplicate` with the stored result and changes nothing. |
| **Database** | `receipts.receipt_uuid` is `UNIQUE`, and `(device_id, device_seq)` is `UNIQUE`. `stock_movements.movement_uuid` is `UNIQUE`, so stock can't be deducted twice. Even if two identical requests race each other, PostgreSQL physically cannot store the same receipt twice. |

**Failure scenarios**

| What happens | Result |
|---|---|
| Browser refreshes or the tab is closed mid-sync | Outbox is in IndexedDB. Unacknowledged rows are retried with the same `opId`; the server replies `duplicate` or processes it for the first time. One receipt. |
| Server commits, but the connection drops **before the client receives the reply** (the classic case) | Client still shows the row as pending, retries, the server answers `duplicate`, client marks it synced. One receipt. |
| Connection drops before the server received anything | The retry is simply the first successful attempt. One receipt. |
| Server fails halfway through an operation | The transaction rolls back completely (including the `sync_operations` row), so the retry starts clean. No half-saved sale. |

Server-side sequence per operation (single transaction):
`insert sync_operations (dedupe gate) → insert receipt → items → payments → insert stock_movements → atomically update stock_levels → (loyalty/promotions audit) → store result_json → commit`.

### 1.6 Conflict resolution: the "1 Medium / Black Linen Shirt" problem

**Scenario:** the database shows 1 in stock. Terminal A and Terminal B each sell that shirt while offline. Both reconnect.

**Policy: the sale always wins. Stock is allowed to go negative and is flagged for a human to resolve.**

*Why:* the customer has paid and left with a receipt. Rejecting the sync would leave a real, paid sale missing from the books. The thing that is wrong is the **physical stock record** (a missed supplier scan or an unlogged return), not the sale.

*How the schema makes it safe:*

1. **Stock is a ledger.** `stock_movements` is append-only; each sale inserts a row with `qty_change = -1`. Current stock is the sum of movements.
2. **Atomic cache update.** `stock_levels.qty_on_hand` is updated in the same transaction using a single atomic statement:
   ```sql
   INSERT INTO stock_levels (store_id, variant_id, qty_on_hand)
   VALUES ($1, $2, $3)
   ON CONFLICT (store_id, variant_id)
   DO UPDATE SET qty_on_hand = stock_levels.qty_on_hand + EXCLUDED.qty_on_hand;
   ```
   It is **never** "read the number, subtract one, write it back", so two simultaneous syncs cannot overwrite each other. PostgreSQL's row lock serialises them.
3. **Outcome.** Terminal A syncs: `1 → 0`. Terminal B syncs: `0 → -1`. Both receipts are `accepted`. No paid customer receipt is lost or rejected.
4. **No `CHECK (qty_on_hand >= 0)`.** This is a deliberate decision, documented so it isn't mistaken for an oversight.
5. **Flag, don't hide.** The `v_stock_discrepancies` view lists every variant with `qty_on_hand < 0`. The admin screen shows a "Stock discrepancy" alert. The owner does a physical count and posts a corrective `adjustment` movement (e.g. `+1`, "supplier delivery not scanned"). History is preserved; nothing is edited or deleted.
6. **Convergence.** After syncing, each terminal refreshes its stock from the server, so both terminals show the same number again.

At the till, selling an item whose local stock is ≤ 0 shows a non-blocking amber hint, "Stock shows 0. Sell anyway?", with **Continue** as the default, so the queue isn't held up by a data error.

---

## 2. Apparel & POS Database Schema (PostgreSQL)

**Conventions:** money in integer cents (`*_cents`), UUIDs for identities generated by devices, `TIMESTAMPTZ` (UTC), `TEXT + CHECK` for small enums. The Drizzle schema in `apps/api/src/db/schema.ts` mirrors this DDL.

```sql
-- ============ STORES & DEVICES ============
CREATE TABLE stores (
  id           INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code         TEXT NOT NULL UNIQUE,
  name         TEXT NOT NULL,
  address      TEXT,
  currency     CHAR(3) NOT NULL DEFAULT 'AUD',
  tax_rate_bp  INT NOT NULL DEFAULT 1000,             -- 10.00% GST in basis points
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE devices (                                -- one row per POS terminal
  id              INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  store_id        INT NOT NULL REFERENCES stores(id),
  code            TEXT NOT NULL UNIQUE,               -- T1, T2
  token_hash      CHAR(64) NOT NULL,                  -- SHA-256 of the device token
  is_active       BOOLEAN NOT NULL DEFAULT true,
  last_seen_at    TIMESTAMPTZ
);

-- ============ CATALOG: PARENT PRODUCTS & VARIANTS ============
CREATE TABLE categories (
  id    INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name  TEXT NOT NULL UNIQUE                          -- Shirts, Dresses, Trousers, Accessories
);

CREATE TABLE products (                               -- parent, e.g. "Summer Tee"
  id                INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  category_id       INT REFERENCES categories(id),
  name              TEXT NOT NULL,
  brand             TEXT,
  description       TEXT,
  base_price_cents  INT NOT NULL CHECK (base_price_cents >= 0),
  is_active         BOOLEAN NOT NULL DEFAULT true,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_products_name ON products (lower(name));

CREATE TABLE product_variants (                       -- the sellable unit: Summer Tee / Navy / L
  id             INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  product_id     INT NOT NULL REFERENCES products(id),
  sku            TEXT NOT NULL UNIQUE,                -- TEE-NV-L
  barcode        TEXT UNIQUE,                         -- EAN/UPC (nullable)
  size           TEXT NOT NULL,                       -- S, M, L, 32, One Size
  color          TEXT NOT NULL,
  price_cents    INT NOT NULL CHECK (price_cents >= 0),   -- retail, GST-inclusive
  cost_cents     INT CHECK (cost_cents >= 0),
  reorder_level  INT NOT NULL DEFAULT 0,
  is_active      BOOLEAN NOT NULL DEFAULT true,       -- soft delete so deltas can carry removals
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (product_id, size, color)                    -- no duplicate size/colour combos
);
CREATE INDEX idx_variants_updated ON product_variants (updated_at);   -- delta catalog sync

-- ============ STOCK (per store: ledger + cache) ============
CREATE TABLE stock_movements (                        -- append-only source of truth
  id                BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  movement_uuid     UUID NOT NULL UNIQUE,             -- idempotency: never applied twice
  store_id          INT NOT NULL REFERENCES stores(id),
  variant_id        INT NOT NULL REFERENCES product_variants(id),
  qty_change        INT NOT NULL,                     -- -1 sale, +1 return, +N delivery
  reason            TEXT NOT NULL CHECK (reason IN
                    ('sale','return','void','purchase','adjustment',
                     'transfer_in','transfer_out','opening')),
  ref_uuid          UUID,                             -- receipt_uuid / return_uuid
  note              TEXT,
  device_id         INT REFERENCES devices(id),
  occurred_at       TIMESTAMPTZ NOT NULL,             -- time on the device
  recorded_at       TIMESTAMPTZ NOT NULL DEFAULT now()  -- time the server saved it
);
CREATE INDEX idx_mov_store_variant ON stock_movements (store_id, variant_id);

CREATE TABLE stock_levels (                           -- fast-read cache, updated atomically
  store_id     INT NOT NULL REFERENCES stores(id),
  variant_id   INT NOT NULL REFERENCES product_variants(id),
  qty_on_hand  INT NOT NULL DEFAULT 0,                -- NO CHECK (>= 0), by design
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, variant_id)
);

CREATE VIEW v_stock_discrepancies AS
  SELECT sl.store_id, sl.variant_id, v.sku, p.name, v.size, v.color, sl.qty_on_hand
  FROM stock_levels sl
  JOIN product_variants v ON v.id = sl.variant_id
  JOIN products p         ON p.id = v.product_id
  WHERE sl.qty_on_hand < 0;

-- ============ CUSTOMERS & LOYALTY (ready for later) ============
CREATE TABLE customers (
  id          INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name        TEXT NOT NULL,
  phone       TEXT UNIQUE,
  email       TEXT UNIQUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE loyalty_ledger (                         -- append-only points ledger
  id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  customer_id    INT NOT NULL REFERENCES customers(id),
  points_change  INT NOT NULL,                        -- + earn, - redeem
  reason         TEXT NOT NULL CHECK (reason IN ('earn','redeem','return_reversal','adjustment')),
  ref_uuid       UUID,                                -- receipt_uuid or return_uuid
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (ref_uuid, reason)                           -- idempotent: points awarded once per receipt
);

-- ============ PROMOTIONS (ready for BOGO) ============
CREATE TABLE promotions (
  id          INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name        TEXT NOT NULL,
  type        TEXT NOT NULL CHECK (type IN ('percent','fixed','bogo','bundle')),
  rule_json   JSONB NOT NULL,   -- e.g. {"buy":1,"get":1,"discountPct":100,"scope":{"categoryId":2}}
  starts_at   TIMESTAMPTZ,
  ends_at     TIMESTAMPTZ,
  store_id    INT REFERENCES stores(id),              -- NULL = all stores
  is_active   BOOLEAN NOT NULL DEFAULT true
);

-- ============ SALES / RECEIPTS ============
CREATE TABLE receipts (
  id                 BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  receipt_uuid       UUID NOT NULL UNIQUE,            -- zero-duplicate guarantee
  receipt_no         TEXT NOT NULL UNIQUE,            -- human-friendly: T1-20261127-0042
  store_id           INT NOT NULL REFERENCES stores(id),
  device_id          INT NOT NULL REFERENCES devices(id),
  device_seq         BIGINT NOT NULL,                 -- chronological order per terminal
  customer_id        INT REFERENCES customers(id),
  cashier_name       TEXT,
  subtotal_cents     INT NOT NULL,                    -- before discount
  discount_type      TEXT NOT NULL DEFAULT 'none' CHECK (discount_type IN ('none','percent','fixed')),
  discount_value     INT NOT NULL DEFAULT 0,          -- percent*100 or cents
  discount_cents     INT NOT NULL DEFAULT 0,          -- total discount applied
  tax_cents          INT NOT NULL,                    -- GST portion (tax-inclusive pricing)
  total_cents        INT NOT NULL,                    -- amount payable
  status             TEXT NOT NULL DEFAULT 'completed'
                     CHECK (status IN ('completed','partially_returned','returned','voided')),
  created_at_device  TIMESTAMPTZ NOT NULL,            -- sale time on terminal
  received_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (device_id, device_seq)
);
CREATE INDEX idx_receipts_store_date ON receipts (store_id, created_at_device);

CREATE TABLE receipt_items (                          -- line items (snapshot at time of sale)
  id                    BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  receipt_id            BIGINT NOT NULL REFERENCES receipts(id) ON DELETE CASCADE,
  variant_id            INT NOT NULL REFERENCES product_variants(id),
  sku_snapshot          TEXT NOT NULL,
  name_snapshot         TEXT NOT NULL,                -- "Summer Tee – Navy – L"
  qty                   INT NOT NULL CHECK (qty > 0),
  unit_price_cents      INT NOT NULL,
  line_discount_cents   INT NOT NULL DEFAULT 0,       -- promotion / line discount
  promotion_id          INT REFERENCES promotions(id),
  line_total_cents      INT NOT NULL,                 -- NET paid for this line, after ALL discounts
  qty_returned          INT NOT NULL DEFAULT 0 CHECK (qty_returned <= qty)
);
CREATE INDEX idx_items_receipt ON receipt_items (receipt_id);

CREATE TABLE payments (                               -- supports split tender later
  id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  receipt_id      BIGINT NOT NULL REFERENCES receipts(id) ON DELETE CASCADE,
  method          TEXT NOT NULL CHECK (method IN ('cash','card')),
  amount_cents    INT NOT NULL,                       -- amount applied to the bill
  tendered_cents  INT,                                -- cash handed over
  change_cents    INT,                                -- change given
  card_ref        TEXT
);

-- ============ RETURNS / REFUNDS / VOIDS ============
CREATE TABLE returns (
  id                 BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  return_uuid        UUID NOT NULL UNIQUE,            -- idempotent like receipts
  return_no          TEXT NOT NULL UNIQUE,
  receipt_id         BIGINT NOT NULL REFERENCES receipts(id),
  store_id           INT NOT NULL REFERENCES stores(id),
  device_id          INT NOT NULL REFERENCES devices(id),
  device_seq         BIGINT NOT NULL,
  type               TEXT NOT NULL CHECK (type IN ('return','void')),   -- void = whole sale cancelled
  reason             TEXT,
  refund_method      TEXT NOT NULL CHECK (refund_method IN ('cash','card','store_credit')),
  refund_cents       INT NOT NULL,
  created_at_device  TIMESTAMPTZ NOT NULL,
  received_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (device_id, device_seq)
);

CREATE TABLE return_items (
  id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  return_id        BIGINT NOT NULL REFERENCES returns(id) ON DELETE CASCADE,
  receipt_item_id  BIGINT NOT NULL REFERENCES receipt_items(id),
  variant_id       INT NOT NULL REFERENCES product_variants(id),
  qty              INT NOT NULL CHECK (qty > 0),
  refund_cents     INT NOT NULL,
  restock          BOOLEAN NOT NULL DEFAULT true      -- false if damaged: no stock restored
);

-- ============ SYNC IDEMPOTENCY ============
CREATE TABLE sync_operations (                        -- one row per applied outbox operation
  op_id        UUID PRIMARY KEY,
  device_id    INT NOT NULL REFERENCES devices(id),
  op_type      TEXT NOT NULL CHECK (op_type IN ('sale','return')),
  result_json  JSONB,                                 -- replayed on duplicate
  applied_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

**Key design notes**

- **Parent / variant split.** `products` holds what is shared (name, brand, category); `product_variants` is what is scanned and sold (SKU, barcode, size, colour, price). `UNIQUE (product_id, size, color)` prevents accidental duplicate variants.
- **Snapshots on receipts.** `receipt_items` copies SKU, name and price at the time of sale, so later price changes never alter historical receipts.
- **Correct refunds after discounts.** `line_total_cents` is the *net amount actually paid* for that line (after line promotions and the share of any cart-level discount). A return refunds `line_total_cents × returnedQty / qty` (the shared package allocates the cart discount across lines using largest-remainder rounding, so the lines always add up exactly to the receipt total). This avoids refunding more than the customer paid.
- **Partial returns.** `qty_returned` and `receipts.status` allow returning 1 of 3 items. The server rejects a return where `qty_returned + qty > qty`.
- **Returns restore stock** with a `+qty` movement (`reason = 'return'`), unless `restock = false` (damaged item). A **void** is a return of every line on the receipt.
- **Tax.** Shelf prices are GST-inclusive (Australian convention). GST = `round(total_cents × taxRateBp / (10000 + taxRateBp))`, which is `total ÷ 11` at 10%. The store's `tax_rate_bp` makes this configurable, and the single implementation lives in `packages/shared/src/money.ts`.

### 2.1 API surface

| Endpoint | Purpose |
|---|---|
| `GET /api/health` | Tiny ping used for real connectivity detection. |
| `GET /api/catalog?since=<cursor>` | Catalog delta (products, variants, active promotions) + this store's stock levels. The first call (no cursor) returns everything (~1 MB, ~200 KB gzipped for 4,000 variants). The client re-requests with a short overlap window and upserts by ID, so no row is missed. |
| `GET /api/receipts?since=<cursor>` | Recent receipts (last 90 days) so returns can be looked up offline. |
| `POST /api/sync` | Upload a batch of ordered sale/return operations; returns a result per `opId`. |
| `GET /api/admin/discrepancies`, `POST /api/admin/stock-adjustments` | Owner tools: review negative stock and post corrections. |

All `/api/*` calls carry a per-device bearer token (only its SHA-256 hash is stored). CORS allows only the front-end origin.

---

## 3. Deployment & Monthly Cost Breakdown

### 3.1 Production setup (1 store, 2 terminals, ~4,000 variants)

**Sizing reality check.** 4,000 variants is about 1 MB of JSON (~200 KB compressed), downloaded once per terminal and then only as small deltas. Two terminals at ~300 receipts/day produce roughly 9,000 receipts per month, which is trivial for PostgreSQL (well under 100 MB per year). Small plans are enough.

```
 POS terminals (2×, installed PWA, work offline)
        │  HTTPS
        ├──────────────► Static front-end host (Cloudflare Pages / Netlify)
        │                  global CDN, auto-HTTPS, free tier
        │
        └──────────────► API container (Render / Fly.io / Railway)
                           Node.js + Hono, always-on, auto-HTTPS
                                  │
                                  ▼
                           Managed PostgreSQL (Neon / Supabase)
                                  │
   GitHub Actions (nightly cron) ─┴─► pg_dump → gzip → Backblaze B2 / Cloudflare R2
```

- **Frontend hosting.** The built PWA is static files on a CDN. After the first visit, the service worker serves it from the device cache, so the terminals don't depend on the host to run the shop. *Note:* some "hobby" plans (e.g. Vercel Hobby) are for non-commercial use only; because this is a real business, use a host whose free tier permits commercial use (Cloudflare Pages or Netlify) or a paid plan.
- **Backend.** A single small always-on Node container. An always-on instance is chosen over a free tier that "sleeps", so the first sync after a quiet period isn't delayed by a cold start. The offline-first design tolerates delay either way.
- **Database.** Managed PostgreSQL with automatic point-in-time recovery, plus our own nightly dump (below).
- **Security.** HTTPS everywhere, per-device tokens, Zod validation on every request, rate limiting on `/api/sync`, secrets only in environment variables (never in Git), least-privilege DB user.
- **Deploys.** Push to `main` → CI runs tests → the host builds and deploys; migrations run with `drizzle-kit migrate`.

### 3.2 Line-by-line monthly estimate (USD)

*Prices are approximate list prices at the time of writing; verify them on each provider's pricing page before committing.*

| # | Item | Provider (example) | Est. USD / month |
|---|---|---|---|
| 1 | Frontend hosting (static PWA, CDN, HTTPS) | Cloudflare Pages or Netlify, free tier | **$0** |
| 2 | Backend API (Node container, always-on, 512 MB) | Render Starter (Fly.io/Railway ≈ $3–7) | **~$7** |
| 3 | Managed PostgreSQL (< 0.5 GB data) | Neon / Supabase, free tier | **$0** |
| 4 | Bandwidth / egress | Within included free allowances (real use < 5 GB/month) | **$0** |
| 5 | Backup #1: automatic provider point-in-time recovery | Included with the database plan | **$0** |
| 6 | Backup #2: automated daily off-site `pg_dump` | GitHub Actions cron (free minutes) → Backblaze B2 / Cloudflare R2 (first 10 GB free; dump < 100 MB) | **~$0** |
| 7 | Domain name | ~$12 / year | **~$1** |
| 8 | Uptime monitoring and alerts | UptimeRobot free | **$0** |
| | **Expected total** | | **≈ $8 / month** |
| | If the DB outgrows the free tier (longer PITR retention, more storage, no auto-pause) | Neon paid usage-based plan or Supabase Pro | **+ ~$5 to $25** |
| | **Worst case within cap** | | **≈ $15–25 / month** |

### 3.3 How costs stay between $0 and $25 while remaining reliable

- **The client does the heavy lifting.** Search, cart maths, receipts and returns all run locally in IndexedDB, so the server only handles small batched sync calls and delta downloads. Very little compute and bandwidth is needed, so entry-level tiers are enough.
- **Reliability comes from the offline design, not expensive infrastructure.** If the API, database or internet is down for hours, the shop keeps trading and syncs later. Paying for "five nines" hosting would not improve the shop's real availability.
- **Two independent backups.** (1) The managed database's automatic point-in-time recovery restores quickly after a mistake. (2) A nightly `pg_dump` to object storage in a *different* provider's account protects against losing the database account itself. Retention: 14 daily + 6 weekly copies. A restore drill is on the monthly checklist, because an untested backup is not a backup. Since stock and loyalty are append-only ledgers, a restored database can also be audited against terminal outboxes.
- **Pay only for what protects the business.** The one paid item in the baseline is the always-on API. Free tiers are used where they have no effect on trading (static hosting, monitoring, backup storage).
- **Headroom for growth.** The remaining budget covers upgrading the database plan, or a second store. Neither requires re-architecting.
- **$0 demo option.** For the assignment demo, free tiers on every layer (including a free API instance that may sleep) give a fully working public URL at $0; the production setup above is what I'd recommend for live trading.

---

## 4. Business Empathy & Long-Term Scalability

### 4.1 Shop floor reality: checkout under 10 seconds, with fewer mistakes

**Decision 1: Scan-first checkout where the sale never waits on the network.**
The scan/search box is permanently focused. A barcode scanner (which "types" the code and presses Enter) adds the item instantly, and scanning it again just increments the quantity, with a short beep and a highlight on the cart line, so the cashier never reaches for the mouse. Name search matches against IndexedDB (not the network) and shows large, tappable results with size, colour and stock. Because the sale is committed to the device and only synced later, **Wi-Fi dropping changes nothing for the cashier or the queue**. Target: under 1 second per scan and about 2–4 seconds from tapping Pay to the receipt, comfortably inside the 10-second budget.

**Decision 2: A guarded, one-tap payment screen.**
The tender screen shows the total in very large type with an **Exact** button and quick-note buttons ($10 / $20 / $50 / $100), and **calculates the change due automatically**, so there is no mental arithmetic under pressure. The **Pay button locks on the first tap** (the receipt ID is already fixed), so a nervous double-tap can't create two receipts. Risky actions need deliberate confirmation: discounts over a threshold (e.g. 20%) and voids ask for a manager PIN, and removing a line is a single confirm tap. Costly mistakes are made hard; routine steps stay fast.

Supporting details: touch targets of at least 48 px, a permanent Sync Badge so staff never wonder whether sales are safe, and a plain-language offline banner ("You're offline. Sales are saved and will sync automatically").

### 4.2 Future-proofing: second store, BOGO and loyalty without a rewrite

**Second store (shared catalog, separate stock).** Already supported by the schema:

- `stores` exists, and every `device`, `receipt`, `return`, `stock_movement` and `stock_level` carries `store_id` from day one.
- `products` and `product_variants` are global (the shared catalog); stock is per store via `stock_levels (store_id, variant_id)`.
- A terminal's device token maps to its store, so `/api/catalog` returns *the shared catalog + that store's stock only*.
- Moving stock between stores is two ledger rows (`transfer_out` at A, `transfer_in` at B). No schema change.
- Opening the store is mostly data: add a `stores` row, register its devices, load opening stock with `opening` movements. Reports filter or group by `store_id`; tax rate and currency are already per store.

**BOGO and other promotions.**

- The `promotions` table stores rules as JSON validated by a Zod discriminated union (`percent | fixed | bogo | bundle`). A new promotion is a new row; a new promotion *type* is one new evaluator function in `packages/shared/src/pricing.ts`.
- The cart already prices through one function, `priceCart(lines, discount, promotions)`. Today it applies manual percent/fixed discounts; BOGO is another rule evaluator that discounts the qualifying lines (e.g. the cheapest of each pair free). Checkout, UI and receipt don't change.
- Active promotions are downloaded with the catalog and cached in IndexedDB, so promotions **work offline**.
- The *same* function runs on the server during sync for audit. `receipt_items.promotion_id` and `line_discount_cents` record what applied. If the server's result differs from the terminal's, the sale is still accepted and the difference is logged for the owner (consistent with "a paid sale is a fact"). Using one shared module makes such differences rare.

**Customer loyalty program.**

- `customers` and `loyalty_ledger` already exist. The ledger is **append-only**, like stock: balance is `SUM(points_change)`, so concurrent offline sales cannot corrupt it.
- *Identify:* the cashier attaches a customer by phone number (the customer list is cached in IndexedDB for offline lookup). `receipts.customer_id` is already in the schema.
- *Earn:* points are calculated **server-side at sync time** from `total_cents` (e.g. 1 point per $1) and written idempotently via `UNIQUE (ref_uuid, reason)`, so a retry never awards points twice.
- *Redeem:* offline redemption is allowed up to the cached balance and recorded as a ledger debit. If two terminals redeem the same points offline, the balance can dip below zero and is flagged for review, the same "never reject a paid sale, flag it" philosophy as stock.
- *Returns:* a return writes a `return_reversal` ledger row to claw back earned points.
- Tiers (Silver/Gold) and birthday offers can be added as rules on top of the same ledger.

**Why this isn't a rewrite:** the logic lives in separate modules (`packages/shared`, `syncService`, `stockService`, feature folders on the front-end) instead of inside UI components or route handlers, and the data model is already store-aware and ledger-based.

---

## 5. Known Limitations & Trade-offs

- **First load needs internet once per terminal.** A terminal must be opened online once (to install the PWA and download the catalog) before it can run offline. This goes on the setup checklist.
- **Returns for receipts issued on the *other* terminal while both are offline** can't be found until one of them syncs. Each terminal caches the last 90 days of receipts on every sync, so most returns work offline. The fallback is a manual "no-receipt return" flagged for owner review.
- **Local stock is an estimate while offline.** A terminal only knows its own sales until it syncs. The discrepancy workflow in section 1.6 is the safety net.
- **Browser storage can be cleared by a user or OS.** Mitigations: `navigator.storage.persist()`, an installed PWA, keeping the outbox small by syncing promptly, and a warning banner if unsynced receipts exist when the user tries to clear data or log out.
- **Card payments** record the method and reference only in this MVP. A real EFTPOS/Stripe Terminal integration is a later step, and the offline policy for cards (store-and-forward limits, liability) would need to be agreed with the owner and the payment provider.
- **Printing** uses the browser print dialog with an 80 mm thermal-width stylesheet (`@media print`); the receipt page renders from IndexedDB, so it prints offline too. Silent printing to ESC/POS hardware (WebUSB or a small local print agent) is a future step.
- **Clock drift.** `created_at_device` is used for reporting, but ordering relies on `device_seq`, never on the device clock.
- **Single API instance and database region.** Simple and cheap, with the cloud side as a single point of failure for *syncing only*, not for trading. Mitigated by the offline-first terminals and two independent backups; read replicas or a larger managed plan are the next step if the business grows.