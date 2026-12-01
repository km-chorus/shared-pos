# Dual-Business POS and Inventory System

> **Note (2026-11-28):** the local database is now **SQLite** (one file per installation, no database server), not MySQL. MySQL is planned only as a future central database for synchronisation. Current design: [DATABASE.md](DATABASE.md) and [FUTURE_SYNC_ARCHITECTURE.md](FUTURE_SYNC_ARCHITECTURE.md). This document is kept as it was written; where it says MySQL for the local database, read SQLite.

## Planning Status

Draft for client review. This document defines the proposed first release and its technical direction; it is not authorization to begin implementation. Items marked **Decision required** should be resolved before the affected workflow is finalized. Proposed defaults are planning assumptions, not confirmed business policy.

## 1. Product Summary

Build one TypeScript codebase that produces two separately configured Windows desktop editions:

- Drug Store edition, installed on the pharmacy computer and connected only to its local MySQL database.
- Agro-Chemicals edition, installed on the agro-chemicals computer and connected only to its local MySQL database.

Each computer operates independently and supports routine work without internet. The desktop app starts and supervises its local backend; users should not need a terminal, VS Code, or MySQL Workbench. No cloud hosting, cross-business synchronization, or shared database is in scope for the initial release.

The system supports retail and inventory recordkeeping. The Drug Store edition is not a substitute for Ghana FDA, Pharmacy Council, or professional dispensing requirements.

## 2. Goals and Boundaries

### Goals

1. Process sales reliably and prevent stock from being sold below available quantity or from expired drug batches.
2. Maintain traceable product, batch, purchase, sale, payment, expense, and stock movement records.
3. Give owners full access and constrain cashier access on the backend.
4. Report revenue, cost of goods sold, gross profit, expenses, and operating profit as distinct values.
5. Protect local business data with verified backup and owner-authorized restore workflows.
6. Deliver two simple-to-install, separately configured desktop installations from one maintained codebase.

### Out of scope for the initial release

- Cloud services, online operation requirements, synchronization, multi-branch or multi-tenant operation.
- Online payment processing, accounting-platform integrations, and remote administration.
- A dispensing/clinical decision system or regulatory compliance certification.
- Camera barcode scanning unless later prioritized; USB keyboard-wedge scanners are the baseline.
- Advanced purchasing automation, loyalty programs, payroll, and multi-currency accounting.

## 3. Users and Permissions

| Role | Intended access |
| --- | --- |
| Owner | All operational, financial, user, settings, backup, restore, and reporting functions. Can manage users and authorize sensitive actions. |
| Cashier | POS, permitted sales history/receipt reprint, and explicitly approved operational functions. Cannot manage users, change sensitive settings, restore data, or access owner-only financial/admin functions. |

Authorization is enforced by Express middleware for every protected API operation. Hiding a screen or button is not authorization. The owner creates cashier accounts and assigns the allowed operational permissions.

**Decision required:** Confirm whether there will always be one owner account, whether cashiers may view their own sales history, and whether any cashier may record expenses, purchases, discounts, or stock adjustments.

## 4. Functional Requirements

### 4.1 Authentication and audit

- Users log in and log out using individual accounts; passwords are stored as Argon2id hashes (or a reviewed equivalent if Windows packaging requires it).
- Sessions expire after a configurable idle period and can be revoked. Password reset is owner-mediated for the offline MVP.
- Record important actions with actor, timestamp, action, entity reference, and outcome. Never include passwords, session secrets, or full payment credentials in logs.
- Deactivate accounts rather than deleting users referenced by historical records.

### 4.2 Products and configuration

- Create and edit products, categories, brands/manufacturers where relevant, codes/barcodes, descriptions, units, packaging, prices, reorder thresholds, and active status.
- Drug Store products may record strength, pack size, batch, manufacture date, and expiry date. Agro-Chemicals products may record category, brand/manufacturer, configurable sale units and pack sizes, and optional batch/expiry data.
- Use explicit base stock units and conversion factors for packages. Each sale or purchase line records the unit and conversion used so later packaging edits cannot alter history.
- Prevent duplicate active product codes/barcodes within an installation, subject to client confirmation for products with multiple codes.
- Preserve references and historical descriptions/prices through snapshots in transaction lines; do not hard-delete financially or operationally referenced records.

