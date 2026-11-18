# Backup and Recovery

Part A is for the business owner. Part B is the technical design. Part C is for whoever installs and supports the app.

---

## Part A — For the owner

### What happens every day

- At **8:00 PM** (you can change the time in **Settings › Backup & Restore**) the app makes an encrypted copy of all your business data: products, stock, sales and settings.
- It checks every copy right after making it. A copy is only listed as **Verified** once it has been read back and passes its checks.
- If the computer was off or the app was closed at 8:00 PM, the copy is made the next time you open the app.
- If a USB backup drive is set up and plugged in, each verified copy is also put on the drive and checked there. If the drive isn't plugged in, the copy waits and is made as soon as you plug it in.

### Three things you must do once

1. **Set a recovery password** (Settings › Backup & Restore › Recovery password).
   - Write it down on paper and keep it somewhere safe, away from the computer: a locked drawer at home, for example.
   - Backups can't be opened without it, on this computer or any other. **If it is lost, nobody can recover the backups, including the people who made the app.**
2. **Set up a USB drive** (Settings › Backup & Restore › USB backup drive › Choose USB folder). Use a drive that is only for backups.
3. **Keep the USB drive away from the computer** when you can, for example take it home at the end of the day and bring it back the next morning. A fire or theft that takes the computer should not take the drive too.

### Why all this matters

- **Why a USB drive as well:** backups on the computer don't help if the computer's own drive breaks or the computer is stolen. The USB copy does.
- **Why encryption:** a backup contains your whole business: prices, stock and sales. If a USB drive is lost, nobody can read it without the recovery password.
- **Why the password must work on another computer:** the usual reason you need a backup is that the computer is gone. The recovery password, plus the backup file, is all a new computer needs.
- **Why every backup is checked:** a copy that only looks complete is worse than no copy, because you'd trust it. A checked copy has been opened and read back.
- **Why a safety copy before every restore:** restoring replaces today's data. If you picked the wrong backup, the safety copy lets you undo it.

### If the computer fails: recovering the business

You need the USB backup drive, the recovery password and a computer with Windows.

1. Install MySQL Server 8 and the app on the new computer, for the same business edition (Drug Store or Agro-Chemicals). Your installer can do this.
2. Start the app and create the owner account. It is temporary: the restore brings back your old one.
3. Go to **Settings › Backup & Restore**, set a recovery password (use the same one), then go to **Restore › From USB or a file…**
4. Choose the newest backup on the USB drive, in the folder named `drug-store` or `agro-chemicals`. The files end in `.posbk`.
5. Enter the recovery password. The app checks the backup and shows when it was made.
6. Tick the box, type **RESTORE**, and confirm.
7. When it finishes, sign in with your **old** owner username and password.

### If a backup shows "Failed check"

That copy is damaged and won't be used. Your other backups are unaffected. Choose **Back up now** to make a fresh one, and if it keeps happening, ask your support person to check the computer's drive.

---

## Part B — Technical design

### Architecture

The backup system lives in the local API process (`apps/api/src/modules/backup/`), split by concern:

| File | Responsibility |
| --- | --- |
| `backup.crypto.ts` | File format, key derivation, streaming AES-256-GCM encrypt/decrypt, checksums |
| `backup.mysql.ts` | Finding `mysqldump`/`mysql`, private credential files, dump and load, scratch database, migrations, database checks, dump inspection |
| `backup.store.ts` | Folder layout, manifests, `config.json`/`state.json`, history log, lock file |
| `backup.schedule.ts` | When scheduled backups are due (pure functions of the clock) |
| `backup.service.ts` | Making, verifying, USB copying, retention, restore preflight, restore, recovery, scheduler ticks |
| `backup.routes.ts` | `/api/v1/backups` routes and the maintenance guard |

Electron main (`apps/desktop/src/main/backup-key.ts`, `backup-ipc.ts`) provides:
- the key, protected by Windows;
- native folder and file pickers;
- fixed `backup:*` IPC channels.

The page (`Settings › Backup & Restore`) never handles a path or a key.

### Storage locations (Windows)

