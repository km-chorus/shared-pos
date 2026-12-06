# Backend Foundation (Task 13)

The local backend shared by both editions: an Express API on 127.0.0.1, SQLite through Prisma (one database file per installation, see [DATABASE.md](DATABASE.md)), Zod validation, Pino structured logs and owner authentication. Business APIs (products, stock, batches, POS, sales, reports, backup) come in later milestones and build on what is described here.

## 1. Architecture

```text
React renderer ── window.pos (preload, fixed functions) ── IPC ──▶ Electron main
                                                                  │  holds client secret + session token in memory
                                                                  ▼
                                    Express API (utility process, 127.0.0.1:API_PORT, /api/v1)
                                                                  │  Prisma
                                                                  ▼
                                    SQLite file: drug-store.db, agro-chemicals.db or supermarket.db
```

Request pipeline (`apps/api/src/app.ts`), in order:

1. `pino-http`: request id (`x-request-id`), method, URL, status, timing. Bodies are never logged.
2. `noStore`: `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`.
3. `localClientGuard`: Origin, Host and client-secret checks (see section 6), before any body is parsed.
4. `express.json` with a 64 KB limit.
5. `/api/v1` routes: `GET /health`, `/auth/*`.
6. 404 handler, then the single error handler.

Code layout: `config/` (environment), `database/` (gateway, edition guard), `http/` (errors, envelopes, validation), `middleware/` (guard, rate limit, authentication), `logging/`, `modules/<feature>/` (schemas, repository, service, routes), `validation/` (shared Zod helpers), `scripts/` (CLI tools).

Each feature module separates the HTTP layer (routes and controller: validated input in, envelope out), the service (rules, transactions, audit) and the repository (Prisma queries only).

### Response envelope

```json
{ "success": true,  "message": "Signed in", "data": { } }
{ "success": false, "message": "Some of the information sent is not valid.", "code": "VALIDATION_ERROR",
  "errors": [{ "path": "body.password", "message": "…" }], "requestId": "…" }
```

| Code | Status | When |
| --- | --- | --- |
| `VALIDATION_ERROR` | 400 | Zod rejected params, query or body (unknown fields included) |
| `INVALID_JSON` | 400 | Malformed JSON body |
| `UNAUTHENTICATED` | 401 | Missing client secret, missing, expired or revoked session, wrong credentials |
| `FORBIDDEN_ORIGIN` / `FORBIDDEN_HOST` | 403 | Browser origin or foreign Host header |
| `NOT_FOUND` | 404 | Unknown route |
| `SETUP_ALREADY_COMPLETED` / `CONFLICT` | 409 | Second owner setup / unique-constraint clash |
| `PAYLOAD_TOO_LARGE` | 413 | Body over 64 KB |
| `TOO_MANY_ATTEMPTS` | 429 | Rate limit or account lock-out (with `Retry-After` for the limit) |
| `INTERNAL_ERROR` | 500 | Anything unexpected; details go to the log only |
| `DATABASE_UNAVAILABLE` / `DATABASE_EDITION_MISMATCH` / `DEGRADED` | 503 | Database down, other edition's database, degraded health |

## 2. Configuration

Validated at start-up by `packages/shared-validation` (`runtimeEnvironmentSchema`). Errors name the setting, never its value.

| Variable | Rule |
| --- | --- |
| `BUSINESS_EDITION` | `drug_store` or `agro_chemicals` (required) |
| `DATABASE_URL` | `file:` URL of the SQLite database file (relative paths from `apps/api`); a `mysql://` address is refused with the way forward; blank means "not configured" |
| `API_PORT` | default 4317 |
| `NODE_ENV`, `LOG_LEVEL` | defaults `development`, `info` |
| `API_CLIENT_SECRET` | optional, 32+ characters; the desktop app generates one per launch |
| `SESSION_IDLE_MINUTES`, `SESSION_MAX_HOURS` | defaults 120 and 12 |

`POS_EDITION=drug-store` from earlier milestones is replaced by `BUSINESS_EDITION=drug_store`.