### 4.3 Inventory, batches, and movements

- Maintain batch-level quantities where the product requires batch tracking. Support received, sold, returned, adjusted, and reversed quantities as traceable inventory movements.
- A stock change must be part of a purchase, sale, return, or reasoned adjustment transaction. No direct, untraceable quantity edits.
- The Drug Store edition uses FEFO (earliest eligible expiry first) for automatic batch allocation. Expired stock cannot be sold. Non-batch-tracked items use their product-level available balance.
- Agro-Chemicals supports batches and expiry where applicable; the owner can configure which products require batch/expiry tracking.
- Provide low-stock and near-expiry views. Expiry alerts must distinguish already-expired, near-expiry, and not-expiring items.
- Adjustments require a reason and authorized user. Preserve the before/after quantity and movement reference.

**Proposed default:** Near-expiry means within 90 days; alert horizon and the treatment of stock expiring today require owner confirmation. Store date-only expiry values as local calendar dates, not UTC timestamps.

### 4.4 Purchases and suppliers

- Maintain supplier contact information and active status.
- Record a purchase with supplier, date, reference, items, received quantities, unit costs, and relevant batch/manufacture/expiry data.
- Stock increases only when a purchase is confirmed/received, atomically with its purchase items and movement records.
- Preserve purchase history. Corrections use cancellation/reversal records, not silent edits to received quantities or costs.

**Decision required:** Confirm whether purchase payment tracking is required in the MVP (paid, partially paid, unpaid), or whether purchases only record stock and cost.

### 4.5 Point of sale and sales history

- Search by name, code, or scanned barcode; add, change quantity, and remove cart lines; show subtotal, authorized discount, and total.
- Support exactly two recorded payment methods: Cash and Mobile Money (MoMo), the latter confirmed manually by the owner (scope decision 2026-11-16; Card and Other were removed). The system records payment type and amount; it does not process a payment online or integrate a payment gateway.
- Checkout is one atomic database transaction: validate the request and price/discount permission, allocate eligible stock, create sale and line snapshots, record payment(s), create inventory movements, and commit all or none.
- Reject expired batches, insufficient stock, invalid quantities/prices, and repeated checkout requests. FEFO allocation is performed by the backend, not trusted to the renderer.
- Assign a unique human-readable receipt/transaction number. Support receipt printing and reprinting from saved sale data.
- Preserve completed sales. Corrections/refunds should be represented as linked returns/reversals and stock movements.

**Decision required:** Confirm whether split tender, partial payments, sales on credit, suspended carts, returns/refunds, and discounts are required. Proposed MVP default: full payment at checkout, no credit, one or more payment records only if split tender is confirmed, and owner-authorized returns with explicit reversal records.

### 4.6 Expenses and financial reports

- Record expenses with category, amount, date, description, creator, and optional reference. Corrections are auditable.
- Reports show revenue, discounts, returns, cost of goods sold (COGS), gross profit, operating expenses, and estimated operating profit as separate measures.
- Gross profit = net sales revenue minus the recorded cost of the units sold. Estimated operating profit = gross profit minus recorded operating expenses; it is not a statutory accounting statement.
- Keep purchase cost snapshots and the inventory-costing method used for each sale line. Do not infer profit from sales revenue alone.
- Provide daily, weekly, monthly, sales history, product sales, inventory, low-stock, expiry, purchases, expenses, gross profit, and estimated operating profit views, with date filtering and export/print needs to be confirmed.

**Decision required:** Select inventory costing policy (proposed: actual batch acquisition cost, using the cost of the batch units actually deducted; define treatment of discounts and purchase-cost changes), timezone/report day boundary (proposed: Africa/Accra), applicable Ghana tax/VAT handling, receipt tax fields, and report export formats.

### 4.7 Dashboard

