# Darimac POS – System Architecture

**Project:** Darimac POS  
**Architecture Type:** Offline-First Point of Sale System  
**Frontend:** React + TypeScript + Vite  
**Backend:** Node.js + Hono + TypeScript  
**Database:** PostgreSQL  
**Local Database:** IndexedDB + Dexie.js  
**ORM:** Drizzle ORM  
**Validation:** Zod  
**Deployment:** Docker  

---

# 1. Introduction

## 1.1 Purpose

Darimac POS is an offline-first Point of Sale (POS) system designed for clothing retail businesses.

The system allows cashiers to perform daily sales operations, manage products, process payments, print receipts, and handle returns.

A key requirement is that the POS must continue working even when the internet connection is unavailable.

Instead of depending on the backend for every operation, the POS terminal stores the required data locally and processes sales using its local database.

When the internet connection becomes available again, the system automatically synchronizes pending operations with the backend.

## 1.2 Main Objectives

The system is designed to achieve the following objectives:

1. Support sales operations without an internet connection.
2. Maintain accurate product and variant information.
3. Process cash and card payments.
4. Generate unique receipts for every sale.
5. Synchronize offline sales with the backend.
6. Prevent duplicate sales during synchronization.
7. Maintain accurate stock records.
8. Support returns and void operations.
9. Provide a simple and fast interface for cashiers.
10. Support multiple POS devices connected to the same backend.

## 1.3 System Scope

The initial version includes:

- Product and variant management.
- Barcode and SKU-based product searching.
- Shopping cart management.
- Discount and promotion calculations.
- Cash and card checkout.
- Receipt generation and printing.
- Sales history.
- Returns and void operations.
- Offline sales processing.
- Automatic background synchronization.
- Inventory tracking.
- Basic administrative operations.

Advanced features such as customer loyalty, advanced reporting, and integrations with external accounting systems can be introduced later.

---

# 2. High-Level Architecture

Darimac POS follows an offline-first client-server architecture.

The system contains three main layers:

1. Frontend POS Application
2. Backend API
3. Central PostgreSQL Database

Each POS terminal maintains its own local IndexedDB database.

The local database stores the product catalog, completed receipts, pending operations, and synchronization metadata.

The backend manages centralized business data and synchronizes information between POS terminals and the central database.

## 2.1 Architecture Diagram

```mermaid
flowchart TB
    subgraph POS["POS Terminal - React + Vite PWA"]
        UI["POS User Interface"]
        LOGIC["Sales and Checkout Logic"]
        LOCAL["Dexie / IndexedDB"]
        OUTBOX["Outbox Queue"]
        SYNC["Synchronization Service"]

        UI --> LOGIC
        LOGIC --> LOCAL
        LOGIC --> OUTBOX
        OUTBOX --> SYNC
        SYNC <--> LOCAL
    end

    subgraph SERVER["Backend - Node.js + Hono"]
        API["REST API"]
        AUTH["Device Authentication"]
        SERVICES["Business Services"]
        API --> AUTH
        AUTH --> SERVICES
    end

    subgraph DATABASE["Central Database"]
        DB[("PostgreSQL")]
        LEDGER["Stock Ledger"]
        RECEIPTS["Sales and Receipts"]
    end

    SYNC <-->|HTTPS / JSON| API
    SERVICES <--> DB
    SERVICES --> LEDGER
    SERVICES --> RECEIPTS
```

## 2.2 Architecture Responsibilities

| Component | Responsibility |
|---|---|
| React + Vite | Provides the POS user interface |
| PWA Service Worker | Caches application resources |
| Dexie / IndexedDB | Stores local POS data |
| Outbox Queue | Stores operations waiting for synchronization |
| Sync Service | Synchronizes local operations with the backend |
| Hono API | Handles HTTP requests |
| Device Authentication | Validates registered POS devices |
| Business Services | Processes sales, returns, and stock changes |
| Drizzle ORM | Communicates with PostgreSQL |
| PostgreSQL | Stores centralized business data |

---

# 3. Frontend Architecture

The frontend is developed using React, TypeScript, and Vite.

It is responsible for all cashier-facing operations and must remain functional when the network is unavailable.

## 3.1 Main Responsibilities