## 3. Schema decisions

Schema: `packages/database/prisma/schema.prisma`; first migration: `prisma/migrations/20261117190200_init`.

- **One schema, both editions.** Shared product columns plus nullable Drug Store columns (generic name, dosage form, strength, pack size, units per pack, prescription class) and nullable Agro columns (product type, active ingredient, concentration, formulation, nutrient grade, application). Which ones are required per edition and product type is enforced by `modules/products/product.schemas.ts`. Edition-specific columns were chosen over JSON so they can be indexed, constrained and reported on.
- **Which edition owns the database** is recorded in `business_settings` (one row, `id = 1`, enforced by a CHECK). See section 5.
- **Money** is `DECIMAL(12,2)`; package sizes `DECIMAL(10,3)`. The API accepts money as strings or numbers with at most two decimals (`validation/common.ts`) and never uses floating-point for stored amounts.
- **Dates:** timestamps are `DATETIME(3)` in UTC; manufacture and expiry dates are `DATE` (no time zone shift).
- **Ids:** UUID `CHAR(36)`; the audit log uses an auto-increment `BIGINT`.
- **Foreign keys** are all `ON DELETE RESTRICT`: sold products, batches and sales cannot be deleted out from under their history. Products are deactivated instead.
- **Inventory ledger:** `inventory_movements` is append-only: every receipt, adjustment, sale and reversal is a row with quantity in/out and previous/new stock. Stock on hand is the sum of batch remaining quantities; the ledger explains every change.
- **Sales:** `sales` (receipt number unique, `clientRequestId` unique for idempotent retries), `sale_items` (name, SKU and package size as sold), `sale_item_allocations` (which batch each unit came from and its cost, giving exact COGS), `payments` (`CASH` or `MOMO` only; one row per method per sale; a MoMo reference is unique).
- **Owner, attendants and sessions:** `users` with a role (`OWNER` or `ATTENDANT`) and a unique `owner_slot` so there can only ever be one owner; attendants are made by the owner and carry `mustChangePassword` until they choose their own; `sessions` store only the SHA-256 of the token. Route guards: `requireOwner` (owner only), `requireUser` (any active account that has chosen its password) with `ownerOnly` on the routes attendants may not use; `visibility.ts` removes costs from what attendants receive.
- **Audit:** `audit_logs` records sign-in, setup and logout outcomes now; stock and sales actions will use it later.
- **CHECK constraints** (added by hand to the migration; Prisma cannot express them): 22 rules, including non-negative prices and a selling price above zero, expiry tracking only with batch tracking, batch remaining never below zero (Task 15 relaxed the original "at most what was received", so a count can find extra units), expiry after manufacture, `total = subtotal − discount` on sales, positive quantities and payments, and consistent movement direction and balances. Task 15 added: each movement type has its direction, every adjustment has a category and a reason, a delivery unit cost is not negative. They were checked against MySQL with inserts that must fail; on SQLite they are written into each table's CREATE TABLE (29 rules with the installation row), and tests check that violations fail.
- **Not modelled**, as instructed: suppliers, purchases, expenses, staff user management.

## 4. Transactions and concurrency

Built for stock in Task 15 (section 11); the point of sale (Task 17) will use the same pattern.

- Every operation that changes stock runs in one `prisma.$transaction` at READ COMMITTED isolation.
- It first locks the rows of the products it touches with `SELECT … FROM products WHERE id IN (…) ORDER BY id FOR UPDATE`. Locking in id order means two operations never wait on each other in a circle. Every later read in the transaction sees the latest committed data, so the rules (no negative stock, no expired stock received) are checked against current numbers, not a stale snapshot.
- The stock record change and its movement are written in the same transaction: both or neither.
- A database busy in another program (`SQLITE_BUSY`, "database is locked", Prisma P2028/P2034) is retried up to three times; stock operations run one at a time over the API's single connection (see DATABASE.md).
- Reference numbers (GRN-0001, ADJ-0001) come from `document_counters`: one row per series, incremented and read inside the transaction, so the row stays locked until commit. Numbers are never duplicated, and a rolled-back operation does not use one up.
- CHECK constraints are the last line of defence: stock records can't go below zero, movement balances must add up, each movement type has its direction, and adjustments have a reason.
- **Planned for selling (Task 17):** lock the product, read its sellable stock records in earliest-expiry-first order (the `[productId, expiryDate]` index serves this), allocate across them, write `sale_item_allocations` and one `SALE` movement per record, then the payments. A shortfall rolls the whole sale back. The sale's `clientRequestId` makes a retried checkout find the existing sale instead of selling twice.