Show database-derived today's sales and transaction count, recorded expenses, gross/estimated operating profit, low stock, near expiry where applicable, recent transactions, and inventory summary. Define the date boundary and financial formulas consistently with reports. Cashier dashboard access is limited to the approved role policy.

### 4.8 Backups and restore

- Offer manual backup and backup history/status; run a scheduled daily backup and attempt a missed backup at application startup.
- A backup is successful only after the dump completes and a verification step succeeds (at minimum, non-empty file plus MySQL dump validation; periodically validate restore into a temporary database as an additional assurance).
- Support selecting a local or removable-drive destination, report unavailable media/failures, and retain configurable backup history without deleting the only known-good backup.
- Restore requires an owner session, explicit confirmation, and a verified backup. Before restore, create and verify a backup of the current database. Restore should be performed with the application in maintenance mode and recover cleanly on failure.
- Keep data and backups outside the application installation directory so upgrades do not overwrite them.

**Decision required:** Confirm retention period, backup encryption/password recovery policy, external-drive workflow, and whether scheduled backups should run when the app is closed. The latter requires a Windows scheduled task/service rather than an app-only timer.

### 4.9 Devices and installation

- Barcode scanners act as keyboard input devices and must work in the focused POS search field, including rapid input and Enter terminators.
- Thermal printing uses a configurable receipt template and installed Windows printer. Confirm printer model/connection and paper width before implementation.
- The installer selects the edition, provisions/configures its local database and restricted application credential, applies migrations, creates the initial owner account securely, and creates a desktop shortcut.
- Launching the desktop app starts or connects to the local backend and MySQL service without requiring a terminal. No database administrator credentials are exposed to the renderer.
- Application upgrades preserve the data directory, take a pre-upgrade backup, and apply reviewed migrations. A failed migration must not silently erase or replace user data.

**Proposed deployment:** Windows installer (Electron Builder/NSIS), local MySQL service, packaged Node backend supervised by Electron main process, and separate named database/configuration for each edition. Installer privileges, MySQL version, and service ownership need confirmation. MySQL Workbench is optional and not required for daily operation.

## 5. Non-Functional Requirements and Acceptance Criteria

- **Offline:** After installation and activation, routine login, product lookup, checkout, inventory, reporting, and local backup work without internet. No hidden runtime dependency on cloud APIs.
- **Integrity:** Concurrent checkouts cannot oversell stock. Critical workflows use database transactions, database constraints, suitable row locking/conditional updates, and idempotency keys for checkout requests.
- **Security:** Electron context isolation enabled; Node integration disabled in renderer; strict Content Security Policy; validated, minimal preload bridge; backend validation with Zod; parameterized ORM access; role checks on the server; least-privilege database account.
- **Local API boundary:** Bind only to loopback. Prefer renderer-to-preload typed IPC and main-process API calls; do not expose database access or privileged secrets to renderer code. Protect against unauthorized local requests and CSRF-style browser access. Document that local administrator/malware access is outside the protection a local desktop app can provide.
- **Reliability:** A committed sale has sale, line, payment, and stock movement records together, or none. Failed printing does not undo a committed sale; receipt reprint remains available.
- **Performance (initial targets):** Search results within 500 ms for a typical catalog up to 20,000 products on agreed hardware; checkout response within 2 seconds excluding printer time. Confirm target machine specifications and catalog size.
- **Usability:** Keyboard-first POS flow; visible validation and actionable errors; no silent failure; clear empty/loading/error states; readable tables and forms at the target desktop resolution.
- **Maintainability:** Strict TypeScript; separate Electron, renderer, API/domain, and database packages; shared schemas/types where appropriate; migrations tracked in version control; structured logs with secret/PII minimization.
- **Recovery:** Document backup and restore checks and test them on the target Windows installation before handover. Verify upgrade preservation using a copy of representative data.

## 6. Proposed Architecture

```text
React + TypeScript renderer
          | typed, allowlisted IPC via preload
Electron main process
          | local lifecycle supervision and API client
Node.js + Express backend (127.0.0.1 only)
          | Prisma; domain services own business rules
Local MySQL service and edition-specific database
```

