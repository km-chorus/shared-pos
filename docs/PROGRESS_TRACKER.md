# Progress Tracker

One shared codebase, two separately installed editions: **MedStock — Drug Store** and **AgroStock — Agro-Chemicals**. Products (Task 14) and stock (Task 15) are saved in each installation's MySQL database through the local API. Backups (Task 16) are encrypted, verified, scheduled daily and copied to a USB drive. Sales and reports still work on session data until their own milestones.

Last updated: 2026-11-18 (Task 16)

## Status

| # | Task | Edition | Status |
| --- | --- | --- | --- |
| 01–05 | Foundation: Electron shell, local API health check, shared packages, layout, navigation, Dashboard, Products, Stock management | Drug Store | Done |
| 06 | Batch & Expiry | Drug Store | Done |
| 07 | Point of sale | Drug Store | Done |
| 08 | Sales history (receipts, reprint, CSV) | Drug Store | Done |
| — | Payment scope: Cash and Mobile Money only; MoMo confirmed by the owner | Both | Done |
| 09 | Purchases | Drug Store only | Removed 2026-11-17 (owner decision) |
| 10 | Reports (sales, products, inventory, expiry, payments; COGS from batch costs) | Both | Done |
| 11 | Settings (business, receipts, sales, inventory, security and backup screens, about) | Both | Done (security and backup are interface only) |
| 12 | Agro-Chemicals edition frontend | Agro-Chemicals | Done |
| 13 | Shared backend foundation: MySQL 8 schema and migration, `/api/v1` foundation, owner authentication, Electron auth bridge | Both | Done |
| 13b | Sign-in screens (first-run owner setup, sign-in, sign-out, session end); Purchases removed from the Drug Store | Both | Done |
| 14 | Product management API and screens connected to MySQL | Both | Done (live screen walk-through not run; see below) |
| 15 | Inventory and stock management API and screens connected to MySQL | Both | Done |
| 16 | Backup, restore and disaster recovery | Both | Done, awaiting review (live click-through and the owner's MySQL grant still to do) |

## Task 16 — Backup, restore and disaster recovery (2026-11-18)

Details and the owner's guide: [BACKUP_AND_RECOVERY.md](BACKUP_AND_RECOVERY.md).

- **Backups:** `mysqldump --single-transaction` (a consistent InnoDB snapshot), streamed through gzip and AES-256-GCM into a temporary file. Each backup is fully decrypted and inspected, checksummed, then renamed into place with a manifest. No plaintext SQL is ever written to disk, and nothing is listed until it passes. MySQL Workbench is not needed.
- **Encryption:**
  - a recovery password → scrypt → key-encryption key, then HKDF with a fresh salt per backup, and a fresh nonce;
  - the header holds everything except the password and is authenticated, so a backup restores on any computer with the password;
  - this computer keeps only the derived key, protected by Windows (DPAPI), so scheduled backups run unattended.
- **Storage:** `%APPDATA%\MedStock-AgroStock\backups\<edition>\{daily,monthly,pre-restore,manifests,logs}`, outside the app, the source and MySQL's data. The two editions are separate.
- **Schedule:**
  - daily at 20:00 by default (configurable);
  - catch-up at start-up for a missed slot, with no duplicates for the same date;
  - one operation at a time (in-process guard plus a lock file);
  - retries after 15 minutes, up to 3 times;
  - safe across restarts and clock changes.
- **Verification levels:** created, integrity-verified (checksum, tamper check, complete dump), restore-tested (loaded into a scratch database and checked). Scheduled backups are restore-tested when the scratch database is available.
- **USB:**
  - folder chosen in a native dialog, refused on the computer's own drive;
  - a marker file finds the drive again after a letter change;
  - only verified backups are copied, and each copy is checksummed;
  - copies wait as "pending" while the drive is unplugged;
  - nothing on the drive is ever deleted.
- **Retention:**
  - 30 daily and 12 monthly by default (configurable); one archive per month is kept from expiring daily backups;
  - never removed: safety copies, the newest verified backup, a backup in use, or the last verified one.
- **Restore:**
  1. Preflight: format, edition, checksum, password, tamper check, dump structure, schema version (newer refused, older migrated forward).
  2. Typed confirmation.
  3. Maintenance mode, then a verified safety backup.
  4. A test load into the scratch database; only then are the live tables replaced.
  5. Checks; sessions ended; the API reconnects.

  If replacement fails, the safety backup goes back automatically. If the app stops mid-restore, a journal keeps changes paused until **Recover**.
- **Screens:** Settings › Backup & Restore shows the real status:
  - recovery password;
  - last backup, last verified, next scheduled, last problem, storage, counts;
  - Back up now and Test-restore;
  - schedule and retention;
  - USB drive;
  - backup list with check and USB status, and the activity log;
  - restore from a listed backup or a file (USB), with password prompt, checks, warnings, typed confirmation, progress and result.
- **Electron:** fixed `backup:*` channels, sender-checked. Folders and files come only from native dialogs, and the page gets an opaque handle. The key goes to the API only over the parent-child channel.

### Verified (actually run, MySQL 8.4.9, real mysqldump/mysql)

- Root typecheck, build and `db:validate`: passing.
- `npm test`: 424 tests.
  - **API (150):** 13 backup unit tests and 18 backup database tests covering scenarios A–F, automatic rollback, a scratch failure leaving data unchanged, an older backup migrated forward, and refusing the wrong password, the other edition and a newer schema.
  - **Desktop (269):** including 15 for the backup bridge, the key and the screen.
  - **Shared validation (5).**
- Not yet done:
  - a click-through of the Backup screen in the running app;
  - a restore on a physically separate computer (simulated with a new installation, a new backup folder and no stored key);
  - the owner's MySQL account doesn't have the scratch database grant yet (see BACKUP_AND_RECOVERY.md, Part C).

## Task 15 — Inventory and stock management backend (2026-11-18)

Details: [BACKEND.md](BACKEND.md), section 11.

- **Inventory model.** A product's stock is the sum of its stock records (`product_batches.quantityRemaining`): one record per batch, or a single untracked record for products without batch tracking. There is no second stored balance. Every change writes one movement with the product's stock before and after; the database refuses a movement whose numbers don't add up.
- **Movement types.** `STOCK_RECEIVED`, `STOCK_ADJUSTMENT_INCREASE`, `STOCK_ADJUSTMENT_DECREASE`, and `SALE` and `REVERSAL` reserved for later. Adjustments keep their category (damaged, expired, lost, correction, returned, other) and must have a reason.
- **Receiving.** One delivery (GRN) with one or more lines: product, quantity, unit cost, batch number, manufacture and expiry dates, plus supplier name (plain text), invoice reference, date and notes. Lines add to the matching record or create a new one. Each delivery's own unit cost is kept on its movement; the record's cost becomes the average; the product's cost and selling prices are never changed. Product active, quantity positive, dates valid, expired stock refused.
- **Adjustments.** Explicit quantity and direction on one stock record, with a reason and date; damaged, expired and lost can only reduce stock; stock can never go below zero; the new balance is worked out by the service, never sent by the screen.
- **Concurrency.** Each operation runs in one transaction: lock the products' rows (`SELECT … FOR UPDATE`, in id order), re-read the stock, check, write the record change and the movement together. Parallel operations on the same product wait their turn; lock conflicts are retried. Reference numbers (GRN-0001, ADJ-0001) come from a locked counter row, so they are never duplicated, and a failed operation does not use one up.
- **Reconciliation.** `GET /inventory/reconciliation` lists any product whose stock records and movement history disagree; tests confirm it stays empty, including after failures and parallel operations.
- **Database change.** Migration `20261118160000_inventory_movements`, written by hand: movement type names mapped (existing rows kept and converted), delivery unit cost added, reference counters table, CHECK constraints for movement direction per type and a reason on every adjustment, and the batch rule relaxed from "never more than received" to "never below zero" (a count can find extra units). Checked on a scratch database with old-style rows; schema matches Prisma exactly.
- **Screens.** Stock, Batches, Products, the Dashboard and Reports read stock records and recent movements from the database. Receive stock and Stock adjustment save through the API with busy states and the service's messages. The movement history on the Stock page is searched, filtered and paged by the database.

### Verified (actually run)

- Root `npm run typecheck`, `npm run build`, `npm run db:validate`: passing.
- `npm test` with throwaway MySQL 8.4 databases for both editions: 119 API tests (20 new for inventory, including a forced mid-transaction failure that leaves nothing behind, 16 parallel decreases on 10 units giving exactly 10 successes and a gap-free balance chain, and 12 parallel deliveries with unique references), 252 desktop tests (inventory bridge and mapping tests, and 7 end-to-end checks through the renderer code, main's bridge, the API and MySQL for both editions), 5 shared-validation tests.
- Not run: a click-through of the Stock screens in the running app (see open items).

## Task 14 — Product management (2026-11-18)

- **API.** `GET/POST /api/v1/products`, `GET/PATCH /api/v1/products/:id`, `PATCH /api/v1/products/:id/status`, `GET /api/v1/products/sellable`. Owner session required; strict Zod schemas chosen by the installed edition; agro rules by product type; duplicate SKU or barcode answered 409 with the field (the database's unique keys back this up); updates re-validate the whole merged record and refuse a stale copy (`expectedUpdatedAt`); no delete route; audit rows for create, update and status changes.
- **Database.** Migration `20261118124525_product_list_indexes`: indexes for the list (status + name, product type + name, classification + name, created date).
- **Screens.** The product list searches, filters (status, Agro product type or Drug Store classification), sorts and pages in the database; create, edit, details and activate/deactivate go through the API with the service's field messages on the form.
- **Verified.** API and end-to-end tests for both editions (see Task 15 numbers). The live walk-through of the Product screens in the running app was not run: the test window opened on the owner's screen and was in use, so it was stopped.

## Task 13b — Sign-in screens, Purchases removed (2026-11-17)

- **Purchases left out.** By the owner's decision the Drug Store edition no longer has Purchases: the menu item, routes, pages, store actions, sample purchases and the links from Stock movements and Batch details are gone. Both editions now have the same eight modules and receive stock in Stock management (with an optional supplier name and invoice reference). `/purchases` shows the not-found page. A copy of the removed code is in `C:\Users\jbgod\Shared_pos-backups\renderer-src-before-purchases-removal-2026-11-17.zip`.
- **Sign-in gate.** Nothing of the app renders until the owner is signed in (`src/renderer/src/auth`). Start-up waits for the local service, then shows one of: owner setup (first run), sign-in, or a clear problem screen (database not available, the other edition's database, service not started) with Try again.
- **Owner setup** (first run only): name, username, password with strength guidance and confirmation; same rules as the service; signs the owner in.
- **Sign-in:** one generic message for a wrong username or password, lock-out message after 5 failures, password box cleared after a failure, show/hide password.
- **Signed in:** the header shows the owner's name and initials, with Sign out in the account menu. Settings › Security shows who is signed in and Log out works; changing the password is still not available (the service has no step for it yet).
- **Session end:** using the app confirms the session with the service at most once a minute; when the service says it has ended (idle, maximum length, restart) the app returns to sign-in with "Your session has ended". Signing out unmounts the whole app.
- **No secrets in the page:** passwords are read from the input boxes on submit and never kept in React state; tokens never reach the page; nothing is stored in localStorage.

### Verified

- Typecheck and all tests pass (222 desktop tests, including new auth form tests and static checks).
- Driven live in the Drug Store app against MySQL at 1366×768: empty and invalid setup, owner created, dashboard with the owner's name, account menu, `/purchases` not found, Settings › Security, sign out, wrong password, unknown username (same message), mixed-case username, reload keeps the session. No page errors. AgroStock against the Drug Store's database shows the "other edition" screen.

## Task 13 — Shared backend foundation (2026-11-17)

Details: [BACKEND.md](BACKEND.md).

- **Database.** MySQL 8 through Prisma. Schema for both editions: owner and sessions, business settings (records which edition owns the database), products with Drug Store and Agro columns, batches, sales, sale items, batch allocations (COGS), Cash/MoMo payments, an append-only inventory ledger and an audit log. Money is DECIMAL(12,2); all foreign keys RESTRICT; 22 CHECK constraints added to the first migration. No supplier, purchase, expense or staff-user tables.
- **Configuration.** `BUSINESS_EDITION=drug_store|agro_chemicals` replaces `POS_EDITION`. `DATABASE_URL` must be `mysql://` and name a database. `.env.example` has placeholders only; `.env` is ignored by Git.
- **API.** `/api/v1` with one envelope, central errors, 404, Zod validation, 64 KB JSON limit, request ids and redacted structured logs. `GET /health` reports edition and database state (200 or 503). The edition guard refuses the other edition's database.
- **Local trust boundary.** 127.0.0.1 only; browser origins and foreign Host headers refused; a per-launch client secret required on every route but health.
- **Owner authentication.** One-time owner setup (no registration), scrypt hashing, generic failures, rate limit and 5-strike lock-out, sessions with idle and absolute expiry, revoked on logout and restart, audit rows.
- **Electron.** Main generates the client secret, owns the API client and the session token (never sent to the page), exposes `window.pos.auth.*` on fixed, sender-checked channels, and stops the API gracefully. CSP no longer lets the page reach the API.
- **Tools.** `db:check`, `owner:setup`, `db:migrate:deploy|dev|status`; the Prisma wrapper refuses reset and data-loss flags.
- **Product input schemas** for both editions are ready for the product API; no product routes yet.

### Verified

- `npm run typecheck`: passing (API tests are now type-checked too).
- `npm test` with a throwaway MySQL 8.4 database: 71 API tests (21 of them against MySQL), 243 desktop, 5 shared-validation, all passing. Without `TEST_DATABASE_URL` the 21 database tests are skipped.
- `npm run build` and `npm run db:validate`: passing. The migration was applied with `migrate deploy` and reports up to date.
- Live: the desktop app against MySQL; setup, sign-in, wrong password, logout and session checks through `window.pos.auth`; no token in the page; outside requests refused; clean exit.
- Not yet run against the owner's own `drug_store_db` (needs their `.env`).

## Task 12 — Agro-Chemicals edition (2026-11-17)

- **Edition selection.** Electron main validates the edition setting (`BUSINESS_EDITION` since Task 13) and opens the window with `?edition=…`. The renderer reads it once at start-up (`src/renderer/src/edition/edition.ts`). One build serves both editions; there is no switch inside the app.
- **Edition profile.** Name and brand, navigation, product units, settings defaults, local-storage prefix and export file prefix come from one typed profile per edition.
- **Brand.** AgroStock uses a deep olive accent on warm stone neutrals and a sprout mark. Drug Store colours are unchanged.
- **Navigation.** The Agro-Chemicals edition has eight modules; at the time Purchases existed only in the Drug Store edition (removed in Task 14).
- **Products.** Product type (herbicide, insecticide, fungicide, pesticide, fertilizer, seed, other) decides which fields are shown and required: active ingredient, concentration and formulation for crop protection; nutrient grade for fertilizer; crop and variety for seed. Package size uses presets (100 ml to 50 kg) or a custom amount. Stock and sales always count whole packages.
- **Packaging everywhere.** Package size shows in the product list, stock, batches, POS search, cart, payment summary, receipt, sale details, reports and CSV exports. Sale lines keep the package size as sold.
- **Data.** Separate demonstration catalogue (24 products, 31 batches, receipts, adjustments, 28 sales) built with the same ledger builder as the Drug Store catalogue. No Drug Store records appear in Agro.
- **Unchanged rules.** Expired stock cannot be sold, FEFO allocation, Cash and MoMo only, COGS from recorded batch costs.

### Verified

- Root `npm run typecheck`: shared packages, API and desktop, all passing.
- `npm test`: 229 desktop tests (18 new for the Agro edition) and the API and validation tests, all passing.
- Production build: passing.
- Both editions driven in the built app at 1366×768, 1440×900 and 1920×1080: every module opens, no horizontal scroll, no console errors.

## Open items

1. **Point of sale is still session-only (Task 17).** Products and stock come from the database, but a sale completed at the point of sale changes stock only in the open window; nothing is saved, and the database's stock is unchanged after a restart. Don't rely on POS sales until Task 17.
2. **Batch & Expiry (Task 16).** Stock records already carry batch numbers and expiry dates (receiving needs them for products that track them), and expired stock is excluded from available stock. Batch screens read the real records, but batch editing, write-offs and earliest-expiry-first selling come in Task 16.
3. **Live click-through not run for Tasks 14 and 15.** Everything below the screens is tested end to end, but the Product and Stock screens were not clicked through in the running app. Recommended before relying on them: add a product, receive stock, adjust it, and check the movement history.
4. **Loading limits.** Screens that still compute from in-memory data load at most 5,000 products, 20,000 stock records and the 5,000 most recent movements, and say so when there are more. The Product list and the Stock movement history page through the database and have no such limit.
5. **Package sizes are separate products.** A 1 L and a 5 L bottle are two SKUs with their own stock and prices; there is no unit conversion. Confirm with the owner.
6. **Edition in the renderer.** The page URL is the hand-off from Electron main. The packaged app must keep loading only its own file with that query.
7. **Owner password change and recovery** still need backend steps (sign-in is done, Task 13b; backups are done, Task 16).
8. **Agro-specific rules not yet defined:** restricted or banned products beyond deactivation, re-entry and safety information on receipts, owner-defined package sizes.
9. **Apply the new migrations to the real databases.** After pulling Task 14 and 15, close the app and run `npm run db:migrate:deploy` then `npm run db:check` (for `drug_store_db`, and for `agro_chemicals_db` when that edition is used).
10. **Decided and closed:** product attributes as edition-specific columns (Task 13); Purchases left out of both editions (Task 13b).
11. **Backups need two things from the owner:** set the recovery password in Settings, and run the scratch-database GRANT for the app's MySQL account (BACKUP_AND_RECOVERY.md, Part C). Until the password is set, no backups run; without the grant, restore-tests and restores are refused.
12. **Packaging:** the installer must ship the Prisma migrations folder (`MIGRATIONS_DIR`) so restored older backups can be brought up to date.
