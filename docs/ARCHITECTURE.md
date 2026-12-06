# Foundation Architecture

## Scope

The repository is an npm-workspaces monorepo for one shared TypeScript codebase and three separately configured offline desktop editions (Drug Store, Agro-Chemicals, Supermarket). Each installation keeps its records in its own **SQLite** database file on the shop's computer (since 2026-11-28; before that, MySQL): see [DATABASE.md](DATABASE.md). The API (`/api/v1`, owner and attendant accounts) is described in [BACKEND.md](BACKEND.md). How local databases will later synchronise with a central MySQL database: [FUTURE_SYNC_ARCHITECTURE.md](FUTURE_SYNC_ARCHITECTURE.md) (design only; not built).

## Runtime Boundaries

```text
React renderer
  | window.pos: getRuntimeStatus, auth.*, staff.*, ... (fixed IPC channels)
Preload bridge (context isolation, sandbox)
  | sender-checked, shape-checked IPC
Electron main process (client secret + session token in memory)
  | supervises an Electron utility process; HTTP with x-pos-client
Express API on 127.0.0.1 (/api/v1)
  | Prisma, one connection (transactions run one after another)
SQLite database file in the app's data folder: drug-store.db, agro-chemicals.db or supermarket.db
  (WAL, synchronous FULL, foreign keys on, busy timeout 15 s; no database server)

Future (not built): SQLite --> local sync service --> central API --> central MySQL
```

### Google Drive off-site backups (Task 16C)

```text
Owner's normal browser --(Google sign-in, PKCE + state)--> loopback 127.0.0.1:<random>/oauth2/callback
                                                            | (one-time listener in Electron main)
Electron main: google-oauth.ts -- refresh token -- safeStorage (DPAPI) file in userData
  | parentPort message 'cloud-credentials' (never HTTP, never the renderer)
API utility process: CloudBackupService -- persistent queue (cloud.json) -- DriveClient (REST, drive.file)
  | resumable upload of the already-encrypted .posbk, verified by size + SHA-256
Google Drive: Retail POS Backups / <Drug Store | Agro-Chemicals> / Daily Backups
```

- Google Drive is a destination only. Backups are made and encrypted locally exactly as before (Task 16). A finished, verified backup is queued and uploaded in the background. Upload failures never block the POS or local and USB backups.
- The renderer reaches Drive only through `window.pos.cloud`, which uses 8 fixed IPC channels in `cloud-ipc.ts`. They return statuses and lists, never tokens.
- Cloud restore downloads the file into the backup staging folder. It checks Drive's checksum, the app's SHA-256, and the folder and edition tags, then hands the file to the existing preflight and restore (`from: 'cloud'`).
- Setup and behaviour: [GOOGLE_DRIVE_SETUP.md](GOOGLE_DRIVE_SETUP.md).

### Network monitoring and automatic upload synchronisation (Task 20)

```text
API utility process
  NetworkMonitor (modules/network) -- every 30 s, 5 s timeout --> Google's generate_204 addresses
    | change event (confirmed by a second check)          GET /api/v1/network/status (client secret)
    v                                                           ^
  CloudBackupService.onNetworkChange -> due uploads -> processQueue (single worker)
    | checkDrive(): token refresh + Drive "about" (separate from the internet)
    v
  cloud.json queue (one record per backup, every change through one lock, atomic writes)
Electron main: runtime:get-status = /health + /network/status;  cloud:status (existing channel)
Renderer sidebar: line 1 internet (from the monitor), line 2 cloud backup;  Settings → Backup: details
```

