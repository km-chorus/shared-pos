# Database

The POS keeps each shop's records in **one SQLite database file** on the shop's computer. There is no database
server: nothing to install, start or configure. The three editions never share a file.

| Edition | Installed app | File (in the app's data folder) |
|---|---|---|
| Drug Store | MedStock | `%APPDATA%\MedStock\database\drug-store.db` |
| Agro-Chemicals | AgroStock | `%APPDATA%\AgroStock\database\agro-chemicals.db` |
| Supermarket | MartStock | `%APPDATA%\MartStock\database\supermarket.db` |

The file lives in the edition's data folder, never in the installation folder, so updating or reinstalling the
app never touches it. Product photos stay files beside it (`%APPDATA%\<app>\uploads\products`); the database
keeps only their names and checksums.

SQLite replaced MySQL on 2026-11-28. The MySQL schema and migrations are archived in
`packages/database/mysql-legacy/` for the migration tool (see [Bringing MySQL data across](#bringing-mysql-data-across)).

## How the app uses it

```
Electron main ──(file path)──▶ local API (Express) ──▶ Prisma (one connection) ──▶ drug-store.db
                                      │                                               (+ -wal, -shm)
                                      └── node:sqlite (migrations, backups, checks) ──┘
```

- **Electron main** works out the file's path (`apps/desktop/src/main/local-database.ts`) and gives it to the
  local API as `DATABASE_URL="file:C:/Users/…/database/drug-store.db"`. The renderer never sees the path and has
  no way to reach the database except through the API's checked routes.
- **The local API** reads and writes through Prisma (`@pos/database`), always over **one connection**
  (`connection_limit=1`, see below).
- **Migrations, backups and checks** use Node's built-in SQLite (`node:sqlite`, in Electron's Node 22), so the
  app ships no extra database software.

### Settings every connection runs with

| Setting | Value | Why |
|---|---|---|
| `journal_mode` | `WAL` (stored in the file) | Readers (reports, a backup copy) and the till never block each other; a power cut cannot leave a half-written page. |
| `synchronous` | `FULL` | A completed sale is on the disk before the till is told it is done. |
| `foreign_keys` | `ON` | No record can point at a record that does not exist; history cannot be deleted from under the records that use it (`ON DELETE RESTRICT`). |
| `busy_timeout` | 15 s (`socket_timeout=15`) | If another program (a backup copy, the migration tool) holds the file for a moment, a statement waits instead of failing. |
| Prisma `connection_limit` | `1` | See "One writer at a time". |

Where they are set: `packages/database/src/index.ts` (`sqliteClientUrl`), `apps/api/src/database/database.ts`
(WAL on connect), `apps/api/src/database/sqlite-file.ts` (`applyDurabilitySettings`, `openDatabase`).

### One writer at a time

SQLite lets one writer in at a time. The local API therefore talks to the database over a **single connection**:
every stock operation and every checkout is one transaction (`InventoryService.transaction`), and transactions
run one after another, never interleaved. Each reads the current stock, checks the rules and writes; the next
starts from its result. So no update is lost, no stock goes negative, receipt and delivery numbers are never used
twice, and there is no "database is locked" between the API's own requests. (On MySQL the same guarantee came from
row locks, `SELECT … FOR UPDATE`; SQLite's transactions are always serializable, so those locks are gone.)

If another program holds the file (the busy timeout ran out, `SQLITE_BUSY`, "database is locked", or Prisma could
not start a transaction in time, `P2028`/`P2034`), the transaction is rolled back and retried, up to three times
with a short pause (`isRetryable` in `inventory.service.ts`). A rule violation is never retried.

A checkout is one transaction: the sale, its lines, their batch allocations and costs, the payment, one stock
movement per batch and the audit entry are written together or not at all. If the app or the computer stops in
the middle, SQLite's write-ahead log rolls the unfinished transaction back when the file is next opened: there is
never half a sale, and stock is never taken without a recorded sale. (Tested by killing a process in the middle of
a sale: `sqlite.integration.test.ts`, test 18.)

## Schema conventions

The schema is `packages/database/prisma/schema.prisma` (provider `sqlite`). Its header lists the conventions; in
short:

- **Identifiers**: UUIDs (`@default(uuid())`) for every business record (users, products, batches, sales, sale
  lines, allocations, payments, movements). Exceptions: the one settings row (`id = 1`), document counters (by
  name), the installation row (`id = 1`) and audit entries (SQLite's own 64-bit row number; local only).
- **Money** is `Decimal` (two places, checked by the API). SQLite stores it as a number, so:
  - raw SQL sums are rounded back to four places when read (`dec()` in `reports.repository.ts`);
  - computed money columns in raw SQL are `CAST(… AS REAL)` (Prisma types a raw result column from its first
    row, and a sum that happens to be whole would otherwise be read as an integer and fail on the next row);
  - CHECKs compare money in pesewas (`ROUND(x * 100)`).
- **Dates**: Prisma stores a date-time as milliseconds since 1970 (UTC); a date-only field (expiry) as midnight
  UTC. **Raw SQL compares dates as numbers**: bind a `Date` (`sqlDay('2026-11-28')`), never `'YYYY-MM-DD'` text,
  because in SQLite every number sorts before every text value and the comparison would silently be wrong. Local
  days for reports come from `localDay()` (`date(soldAt/1000 + offset, 'unixepoch')`). Helpers:
  `apps/api/src/database/sql.ts`.
- **Text**: names, brands, generic names, batch numbers, supplier names, sale-line names and Mobile Money
  references compare **without regard to case** (`COLLATE NOCASE`), as they did on MySQL: `lot-a1` and `LOT-A1`
  are the same batch. SKUs are stored in capitals and usernames in lower case by the API. Accents are not
  ignored (MySQL did ignore them). Lengths that MySQL enforced with `VARCHAR(n)` are enforced by the API's validation.
- **Searches**: `LIKE` needs `ESCAPE '\'` in SQLite (`likePattern()`), and Prisma's `contains` sends none, so a
  search holding `%`, `_` or `\` uses an escaped query of its own; ordinary text uses `contains`.
- **Integrity rules** Prisma cannot express (no negative stock or prices, a sale's total = subtotal − discount,
  one settings row, stock movement directions…) are 29 `CHECK` constraints written into each table's
  `CREATE TABLE` by `packages/database/scripts/make-sqlite-baseline.mjs`.
- **History is never edited**: stock movements, sales and their lines, allocations and payments are only ever
  inserted (a correction is a new row). A test fails the build if application code updates or deletes them.

### The installation row (sync preparation)

`installation` (one row) holds `databaseId` (the data's identity, kept by backups and restores) and `deviceId`
(this device; replaced when a backup is restored, so two devices never share an identity), with when each began.
The API creates it the first time it uses a database. Nothing reads it yet; it is there for the future
synchronisation described in [FUTURE_SYNC_ARCHITECTURE.md](FUTURE_SYNC_ARCHITECTURE.md).

## Migrations

`packages/database/prisma/migrations/` holds the SQL that creates and updates the schema. Today there is one:
`20261128000000_sqlite_baseline` (every table, index, CHECK and NOCASE column), generated by
`node packages/database/scripts/make-sqlite-baseline.mjs` from `schema.prisma`.

**They are applied by the app itself** (`apps/api/src/database/migrate.ts`), at start-up before any request is
served (`AUTO_MIGRATE=1`, set by the installed app), and during development by `npm run db:migrate:deploy`:

1. No file yet: it is created, set to WAL, and every migration runs.
2. An existing file gets only the migrations it lacks, oldest first, recorded in `_prisma_migrations` as Prisma
   records them. **Before the first one runs, a copy of the file is kept** in `database\pre-update\` (the newest
   three are kept).
3. Each migration runs in **one transaction**: SQLite changes tables transactionally, so a migration that fails
   leaves the file exactly as it was. Foreign keys are switched off while it runs (SQLite's documented way to
   rebuild a table) and **checked before it commits**: a migration that would leave a record pointing at nothing
   is rolled back.
4. A file with migrations this app does not know (an older app over newer data) is refused (`DATABASE_NEWER`,
   exit code 4); a failed update stops start-up (`MIGRATION_FAILED`, exit code 3). The desktop app explains both
   in plain words; the records are untouched in both cases.

Nothing ever drops or resets a database. The Prisma wrapper (`packages/database/scripts/prisma.mjs`) refuses
`migrate reset`, `--force-reset` and `--accept-data-loss`.

### Writing a new migration

1. Change `schema.prisma`.
2. Create the migration folder with `npm run db:migrate:dev -- --create-only --name <change>` (or write the SQL by
   hand) and **read the SQL**.
3. If it rebuilds a table (`CREATE TABLE "new_…"; INSERT …; DROP TABLE …; ALTER TABLE … RENAME`), copy the
   table's CHECK constraints and `COLLATE NOCASE` columns from the baseline into the new `CREATE TABLE`: SQLite
   cannot add them later, and Prisma does not know about them.
4. Run the API tests: every test file builds its databases from the migrations, `migrate.integration.test.ts`
   checks updating an existing database, and `database-rules.test.ts` **fails if any CHECK or case-insensitive
   column is missing** after all migrations (the rules are listed once, in `packages/database/scripts/sqlite-rules.mjs`;
   add a new rule there and in the migration together).

## Development

```
# .env at the repository root
DATABASE_URL="file:./data/drug-store.db"     # relative to apps/api: apps/api/data/drug-store.db
npm run db:migrate:deploy                     # create or update the file
npm run db:check                              # file, SQLite version, journal mode, migrations, owner (read only)
npm run dev                                   # the app
```

`apps/api/data/` is ignored by Git. A relative path is resolved from `apps/api` (`absoluteDatabaseUrl` in
`config/environment.ts`); the installed app always passes an absolute path. `.env.example` has the placeholders.

**Tests** need no setting: every test file gets new SQLite files in a temporary folder, created with the shipped
migrations exactly as the app creates them (`apps/api/src/test/sqlite-setup.ts`; the desktop's end-to-end tests
use the same set-up). They never read `.env` and cannot reach a real installation's data.

## Bringing MySQL data across

Databases made while the POS used MySQL are brought across with the **migration tool**
(`apps/api/src/scripts/mysql-to-sqlite.ts`). It **only reads** MySQL (`SELECT`): it never writes to, deletes or
changes a MySQL database. It writes a **new** SQLite file and refuses one that already holds data.

```
# 1. Safety first: a dump of the MySQL database, kept somewhere else.
mysqldump --single-transaction --routines --triggers drug_store_db > D:\safe\drug_store_db.sql
# 2. In .env (placeholders in .env.example): the MySQL database to read.
MYSQL_SOURCE_URL="mysql://<user>:<password>@127.0.0.1:3306/drug_store_db"
# 3. Prepare the MySQL reader once, then run the tool.
npm run db:generate:mysql-legacy
npm run db:import-mysql -- --target file:./data/drug-store.db
```

It copies every table in **one transaction** and then verifies the copy:

- row counts per table, and **every row field by field** (a fingerprint of each table on both sides, over every
  column the MySQL database has);
- SQLite's integrity check and **foreign-key check** (every relationship intact);
- **stock**: per product, the batch quantities and the movement history agree in MySQL, in SQLite, and with each other;
- **money**: sales, subtotals, discounts, sale lines, cost of sales, payments and stock at cost add up to the same
  amounts on both sides (exact decimal arithmetic);
- the app's own database check (tables, edition, stock), as a restore runs it.

A copy that fails any check is renamed `*.failed` and must not be used. A report with no secrets is written beside
the new file (`*.migration-report.json`).

**Older MySQL databases** (ones that had not received every MySQL update) are brought across too. Their rows are
read as they are, and columns added by later MySQL updates get the values those updates gave them. The only
update that changed data, batch management, set each batch's opening quantity and supplier from its first
delivery; the tool does exactly that on the copy. The MySQL database is left untouched.

For the installed app, put the result in the edition's data folder (`%APPDATA%\<app>\database\<file>.db`). An
installed app that finds records from the MySQL version (`database\data` with `state.json`) and no SQLite file
**does not start empty records over them**: it says the records need bringing across and closes, changing nothing.

### What was brought across on 2026-11-28

| Source (MySQL) | Its MySQL version | Result | Verified |
|---|---|---|---|
| `drug_store_db` (developer's MySQL 8.4) | 3 of 7 updates | `apps/api/data/drug-store.db` | 1 product, 1 batch, 1 movement, 1 owner, 10 sessions, 25 audit entries; stock at cost GHS 1,000.00; batch opening quantity filled in |
| `agro_chemicals_db` (developer's MySQL 8.4) | 4 of 7 updates | `apps/api/data/agro-chemicals.db` | 1 product, 1 batch, 3 movements, 2 sales (GHS 420.00), 2 payments (GHS 420.00), cost of sales GHS 360.00, stock at cost GHS 5,640.00 |
| MartStock trial (the earlier installed app's own MySQL, `%APPDATA%\MartStock\database\data`) | all 7 | `%APPDATA%\MartStock\database\supermarket.db` | 5 products, 3 batches, 6 movements, 1 sale (GHS 135.00), 1 payment, cost of sales GHS 107.00, stock at cost GHS 2,183.00 |

Every table matched row for row, field by field; integrity, relationships, stock and money all passed. The MySQL
databases were not changed (their row counts were checked again afterwards). The MartStock trial was read from a
copy of its data folder, started on a private port; the original folder was never opened. Before anything was
done, `mysqldump` copies of both MySQL databases were saved outside the repository
(`C:\Users\jbgod\POS-MySQL-safety-copies-2026-11-28`).

**Manual recovery**: nothing is deleted. The MySQL databases, the MySQL version's data folders and the dumps are
all still there. To go back, install the previous app version; to try again, delete the new `.db` file (and its
`-wal`, `-shm` files) and run the tool again.

## Safety at run time

- **Built-in SQLite checked at start-up** (`verifySqliteRuntime`): before anything opens the shop's database, the API
  checks that Node's built-in SQLite (in Electron's Node; still marked experimental upstream) has the functions used
  here, runs SQL, enforces foreign keys and is at least 3.37. If not, start-up stops with exit code 5 and the app
  asks for a reinstall; the records are not opened. Electron stays pinned (38.8.6); upgrade it only together with
  a full test run.
- **Long checks off the till's thread**: integrity checks and migrating a restored copy run in a worker thread
  (`sqlite-worker.ts`, shipped as `resources/api/sqlite-worker.mjs`), so a backup never freezes the till. Measured:
  a check that froze the API for 4.7 s on a large file pauses it for about 20 ms in the worker.
- **Disk space**: the health check reports the free space on the database's drive (`ok`, `low` under 1 GB,
  `critical` under 200 MB; megabytes only, never a path); the sidebar warns at `low` and `critical`. A save refused
  because the disk is full answers `507 DISK_FULL` with a plain message; SQLite has rolled the operation back.
- **Network drives refused**: the installed app does not open its records on a UNC path or a mapped network drive
  (SQLite's locking is not reliable over a network share). If Windows cannot say what the drive is, the app opens
  as normal.

## Integrity checks

`checkDatabaseFile()` (`sqlite-file.ts`) runs SQLite's `integrity_check` and `foreign_key_check`, checks every
required table, the edition, and that every product's stock equals its movement history. It is run on every
backup's copy before encrypting it, on every restored copy before it is put in place, after a restore, and by the
migration tool. `npm run db:check` reports the file, its size, SQLite's version, the journal mode and the migrations.