- Display the POS interface.
- Search products by name, SKU, or barcode.
- Manage the shopping cart.
- Calculate totals and discounts.
- Process checkout operations.
- Generate receipts.
- Print receipts.
- Store completed sales locally.
- Maintain pending synchronization operations.
- Display online and offline status.

## 3.2 Frontend Modules

### A. Catalog Module

Responsible for displaying and managing product information.

Main functionality:

- View products.
- Search products.
- Search by barcode.
- Search by SKU.
- View product variants.
- View available sizes and colors.
- Display product prices.

Product information is downloaded from the backend and stored locally.

This allows the cashier to search products without an internet connection.

### B. POS Module

Responsible for the main sales interface.

Main functionality:

- Scan product barcodes.
- Search for products.
- Add products to the cart.
- Remove products from the cart.
- Update quantities.
- Calculate cart totals.

The cart calculations use the shared pricing package to ensure consistent calculations.

### C. Checkout Module

Responsible for completing sales.

Supported payment methods:

- Cash
- Card

For cash payments, the system calculates the change due.

For example:

```text
Subtotal:       5,000.00
Discount:         500.00
GST:              450.00
------------------------
Total:          4,950.00

Cash Received:  5,000.00
Change Due:        50.00
```

Once the cashier confirms the payment:

1. Generate a unique sale ID.
2. Generate a receipt number.
3. Save the sale locally.
4. Save the sale items.
5. Add the sale operation to the outbox.
6. Display the completed receipt.

The sale must be saved locally before attempting backend synchronization.

### D. Receipt Module

Responsible for displaying and printing receipts.

The receipt contains:

- Store information.
- Receipt number.
- Transaction date and time.
- Product details.
- Quantities.
- Unit prices.
- Discounts.
- Taxes.
- Payment method.
- Total amount.

Receipt printing uses a dedicated 80mm print stylesheet.

Receipts must remain available even when the POS is offline.

### E. Returns Module

Responsible for processing returned products.

The cashier searches for an existing receipt and selects the items to return.

The system validates:

- Whether the original receipt exists.
- Whether the selected items belong to the receipt.
- Whether the requested return quantity is valid.
- Whether the items have already been returned.

A return operation is stored locally and synchronized with the backend.

---

# 4. Local Database Architecture

The frontend uses IndexedDB through Dexie.js.

The local database is important because the application must work without depending on the backend.

## 4.1 Local Database Responsibilities

The local database stores:

- Product catalog.
- Product variants.
- Completed receipts.
- Receipt items.
- Pending synchronization operations.
- Synchronization metadata.

## 4.2 Main Local Tables

| Table | Purpose |
|---|---|
| products | Stores product information |
| variants | Stores product sizes, colors, and SKUs |
| receipts | Stores completed sales |
| receiptItems | Stores individual sale items |
| outbox | Stores operations waiting for synchronization |
| meta | Stores synchronization information |

## 4.3 Local Database Flow

```mermaid
flowchart TD
    A["Cashier adds products"] --> B["Calculate cart total"]
    B --> C["Confirm checkout"]
    C --> D["Save receipt in IndexedDB"]
    D --> E["Create outbox operation"]
    E --> F["Display receipt"]
    F --> G["Synchronization service"]
```

## 4.4 Important Local Database Rule

A completed sale must never depend on a successful API request.

The local transaction must complete before the application attempts synchronization.

If the browser closes or the network disconnects, the completed sale must still exist in IndexedDB.

The receipt and its corresponding outbox operation should be saved in the same IndexedDB transaction to prevent a receipt from being created without a synchronization record.

---

# 5. Backend Architecture

The backend uses Node.js, Hono, and TypeScript.

It provides REST APIs for communication between POS terminals and the central database.

## 5.1 Backend Responsibilities

- Authenticate POS devices.
- Provide product catalog information.
- Receive sales operations.
- Process returns and void operations.
- Update inventory.
- Maintain stock history.
- Prevent duplicate operations.
- Provide synchronization responses.
- Handle administrative operations.

## 5.2 Backend Layers

The backend follows a simple layered architecture.

```mermaid
flowchart TD
    A["HTTP Request"] --> B["Hono Routes"]
    B --> C["Middleware"]
    C --> D["Business Services"]
    D --> E["Drizzle ORM"]
    E --> F[("PostgreSQL")]
    F --> E
    E --> D
    D --> G["API Response"]
```