- **Monorepo packages:** `apps/desktop` (Electron main/preload), `apps/renderer` (React UI), `apps/api` (Express application), `packages/domain` (shared business rules/types), `packages/database` (Prisma schema/migrations), `packages/config` (edition/build configuration). Exact tooling is to be chosen during foundation, not generated now.
- **Edition selection:** Build-time or installer-time immutable edition config (`drug-store` or `agro-chemicals`) chooses features, labels, and DB name. Each installation still has one local database; do not add tenant IDs or cross-business data paths.
- **Backend boundaries:** Routes handle HTTP concerns and validation; authorization middleware checks role/permission; domain services implement workflows; repositories/Prisma handle persistence. Do not put inventory or financial rules in React components.
- **API security:** The renderer uses a narrow preload API. Electron main makes requests to the local Express API, which remains a documented and testable HTTP contract. The main process owns backend startup, readiness checks, shutdown, and secret access.
- **Database:** MySQL with Prisma migrations, foreign keys, unique constraints, indexes, and `Decimal` monetary values. Store currency as GHS for the initial deployment unless confirmed otherwise. Store timestamps consistently in UTC and render/report in the configured business timezone; expiry remains a date-only value.
- **Critical transaction:** Checkout validates permission and idempotency key, locks/conditionally decrements eligible balances in FEFO order, inserts sale and immutable line snapshots, inserts payment and movement rows, and commits as one transaction. Retry only where safe; never turn a failed/unknown response into a duplicate sale.
- **Background work:** Daily backups and missed-run recovery must be owned by a reliable Windows startup mechanism if they must run while the UI is closed. Avoid making a background scheduler depend solely on an open renderer window.

## 7. Proposed Database Design

Primary keys are UUIDs unless a human-readable business sequence is needed. Financial amounts use fixed-precision decimal columns, never floating point. Tables include `created_at`, and mutable records include `updated_at` where appropriate.

| Entity | Key data and relationships |
| --- | --- |
| `users` | Username (unique), password hash, role/status, session/version fields. Referenced by audit and operational records. |
| `categories` | Name, type/parent as needed, active status. Referenced by products and expenses through appropriate category tables. |
| `products` | Name, edition-specific attributes, category, code/barcode, base unit, active status, reorder level, batch-tracking/expiry policy. Unique indexes on codes where confirmed. |
| `product_units` | Product, unit label, conversion-to-base quantity, barcode/price overrides if required. Conversion becomes immutable on transaction lines. |
| `suppliers` | Name, contact details, notes, active status. |
| `product_batches` | Product, batch number, manufacture/expiry date, purchase cost, optional received metadata. Unique product/batch rule to confirm. Quantity is derived from movements or maintained as a transactionally updated balance. |
| `purchases` / `purchase_items` | Supplier, reference/date/status; product/unit, received quantity, cost, batch details. Receipt confirmation links inventory movements. |
| `sales` / `sale_items` | Unique receipt number, cashier, status/date, totals/discount snapshots; product, quantity, unit, price, cost, allocated batch references. Multiple sale lines may be created for one product when allocated across batches. |
| `payments` | Sale, method, amount, reference/status. No card/bank credentials. Payment split policy to confirm. |
| `inventory_movements` | Product, optional batch, signed base quantity, type/reason, source entity, actor, timestamp, optional reversal link. Append-only for normal workflows. |
| `expenses` / `expense_categories` | Amount, category, date, description, creator, status/reversal reference. |
| `audit_logs` | Actor, action, entity type/id, timestamp, outcome, minimal metadata; append-only to application roles. |
| `business_settings` | Business identity/contact, currency/timezone, receipt settings, alert thresholds, configurable methods and backup settings. No secrets intended for renderer exposure. |
| `backup_records` | Path, created time, size, checksum/verification result, status, failure details safe for display. Protect access to backup contents. |

### Integrity rules

