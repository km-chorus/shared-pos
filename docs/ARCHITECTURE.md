# Foundation Architecture

## Scope

The repository is an npm-workspaces monorepo for one shared TypeScript codebase and two separately configured offline desktop editions. The frontend runs on demonstration data; the backend foundation (MySQL schema, `/api/v1`, owner authentication) is described in detail in [BACKEND.md](BACKEND.md). Production installer behaviour is not defined yet.

## Runtime Boundaries

```text
React renderer
  | window.pos: getRuntimeStatus, auth.* (fixed IPC channels)
Preload bridge (context isolation, sandbox)
  | sender-checked, shape-checked IPC
Electron main process (client secret + session token in memory)
  | supervises an Electron utility process; HTTP with x-pos-client
Express API on 127.0.0.1 (/api/v1)
  | Prisma
Local MySQL 8 database (drug_store_db or agro_chemicals_db)
```

- The React renderer receives a small `window.pos` interface from preload. It cannot import Node.js, Electron APIs, Prisma, or database credentials.
- Electron main starts the API as a utility process with a per-launch client secret, owns the configured edition, and is the only API client. It answers the fixed status and auth IPC channels.
- The API binds only to IPv4 loopback. It refuses browser origins and foreign Host headers and requires the client secret on every route except `GET /api/v1/health`. See [SECURITY.md](SECURITY.md).
- The API validates its environment on start-up, logs structured records with secrets redacted, validates every request with Zod, and answers in one envelope (`{ success, message, data }` or `{ success: false, message, code }`).
- The database package holds the Prisma schema for MySQL, the migrations, and the client factory. A database is claimed by one edition on first connection; the other edition is refused.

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
| `packages/database` | Prisma schema (MySQL), migrations, guarded Prisma command wrapper, client factory. |
| `docs` | Requirements, architecture, development, and security documentation. |

## Build and Packaging

Root npm scripts build shared packages, generate the Prisma client, build the API, and build Electron. Electron Builder configuration copies the API output as a resource and preserves the generated Prisma engine outside ASAR. Windows installer creation has not been verified; MySQL provisioning, credentials, upgrade and recovery still require design and testing.

## Decisions Deferred

- Business APIs (products, stock, batches, POS, sales, reports, backup) on the Task 13 schema.
- MySQL installation and least-privilege account creation by the installer.
- Production credential storage, installer edition selection, backup/restore, and update recovery.
- Packaging validation on clean target Windows computers.