### Routes Layer

Handles incoming HTTP requests.

Examples:

- `/api/health`
- `/api/catalog`
- `/api/receipts`
- `/api/sync`
- `/api/admin`

Routes should remain small and should not contain complex business logic.

### Middleware Layer

Handles common request processing.

Responsibilities:

- Device authentication.
- Request validation.
- Rate limiting.
- Error handling.

### Services Layer

Contains business logic.

Examples:

- `syncService.ts`
- `stockService.ts`
- `loyaltyService.ts`

Services communicate with the database through Drizzle ORM.

### Database Layer

Responsible for database configuration, schemas, and migrations.

PostgreSQL is the central source of truth for synchronized business data.

---

# 6. Shared Business Logic

The `packages/shared` directory contains logic used by both the frontend and backend.

This avoids maintaining separate implementations of important business rules.

## 6.1 Shared Modules

| File | Responsibility |
|---|---|
| money.ts | Currency calculations using integer cents |
| pricing.ts | Cart totals, discounts, GST, and promotions |
| schemas.ts | Zod validation schemas |
| types.ts | Shared TypeScript types |
| index.ts | Public exports |

## 6.2 Money Calculations

All monetary calculations should use integer minor currency units rather than floating-point arithmetic.

For example:

```typescript
const price = 1500; // LKR 15.00
const quantity = 2;

const total = price * quantity;
```

The application must define one consistent currency representation throughout the frontend, backend, and database.

Currency formatting should be handled separately from monetary calculations.

## 6.3 Pricing Engine

The pricing module calculates:

- Subtotal.
- Item discounts.
- Cart discounts.
- Promotions.
- GST.
- Final payable amount.

Both frontend and backend use the same pricing rules.

The backend must still validate financial values before accepting a sale.

---

# 7. Offline-First Architecture

Offline functionality is one of the most important features of Darimac POS.

The application must not stop working when the internet connection is lost.

## 7.1 Offline Operation

When the POS is online:

1. The application downloads the product catalog.
2. Product information is stored in IndexedDB.
3. The cashier performs sales operations.
4. Sales are saved locally.
5. The synchronization service sends operations to the backend.

When the POS is offline:

1. The cashier continues using the locally stored catalog.
2. Products can be searched by name, SKU, and barcode.
3. Sales are calculated locally.
4. Completed sales are saved in IndexedDB.
5. Operations are added to the outbox.
6. Synchronization waits until the backend becomes reachable.

## 7.2 Online and Offline States

The POS displays its current connection status.

Possible states:

- Online
- Offline
- Syncing
- Pending synchronization
- Synchronization failed

A successful browser network connection does not necessarily mean the backend is available.

Therefore, the application checks `/api/health` to verify actual backend connectivity.

## 7.3 Important Offline Limitation

Offline sales can be completed using locally available catalog data.

However, stock information may become outdated when multiple POS devices sell the same products simultaneously.

The system should therefore treat local stock as an estimate while offline.

The backend validates and records stock movements when operations synchronize.

The initial system allows negative stock to avoid rejecting legitimate sales merely because a device has outdated stock information.

---

# 8. Synchronization Architecture

The synchronization service transfers locally stored operations to the backend.

It uses an Outbox Pattern.

## 8.1 Outbox Pattern

Whenever a sale or return is completed, the frontend creates an operation in the outbox.

Each operation contains:

- Unique operation ID.
- Device ID.
- Operation type.
- Operation payload.
- Creation timestamp.
- Synchronization status.

Example:

```json
{
  "operationId": "uuid-123",
  "deviceId": "device-001",
  "type": "SALE",
  "createdAt": "2026-11-28T10:00:00Z",
  "status": "PENDING",
  "payload": {
    "receiptNumber": "POS-000001",
    "total": 495000
  }
}
```

The amount in this example is represented in minor currency units.

## 8.2 Synchronization Flow

