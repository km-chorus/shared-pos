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

1. Install the app on the new computer, for the same business edition (MedStock, AgroStock or MartStock). Nothing else needs installing.
2. Start the app and create the owner account. It is temporary: the restore brings back your old one.
3. Go to **Settings › Backup & Restore**, set a recovery password (use the same one), then go to **Restore › From USB or a file…**
4. Choose the newest backup on the USB drive, in the folder named `drug-store`, `agro-chemicals` or `supermarket`. The files end in `.posbk`.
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
| `../../database/sqlite-file.ts` | Work on database files with Node's built-in SQLite: consistent copies, copying a checked database into the live one (online backup API), integrity and foreign-key checks, migrations |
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

This location is outside the installation folder, the source code, the database folder and temp, so app updates and reinstalls leave it alone (Scenario F). The two editions never share a folder. Backup settings are kept here, not in the database, so restoring an old database can't change how backups are made. The protected key is in Electron's `userData` folder (`backup-key.json`).

### Backup method

The database is one SQLite file in WAL mode, which the till may be writing to at any moment, so the live file is
**never copied as a file**. A backup is made in four steps:

1. **A consistent copy** of the database as of one moment: `VACUUM INTO '<tmp>\<…>.db'`, run through the local
   API's own database connection. It reads the database as one transaction (including everything still in the
   write-ahead log), between two operations, never in the middle of a sale. The till waits only for the copy
   (a fraction of a second for a shop's database), and the result is one self-contained file.
2. **The copy is checked** before anything else: SQLite's `integrity_check` and `foreign_key_check`, every
   required table present, the edition, and every product's stock equal to its movement history.
3. **Encrypt**: the product photos, then the copy, through gzip and AES-256-GCM into `tmp\<…>.posbk.partial`
   (format 3, below).
4. **Read it back**: the file is decrypted fully (tamper check, every photo's checksum) into a second temporary
   file, which must be **byte for byte the same** as the checked copy. Then its SHA-256 is taken, it is renamed
   into place and the manifest is written.

Only then is it a backup. The temporary copies are deleted in every case; a failure at any step removes the
partial file, and nothing is listed. No unencrypted copy is ever kept, and none leaves the computer.

- **Disk space:** a backup needs about three times the database's size free (the copy, the encrypted file and the
  read-back), at least 64 MB, and stops early with a clear message otherwise.
- **No tools:** SQLite is part of the app (Node's `node:sqlite` and Prisma's engine). Nothing needs installing.

### Encryption and the recovery password

```
recovery password ──scrypt (N=2^17, r=8, p=1, 16-byte salt)──▶ KEK (32 bytes)
KEK ──HKDF-SHA256 (fresh 16-byte salt per backup, info = backup id)──▶ backup key
backup key + fresh 12-byte nonce ──AES-256-GCM──▶ ciphertext + 16-byte tag
```

- **File layout:** `POSBKUP1` | header length | header JSON | ciphertext | tag.
- **What the header holds:** format and encryption versions, backup id, edition, database file name, app version, applied migrations, the scrypt parameters and salt, the HKDF salt and the nonce. The header is authenticated: changing any byte of it, or of the data, makes decryption fail.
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
| Integrity-verified | File exists, size and SHA-256 match, full decryption passes the GCM tamper check, header matches the manifest, and the database inside passes SQLite's integrity and foreign-key checks |
| Restore-tested | Also restored into a test copy of its own (never the live database), missing migrations applied, and checked: required tables present, integrity and foreign keys, the edition matches, stock agrees with its movement history |
| Failed | A check failed; the backup is never used for a restore |

Every new backup is integrity-verified before it is listed (its database copy was checked before encryption and read back byte for byte). Scheduled backups are also restore-tested; any backup can be tested from Settings.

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
- **Failures** (database unavailable, disk full) are recorded and retried after 15 minutes, up to 3 times per date. After that, the owner sees the failure and can use Back up now.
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
   - format and version recognised; a backup made while the app used MySQL (format 1 or 2) is refused with the way
     forward (`BACKUP_FORMAT_MYSQL`: bring its data across with the migration tool, see DATABASE.md);
   - edition matches; a backup from another edition is refused;
   - checksum matches (for internal backups);
   - recovery password (derived from the header, or the stored key);
   - full decryption with the tamper check, into a separate database file in `staging\` (never the live one);
   - schema compatibility: every migration in the backup must be one this app ships ("made by a newer version" is
     refused); missing ones are **applied to that file now**, each in one transaction;
   - that file is checked: integrity, foreign keys, every table, the edition, stock against its history;
   - newer backups are counted, and the owner is warned that later data will be lost.

   It returns a token valid for 15 minutes.
2. **Confirm:** the owner ticks the box and types `RESTORE` (`POST /backups/restore`).
3. **Maintenance mode:** every request except health, backup status and restore progress is refused (`503 MAINTENANCE`). Requests already under way are allowed to finish (up to 30 s).
4. **Safety backup:** a full backup of the current data, verified, kept in `pre-restore\`. The restore continues only if it succeeded.
5. **Prepare:** the prepared file is checked once more; its stored sessions are ended (sign in again) and this
   device gets a new identity in it (the data keeps its own; see DATABASE.md). If anything fails up to here, live
   data has not been touched (`failed-unchanged`).
6. **Replace:** a plain copy of the current data is taken (`VACUUM INTO staging\previous-<job>.db`) and a journal
   (`restore-journal.json`) is written. The API's database connection is closed (requests answer "unavailable"
   meanwhile), and the prepared file's content is copied into the live database with **SQLite's online backup
   API**: through SQLite's own locking, as one transaction, so the live database holds either all the old data or
   all the new, never a mixture, even if the power fails. No file is renamed or deleted. Then the live database is
   checked, the API reconnects and re-checks the edition, and the photos are put in place.
7. **If step 6 fails,** the previous data is copied back the same way, from the plain copy (or, if that is
   missing or damaged, from the verified safety backup), and checked (`failed-rolled-back`). If even that
   fails, maintenance mode stays on (`failed-needs-recovery`) and the journal remains.
8. **Done:** the journal and the plain copy are removed, maintenance ends, and the owner signs in with the restored owner account.

Only files that pass the GCM tamper check with the owner's key are ever decrypted, and a decrypted database is
used only after it has passed every check, in a file of its own. Each step and its timing go to the support log.

**No step can hang the restore.** Each has a time limit (safety backup 20 min, checks 15 min, closing and reopening
the database 2 min, photos 15 min); a step that runs over ends the restore as `failed-unchanged` (before the
replacement) or rolls it back. The copy into the live database is limited by progress instead: if another program
holds the database, the copy waits and tries again (SQLite refuses at once, without writing anything); if it makes
no progress for 2 minutes it is cancelled, which SQLite turns into "nothing changed", and the previous data stays.
Only a copy that could not even be cancelled leaves the app in recovery mode (no automatic rollback that could race
it). Tested: a hung safety backup, a copy blocked by another program (rolled back by itself, data intact), and 12
restores in a row while the app kept serving (about 0.3 s each).

### Interrupted restore (Scenario E)

If the app stops while replacing data, the journal is still there at the next start. The API then:
- starts in maintenance mode, so nothing writes to the uncertain database;
- reports the interrupted restore. Settings shows **Recover**, which puts the previous data back: from the plain copy taken just before replacing, if it is there and passes its checks, otherwise from the verified safety backup (`POST /backups/restore/recover`).

**Manual path, if even that fails:**
1. Copy the safety backup (`pre-restore\<id>.posbk`) to a USB drive.
2. On a working installation, restore it with the recovery password.
3. Or ask support to restore it on a fresh installation (Part C).

### API

All under `/api/v1/backups`. Owner session required, except `GET /restore/job`, which needs only the app's client secret and shows progress after a restore has ended the session.

| Method and path | Purpose |
| --- | --- |
| `GET /status` | Key, storage, schedule, retention, USB, last success and last verified, counts, running operation, maintenance, interrupted restore (`toolsFound`/`scratchAvailable` are always true with SQLite) |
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

### Tests performed (on real SQLite database files, 2026-11-28)

Every test file gets new database files made with the shipped migrations (`apps/api/src/test/sqlite-setup.ts`).

- **Unit** (`backup.unit.test.ts`): encryption round-trip; opening on a "new computer" with only the password; a
  fresh salt and nonce per backup; tamper detection in the data, the tag and the header; non-backup, truncated
  and unknown-format files refused; MySQL-era backups (formats 1 and 2) recognised and refused with the way
  forward; photos inside format 3; schedule, lock file, retention, atomic JSON writes.
- **Integration** (`backup.integration.test.ts`, 18): backup content (a complete SQLite database) and manifest,
  with no secrets; a database that cannot be copied leaves nothing behind; no key or overlapping runs refused;
  owner required; scheduled run, catch-up after a restart (Scenario A), failure and retry; USB copy, unplugged →
  pending → plugged in → copied (Scenario B), invalid folders refused; restore-test; damaged backup detected while
  the others are unaffected (Scenario D); full restore with safety backup, sessions ended, maintenance; wrong
  password, other edition, newer schema and non-backup paths refused; automatic rollback after a failure during
  replacement; a failure while preparing leaves live data unchanged; interrupted restore recovered (Scenario E);
  restore on a replacement computer from the USB copy with only the password (Scenario C); an older backup brought
  up to a newer schema while restoring; existing backups found after an update (Scenario F).
- **SQLite** (`sqlite.integration.test.ts`): a backup taken while the till keeps selling (consistent, and its test
  restore passes); the app stopped in the middle of a sale (nothing half-done after restart).
- **Photos** (`supermarket.integration.test.ts`): four photo files carried inside the encrypted backup and
  restored byte for byte, with the products pointing at them again.
- **Google Drive** (`cloud.integration.test.ts`, 24): the encrypted backups uploaded, resumed and verified.
- **Desktop**: backup IPC channels, sender and argument checks; paths only from native dialogs; restore progress
  without a session; recovery password rules; key derivation and protected storage.

---

## Part C — Installation and support

### Database compatibility

- No database server is involved: the app's own SQLite (format 3 backups hold a SQLite database file).
- A backup restores only into the same edition, and only into an app that ships every migration the backup has. Older backups are brought forward with the app's own migrations, on the restored copy, before it is used.
- Backups made while the app used MySQL (formats 1 and 2, before 2026-11-28) are not restored. Their data is brought across with the MySQL-to-SQLite migration tool ([DATABASE.md](DATABASE.md#bringing-mysql-data-across)); then a new backup is made.

### Configuration (`.env`, all optional)

| Setting | Default |
| --- | --- |
| `BACKUP_ROOT` | `%APPDATA%\MedStock-AgroStock\backups` (the desktop app sets it) |
| `MIGRATIONS_DIR` | the app's `packages/database/prisma/migrations` |

### Loading a backup by hand (support only, last resort)

Backups are encrypted, so they can't be opened with other tools. Use the app's restore on any working installation of the same edition: install the app, create a temporary owner, set the recovery password, and restore the file. The safety backups in `pre-restore\` restore the same way. The copies kept before database updates (`%APPDATA%\<app>\database\pre-update\*.db`) are plain SQLite files of this computer's own data: to use one, close the app, move the current `<edition>.db` and its `-wal` and `-shm` files aside, and put the copy in its place under the same name.

### Product photos in backups (format 3)

- **What's inside:** backups are format 3 (`content: "sqlite+images"`). Inside the same encryption, before the database, they carry the product photos the database refers to (from `PRODUCT_IMAGES_DIR`), each listed with its size and SHA-256. (Format 2, the MySQL version's, had the same photo layout before a mysqldump.)
- **Checking:** making a backup, the integrity check, the restore test and the restore check all verify every photo against its checksum. The backup's record counts them (`images`), and the messages say how many.
- **Restoring:** the photos are put in the photo folder only after the restored database passes its checks, never overwriting or deleting a file there. Putting the previous data back after a failed restore also puts back its photos when it comes from the safety backup.
- **Missing files:** a photo file missing from the computer is listed in Backup history. The backup still protects every record.

### Google Drive synchronisation and the internet (Task 20)

Off-site uploads follow the internet automatically. The API's network monitor checks real internet access every 30 seconds. Backups made offline wait in a queue saved on disk, and upload by themselves, one at a time, when the internet returns. Uploads interrupted by a lost connection, a restart or a power cut resume from the last byte Google confirmed. Before each upload, the local file's checksum is compared with the one recorded when the backup was verified. A missing or changed file is never uploaded, and local backups are never deleted because their upload succeeded. Details: [ARCHITECTURE.md](ARCHITECTURE.md#network-monitoring-and-automatic-upload-synchronisation-task-20) and [GOOGLE_DRIVE_SETUP.md](GOOGLE_DRIVE_SETUP.md#4-how-uploads-behave).

### Not yet done

- Optional external retention on the USB drive. Today the drive is never cleaned; the owner manages its space.