## 5. Edition guard

On first connection the API looks at `business_settings`. If it is empty, the API claims the database for its edition (and a default business name). From then on an installation of the other edition gets `edition-mismatch` on health and `503 DATABASE_EDITION_MISMATCH` on every route, and never reads or writes the other business's records. A database that is down or not migrated gives `unavailable`, and the log says to run the migrations if the tables are missing.

## 6. Authentication and the trust boundary

**Trust boundary.** The API binds to 127.0.0.1 only, but any program on the computer, and any web page in a browser, can still send requests to localhost. CORS does not prevent that (it only hides responses from pages). So on every request:

1. A request with an `Origin` header is refused (browsers add it; Electron main's Node `fetch` does not). No CORS headers are ever sent.
2. The `Host` must be `127.0.0.1:<port>` or `localhost:<port>`, defeating DNS rebinding.
3. Every route except `/health` needs the `x-pos-client` secret. Electron main generates 32 random bytes per launch, passes them only to the API process, and compares in constant time.

**Owner account.**

- `GET /auth/state` → `{ ownerExists, owner }`; `POST /auth/setup` (only while no owner exists; 409 afterwards; a unique `owner_slot` also stops a race); `POST /auth/login`; `POST /auth/logout`; `GET /auth/me`. There is no registration endpoint.
- Passwords: 10–128 characters, at least two of upper/lower case mix, digits, symbols, not equal to the username. Hashed with scrypt (N=2¹⁷, r=8, p=1, 16-byte salt, 64-byte key, NFKC normalisation), parameters stored with the hash and upgraded on sign-in if raised later.
- Sign-in failures always say "The username or password is incorrect.", and an unknown username spends the same hashing time.
- Brute force: 20 password attempts per 15 minutes across the setup and login routes, plus a per-account lock of 15 minutes after 5 wrong passwords in a row (survives restarts).
- Sessions: 256-bit random token, only its SHA-256 stored; idle timeout (`SESSION_IDLE_MINUTES`), absolute expiry (`SESSION_MAX_HOURS`), revoked on logout, and every open session is revoked when the API starts (tokens lived only in the previous run's memory).
- The token stays in Electron main's memory (`LocalApiClient`). The renderer calls `window.pos.auth.*` and receives the owner profile, never the token. Nothing goes in localStorage.
- Audit rows for setup, sign-in (success/failure with a reason code) and logout.

**Electron.** `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`; new windows, navigation and webviews are blocked; IPC handlers accept calls only from the app's own page in its main frame and validate argument shapes; the page's CSP no longer allows connecting to the API directly. On quit, main asks the API to shut down (closing the server and database connections) and kills it only after 3 seconds.

**Logs.** JSON lines with an ISO time, service and edition. Authorization, cookie and `x-pos-client` headers and any `password`, `token`, `passwordHash` or `databaseUrl` field are redacted; bodies and connection URLs are never logged.

## 7. Migration workflow

All Prisma commands go through `packages/database/scripts/prisma.mjs`, which loads the root `.env` and **refuses `migrate reset`, `--force-reset` and `--accept-data-loss`**.

- Apply migrations to a database (new or existing): `npm run db:migrate:deploy`. It only applies migrations not yet recorded; it never drops data.
- Create a migration during development: change `schema.prisma`, then `npm run db:migrate:dev -- --name <change> --create-only`, read the SQL, add any CHECK constraints by hand, then deploy. Never edit a migration that has been applied anywhere.
- Status: `npm run db:migrate:status`; overall check: `npm run db:check` (read-only).
- An existing database that already has tables but no `_prisma_migrations` table must be inspected first; do not baseline or overwrite it without review.

## 8. Testing

- `npm test` runs everything. Database tests run when `TEST_DATABASE_URL` (Drug Store) and `TEST_AGRO_DATABASE_URL` (Agro-Chemicals) point at migrated throwaway databases whose names contain `test`; they delete those databases' data. Without the variables those tests are skipped and reported as skipped. Test files run one at a time because they share the databases.
- **API (`apps/api`):** envelopes, errors, the local client guard, rate limiting, passwords, tokens, log redaction and configuration. Database tests cover sign-in and sessions, the edition guard and constraints, the product API (both editions, 16 required behaviours) and inventory: receiving, adjustments, overview, low and out of stock, history, a forced mid-transaction failure, and parallel operations on one product.
- **Desktop (`apps/desktop`):** Electron security settings, the preload channel list, IPC sender checks, the auth, product and inventory bridges, renderer mapping, and `src/integration/*`. Those integration tests run the renderer's own API modules through main's real bridges against the real API and SQLite, for both editions.

## 9. Known limitations

- The point of sale, sales history, reports and backups still work on session data. Sales made at the point of sale don't change stock in the database until Task 17.
- No change-password or password-recovery endpoint yet. One owner account only; no staff accounts (as specified).
- The rate limit is in memory (resets on restart); the per-account lock-out is stored.
- The client secret protects against other local programs that don't know it; a program running as the same Windows user could read the API process's environment. Protection from local malware is out of scope.
- Movement history is immutable through the application (no update or delete route, corrections are new movements). It isn't locked against someone with direct database access: the protection is the application and the immutability test (a database trigger could be added later).
- "Today" for expiry is the UTC date, which matches Ghana (UTC+0, no daylight saving). Another time zone would need the business time zone setting applied on the server.

## 10. Products (Task 14)

| Method and path | Purpose |
| --- | --- |
| `GET /products` | List with `search` (name, SKU, barcode, generic name), `status`, `productType` (Agro) or `classification` (Drug Store), `sort` (name, sku, sellingPrice, createdAt, updatedAt), `direction`, `page`, `pageSize` (at most 100). Returns `items`, `meta` (page, pageSize, total, totalPages) and catalogue `counts`. |
| `POST /products` | Create. 201. |
| `GET /products/:id` | One product. |
| `PATCH /products/:id` | Change any editable fields, optionally with `expectedUpdatedAt`. The stored product and the change are merged and validated as a whole. |
| `PATCH /products/:id/status` | `{ status: "active" \| "inactive" }`. |
| `GET /products/sellable?search=` | Active products only, for the point of sale (at most 50). |

- **Validation:** strict bodies (unknown fields, ids and timestamps refused); schema chosen by the installed edition. Agro rules depend on the type: crop protection needs active ingredient, concentration and formulation; fertilizer needs a nutrient grade; seed needs the crop; fields a type doesn't use are stored as null. SKU is normalised and unique; barcode is optional, 8–14 digits, unique; money is at most two decimals; the minimum price can't exceed the selling price; minimum stock can't exceed the reorder level; expiry tracking needs batch tracking. Batch tracking can't be turned off once batches exist.
- **Errors:** 409 `DUPLICATE_SKU`, `DUPLICATE_BARCODE` (with the field), `PRODUCT_CHANGED` (stale copy), `BATCH_TRACKING_LOCKED`; 404 `PRODUCT_NOT_FOUND`. Unique-constraint races become the same 409s.
- **Lifecycle:** no delete route; deactivating keeps every batch, movement and sale; inactive products can't be received, adjusted or sold (`requireSellable` for Task 17).

## 11. Inventory (Task 15)

**Data model.** `product_batches` holds stock: one row per batch, or one untracked row (no batch number) for a product without batch tracking. On hand = the sum of a product's rows; available = rows that have not expired. `inventory_movements` is the ledger: one row per change, with type, quantity in or out, the product's total before and after, reference, supplier and invoice (receiving), the delivery's unit cost (receiving), the reason (adjustments) or notes (receiving), the owner and the time. Receipts are the received movements that share a GRN reference; there is no separate receipt table.

**Stock balance strategy and reconciliation.** There is one source of truth: the stock rows. A movement records the before and after of each change and is written in the same transaction. Because every change goes through a movement, the sum of a product's movements (in − out) always equals the sum of its stock rows. `GET /inventory/reconciliation` lists any product where it doesn't (it should always be empty), and `GET /inventory/products/:id` returns both figures (`stock.onHand` and `ledgerBalance`).

**Movement types.** `STOCK_RECEIVED` (in), `STOCK_ADJUSTMENT_INCREASE` (in), `STOCK_ADJUSTMENT_DECREASE` (out), `SALE` (out, reserved for Task 17), `REVERSAL` (reserved for controlled corrections that compensate an earlier movement; no route creates one yet). The database ties each type to its direction.

**Receiving workflow.** `POST /inventory/receive` with `receivedDate`, optional `supplierName`, `invoiceReference` and `notes`, and 1–100 `lines`. Each line has `productId`, `quantity`, `unitCost`, and `batchNumber`, `manufactureDate` and `expiryDate` as the product requires. Rules:
- the product exists and is active;
- quantity is a whole number of at least 1, and the unit cost is not negative;
- the date received is not in the future;
- a batch number is given if and only if the product tracks batches, and the same goes for expiry;
- nothing already expired is accepted; manufacture is not after receiving, and expiry is after manufacture;
- a batch number appears once per receipt, and a known batch number must have the same expiry.

All problems are reported together, before anything is written. Each line then adds to the matching record (same batch number, or the untracked record) or creates one. The record's cost becomes the quantity-weighted average, worked out in integer pesewas; the delivery's own cost stays on its movement. The product's cost and selling price are never changed.

**Adjustment workflow.** `POST /inventory/adjustments` with `productId`, `batchId` (required for batch-tracked products, null otherwise), `adjustmentType` (damaged, expired, lost, correction, returned, other), `direction`, `quantity`, `reason` (3–300 characters, required) and `date` (not in the future). Damaged, expired and lost can only reduce stock. A decrease can't take a record below zero (409 `INSUFFICIENT_STOCK` with "Only N available"). The first increase on a product without batches creates its untracked record, valued at the product's cost price. The client sends a quantity and direction, never a new balance.

**Endpoints.**

| Method and path | Purpose |
| --- | --- |
| `POST /inventory/receive` | Record a delivery (201, returns the GRN, its movements and the changed records). |
| `POST /inventory/adjustments` | Record an adjustment (201, returns the ADJ reference, the movement and the record). |
| `GET /inventory` | Stock per product: `search`, `stock` (all, in-stock, low, out), `status`, `sort` (name, available, onHand), paging; plus a summary of active products. |
| `GET /inventory/low-stock` | Active products with some stock left, at or below their reorder level. |
| `GET /inventory/out-of-stock` | Active products with nothing available. |
| `GET /inventory/products/:productId` | One product's stock, its records, its 20 latest movements and the ledger balance. |
| `GET /inventory/movements` | History: `search` (product, SKU, batch, reference, supplier, invoice, reason), `productId`, `type`, `adjustmentType` (comma list), `from`/`to`, `sort`, `direction`, paging. |
| `GET /inventory/movements/:id` | One movement. |
| `GET /inventory/batches` | Stock records, paged (up to 500), for the screens that compute locally. Read-only. |
| `GET /inventory/reconciliation` | Products whose records and history disagree (should be none). |

There is no update or delete route for movements or records. A correction is a new adjustment.

**Screens.** The renderer loads stock records and the 5,000 most recent movements into the store, in pages, after the catalogue. Receive stock and Stock adjustment call the API and merge the service's results. The Stock page's movement history asks the database for each page, search and filter.