```mermaid
sequenceDiagram
    participant POS as POS Terminal
    participant DB as IndexedDB
    participant Sync as Sync Service
    participant API as Backend API
    participant PG as PostgreSQL

    POS->>DB: Save completed sale
    POS->>DB: Add operation to outbox
    Sync->>DB: Find pending operations
    Sync->>API: POST /api/sync
    API->>PG: Process operation
    PG-->>API: Transaction committed
    API-->>Sync: Operation acknowledged
    Sync->>DB: Mark operation as synced
```

## 8.3 Synchronization Rules

1. Every operation must have a unique ID.
2. Operations must be processed in chronological order per device.
3. The client must not delete pending operations before receiving acknowledgment.
4. Failed operations must remain available for retry.
5. Duplicate operations must not create duplicate sales.
6. The backend must process each operation transactionally.
7. The frontend must update the outbox status after successful acknowledgment.

## 8.4 Retry Mechanism

The synchronization service uses retry logic with exponential backoff.

Example:

```text
First failure:  2 seconds
Second failure: 4 seconds
Third failure:  8 seconds
Fourth failure: 16 seconds
```

A maximum retry delay should be configured to prevent excessive requests.

Temporary failures should be retried automatically.

Permanent business validation errors should be marked as failed and shown to an administrator for review rather than retried indefinitely.

---

# 9. Idempotency and Duplicate Prevention

Idempotency ensures that the same operation can be submitted multiple times without creating duplicate records.

This is essential because network failures can occur after the backend commits a transaction but before the POS receives the response.

## 9.1 Example

Suppose a POS sends a sale operation.

The backend successfully saves the sale, but the response is lost.

The POS does not know whether the operation succeeded and sends it again.

Without idempotency, the backend could create two receipts.

With idempotency:

1. The backend receives the operation ID.
2. It checks whether the operation has already been processed.
3. If it has, the backend returns the previous result.
4. No duplicate receipt is created.

## 9.2 Database Protection

The backend must enforce a unique constraint on the operation ID.

The operation record, receipt, receipt items, and stock movements must be handled within an appropriate database transaction.

Idempotency must be guaranteed by the database, not only by checking application memory.

---

# 10. Inventory Architecture

Inventory is managed centrally by the backend.

The system uses a stock ledger to record every stock movement.

## 10.1 Stock Ledger

The stock ledger stores historical inventory movements.

Examples:

- Sale.
- Customer return.
- Stock adjustment.
- Stock received.
- Damaged stock.

Each movement records:

- Product variant ID.
- Quantity change.
- Movement type.
- Reference operation ID.
- Timestamp.
- Device or user information where applicable.

## 10.2 Stock Levels

The `stock_levels` table stores the current stock quantity for each product variant.

The stock ledger stores the history of how that quantity changed.

For example:

```text
Initial Stock:       20
Sale:                 -2
Sale:                 -3
Customer Return:      +1
Stock Adjustment:     +5
------------------------
Current Stock:       21
```

## 10.3 Inventory Rules

1. Every stock change must have a corresponding ledger entry.
2. Stock changes must be processed transactionally.
3. Sale synchronization must not create duplicate stock movements.
4. Returns must reference the original sale.
5. Negative stock is allowed in the initial implementation.
6. Stock levels must be updated atomically.

---

# 11. API Architecture

The backend exposes REST APIs for communication with POS terminals.

All endpoints use JSON unless otherwise specified.

## 11.1 Health API

```http
GET /api/health
```

Purpose:

- Check backend availability.
- Verify database connectivity.
- Support frontend connectivity checks.

## 11.2 Catalog API

```http
GET /api/catalog
GET /api/catalog?since=2026-11-28T10:00:00Z
```

Purpose:

- Download the product catalog.
- Download updated products.
- Synchronize product and variant information.

The `since` parameter supports incremental catalog updates.

## 11.3 Receipts API

```http
GET /api/receipts
GET /api/receipts?since=2026-11-28T10:00:00Z
```

Purpose:

- Retrieve receipt information.
- Support sales history.
- Support receipt lookup for returns.

Access to receipt data must be restricted to authorized devices and users.

## 11.4 Synchronization API

```http
POST /api/sync
```

Purpose:

- Receive pending operations.
- Process sales.
- Process returns.
- Return operation acknowledgments.
- Report validation failures.

## 11.5 Admin API

```http
GET  /api/admin/discrepancies
POST /api/admin/stock-adjustments
```

Purpose:

