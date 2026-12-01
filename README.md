# Dual-Business POS

One shared codebase for three separately installed offline desktop editions: **MedStock (Drug Store)**, **AgroStock (Agro-Chemicals)** and **MartStock (Supermarket)**. Each installation serves one business and keeps its records in its own local **SQLite** database file (no database server; since 2026-11-28, before that MySQL). See [docs/DATABASE.md](docs/DATABASE.md).

Current state: products, stock, batches and expiry, point of sale (cash and Mobile Money), sales history, reports, settings, audit, encrypted backups (USB, Google Drive, verified restore) and the installers are built; see [docs/PROGRESS_TRACKER.md](docs/PROGRESS_TRACKER.md). Future synchronisation with a central MySQL database is designed, not built: [docs/FUTURE_SYNC_ARCHITECTURE.md](docs/FUTURE_SYNC_ARCHITECTURE.md).

## Prerequisites

- Windows 10/11, Node.js 22.12 or newer, npm 10.9 or newer.
- Nothing else: the database is a file the app creates.

## First run

1. Copy `.env.example` to `.env`. Set `BUSINESS_EDITION` (`drug_store`, `agro_chemicals` or `supermarket`) and the edition's file in `DATABASE_URL` (`file:./data/drug-store.db`, relative to `apps/api`). `.env` is ignored by Git; never commit it.
2. `npm install`
3. `npm run db:generate`, then `npm run db:migrate:deploy` to create the database file and its tables.
4. `npm run db:check`: confirms the file, SQLite version, journal mode, migrations and edition.
5. `npm run dev`: builds the API and starts the desktop app, which starts and supervises the API.
6. On first start the app asks you to create the owner account (once). After that it opens on the sign-in screen. `npm run owner:setup` does the same from the terminal.

Health: `GET http://127.0.0.1:4317/api/v1/health` answers 200 when the database is usable and 503 otherwise. Every other route requires the per-launch client secret held by the desktop app.

## Commands

| Command | What it does |
| --- | --- |
| `npm run dev` | Build the API and run the desktop app (it starts the API). |
| `npm run dev:api` | Run the API alone (only `/health` answers unless `API_CLIENT_SECRET` is set). |
| `npm run dev:desktop` | Run the desktop app against an already built API. |
| `npm run db:generate` / `db:validate` | Generate the Prisma client / validate the schema. |
| `npm run db:migrate:deploy` | Create the database file or apply new migrations (a copy is kept first). Safe for existing data. |
| `npm run db:migrate:dev` | Create a new migration during development (refuses resets). |
| `npm run db:migrate:status` | Show which migrations are applied. |
| `npm run db:check` | Read-only check of the file, version, migrations and edition. |
| `npm run db:import-mysql` | Bring a database from the MySQL version across (reads MySQL only; verifies every row). |
| `npm run owner:setup` | Create the owner account from the terminal (only if none exists). |
| `npm run typecheck` / `npm test` | Type checks and all tests. |

## Workspace

- `apps/desktop`: Electron main and preload, React renderer.
- `apps/api`: Express API, owner authentication, database gateway.
- `packages/database`: Prisma schema, migrations and client factory (SQLite); `mysql-legacy/` keeps the MySQL schema for the migration tool.
- `packages/shared-types`, `packages/shared-validation`: types and Zod schemas shared across processes.
- `docs`: [DATABASE](docs/DATABASE.md), [FUTURE_SYNC_ARCHITECTURE](docs/FUTURE_SYNC_ARCHITECTURE.md), [BACKEND](docs/BACKEND.md), [ARCHITECTURE](docs/ARCHITECTURE.md), [DEVELOPMENT_SETUP](docs/DEVELOPMENT_SETUP.md), [SECURITY](docs/SECURITY.md), [BACKUP_AND_RECOVERY](docs/BACKUP_AND_RECOVERY.md), [PROGRESS_TRACKER](docs/PROGRESS_TRACKER.md).