- Foreign keys use restrictive deletion for financial history; deactivate/archive instead of deleting referenced records.
- Sale/purchase numbers, idempotency keys, product identifiers, and usernames have unique constraints in their intended scope.
- Quantities and monetary values are positive where appropriate; movement sign and type are validated together.
- Inventory movement records are immutable except through linked reversal records. If a balance cache is used, it is updated in the same transaction and periodically reconciled against the ledger.
- Sale line snapshots preserve product name/code, sale unit, conversion, unit selling price, discount, batch allocation, and unit cost at sale time.
- Index common lookup/filter paths: product barcode/code/name, batch product/expiry, sale date/number, purchase date/supplier, movement product/batch/date, and expense date/category.

## 8. Proposed API Structure

All endpoints are versioned under `/api/v1`; JSON responses use a consistent envelope and errors include stable code, safe message, and request ID. Zod schemas validate every body, query, and path input. Role authorization is applied per endpoint and again at relevant domain boundaries.

| Area | Representative endpoints |
| --- | --- |
| Session/users | `POST /auth/login`, `POST /auth/logout`, `GET /auth/me`; owner-only `GET/POST/PATCH /users` |
| Catalog | `GET/POST /products`, `GET/PATCH /products/:id`, `GET/POST /categories`, `GET /products/lookup?code=` |
| Inventory | `GET /inventory`, `GET /inventory/alerts`, `GET /products/:id/movements`, owner-authorized `POST /inventory/adjustments` |
| Suppliers/purchases | `GET/POST /suppliers`, `PATCH /suppliers/:id`, `GET/POST /purchases`, `POST /purchases/:id/receive` |
| POS/sales | `POST /sales/quote` (optional), `POST /sales` with idempotency key, `GET /sales`, `GET /sales/:id`, `POST /sales/:id/returns` if returns approved |
| Expenses | `GET/POST /expenses`, `PATCH /expenses/:id` subject to auditable correction policy |
| Reports/dashboard | `GET /dashboard`, `GET /reports/sales`, `/inventory`, `/expiry`, `/purchases`, `/expenses`, `/profit` with bounded date filters |
| Settings/backup | Owner-only `GET/PATCH /settings`, `POST /backups`, `GET /backups`, `POST /backups/:id/verify`, `POST /backups/:id/restore` |

Checkout request must contain an idempotency key generated per attempt. Client-submitted totals are never authoritative: the backend retrieves current prices, validates discounts, computes amounts and tax policy, allocates stock, and returns the committed receipt data. API examples and exact status codes are to be defined during implementation.

## 9. Security and Operational Risks

| Risk | Mitigation / decision |
| --- | --- |
| Local API accessed by another process or website | Loopback-only binding, strict Origin/CORS and request checks, narrow IPC bridge, short-lived/session-bound authorization; test browser-origin attacks. A local admin can still inspect or alter the machine. |
| Renderer compromise exposes privileges | Context isolation, disabled Node integration, restrictive CSP, no database credentials or unrestricted IPC, dependency review, output escaping. |
| Weak/reused credentials | Argon2id, owner-created unique accounts, session expiry/revocation, rate limits/lockout policy, no default shared production password. |
| Concurrent checkout oversells or duplicates | Database transactions, row-level locking/conditional balance updates, unique idempotency keys, concurrency tests. |
| Incorrect profit or batch costing | Approved costing policy, immutable price/cost/unit snapshots, reconciliation and report examples signed off by owner. |
| Backup appears successful but is unusable | Archive validation, checksum/metadata, restore drill, explicit failed/unknown states, preserve pre-restore backup. |
| Computer failure or theft destroys local-only data | Removable/off-device backup routine and retention policy; discuss encryption and physical custody with owner. No cloud is assumed. |
| MySQL/service installation complexity | Test installer on clean Windows machine; define admin requirements, service start/recovery, upgrade and rollback; no dependence on MySQL Workbench. |
| Regulatory/tax expectations omitted | Client/accountant confirms receipt and tax requirements; clearly scope as retail/inventory software and avoid compliance claims. |
| Scope exceeds GH5,000 total budget | Agree a narrowly testable MVP, prioritize core sale/stock/backup integrity, and explicitly phase noncritical reporting/export, advanced returns, and automation. Budget feasibility needs vendor/client confirmation before commitment. |