- Review stock discrepancies.
- Perform stock adjustments.
- Support administrative inventory management.

All administrative endpoints require appropriate authorization.

---

# 12. Database Architecture

PostgreSQL is the central database.

Drizzle ORM manages database communication and schema definitions.

The database is designed around stores, devices, products, sales, and inventory.

## 12.1 Main Database Tables

| Table | Purpose |
|---|---|
| stores | Stores retail store information |
| devices | Registered POS devices |
| products | Product information |
| variants | Product size, color, SKU, and barcode |
| receipts | Completed sales |
| receipt_items | Individual sale items |
| operations | Processed synchronization operations |
| stock_levels | Current inventory quantities |
| stock_ledger | Inventory movement history |
| returns | Return transaction information |
| return_items | Returned sale items |

Additional tables can be introduced when advanced features are implemented.

## 12.2 Database Relationships

```mermaid
erDiagram
    STORES ||--o{ DEVICES : has
    STORES ||--o{ RECEIPTS : records
    PRODUCTS ||--o{ VARIANTS : contains
    VARIANTS ||--o{ RECEIPT_ITEMS : sold_as
    RECEIPTS ||--|{ RECEIPT_ITEMS : contains
    VARIANTS ||--|| STOCK_LEVELS : tracks
    VARIANTS ||--o{ STOCK_LEDGER : records
    RECEIPTS ||--o{ RETURNS : referenced_by
    RETURNS ||--o{ RETURN_ITEMS : contains
    DEVICES ||--o{ OPERATIONS : submits
```

The actual Drizzle schema and migrations define the exact columns, constraints, and relationships.

---

# 13. Security Architecture

Security is important because multiple POS terminals communicate with the same backend.

## 13.1 Device Authentication

Every registered POS device receives a device token.

The frontend includes the token in API requests.

Example:

```http
Authorization: Bearer DEVICE_TOKEN
```

The backend validates the token before processing protected requests.

Device tokens must be stored securely and should not be included in source code or committed to Git.

## 13.2 API Security

The backend should implement:

- HTTPS communication.
- Device authentication.
- Request validation using Zod.
- Rate limiting.
- CORS configuration.
- Secure environment variable management.
- Authorization for administrative operations.

## 13.3 Data Validation

All incoming operations must be validated on the backend.

Frontend validation improves usability, but it must never be treated as a security boundary.

---

# 14. Progressive Web Application

The frontend is configured as a Progressive Web Application.

This allows the POS application to be installed on supported devices.

## 14.1 Service Worker

The service worker caches the frontend application resources.

This allows the application interface to load when the internet connection is unavailable.

The service worker should cache application assets and avoid caching sensitive authenticated API responses without an explicit caching policy.

## 14.2 PWA Features

- Installable application.
- Offline application shell.
- Cached frontend assets.
- Local database storage.
- Background synchronization attempts while the application is running.

The application must not depend exclusively on Background Sync because browser support and execution timing vary.

The application should also trigger synchronization when it starts, when connectivity returns, and periodically while it is active.

---

# 15. Backup and Recovery Architecture

The backend uses PostgreSQL as the central data store.

Database backups are important to protect sales and inventory information.

## 15.1 Backup Process

The backup process uses `pg_dump`.

```mermaid
flowchart TD
    A["Scheduled Backup"] --> B["Run pg_dump"]
    B --> C["Compress Backup"]
    C --> D["Upload to Object Storage"]
    D --> E["Verify Upload"]
    E --> F["Backup Completed"]
```

## 15.2 Backup Strategy

The initial implementation supports:

- Nightly database backups.
- Gzip compression.
- Upload to Backblaze B2 or Cloudflare R2.
- Backup verification.
- Retention policies.

A successful backup process must verify that the backup file was uploaded correctly.

## 15.3 Recovery

The backup can be restored to a PostgreSQL database using the appropriate PostgreSQL restore procedure.

Regular restoration tests should be performed to ensure backups are usable.

---

# 16. Deployment Architecture

The backend runs as a Docker container.

PostgreSQL runs as a separate database service.

The frontend is built as static assets and can be hosted using a suitable static web server or hosting provider.

## 16.1 Deployment Components