- **Where it runs.** The monitor lives in the API process, next to the upload queue it drives. The renderer never checks connectivity itself and no longer reads `navigator.onLine`. It shows what main returns from the API.
- **Detection.**
  - No usable network adapter (loopback and 169.254 addresses don't count): `offline` (`no-network`).
  - An adapter but no answer from any check address within 5 s: `connection-error` (`no-internet`), which covers "Wi-Fi connected, no internet".
  - An answer other than 204, such as a Wi-Fi sign-in page: `connection-error` (`captive-portal`).
  - A 204 from any address: `online`.
  - Before the first result: `checking`.
- **Debounce.** A different result is checked again after 5 s and only a second identical result changes the state, so a flickering connection causes no state changes and no upload rounds. The first result is taken as it is. One check runs at a time.
- **Internet and Drive are separate.** `CloudStatusDto.network` is the monitor's state. `CloudStatusDto.drive` is Google Drive's own answer: `available`, `unavailable` (5xx, rate limit or unreachable), `auth-required`, `quota-exceeded` or `unknown`. Each upload round first refreshes the token and calls Drive's `about`, unless Drive answered within the last 10 minutes.
- **Queue records** (`cloud.json` in the edition's backup folder, kept in order by a lock in the service):
  - `id`, `backupId`, `fileName`, `localPath`, `createdAt`, `size`, `sha256`;
  - `status` (`pending | uploading | paused | uploaded | failed | auth-required`), `attempts`, `lastAttemptAt`, `nextAttemptAt` (null means it waits for the owner or for reconnection);
  - `sessionUri`, `offset` (the resumable session), `fileId`, `uploadedAt`, `lastError`, `lastErrorKind`.
  - Records written by Task 16C are filled in when they're read.
- **Statuses and retries:**
  - **Connection lost:** `paused`, keeping the session. It's not counted as a failed attempt. Retried after 60 s, or at once when the monitor sees the internet return.
  - **Drive unavailable, or a damaged copy:** `failed`, retried with exponential backoff (30 s doubling, with jitter, at most 1 h apart).
  - **Drive full:** retried after 6 h.
  - **Access revoked or expired:** every waiting record becomes `auth-required` with no automatic retry. The owner is told once in Backup history. Connecting again makes them due.
  - **Local file missing, or its checksum no longer matches:** `failed` with no automatic retry, and never uploaded.
- **Reconnection.** On the change to `online`, `paused` records and records that failed only for a passing reason (network, server, rate) become due. Drive is checked again, then one worker uploads them in order: checksum, resume or start a session, chunks, verify Google's size and SHA-256 (or MD5), then `uploaded`.
- **Start-up recovery** (`CloudBackupService.recover()` in `server.ts`):
  - `uploading` goes back to `pending`, keeping the session and offset, so the upload resumes from the last byte Google confirmed;
  - records whose file has gone are marked;
  - upload history for backups no longer on this computer is trimmed to the newest 200.
  - No backup is made because of a restart; the scheduler's own rules decide that.
- **No duplicates.**
  - One worker per API process (single-flight), and one API per edition (the app's single-instance lock).
  - Before a session starts, Drive is searched by `backupId` and checksum.
  - A record is `uploaded` only after Google returns the file and it matches.
- **Windows file locking.** `writeJsonAtomic` retries the final rename briefly on `EPERM`/`EACCES`/`EBUSY`. The cloud service also reads its queue through the same lock it writes with, because a read open at the moment of the rename made Windows refuse it (found while testing).

- The React renderer receives a small `window.pos` interface from preload. It cannot import Node.js, Electron APIs, Prisma, or database credentials.
- Electron main starts the API as a utility process with a per-launch client secret, owns the configured edition, and is the only API client. It answers the fixed status and auth IPC channels.
- The API binds only to IPv4 loopback. It refuses browser origins and foreign Host headers and requires the client secret on every route except `GET /api/v1/health`. See [SECURITY.md](SECURITY.md).
- The API validates its environment on start-up, logs structured records with secrets redacted, validates every request with Zod, and answers in one envelope (`{ success, message, data }` or `{ success: false, message, code }`).
- The database package holds the Prisma schema (SQLite), the migrations, and the client factory (one connection, busy timeout). A database is claimed by one edition on first connection; any other edition is refused.

## Batch management and expiry (Task 17)

**Data model.**

- One `product_batches` row is one lot of a product. A product has many batches, and each batch belongs to exactly one product (FK, RESTRICT).
- Each batch has:
  - batch number (unique per product);
  - quantities: `initialQuantity` (the first delivery), `quantityReceived` (all deliveries of the lot) and `quantityRemaining`;
  - manufacture and expiry dates (date only);
  - cost: `unitCost` (the average of the deliveries), and an optional batch `sellingPrice` (null means the product's price);
  - plain-text `supplierName` and `receivedAt`;
  - `status`: ACTIVE, QUARANTINED or RECALLED;
  - a `version` that rises on every change.
- The database itself enforces these rules:
  - CHECK constraints: no negative quantities, a positive batch price, and expiry after manufacture;
  - FK RESTRICT: a batch with movements or sale allocations cannot be deleted.
- Product stock is always the sum of its batches. Every quantity change writes one `inventory_movements` row, and that ledger is append-only.

**Expiry rules**, worked out by the API for the business date (`business_settings.timeZone`, Africa/Accra):

| State | Rule |
|---|---|
| Expired | Expiry date before today. A batch is still sellable on its expiry date. |
| Expiring | From today up to the longest warning period. |
| In date | Beyond the longest warning period. |
| No expiry | No expiry date. Products that don't track expiry, such as many fertilizers and seeds, are never marked expired. |

The warning periods are 7, 30, 60 and 90 days by default. They are configurable (1 to 4 periods) in `business_settings.preferences.expiryWarningDays`. The bands don't overlap: 0–7, 8–30, 31–60 and 61–90 days.

**Sellable stock:** a batch can be sold only when it is ACTIVE, holds stock, is not expired and its product is active. Quarantined and recalled stock is on hand but never sellable. Stock management, the summary figures and the allocator all apply the same rule.

**FEFO allocation** (`batches.service.ts` `deductFefo`; the pure rule is `expiry.ts` `planFefo`):

1. Lock the product row (`SELECT … FOR UPDATE`). This is the same lock that receiving and adjustments take, so all stock changes to a product queue up.
2. Lock its eligible batches (`FOR UPDATE`): ACTIVE, more than 0 remaining, and an expiry date on or after today or no expiry date.
3. Order the batches: earliest expiry first. Batches without an expiry date come after dated ones, oldest delivery first (FIFO). Remaining ties go by record age, then id.
4. Take from each batch in turn until the quantity is met. If eligible stock is short, refuse with `INSUFFICIENT_STOCK` and change nothing.
5. Decrement each batch with a guarded update (`quantityRemaining >= n`). Write one SALE movement per batch, with its cost and the running product stock.

The point of sale (a later milestone) will call `deductFefo` inside its own sale transaction. Over HTTP, `POST /batches/allocate` is a preview only.

**API** (`/api/v1/batches`; owner only; Zod-validated; strict bodies):

| Endpoint | Purpose |
|---|---|
| `GET /` | List with search, product, expiry state, batch status, expiring-within, low-stock, date range, sort and paging, all done on the server |
| `POST /` | New batch: its first delivery, through receiving (movement and audit included) |
| `GET /summary` | Counts, units and valuation: with stock, sellable, expired, restricted, by state, bands, cumulative "within N days", low-stock products |
| `GET /expiry` | Expired batches and every band, with the batches in each |
| `GET /expired`, `GET /expiring?withinDays=` | Shortcut lists |
| `GET`/`PUT /settings` | Warning periods |
| `POST /allocate` | FEFO preview |
| `GET /products/:productId` | A product's batches in selling order |
| `GET /:id` | One batch, its FEFO position and its siblings |
| `PUT /:id` | Correct details: number, dates, price, supplier or status. Needs a reason and the current version; never changes quantities |
| `GET /:id/movements` | The batch's whole ledger with a running balance and reconciliation totals |
| `POST /:id/adjustments` | An adjustment through Stock management's rules |

There is no delete route.

**Desktop.** `window.pos.batches` exposes 12 fixed, sender-checked IPC channels (`batch-ipc.ts`). The Batch & Expiry list, summary cards, alerts and batch details show the service's figures. The browser's clock and settings no longer decide expiry on those screens. The Inventory settings save the four warning periods to the service.

## Point-of-sale sales (Task 18)

`POST /api/v1/sales` records one checkout in **one transaction** (`modules/sales/sales.service.ts`):

1. Lock every product on the cart (`SELECT … FOR UPDATE`, in id order). These are the same locks that receiving, adjustments and the allocator take.
2. Plan each line's batches earliest expiry first (`BatchService.planLocked`). It locks the eligible batch rows and refuses short stock, never selling expired, quarantined or recalled stock.
3. Price each batch at its own `sellingPrice`, or the product's when it has none. Each product-and-price pair becomes one sale item. Its unit cost is the weighted average of the batch costs, and the allocations keep each batch's own cost.
4. Compare the total with the `expectedTotal` the till showed. A difference is refused with `PRICE_CHANGED`, never charged.
5. Check the payment:
   - Cash must be at least the total; the difference is given as change.
   - Mobile Money must be confirmed by the owner and is recorded at the exact total.
   - A Mobile Money transaction ID can't be used twice.
6. Write, all together:
   - the sale, with the next receipt number (`DS-000001` or `AG-000001`) from a locked counter;
   - the items with their batch allocations;
   - the payment;
   - one SALE stock movement per batch (`BatchService.applyPlan`), referencing the receipt and the sale;
   - an audit entry.

Any failure rolls back everything.

**Idempotent checkout.** The till generates a UUID (`clientRequestId`) once per checkout. Sending it again, even several times at once, returns the original sale (`replayed: true`, HTTP 200) and records nothing new.

**Other routes.** `GET /api/v1/sales` lists sales a page at a time (business-date range, payment method, status, receipt or product search), with totals for completed sales. `GET /api/v1/sales/:id` returns one sale. There is no update or delete route. Discounts are 0 until a discount policy exists. Refunds and cancellations are not built yet.

**Desktop.** `window.pos.sales` has 3 fixed, sender-checked channels (`sales-ipc.ts`). The POS sends only product ids, quantities, the payment and the total it showed. On start-up the store loads the most recent sales (up to 5,000) for Sales History, the Dashboard and Reports.

## Dashboard, reports and financial analytics (Task 19)

`modules/reports/` works out every dashboard and report figure in the database (SQLite; dates compared as numbers, money cast to REAL and rounded on reading: see DATABASE.md). The screens only display the results.

**Financial definitions** (completed sales only; amounts as charged; DECIMAL arithmetic, never floating point):

| Figure | Definition |
|---|---|
| Gross sales | Σ sale subtotals, before discounts |
| Discounts | Σ discounts recorded on sales (0 until a discount policy exists) |
| Net sales | Gross sales − discounts = Σ sale totals |
| Amount collected | Σ confirmed payments |
| Outstanding | Net sales − collected (0 while the till takes full payment) |
| Cost of goods sold | Σ units × the cost of the batch each unit came from (`sale_item_allocations`) |
| Gross profit | Net sales − cost of goods sold. Revenue is never reported as profit, and current prices are never used. |
| Margin | Gross profit ÷ net sales |

With a product filter, the figures use that product's sale lines only. Sales are paid in full, so for one product collected = net sales.

**Stock valuation (one method everywhere).** Each batch is valued at its own recorded unit cost; a lot received more than once uses the weighted average of its deliveries. Only sellable stock counts: active, not expired, product active. Expired stock and quarantined or recalled stock are reported separately.

**Dates.**
- All dates are business dates in the configured time zone (`business_settings.timeZone`, Africa/Accra).
- Presets are resolved on the server: today, yesterday, last 7 or 30 days (including today), this or last week (Monday to Sunday), this or last month, this year, and custom.
- A custom range can be at most 1,100 days.
- Sales are grouped by local day using the time zone's offset. Grouping is by day up to 92 days, by week up to 371 days, then by month; it can also be chosen explicitly.
- "Previous period" means the same number of days immediately before.

**API** (owner only; strict Zod filters; every list paged, at most 100 per page):

| Endpoint | Returns |
|---|---|
| `GET /api/v1/dashboard/summary` | Today, yesterday, this and last week, this and last month; today by method; outstanding; last sale; stock counts and value; low-stock and expiring lists |
| `GET /api/v1/dashboard/sales-overview?days=` | Daily net sales, profit and count (7 to 92 days) |
| `GET /api/v1/dashboard/top-products` | Best sellers over a recent period |
| `GET /api/v1/reports/sales` | Summary plus every period (quiet ones included); `groupBy` = day, week or month |
| `GET /api/v1/reports/sales/transactions` | Per sale: gross, discount, net, COGS, profit |
| `GET /api/v1/reports/sales/products` | Per product: units, net sales, COGS, profit, margin, share. Deactivated products stay reportable. |
| `GET /api/v1/reports/sales/payments` | Cash and MoMo totals, shares and daily split |
| `GET /api/v1/reports/financial` | The period against the previous one, plus stock value |
| `GET /api/v1/reports/inventory` | Per-product stock and value, low and out-of-stock filters |
| `GET /api/v1/reports/inventory/movements` | Received, adjusted and sold per product, with totals |
| `GET /api/v1/reports/inventory/expiry` | The batch service's expiry report |
| `GET /api/v1/reports/products/performance` | Top 10 by quantity, sales and profit; slow-moving; unsold with stock; an optional daily trend for one product |

**Performance.**
- Sales figures come from one row per sale, joined to per-sale payment, item and batch-cost aggregates. Each aggregate is limited to the date range, with no per-row subqueries.
- The existing indexes cover the queries: `sales(status, soldAt)`, `sale_items(saleId)`, `sale_items(productId)`, `sale_item_allocations(saleItemId, …)`, `payments(saleId, …)`, `inventory_movements(occurredAt)`. No migration was needed.
- 3,000 sales over a year come back in about 0.2–0.3 s. Nothing is cached, so no figure can be stale.

**Desktop.**
- `window.pos.reports` and `window.pos.dashboard` use 12 fixed, read-only, sender-checked channels (`reports-ipc.ts`).
- The Dashboard and the five report pages load their figures from these. Adapters in `api/reportsApi.ts` map the results onto the existing figure cards, rank lists, chart and tables.
- CSV exports are built from the same rows the tables show. Paged lists are loaded up to 5,000 rows, and the table says so if a range holds more.

## Accounts and roles (2026-12-06)

One owner and any number of attendants, all on the shop's own computer. The local service decides what each account may do on every request (`requireOwner`, `requireUser` + `ownerOnly`) and removes costs from what attendants receive; sales lists for an attendant hold only their own sales. The renderer reads the role from the signed-in profile (`useIsOwner()`) only to hide what would be refused: `OwnerOnly` routes send an attendant to the till, and the sidebar shows them only `ATTENDANT_PATHS` (`app/RoleRoutes.tsx`). An account with `mustChangePassword` sees only the "choose your password" screen. Details: [SECURITY.md](SECURITY.md#staff-accounts-2026-12-06).

## Edition and Data Isolation

`BUSINESS_EDITION` accepts `drug_store` or `agro_chemicals` (mapped to `drug-store` / `agro-chemicals` in code) and is shared through validated runtime configuration. Each computer must have a separate installation configuration and a `DATABASE_URL` for its own database (`drug_store_db` or `agro_chemicals_db`, as named in the project overview). This foundation does not add tenancy or cross-installation communication.

The renderer learns its edition from Electron main: main opens the window with `?edition=<edition>`, and `src/renderer/src/edition/edition.ts` reads it once at start-up (falling back to `drug-store`). A typed edition profile there holds everything that differs between editions: name and brand, navigation (Purchases is Drug Store only), product units and fields, settings defaults, local-storage and export prefixes, and the demonstration data. Brand colours are CSS tokens overridden under `html[data-edition="agro-chemicals"]`. One build serves both editions; there is no switch inside the app.

Never point both installations at one database. Do not store credentials in source control, frontend bundles, or renderer-visible configuration.

## Directory Responsibilities

| Path | Responsibility |
| --- | --- |
| `apps/desktop/src/main` | Electron lifecycle, API utility-process supervision and shutdown, the local API client (`api-client.ts`), IPC sender checks (`ipc-security.ts`) and the auth bridge (`auth-ipc.ts`). |
| `apps/desktop/src/preload` | Narrow, typed bridge; no generic IPC or Node API exposure. |
| `apps/desktop/src/renderer/src/app` | Hash-based route table for Electron-safe navigation and the not-found route. |
| `apps/desktop/src/renderer/src/edition` | Edition resolution, the per-edition profile, and each edition's demonstration data. |
| `apps/desktop/src/renderer/src/config` | Navigation groups per edition and route metadata shared by the sidebar, header, and placeholder pages. |
| `apps/desktop/src/renderer/src/components/layout` | Persistent application header and its search, notification, and profile placeholders. |
| `apps/desktop/src/renderer/src/components/navigation` | Collapsible sidebar and active route links. |
| `apps/desktop/src/renderer/src/components/ui` | Typed reusable page header, empty state, table, status badge, stat, search, dropdown, and loading components. |
| `apps/desktop/src/renderer/src/layouts` | Shared page frame that keeps navigation/header stable and scrolls the main content. |
| `apps/desktop/src/renderer/src/pages` | Placeholder page and not-found route; no business workflows are implemented. |
| `apps/desktop/src/renderer/src/app.css` | Pharmacy palette design tokens, shared component styles, responsive behavior, and reduced-motion handling. |
| `apps/api/src/config` | Zod-validated configuration and the client secret. |
| `apps/api/src/routes` | Health route. |
| `apps/api/src/http` | Errors, response envelope, request validation, error handler. |
| `apps/api/src/middleware` | Local client guard, rate limit, owner authentication. |
| `apps/api/src/database` | Database gateway (health, client, disconnect) and edition guard. |
| `apps/api/src/modules` | Feature modules: `auth` (schemas, repository, service, routes), `audit`, `products` (input schemas only). |
| `apps/api/src/validation` | Shared Zod helpers for money, quantities, dates and ids. |
| `apps/api/src/scripts` | `db:check` and `owner:setup` command-line tools. |
| `apps/api/src/logging` | Pino logger with redaction. |
| `packages/shared-types` | Types shared across API, preload, and UI boundaries. |
| `packages/shared-validation` | Shared Zod edition and runtime configuration schemas. |
| `packages/database` | Prisma schema (SQLite), migrations, the baseline generator (CHECKs, NOCASE), guarded Prisma command wrapper, client factory; `mysql-legacy/` keeps the MySQL schema and migrations for the migration tool. |
| `docs` | Requirements, architecture, development, and security documentation. |

## Build and Packaging (packaging readiness)

How to build, install and support the app: [PACKAGING_AND_DEPLOYMENT.md](PACKAGING_AND_DEPLOYMENT.md).

**One installer per edition.** Run `npm run package:drug`, `npm run package:agro` or `npm run package:super` in `apps/desktop`.
- `scripts/package.mjs`:
  1. generates the Prisma client;
  2. builds everything;
  3. bundles the API (`apps/api/scripts/bundle.mjs`: esbuild into one `server.mjs`, with `@prisma/client` and the Windows query engine beside it);
  4. runs electron-builder (`electron-builder.config.cjs`). No database server is shipped.
- Installer: NSIS with a Welcome and a Finish page showing the Chorvex POS logo (`build/installer-sidebar.bmp`), and no choices to make. Installed for the current user (no administrator rights), with Desktop and Start-menu shortcuts. Publisher and copyright: Chorvex POS. Every edition uses the Chorvex POS mark as its icon and in the sidebar, and keeps its own name.
- The edition is written into the packaged `package.json` (`pos.edition`).
- Electron is pinned to 38.8.6.
- The app archive holds only the main process's runtime dependencies (`dotenv`, `zod`) and the built renderer.

**Resources in the installed app:**
- `resources/api`: the bundled local API and Prisma (its native engine reads SQLite files directly).
- `resources/migrations`: the database migrations, applied by the API at start-up.

**The app's records** (`main/local-database.ts`). One SQLite file in the edition's data folder:
`%APPDATA%\MedStock\database\drug-store.db`, `%APPDATA%\AgroStock\database\agro-chemicals.db` or
`%APPDATA%\MartStock\database\supermarket.db`.
- **Every start.** Main passes the file's path to the API (`DATABASE_URL=file:…`, `AUTO_MIGRATE=1`, `MIGRATIONS_DIR`), and waits for health to report the database connected, then opens the window. On the first run the API creates the file.
- **Updates.** The API applies the migrations the file lacks (`apps/api/src/database/migrate.ts`), after keeping a copy of the file in `database\pre-update` (newest three kept). Each migration runs in one transaction, so a failed one changes nothing: the API exits with code 3 and the app says the update was undone. A file with migrations the app doesn't know gives exit code 4 ("install the latest version"); nothing is changed.
- **Records from the MySQL version** (`database\data` with `state.json`, no SQLite file): the app does not start empty records over them; it says they need bringing across (the migration tool, DATABASE.md) and closes. They are never changed or deleted.
- **Supervision.** The API is restarted if it stops unexpectedly. Quitting asks the API to close its database connection (SQLite then merges its write-ahead log into the file). One copy of the app at a time (single-instance lock).
- **Support logs.** `logs/app.log` (main) and `logs/api.log` (API, secrets redacted; restore steps with their timings), rotated at 5 MB.

**Development.** `.env` gives the database file (`DATABASE_URL="file:./data/drug-store.db"`, relative to `apps/api`); `npm run db:migrate:deploy` creates or updates it. `POS_INSTALLED_MODE=1` runs the installed start-up in development; `POS_DATA_DIR` points the installed app at another data folder (support and tests).

**Shop settings in the database.** `GET/PUT /api/v1/settings` (owner only, strict Zod schema, 512 KB body limit for the logo; every other route keeps 64 KB).
- Business details are stored in `business_settings` columns. The other Settings sections go in `preferences.app`, with the expiry warning periods in `preferences.expiryWarningDays`, which the batch service reads.
- The Settings store shows this computer's copy at once, then the database's. Settings saved only locally by an earlier version are moved to the database once. Saving writes to the database first.

## Decisions Deferred

- Business APIs (products, stock, batches, POS, sales, reports, backup) on the Task 13 schema.
- Production credential storage, installer edition selection, backup/restore, and update recovery.
- Packaging validation on clean target Windows computers.