## 10. Roadmap and Exit Criteria

1. **Requirements sign-off:** Resolve critical questions below; approve workflows, financial definitions, roles, device/OS assumptions, MVP exclusions, and acceptance criteria.
2. **Foundation and deployment spike:** Confirm packaging strategy; prove Electron starts/stops a local API and MySQL on a clean Windows machine; build editions with isolated configs; define migrations, logging, error envelope, and CI checks. Exit: repeatable install/uninstall/upgrade test that preserves data.
3. **Authentication and permissions:** Owner bootstrap, login/logout, sessions, user management, server-side role tests, audit events. Exit: unauthorized API requests fail regardless of UI state.
4. **Catalog and inventory:** Products, units/packaging, suppliers, batches, purchase receiving, adjustments, movements, low-stock/expiry alerts, FEFO. Exit: ledger reconciliation and expired/insufficient-stock tests pass for each applicable edition.
5. **POS and receipts:** Search/barcode, cart, checkout, payment recording, receipt/reprint, sales history, approved return flow. Exit: atomic rollback, duplicate-request, concurrent checkout, printer failure, and FEFO tests pass.
6. **Expenses and reports:** Expense recording and agreed reports/dashboard formulas. Exit: sample transactions independently reconcile revenue, COGS, gross profit, expenses, and estimated operating profit.
7. **Backup, recovery, and handover:** Scheduled/missed/manual backups, verification, restore authorization, pre-restore backup, removable media, clean-machine installer and upgrade testing, operator guide. Exit: restore drill completed and both isolated editions verified offline.

Each phase has a review and acceptance checkpoint; do not start the entire application as one generation. Requirements or features not accepted for MVP are recorded as later work, not silently implied.

## 11. Clarifications Required Before Build

Please confirm these in priority order:

1. What are the exact Windows versions, computer specifications, and expected product/catalog size? Is administrator access available during installation?
2. Should the installer install/manage MySQL as a local Windows service, or must it use an existing MySQL installation? Is one MySQL service with separate databases acceptable on each machine?
3. What is the approved sales workflow: discounts and who may authorize them; split tender; credit/partial payment; suspended carts; returns/refunds; and whether a sale can be edited after completion?
4. What inventory costing policy should determine COGS and profit? Proposed: actual received cost attached to the batch quantity deducted, FEFO for pharmacy stock. How should purchase discounts, supplier credits, and returns affect cost?
5. What Ghana tax/VAT fields, receipt content, business registration/contact details, and receipt numbering requirements apply? Has an accountant or relevant professional confirmed them?
6. Confirm role boundaries: may cashiers view sales/financial summaries, record purchases or expenses, apply discounts, or adjust stock? Who can authorize returns and overrides?
7. Which products require batches/expiry in each edition? Confirm expiry-alert horizon, whether sale on the expiry date is allowed, and packaging conversions/units that must be supported.
8. Are purchase payments/accounts payable in scope, or only purchase receipt and purchase cost records?
9. Which receipt printer model, connection, paper width, and cash-drawer behavior are expected? Are USB keyboard-wedge scanners sufficient?
10. How often should backups run, how long should they be retained, should they be encrypted, and must backups run while the app is closed? Who stores and tests the removable drive?
11. Confirm business name/address/contact, timezone (proposed Africa/Accra), currency (proposed GHS), and whether multiple cashiers use the same Windows account.
12. What is the exact MVP acceptance scope for the GH5,000 total budget, and who will provide acceptance testing and operational sign-off for each installation?

## 12. Recommended MVP Boundary

For a reliable first delivery, prioritize owner/cashier authentication, catalog and packaging, suppliers and stock receiving, traceable inventory and batch/expiry rules, atomic POS checkout with recorded payment method, printable/reprintable receipts, expenses, essential sales/inventory/expiry/profit reports, and verified manual plus daily backup/restore. Defer cloud features (not required), online payments, camera scanning, advanced accounting, and nonessential analytics. Returns, tax treatment, and scheduled backups while the app is closed must be decided before finalizing the MVP because they affect core data and deployment design.