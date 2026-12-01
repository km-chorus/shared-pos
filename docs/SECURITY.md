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

## Batches and expiry (Task 17)

- **Owner and validation:**
  - Every `/api/v1/batches` route needs the signed-in owner and validates its params, query and body with Zod. Bodies are strict.
  - Quantities, versions, ids and statuses can't be mass-assigned.
  - Batch edits can change only descriptive fields (number, dates, price, supplier, status), and each needs a reason.
- **Quantities and history:**
  - Quantities change only through receiving, adjustments (a reason is required, and they can't go below zero) and the FEFO allocator, and each writes a movement.
  - Movements are never updated or deleted. This is tested statically, and the database's foreign keys refuse to delete a batch that has history.
- **Edits:**
  - Edits check the version the owner saw (`BATCH_CHANGED` on a stale screen).
  - Every edit is audited with each changed field's before and after values and the reason. Settings changes and allocations are audited too.
- **Concurrency:** allocation locks the product row, then the batch rows, and each decrement re-checks the quantity in SQL. A test with 25 parallel deductions against 17 units gives exactly 17 successes and no negative stock.
- **Safe queries:** sorting uses a fixed column list, and every other value is a bound parameter (Prisma tagged SQL).
- **Business date:** expiry is judged on the server's business date, so a wrong computer clock or browser time zone can't make expired stock sellable. Quarantined and recalled batches are excluded everywhere stock is sold or counted as available.
- **Bridge:** the 12 `batches:*` IPC channels check the sender and the shape of each argument (ids are UUIDs, bodies are flat).

## Sales (Task 18)

- **What the client sends:** only what is sold, how it was paid and the total it displayed. Prices, costs, batches, totals to record, receipt numbers and the cashier come from the server inside the transaction. Bodies are strict, so mass assignment (for example a `unitPrice` or `cashierId`) is refused.
- **One transaction:** stock is never deducted without a recorded sale, and a sale is never recorded without its stock.
- **Locks:** product and batch row locks make concurrent tills safe. A test with 16 parallel sales against 13 units gives 13 sales, no negative stock and unique receipt numbers.
- **Duplicates:**
  - A repeated checkout id returns the original sale.
  - A reused Mobile Money transaction ID is refused (unique `(method, reference)`).
  - Only Cash and Mobile Money are accepted, and Mobile Money needs the owner's confirmation.
- **Records:** sales are owner-only, audited (`sales.complete`) and never edited or deleted. There are no such routes.

## Reports and dashboard (Task 19)

- **Read-only and owner-only:** every report and dashboard route needs the signed-in owner. There are no write routes.
- **Strict filters:** every filter is a strict Zod schema:
  - presets come from a fixed list, and dates must be real dates;
  - custom ranges are at most 1,100 days;
  - UUIDs only for product ids, and Cash or MoMo only for payment methods;
  - unknown parameters are refused;
  - pages hold at most 100 rows.
- **Safe SQL:** queries are Prisma tagged SQL with bound parameters. Grouping and sort clauses come from fixed lists. SQL injection attempts in the filters are refused with 400 (tested).
- **Trusted calculations:** financial figures are worked out only by the API from the recorded rows, never by the page. Every report reads only the installation's own database; the edition guard refuses the other edition's database.
- **Exports:** CSV exports contain only what the owner's report already shows, and the filters apply to them.

## Configuration and secrets

- `.env` is ignored by Git (tested); `.env.example` holds placeholders only.
- No credentials in source files. Configuration errors name the setting, never its value.
- Logs redact the Authorization, cookie and client-secret headers and any password, token, password hash or database URL field; request bodies are never logged (tested).
- The database is a file, not a server: there is no database account, password or network port. Only the local API opens it; the renderer has no route to it except the API's checked routes.

## Backups (Task 16)

- Every backup is encrypted with AES-256-GCM; the header is authenticated, so any change to a file is detected before it is used.
- Recovery password → scrypt (N=2^17, r=8, p=1) → key; a fresh HKDF salt and nonce per backup. The password is never stored or logged. Only the derived key is kept on the computer, protected by Windows (DPAPI) and passed to the API over the parent-child channel, never HTTP.
- A backup's database copy exists unencrypted only in the backup folder's `tmp\` (this Windows user's profile) while it is checked and encrypted, and is deleted straight after, whatever happens. A restore decrypts into a separate file in `staging\`, and only after the file passed the tamper check with the owner's key; that file is checked (integrity, foreign keys, tables, edition, stock) before its content is copied into the live database. Nothing unencrypted is ever uploaded or copied to the USB drive.
- Paths come only from native dialogs in Electron main. The page gets a handle, and the API checks extensions, absolute paths and the backup folder boundary. Manifests and logs contain no secrets.
- No delete route for backups. Retention deletes only files listed in this app's manifests, never on the USB drive, and never the last verified backup or a safety copy.
- Restore requires the owner, a fresh preflight token (15 minutes) and the typed word RESTORE. Maintenance mode blocks every other request until the restored database is checked.

## Product photos (Supermarket Task 2)

- **Choosing:** only through the native file picker in Electron main. The page never sends or receives a path; it gets a one-time token that only main can redeem.
- **Checks before anything is decoded:** the file must be at most 5 MB. Its real type comes from its first bytes (JPEG, PNG or WebP; the name and extension are ignored). Its declared width × height must be under 40 megapixels.
- **Decoding:** in a hidden, sandboxed window with no Node, no preload and a content policy that allows nothing. Untrusted pictures are not decoded in main.
- **Storage:** the stored copies are named by their SHA-256 and written atomically into `uploads/products` in the app's data folder.
- **Recording:** the API accepts a photo only if its names are exactly that checksum with the extension of its declared type (`image/jpeg`, `image/png` or `image/webp`). Owner session required; audited as `product.image.set` and `product.image.remove`.
- **Serving:** `pos-image://img/<name>` serves only names matching `^[a-f0-9]{64}(-thumb)?\.(jpg|png|webp)# Security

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

## Batches and expiry (Task 17)

- **Owner and validation:**
  - Every `/api/v1/batches` route needs the signed-in owner and validates its params, query and body with Zod. Bodies are strict.
  - Quantities, versions, ids and statuses can't be mass-assigned.
  - Batch edits can change only descriptive fields (number, dates, price, supplier, status), and each needs a reason.
- **Quantities and history:**
  - Quantities change only through receiving, adjustments (a reason is required, and they can't go below zero) and the FEFO allocator, and each writes a movement.
  - Movements are never updated or deleted. This is tested statically, and the database's foreign keys refuse to delete a batch that has history.
- **Edits:**
  - Edits check the version the owner saw (`BATCH_CHANGED` on a stale screen).
  - Every edit is audited with each changed field's before and after values and the reason. Settings changes and allocations are audited too.
- **Concurrency:** allocation locks the product row, then the batch rows, and each decrement re-checks the quantity in SQL. A test with 25 parallel deductions against 17 units gives exactly 17 successes and no negative stock.
- **Safe queries:** sorting uses a fixed column list, and every other value is a bound parameter (Prisma tagged SQL).
- **Business date:** expiry is judged on the server's business date, so a wrong computer clock or browser time zone can't make expired stock sellable. Quarantined and recalled batches are excluded everywhere stock is sold or counted as available.
- **Bridge:** the 12 `batches:*` IPC channels check the sender and the shape of each argument (ids are UUIDs, bodies are flat).

## Sales (Task 18)

- **What the client sends:** only what is sold, how it was paid and the total it displayed. Prices, costs, batches, totals to record, receipt numbers and the cashier come from the server inside the transaction. Bodies are strict, so mass assignment (for example a `unitPrice` or `cashierId`) is refused.
- **One transaction:** stock is never deducted without a recorded sale, and a sale is never recorded without its stock.
- **Locks:** product and batch row locks make concurrent tills safe. A test with 16 parallel sales against 13 units gives 13 sales, no negative stock and unique receipt numbers.
- **Duplicates:**
  - A repeated checkout id returns the original sale.
  - A reused Mobile Money transaction ID is refused (unique `(method, reference)`).
  - Only Cash and Mobile Money are accepted, and Mobile Money needs the owner's confirmation.
- **Records:** sales are owner-only, audited (`sales.complete`) and never edited or deleted. There are no such routes.

## Reports and dashboard (Task 19)

- **Read-only and owner-only:** every report and dashboard route needs the signed-in owner. There are no write routes.
- **Strict filters:** every filter is a strict Zod schema:
  - presets come from a fixed list, and dates must be real dates;
  - custom ranges are at most 1,100 days;
  - UUIDs only for product ids, and Cash or MoMo only for payment methods;
  - unknown parameters are refused;
  - pages hold at most 100 rows.
- **Safe SQL:** queries are Prisma tagged SQL with bound parameters. Grouping and sort clauses come from fixed lists. SQL injection attempts in the filters are refused with 400 (tested).
- **Trusted calculations:** financial figures are worked out only by the API from the recorded rows, never by the page. Every report reads only the installation's own database; the edition guard refuses the other edition's database.
- **Exports:** CSV exports contain only what the owner's report already shows, and the filters apply to them.

## Configuration and secrets

- `.env` is ignored by Git (tested); `.env.example` holds placeholders only.
- No credentials in source files. Configuration errors name the setting, never its value.
- Logs redact the Authorization, cookie and client-secret headers and any password, token, password hash or database URL field; request bodies are never logged (tested).
- The database is a file, not a server: there is no database account, password or network port. Only the local API opens it; the renderer has no route to it except the API's checked routes.

## Backups (Task 16)

- Every backup is encrypted with AES-256-GCM; the header is authenticated, so any change to a file is detected before it is used.
- Recovery password → scrypt (N=2^17, r=8, p=1) → key; a fresh HKDF salt and nonce per backup. The password is never stored or logged. Only the derived key is kept on the computer, protected by Windows (DPAPI) and passed to the API over the parent-child channel, never HTTP.
- A backup's database copy exists unencrypted only in the backup folder's `tmp\` (this Windows user's profile) while it is checked and encrypted, and is deleted straight after, whatever happens. A restore decrypts into a separate file in `staging\`, and only after the file passed the tamper check with the owner's key; that file is checked (integrity, foreign keys, tables, edition, stock) before its content is copied into the live database. Nothing unencrypted is ever uploaded or copied to the USB drive.
- Paths come only from native dialogs in Electron main. The page gets a handle, and the API checks extensions, absolute paths and the backup folder boundary. Manifests and logs contain no secrets.
- No delete route for backups. Retention deletes only files listed in this app's manifests, never on the USB drive, and never the last verified backup or a safety copy.
- Restore requires the owner, a fresh preflight token (15 minutes) and the typed word RESTORE. Maintenance mode blocks every other request until the restored database is checked.

 from that folder. Tested: traversal attempts (`..%2F`, `..%5C`), other hosts, drive paths and unknown names are all refused.
- **Content policy:** `img-src data: pos-image:`, without `'self'`, because the page is loaded from `file://` and `'self'` would allow showing any local picture (tested: blocked). Photos can't be fetched as data (`connect-src` excludes them).
- **Backups:** photos travel only inside the encrypted backup and are checked against their checksums on every read. They are never uploaded on their own.

## Network monitoring (Task 20)

- **Process.** Connectivity is checked in the API process, never by the page. The renderer receives only the state (`online`, `offline`, `checking` or `connection-error`), a reason and two times, through the existing `runtime:get-status` and `cloud:status` channels. No new IPC channel or preload method was added.
- **Requests made.** The checks are plain `GET` requests to Google's public "no content" addresses (`gstatic.com`, `clients3.google.com`, `connectivitycheck.gstatic.com`). They carry no cookies, tokens, shop data or identifiers.
- **Route.** `GET /api/v1/network/status` needs the app's client secret like every other route except health. It needs no session, because it reveals nothing about the shop.
- **Tokens.** Google Drive tokens still never leave main and the API process. Status responses carry Drive's state and Google's error wording, never a token or a session address.
- **What can be uploaded.** Only backups that passed verification. Each file's SHA-256 is compared with its manifest right before upload. A missing, partial or changed file is refused and reported, never uploaded.
- **Limits on retrying.** Revoked or expired access is not retried; uploads wait for the owner to reconnect.

## Google Drive off-site copies (Task 16C)

- The only scope is `https://www.googleapis.com/auth/drive.file`, so the app sees only the files it created. The hidden `appDataFolder` is not used.
- Sign-in is Google's installed-app flow in the owner's normal browser, never an embedded window. It uses PKCE (S256) and a random `state`, compared in constant time on a one-time 127.0.0.1 listener. `access_denied`, a wrong state, a timeout (5 minutes) or a cancel in the app all end the sign-in with nothing stored.
- **Refresh token storage:**
  - It is stored only encrypted by Windows (Electron `safeStorage`/DPAPI), in `google-drive-token.json` in the app's userData folder. If Windows protection is unavailable, it is kept for the session only.
  - It goes from main to the API over the parent-child channel. It never goes over HTTP and never reaches the renderer.
  - Access tokens live only in the API process's memory.
- The OAuth client ID and secret come from `.env` (`GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`), never from the source. For a desktop client Google treats the secret as non-confidential; PKCE and the owner's own sign-in are the protection.
- Only encrypted `.posbk` files are uploaded. Their protection does not depend on DPAPI or safeStorage: on a replacement computer the recovery password alone (through scrypt) opens them.
- Each upload is verified: its size and Drive's SHA-256 must match the local checksum. A mismatching copy is deleted and uploaded again. Downloads for restore are verified the same way, before the normal tamper check and restore.
- A resumable upload session address (from Google, or resumed from the queue file) must be on Drive's own upload endpoint, so a tampered response or queue file cannot send the backup elsewhere. Main opens only Google's own sign-in address in the browser.
- Disconnect revokes the token at Google (best effort) and deletes it locally. Backups already in Drive are left in place. A revoked or expired token shows "Reconnect needed" and pauses uploads.
- Tokens, codes, verifiers and passwords are never logged. The API's log redaction covers token fields, and the OAuth and IPC files contain no logging (tested).

## Installed app and its database (SQLite, since 2026-11-28)

- **No database server:** the records are one SQLite file in the edition's data folder (`%APPDATA%\<app>\database`), inside this Windows user's profile, never in the installation folder. There is no database port, account or password to protect or leak; the earlier version's MySQL server and its root password are gone.
- **Network:** only the local API listens, on 127.0.0.1, on a port chosen at each start (tested in Task 19).
- **Who can open the file:** the local API (Prisma, one connection) and the app's own migration, backup and check code. The renderer never receives the path. Anyone who can sign in to the same Windows account can read files in its profile, as before: that is why backups are encrypted, and why the Windows account should have a password.
- **The database path** is given to the API through its environment by Electron main; it is never logged with credentials (there are none) and never shown in the app.
- **Support logs** hold only the app's own messages and the API's redacted log (tested: no password, token, client secret or database URL).
- **Updates never lose data:** a copy of the file is kept before any database change (`database\pre-update`), and each migration runs in one transaction, checked for broken references before it commits; a failed one changes nothing. A database newer than the app is refused, not used.
- **Records from the MySQL version** are never replaced by empty ones: the app refuses to start until they are brought across, and the migration tool only reads MySQL.
- **Settings API:** strict Zod schema; the logo must be a PNG, JPEG or WebP data URL under 300 KB; owner only; audited (`settings.update`).
- **Google OAuth client:** comes from the build computer's environment and is written into the installed app's metadata, never into source.

## Database safety

- Prisma commands run through a wrapper that refuses `migrate reset`, `--force-reset` and `--accept-data-loss`.
- `db:check` is read-only (it does not even create a missing file). Migrations are applied by the app's own runner (`migrate.ts`), which never drops data and keeps a copy first.
- The MySQL-to-SQLite migration tool only reads MySQL (`SELECT`), takes its address from `MYSQL_SOURCE_URL` in `.env` (never from a command line), never prints it, and refuses a target file that already holds data.
- Tests use their own temporary SQLite files and never read `.env`.
- The edition guard stops one edition from using the other's database.

## Remaining work

- Wire the sign-in and first-run screens to the bridge; password change and owner recovery.
- Code signing (without a certificate, Windows SmartScreen warns on first install), dependency audit.
- A program running as the same Windows user can read the API process's environment (and so the client secret). Protection from local malware is out of scope.
