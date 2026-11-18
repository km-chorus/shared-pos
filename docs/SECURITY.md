# Security

Design details are in [BACKEND.md](BACKEND.md), section 6. This page is the checklist.

## Electron renderer boundary

- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`. New windows, navigation and webviews are denied.
- The preload exposes `window.pos.getRuntimeStatus()` and `window.pos.auth.{getState, setupOwner, login, logout, me}`, each mapped to one fixed IPC channel. `ipcRenderer` is never exposed; there is no generic send or request channel.
- Main accepts IPC only from the app's own page in the window's main frame (`ipc-security.ts`) and checks argument shapes and sizes before forwarding.
- The owner's session token is held only in Electron main's memory. The renderer receives the owner profile, never the token. Nothing sensitive is written to localStorage.
- The renderer's Content Security Policy does not allow it to connect to the local API; it must go through the preload bridge. It never receives database credentials.

## Local API

- Listens on `127.0.0.1` only (tested).
- CORS is not relied on. Every request with an `Origin` header is refused, the `Host` must be the loopback address and API port (anti DNS rebinding), and every route except `/api/v1/health` requires the per-launch client secret in `x-pos-client`, compared in constant time.
- Health reveals only the edition and a database state, never connection details.
- JSON bodies are limited to 64 KB; all input is validated with strict Zod schemas (unknown fields refused).
- Unexpected errors return a generic message and request id; details stay in the log.

## Authentication

- One owner account, created only while none exists; no public registration endpoint. A unique database column makes a second owner impossible.
- scrypt password hashing (N=2¹⁷, r=8, p=1), constant-time verification, automatic rehash when parameters rise.
- Same failure message and timing for an unknown username and a wrong password.
- Rate limit on password routes; account lock-out for 15 minutes after 5 wrong passwords.
- Sessions: random 256-bit token, only its SHA-256 stored; idle and absolute expiry; revoked on logout and on API restart.
- Audit log of setup, sign-in and logout outcomes.

## Products and stock (Tasks 14 and 15)

- Every product and inventory route needs the owner's session (and the client secret). The edition is the installation's own: the request can't choose it, the edition guard refuses the other edition's database, and the API exposes no way to pick a database.
- Strict Zod schemas on every body and query: unknown fields are refused, so ids, timestamps, statuses, balances, movement types and actors can't be set by a client (no mass assignment). Ids are checked as UUIDs before any query.
- Stock changes only through receive and adjust, which take a quantity and direction; the service works out every balance inside a locked transaction and refuses negative stock. Clients never submit a balance.
- No delete routes for products, stock records or movements. History is corrected with new movements, never edited.
- Prisma's query builder and tagged-template SQL only: every value is a bound parameter; the only spliced SQL fragments are fixed column names from the code. LIKE wildcards in searches are escaped.
- Database errors never reach the screen: unique-key clashes become 409 with the field, anything unexpected becomes a generic 500 with a request id.
- Audit rows: product create, update (changed field names, never values), activate and deactivate; stock receipts (reference, line and unit counts) and adjustments (reference, direction, quantity, category). Logs carry ids and references, not product text or prices.
- Electron: `products:*` and `inventory:*` are fixed IPC channels with sender checks and argument shape and size checks; the page can't name a URL, method or database.

## Configuration and secrets

- `.env` is ignored by Git (tested); `.env.example` holds placeholders only.
- No credentials in source files. Configuration errors name the setting, never its value.
- Logs redact the Authorization, cookie and client-secret headers and any password, token, password hash or database URL field; request bodies are never logged (tested).
- Use a dedicated MySQL account limited to the edition's database, not `root`.

## Backups (Task 16)

- Every backup is encrypted with AES-256-GCM; the header is authenticated, so any change to a file is detected before it is used.
- Recovery password → scrypt (N=2^17, r=8, p=1) → key; a fresh HKDF salt and nonce per backup. The password is never stored or logged. Only the derived key is kept on the computer, protected by Windows (DPAPI) and passed to the API over the parent-child channel, never HTTP.
- Plaintext SQL is never written to disk: the dump streams straight into the encryption, and a restore streams decrypted data straight into `mysql --skip-commands`, which won't run local programs. Only files that pass the tamper check with the owner's key are loaded, and only after a full check of a private copy.
- The MySQL password reaches mysqldump and mysql through a temporary options file readable only by this user, deleted straight away; never on a command line or in a log.
- Paths come only from native dialogs in Electron main. The page gets a handle, and the API checks extensions, absolute paths and the backup folder boundary. Manifests and logs contain no secrets.
- No delete route for backups. Retention deletes only files listed in this app's manifests, never on the USB drive, and never the last verified backup or a safety copy.
- Restore requires the owner, a fresh preflight token (15 minutes) and the typed word RESTORE. Maintenance mode blocks every other request until the restored database is checked.

## Database safety

- Prisma commands run through a wrapper that refuses `migrate reset`, `--force-reset` and `--accept-data-loss`.
- `db:check` is read-only. Migrations are applied with `migrate deploy`, which never drops data.
- The edition guard stops one edition from using the other's database.

## Remaining work

- Wire the sign-in and first-run screens to the bridge; password change and owner recovery.
- MySQL account provisioning in the installer (including the backup scratch-database grant), installer hardening, dependency audit.
- A program running as the same Windows user can read the API process's environment (and so the client secret). Protection from local malware is out of scope.
