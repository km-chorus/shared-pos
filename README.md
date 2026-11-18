# Dual-Business POS

One shared codebase for two separately installed offline desktop editions: **MedStock (Drug Store)** and **AgroStock (Agro-Chemicals)**. Each installation serves one business and uses its own local **MySQL 8** database.

Current state (Task 14): the frontend runs on demonstration data behind a real owner sign-in. The shared backend foundation is in place: the MySQL schema and first migration, the `/api/v1` foundation (health, errors, validation, logging) and owner authentication. Purchases are not part of either edition. Products, stock and encrypted daily backups (with USB copies and verified restore) are saved and working; batches, POS sales and reports still run on session data.

## Prerequisites

- Windows 10/11, Node.js 22.12 or newer, npm 10.9 or newer.
- MySQL 8.x running locally, with a database for the edition (`drug_store_db` or `agro_chemicals_db`) and a MySQL account that can use it.

## First run

1. Copy `.env.example` to `.env`. Set `BUSINESS_EDITION` (`drug_store` or `agro_chemicals`) and put your own MySQL account in `DATABASE_URL`. `.env` is ignored by Git; never commit it.
2. `npm install`
3. `npm run db:generate`, then `npm run db:migrate:deploy` to create the tables in your database.
4. `npm run db:check`: confirms the connection, MySQL version, migrations and edition.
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
| `npm run db:migrate:deploy` | Apply committed migrations. Safe for existing data. |
| `npm run db:migrate:dev` | Create a new migration during development (refuses resets). |
| `npm run db:migrate:status` | Show which migrations are applied. |
| `npm run db:check` | Read-only check of connection, version, migrations and edition. |
| `npm run owner:setup` | Create the owner account from the terminal (only if none exists). |
| `npm run typecheck` / `npm test` | Type checks and all tests. |

## Workspace

- `apps/desktop`: Electron main and preload, React renderer.
- `apps/api`: Express API, owner authentication, database gateway.
- `packages/database`: Prisma schema, migrations and client factory for MySQL.
- `packages/shared-types`, `packages/shared-validation`: types and Zod schemas shared across processes.
- `docs`: [BACKEND](docs/BACKEND.md), [ARCHITECTURE](docs/ARCHITECTURE.md), [DEVELOPMENT_SETUP](docs/DEVELOPMENT_SETUP.md), [SECURITY](docs/SECURITY.md), [BACKUP_AND_RECOVERY](docs/BACKUP_AND_RECOVERY.md), [PROGRESS_TRACKER](docs/PROGRESS_TRACKER.md).