`%APPDATA%\MedStock-AgroStock\backups\<drug-store|agro-chemicals>\`:

- `daily\`, `monthly\`, `pre-restore\`: encrypted backups (`<edition code>-<kind>-<date>-<time>-<random>.posbk`).
- `manifests\<id>.json`: one per backup (no secrets).
- `logs\history.jsonl`: every backup, check, copy, clean-up and restore.
- `config.json` (schedule, retention, USB target) and `state.json` (scheduler progress).
- `tmp\`, `staging\`: work in progress, cleared at start-up. They are never treated as backups.

This location is outside the installation folder, the source code, MySQL's data folder and temp, so app updates and reinstalls leave it alone (Scenario F). The two editions never share a folder. Backup settings are kept here, not in the database, so restoring an old database can't change how backups are made. The protected key is in Electron's `userData` folder (`backup-key.json`).

### Backup method

```
mysqldump --single-transaction --quick --routines --triggers --no-tablespaces --set-gtid-purged=OFF --hex-blob --skip-dump-date <db>
```

- **Consistency:** `--single-transaction` reads every table from one consistent InnoDB snapshot without locking the shop out. Each backup first confirms that every table is InnoDB and refuses otherwise.
- **What it contains:** structures, data, indexes, foreign keys, routines and triggers, plus the `_prisma_migrations` table, which is the schema version. There is no `CREATE DATABASE` or `USE`, so a dump can only be loaded into the database it is pointed at.
- **Steps:**
  1. Stream the dump through gzip, then AES-256-GCM, into `tmp\<…>.posbk.partial`. No plaintext SQL is ever written to disk.
  2. Decrypt it fully (tamper check), check that it is a complete mysqldump ("-- MySQL dump" header, "-- Dump completed" footer, tables present, no statements acting outside the database), and take its SHA-256.
  3. Rename it into place and write the manifest.

  Only then is it a backup. A failure at any step removes the partial file, and nothing is listed.
- **Credentials:** the MySQL password goes to the tools in a temporary options file created only for this user and deleted straight after. It never appears on a command line (which other programs can read) or in logs.
- **Disk space:** a backup needs at least the database's size free (minimum 64 MB) and stops early with a clear message otherwise.
- **Tools:** `mysqldump` and `mysql` ship with every MySQL Server 8 install. They are found via `MYSQL_BIN_DIR`, then `PATH`, then `C:\Program Files\MySQL\MySQL Server *\bin`. MySQL Workbench is not needed.

### Encryption and the recovery password

```
recovery password ──scrypt (N=2^17, r=8, p=1, 16-byte salt)──▶ KEK (32 bytes)
KEK ──HKDF-SHA256 (fresh 16-byte salt per backup, info = backup id)──▶ backup key
backup key + fresh 12-byte nonce ──AES-256-GCM──▶ ciphertext + 16-byte tag
```

- **File layout:** `POSBKUP1` | header length | header JSON | ciphertext | tag.
- **What the header holds:** format and encryption versions, backup id, edition, database name, app version, applied migrations, the scrypt parameters and salt, the HKDF salt and the nonce. The header is authenticated: changing any byte of it, or of the data, makes decryption fail.
- **On this computer:** only the KEK is kept, encrypted for the Windows user with Electron `safeStorage` (DPAPI). Electron main hands it to the API process over the private parent-child channel at start-up, never over HTTP. The password itself is never stored and never logged.
- **Restoring elsewhere:** on another computer, the password plus the salt and parameters in the backup's header rebuild the same KEK. Nothing from the original computer is needed. This is tested by restoring on a "replacement" installation with no stored key.
- **Changing the password** gives new backups a new key. Older backups still open with the old password. The key id (the first 16 hex characters of SHA-256 of the KEK) in each header tells which password a backup needs.
- **If Windows protection is unavailable,** the key is kept for the session only, and the owner is asked again after a restart.

### Manifest

- **Contents:** id, kind (daily, monthly, pre-restore), trigger (scheduled, manual, pre-restore), edition, database, created time, scheduled date, app version, format and encryption versions, key id, applied migrations, relative file path, size, SHA-256, table count, verification (level, time, message) and USB copy status.
- **Never contains:** no passwords, keys, tokens or connection details.

### Verification levels

| Level | Meaning |
| --- | --- |
| Created | Written (shown only if a check has not run yet) |
| Integrity-verified | File exists, size and SHA-256 match, full decryption passes the GCM tamper check, header matches the manifest, dump structure is complete |
| Restore-tested | Also loaded into the scratch database `<db>_restore`, missing migrations applied, and checked: required tables present, InnoDB, the edition matches, stock agrees with its movement history |
| Failed | A check failed; the backup is never used for a restore |

Every new backup is integrity-verified before it is listed. Scheduled backups are also restore-tested when the scratch database is available; any backup can be tested from Settings.

### Scheduler

- **How it decides:** a check runs once a minute and 2 seconds after start-up. It uses local time. `state.json` remembers the last local date whose scheduled backup was made.
  - The "due date" is today's date if the backup time has passed, otherwise yesterday's.
  - A backup runs only if the due date is newer than the remembered date.
- **What follows from that:**
  - The app closed at 8 PM: the next start backs up for that date.
  - Several days missed: one catch-up, for the most recent date.
  - A new installation catches up yesterday's slot straight away.
  - The same date is never backed up twice, across restarts too.
  - Clock or time-zone changes only move which date is due, so nothing runs twice.
- **Failures** (database down, disk full, tools missing) are recorded and retried after 15 minutes, up to 3 times per date. After that, the owner sees the failure and can use Back up now.
- **One operation at a time:** an in-process guard plus `operation.lock`. A lock left by a process that is no longer running, or older than 3 hours, is taken over. A backup cut off by a shutdown leaves only a `.partial` file, which is removed at the next start; the date wasn't recorded, so it is redone.

### USB copies

- **Setting up the drive:** the owner chooses a folder in a native dialog. The app refuses:
  - a folder that doesn't exist or can't be written;
  - a folder inside its own backup folder;
  - a folder on the same drive as the backups, which wouldn't survive a drive failure.

  It writes a marker file (`.medstock-agrostock-backup.json`, with a random target id) and copies into `<folder>\<edition>\`.
- **Drive letters:** if the configured path is missing, drives D: to Z: are searched for the same folder with the same marker. A drive that Windows gave a new letter is found and the setting updated.
- **Copying:** only verified backups are copied. Each copy goes to `.partial`, is checksummed against the manifest, then renamed. The manifest goes alongside (`<file>.json`).
- **Copy status:** if the drive is missing, the copy stays `pending` (never reported as copied) and is retried on each scheduler check. Failures are recorded and retried.
- **Never deleted:** the internal backup is never removed by copying. Nothing on the drive is ever deleted, and retention never touches it.

### Retention

Default: 30 daily, 12 monthly (adjustable in Settings: 7–365 daily, 0–120 monthly).

- When a daily backup expires and its month has no archive yet, it is moved to `monthly\` instead of being deleted (one archive per month). The oldest monthly archives beyond the limit are removed.
- **Never deleted:**
  - safety (pre-restore) backups;
  - the newest verified backup;
  - a backup currently being copied or tested;
  - anything that would leave no verified backup at all.
- Only files listed in this app's manifests are ever deleted. Failures to delete are logged and the manifest is kept.

### Restore

1. **Preflight** (`POST /backups/restore/preflight`):
   - the backup is copied into `staging\`, so the file that is checked is exactly the file that is restored;
   - format and version recognised;
   - edition matches; a backup from the other edition is refused;
   - checksum matches (for internal backups);
   - recovery password (derived from the header, or the stored key);
   - full decryption with the tamper check;
   - dump structure complete and nothing outside the database;
   - schema compatibility: every migration in the backup must be one this app ships ("made by a newer version" is refused); missing ones are listed and applied later;
   - newer backups are counted, and the owner is warned that later data will be lost.

   It returns a token valid for 15 minutes.
2. **Confirm:** the owner ticks the box and types `RESTORE` (`POST /backups/restore`).
3. **Maintenance mode:** every request except health, backup status and restore progress is refused (`503 MAINTENANCE`). Requests already under way are allowed to finish (up to 30 s).
4. **Safety backup:** a full backup of the current data, verified, kept in `pre-restore\`. The restore continues only if it succeeded.
5. **Scratch test:** the backup is loaded into `<db>_restore`, missing migrations are applied, and it is checked. If this fails, live data has not been touched (`failed-unchanged`).
6. **Replace:** a journal (`restore-journal.json`) is written. Then all live tables are dropped, the backup is loaded, missing migrations are applied (the same shipped files, recorded in `_prisma_migrations` like Prisma does), the database is checked, stored sessions are ended, and the API reconnects and re-checks the edition.
7. **If step 6 fails,** the safety backup is loaded back automatically and checked (`failed-rolled-back`). If even that fails, maintenance mode stays on (`failed-needs-recovery`) and the journal remains.
8. **Done:** the journal is removed, maintenance ends, and the owner signs in with the restored owner account.

Restores are loaded with `mysql --skip-commands`, so nothing in a file can make the client run programs or read files. Only files that pass the GCM tamper check with the owner's key are ever loaded.

### Interrupted restore (Scenario E)

If the app stops while replacing data, the journal is still there at the next start. The API then:
- starts in maintenance mode, so nothing writes to the uncertain database;
- reports the interrupted restore. Settings shows **Recover**, which puts the verified safety backup back (`POST /backups/restore/recover`).

**Manual path, if even that fails:**
1. Copy the safety backup (`pre-restore\<id>.posbk`) to a USB drive.
2. On a working installation, restore it with the recovery password.
3. Or ask support to load it into a fresh database with the steps in Part C.

### API

All under `/api/v1/backups`. Owner session required, except `GET /restore/job`, which needs only the app's client secret and shows progress after a restore has ended the session.

| Method and path | Purpose |
| --- | --- |
| `GET /status` | Key, tools, scratch database, storage, schedule, retention, USB, last success and last verified, counts, running operation, maintenance, interrupted restore |
| `GET /`, `GET /:id` | Backups (manifests without file paths) |
| `GET /history` | Operation log |
| `POST /` | Back up now (201, verified) |
| `POST /:id/verify` | `{ level: integrity \| restore-test }` |
| `PUT /settings` | Schedule and retention |
| `POST /usb`, `DELETE /usb`, `POST /usb/copy` | USB folder (path from main's dialog only), stop using it, copy waiting backups |
| `POST /restore/preflight` | `{ backupId }` or `{ filePath, from }` (path from main's dialog only), optional `password` |
| `POST /restore` | `{ token, confirmation: "RESTORE" }` → 202 and a job |
| `GET /restore/job` | Restore progress |
| `POST /restore/recover` | Put the safety backup back after an interrupted restore |

### Tests performed (all run against MySQL 8.4.9 with the real mysqldump/mysql)

- **Unit (13):**
  - encryption round-trip;
  - opening on a "new computer" with only the password;
  - a fresh salt and nonce per backup;
  - tamper detection in the data, the tag and the header;
  - non-backup, truncated and unknown-format files refused;
  - dump inspection: incomplete dumps and statements acting outside the database;
  - schedule: due slot, catch-up, clock changes, retries;
  - lock file and stale-lock takeover;
  - retention: daily limit, monthly archives, safety copies kept, the last verified backup protected.
- **Integration (18):**
  - backup content and manifest, with no secrets;
  - a failed dump leaves nothing behind;
  - no key, or overlapping runs, are refused;
  - owner required;
  - scheduled run, catch-up after a restart (Scenario A), failure and retry;
  - USB: copy, unplugged → pending → plugged in → copied (Scenario B); invalid folders refused;
  - restore-test;
  - damaged backup detected while other backups are unaffected (Scenario D);
  - full restore: safety backup, data replaced, sessions ended, maintenance mode;
  - wrong password, other edition, newer schema, and non-backup paths refused;
  - automatic rollback after a failure during replacement;
  - scratch failure leaves live data unchanged;
  - interrupted restore recovered (Scenario E);
  - restore on a replacement computer from the USB copy with only the password (Scenario C);
  - an older backup restored and migrated forward;
  - existing backups found and verifiable after an "update" (Scenario F).
- **Desktop (15):**
  - backup IPC channel list, sender checks, argument checks;
  - paths only from native dialogs (handles to the page);
  - restore progress without a session;
  - recovery password rules;
  - key derived in main, stored protected, never written raw, reloadable; session-only fallback;
  - screen wording and that the screen holds no password state.

---

## Part C — Installation and support

### One-time MySQL setup

The app's MySQL account needs its own database and one extra database for restore-tests and restores. Run this as the MySQL `root` user (MySQL Workbench or the `mysql` command line). Choose your own password; never share it.

```sql
-- Drug Store
GRANT ALL PRIVILEGES ON `drug_store_db`.* TO 'pos_app'@'localhost';
GRANT ALL PRIVILEGES ON `drug_store_db_restore`.* TO 'pos_app'@'localhost';
-- Agro-Chemicals
GRANT ALL PRIVILEGES ON `agro_chemicals_db`.* TO 'pos_app'@'localhost';
GRANT ALL PRIVILEGES ON `agro_chemicals_db_restore`.* TO 'pos_app'@'localhost';
```

Without the `_restore` grant, backups and integrity checks still work, but restore-tests and restores are refused with this instruction.

### Database compatibility

- MySQL Server 8.x with InnoDB tables (the default). The `mysqldump`/`mysql` 8.4 tools are used.
- A backup restores only into the same edition, and only into an app that ships every migration the backup has. Older backups are brought forward with the app's own migrations.

### Configuration (`.env`, all optional)

| Setting | Default |
| --- | --- |
| `BACKUP_ROOT` | `%APPDATA%\MedStock-AgroStock\backups` (the desktop app sets it) |
| `MYSQL_BIN_DIR` | found on `PATH` or under `C:\Program Files\MySQL` |
| `MIGRATIONS_DIR` | the app's `packages/database/prisma/migrations` |

### Loading a backup by hand (support only, last resort)

Backups are encrypted, so they can't be loaded with MySQL tools directly. Use the app's restore on any working installation of the same edition: install MySQL and the app, create a temporary owner, set the recovery password, and restore the file. The safety backups in `pre-restore\` restore the same way.

### Not yet done

- Packaged installers. The packaged app must ship the migrations folder (`MIGRATIONS_DIR`).
- Optional external retention on the USB drive. Today the drive is never cleaned; the owner manages its space.