| Component | Deployment |
|---|---|
| Frontend | Static web hosting |
| Backend | Docker container |
| Database | PostgreSQL |
| Backups | Object storage |
| CI/CD | GitHub Actions |

## 16.2 Environment Configuration

Environment variables are used to configure the backend.

Example:

```env
NODE_ENV=production
PORT=3000

DATABASE_URL=postgresql://user:password@localhost:5432/darimac_pos

DEVICE_TOKEN_SECRET=replace_with_secure_secret

CORS_ORIGIN=https://pos.example.com
```

Actual production secrets must be configured through a secure environment or secrets manager.

---

# 17. Testing Strategy

Testing is important to ensure that sales and inventory operations remain reliable.

## 17.1 Shared Package Tests

Test:

- Money calculations.
- Tax calculations.
- Discounts.
- Promotions.
- Cart totals.

## 17.2 Frontend Tests

Test:

- Product searching.
- Barcode input.
- Cart operations.
- Checkout.
- Receipt generation.
- Offline sales.
- Outbox creation.
- Synchronization status.

## 17.3 Backend Tests

Test:

- Device authentication.
- API validation.
- Sale processing.
- Return processing.
- Stock updates.
- Database transactions.
- Idempotency.

## 17.4 Critical Test Cases

| Test Case | Expected Result |
|---|---|
| Complete a sale online | Sale saved and synchronized |
| Complete a sale offline | Sale saved locally |
| Restore internet connection | Pending sale synchronizes |
| Send the same operation twice | Only one sale is created |
| Backend becomes unavailable | Operation remains pending |
| Return a valid sale item | Return is recorded |
| Return the same quantity twice | Duplicate return is prevented |
| Sell more than available stock | Sale is accepted under the initial negative-stock policy |

---

# 18. CI/CD Architecture

GitHub Actions is used for automated quality checks.

## 18.1 CI Workflow

The CI workflow runs when code is pushed or a pull request is created.

It performs:

1. Dependency installation.
2. TypeScript type checking.
3. ESLint validation.
4. Unit tests.
5. Backend tests.
6. Build verification.

## 18.2 Backup Workflow

The backup workflow runs on a scheduled basis.

It performs:

1. Connect to PostgreSQL.
2. Generate a database dump.
3. Compress the dump.
4. Upload it to object storage.
5. Verify the uploaded backup.

---

# 19. Important Architecture Decisions

| Decision | Reason |
|---|---|
| React + Vite | Fast and maintainable frontend |
| IndexedDB + Dexie | Reliable local data storage |
| Offline-first architecture | Sales can continue without internet |
| Outbox Pattern | Prevents losing pending operations |
| Unique operation IDs | Prevents duplicate transactions |
| PostgreSQL | Reliable relational database |
| Drizzle ORM | Type-safe database access |
| Hono | Lightweight backend framework |
| Zod | Shared request validation |
| Shared package | Avoids duplicate business logic |
| Stock ledger | Maintains inventory history |
| Docker | Consistent backend deployment |

---

# 20. Future Improvements

The initial version focuses on reliable sales, inventory, and offline synchronization.

Future improvements may include:

- Customer management.
- Customer loyalty points.
- Advanced promotions.
- Supplier management.
- Purchase orders.
- Advanced sales reports.
- Multi-store reporting.
- Role-based access control.
- Audit logs.
- Accounting integrations.
- Centralized device management.

These features should be introduced without making the initial architecture unnecessarily complicated.

---

# 21. Final Architecture Summary

Darimac POS uses an offline-first architecture where each POS terminal can operate independently using its local database.

The frontend handles product searching, cart management, checkout, and receipt generation.

The local database stores completed sales and pending operations.

The synchronization service transfers these operations to the backend when the backend becomes reachable.

The backend validates every operation, processes it transactionally, prevents duplicates through idempotency, and updates the central PostgreSQL database.

Inventory is maintained using a stock ledger and atomic stock-level updates.

The overall architecture is designed to provide:

- Reliable offline sales.
- Accurate centralized records.
- Safe synchronization.
- Duplicate transaction prevention.
- Maintainable code.
- Support for multiple POS devices.
- A foundation for future business features.

**The main architectural principle is simple: A POS sale must be completed and safely stored locally first. Backend synchronization happens afterward and must never be required to complete the sale.**