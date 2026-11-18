# Development Setup

## Prerequisites

- Windows 10/11, Node.js 22.12+, npm 10.9+.
- MySQL 8.x running locally (the `MySQL84` Windows service, for example).

## 1. Database and account

In MySQL (Workbench or the `mysql` client), as an administrator, create the edition's database and an account for the app. Choose your own password; do not put it in any file other than `.env`.

```sql
CREATE DATABASE drug_store_db CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
CREATE USER 'pos_app'@'localhost' IDENTIFIED BY '<choose a password>';
GRANT ALL PRIVILEGES ON drug_store_db.* TO 'pos_app'@'localhost';
```

For the Agro-Chemicals edition use `agro_chemicals_db`. `prisma migrate dev` also needs permission to create a temporary shadow database; for day-to-day work `migrate deploy` does not.

## 2. Environment

Copy `.env.example` to `.env` and edit:

```dotenv
BUSINESS_EDITION=drug_store
DATABASE_URL="mysql://pos_app:<your password>@127.0.0.1:3306/drug_store_db"
```

URL-encode special characters in the password (`@` → `%40`, `#` → `%23`, `:` → `%3A`, `/` → `%2F`). `.env` is ignored by Git. Leave `API_CLIENT_SECRET` blank: the desktop app generates one per launch.

## 3. Install, migrate, check

```powershell
npm install
npm run db:generate
npm run db:migrate:deploy
npm run db:check
```

`db:migrate:deploy` creates the tables in an empty database and applies only new migrations to an existing one. It never resets or drops data. If `db:check` reports an existing database with tables but no migration history, stop and inspect it before doing anything else.

## 4. Run

```powershell
npm run dev
```

This builds the API and starts the desktop app, which starts the API on `127.0.0.1:4317` with a fresh client secret and stops it cleanly on exit. The first start against an empty database claims it for the edition.

Running from the VS Code terminal: VS Code sets `ELECTRON_RUN_AS_NODE=1`, which makes Electron behave like Node. Clear it first (`Remove-Item Env:ELECTRON_RUN_AS_NODE` in PowerShell).

API alone: `npm run dev:api`. Only `GET /api/v1/health` answers unless you set `API_CLIENT_SECRET` in `.env` and send it as `x-pos-client`:

```powershell
Invoke-RestMethod http://127.0.0.1:4317/api/v1/health
```

Owner account from the terminal (only when none exists; the password is not shown while typing):

```powershell
npm run owner:setup
```

## 5. Checks

```powershell
npm run typecheck
npm test
npm run db:validate
npm run build
```

Database integration tests need a throwaway, migrated database whose name contains `test`. They delete all its data (products, stock, owners, audit and settings rows), so never point them at a real database:

```powershell
# once, as a MySQL administrator: CREATE DATABASE pos_test_db; and grant your app account access
$env:DATABASE_URL = "mysql://pos_app:<password>@127.0.0.1:3306/pos_test_db"; npm run db:migrate:deploy
$env:TEST_DATABASE_URL = $env:DATABASE_URL; npm test --workspace @pos/api
```

For the Agro-Chemicals tests, also set `TEST_AGRO_DATABASE_URL` to a second migrated throwaway database (for example `pos_agro_test_db`). The tests delete all data in both. Without these variables the database tests are skipped (and reported as skipped).

## Scripts

| Script | Purpose |
| --- | --- |
| `npm run dev` | Build the API and run the desktop app. |
| `npm run dev:api` / `dev:desktop` | Run one side alone. |
| `npm run build` | Build shared packages, database client, API and desktop app. |
| `npm run typecheck` / `npm test` | Type checks / all tests. |
| `npm run db:generate` / `db:validate` | Prisma client / schema validation. |
| `npm run db:migrate:dev` / `db:migrate:deploy` / `db:migrate:status` | Migrations (resets refused). |
| `npm run db:check` | Read-only database check. |
| `npm run owner:setup` | Create the owner account. |
