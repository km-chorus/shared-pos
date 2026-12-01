# Development Setup

## Prerequisites

- Windows 10/11, Node.js 22.12+, npm 10.9+.
- Nothing else: the database is a SQLite file (no database server). See [DATABASE.md](DATABASE.md).

## 1. Environment

Copy `.env.example` to `.env` and edit:

```dotenv
BUSINESS_EDITION=drug_store
DATABASE_URL="file:./data/drug-store.db"
```

A relative path is taken from `apps/api`, so this file is `apps/api/data/drug-store.db` (ignored by Git). Use
`agro-chemicals.db` or `supermarket.db` for the other editions: each edition needs its own file (an app refuses a
file another edition claimed). `.env` is ignored by Git. Leave `API_CLIENT_SECRET` blank: the desktop app generates
one per launch.

## 2. Install, create the database, check

```powershell
npm install
npm run db:generate
npm run db:migrate:deploy
npm run db:check
```

`db:migrate:deploy` creates the file and its tables, or applies only new migrations to an existing one (keeping a
copy of the file first, in `apps/api/data/pre-update/`). It never resets or drops data. `db:check` is read-only:
file, size, SQLite version, journal mode (should be `wal`), migrations and the edition that owns the file.

**Data from the MySQL version:** bring it across with `npm run db:import-mysql` (see
[DATABASE.md](DATABASE.md#bringing-mysql-data-across)); the tool only reads MySQL.

## 3. Run

```powershell
npm run dev
```

This builds the API and starts the desktop app, which starts the API on `127.0.0.1:4317` with a fresh client
secret and stops it cleanly on exit. The first start against a new database claims it for the edition.

Running from the VS Code terminal: VS Code sets `ELECTRON_RUN_AS_NODE=1`, which makes Electron behave like Node.
Clear it first (`Remove-Item Env:ELECTRON_RUN_AS_NODE` in PowerShell).

API alone: `npm run dev:api`. Only `GET /api/v1/health` answers unless you set `API_CLIENT_SECRET` in `.env` and
send it as `x-pos-client`:

```powershell
Invoke-RestMethod http://127.0.0.1:4317/api/v1/health
```

Owner account from the terminal (only when none exists; the password is not shown while typing):

```powershell
npm run owner:setup
```

## 4. Checks

```powershell
npm run typecheck
npm test
npm run db:validate
npm run build
```

Tests need no database setting: every test file creates its own new SQLite files in a temporary folder, with the
shipped migrations, and removes them afterwards (`apps/api/src/test/sqlite-setup.ts`; the desktop's end-to-end
tests use the same set-up). No database test is skipped, and no test can reach your own data.

## Scripts

| Script | Purpose |
| --- | --- |
| `npm run dev` | Build the API and run the desktop app. |
| `npm run dev:api` / `dev:desktop` | Run one side alone. |
| `npm run build` | Build shared packages, database client, API and desktop app. |
| `npm run typecheck` / `npm test` | Type checks / all tests. |
| `npm run db:generate` / `db:validate` | Prisma client / schema validation. |
| `npm run db:migrate:deploy` | Create or update the database file (the app's own migration runner; resets refused). |
| `npm run db:migrate:dev` | Prisma's tool for writing a new migration (read DATABASE.md, "Writing a new migration", first). |
| `npm run db:migrate:status` / `db:check` | Read-only database check. |
| `npm run db:generate:mysql-legacy` / `db:import-mysql` | Bring a MySQL-era database across (DATABASE.md). |
| `npm run owner:setup` | Create the owner account. |
