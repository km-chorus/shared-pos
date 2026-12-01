# Future synchronisation architecture

**Status: design only.** Nothing described here as "future" is built. Each shop's computer works on its own
SQLite database, with or without the internet (see [DATABASE.md](DATABASE.md)). This document records how those
local databases are meant to synchronise with a central MySQL database later, what the current schema already
provides for it, and the decisions still open. It was written on 2026-11-28, when SQLite became the local database.

## Target

```
 Device A (SQLite) ─┐                          ┌─ Central API ── Central MySQL
 Device B (SQLite) ─┼── Sync service (local) ──┤   (one business account
 Device C (SQLite) ─┘      outbox, inbox        └─  = one isolated data set)
```

- **SQLite stays the operational database on every device.** The till never waits for the network: a sale is
  final when it is in the local file.
- A **local sync service** (a future module of the local API, not a separate program) sends local changes to the
  central API and applies changes made on other devices of the same business.
- The **central API** owns the central MySQL database. Devices never talk to MySQL directly and never to each other.
- There is no automatic switching between SQLite and MySQL: the app always reads and writes its SQLite file.

## Device identity

- **Already built**: the `installation` table (one row) holds `deviceId` (a UUID made with the database) and
  `databaseId` (the identity of the data). A restore keeps `databaseId` and gives the device a **new** `deviceId`
  (`finishPreparedFile` in `backup.service.ts`), because the computer the backup came from may still be running:
  two devices must never share an identity.
- **Future**: registering a device with the central API (the owner signs in once and approves the device);
  the central side stores the device, its business account and when it last synchronised; a device can be
  revoked (stolen laptop) and is then refused.
- **Open decision**: whether a restored copy on a new computer is "the same shop's replacement device" (inherits
  the old device's place) or "a new device"; the current design treats it as new, which is always safe.

## Record identity

- **Already built**: every business record that would synchronise has a UUID primary key made on the device
  (`@default(uuid())`): users, products, batches, sales, sale lines, allocations, payments, stock movements. UUIDs
  made on different devices never collide, so records can be merged without renumbering.
- Local-only or per-device records:
  - `sessions` (sign-ins): never synchronised.
  - `audit_logs` (row number id): synchronised as an append-only stream keyed by (`deviceId`, local id).
  - `document_counters` (receipt GRN/ADJ numbers): per device.
  - `business_settings` (`id = 1`): one row per business, synchronised as a whole.
- **Receipt and delivery numbers** (`DS-000123`, `GRN-0042`) are counted per device today. With several devices
  they would clash. **Open decision**: add a device prefix to new numbers (`DS-A-000123`), or give each device a
  number range from the central side. The UUID stays the real identity either way.

## Change tracking

What the current schema gives, by table:

| Records | Kind | Today | Needed later |
|---|---|---|---|
| Sales, sale lines, allocations, payments, stock movements | Immutable history (insert only; corrections are new rows) | `createdAt`/`occurredAt`; never updated or deleted (a test enforces it) | Nothing to track except "not yet sent": they synchronise as inserts. |
| Products, batches, users, settings | Mutable | `updatedAt` on every one; batches have a version check for edits | A per-row `syncVersion` (incremented on change) or the outbox below; `updatedAt` alone is not enough across devices with different clocks. |
| Deactivations (products, users) | Soft | Status field (`INACTIVE`, `DISABLED`); nothing is ever deleted | Already a tombstone: a deactivation is an ordinary update. |
| Photos | Files named by their SHA-256 | Name and checksum in `products` | Uploaded by content (same name = same picture, sent once). |

Hard deletes do not exist in the business tables (foreign keys use `RESTRICT`, and the app never deletes history),
so no separate tombstone table is needed for them. If a hard delete is ever added, it must write a tombstone row
in the same transaction.

## Synchronisation outbox

**Design (not built):** a `sync_outbox` table, written **in the same transaction** as the change it records, so a
change and its outbox entry exist together or not at all:

```
sync_outbox(
  id            INTEGER PRIMARY KEY AUTOINCREMENT,  -- local order
  changeId      TEXT NOT NULL UNIQUE,               -- UUID: the idempotency key sent to the central API
  entity        TEXT NOT NULL,                      -- 'sale', 'product', …
  entityId      TEXT NOT NULL,                      -- the record's UUID
  operation     TEXT NOT NULL,                      -- 'insert' | 'update'
  payload       TEXT NOT NULL,                      -- JSON of the record (or the changed fields) at that moment
  baseVersion   INTEGER,                            -- for updates: the version the change was made on
  createdAt     DATETIME NOT NULL,
  sentAt        DATETIME, acknowledgedAt DATETIME, attempts INTEGER NOT NULL DEFAULT 0, lastError TEXT
)
```

- The writes already go through a few service functions (`InventoryService.transaction`, the checkout, product
  and settings services), so adding the outbox write there covers every change without touching the screens.
- The sync service sends entries in `id` order, in batches, and marks them acknowledged only when the central API
  confirms. It retries with back-off, like the Google Drive upload queue (`cloud.service.ts`), and never blocks
  the till: a failed upload changes nothing locally, as with backups today.
- An **inbox** applies changes from other devices in one local transaction per batch, through the same rules
  (stock cannot go negative, history is not edited), and records each applied `changeId`.

## Duplicate prevention

- Every change carries its `changeId`; the central API stores applied ids and ignores a repeat (a retry after a
  lost acknowledgement). The device does the same for incoming changes.
- Sales already carry a `clientRequestId` (unique), so a till that retries a checkout never records it twice;
  the same id travels with the sale to the central side.
- Mobile Money references are unique per method (`payments(method, reference)`, case-insensitive): the central
  side keeps the same rule across devices, so one MoMo transaction cannot pay for two sales on two tills.

## Conflict resolution

Proposed rules (to be confirmed):

1. **History never conflicts.** Sales, payments and stock movements are inserts with UUIDs: all of them are kept.
2. **Stock is the sum of movements, not a stored number.** Each device sends movements; the central stock of a
   batch is received − sold − adjusted across all devices. Two tills selling the last unit offline can make the
   total negative. That cannot be prevented while both are offline; it is **flagged for the owner** (an
   "oversold while offline" adjustment to review), never silently corrected.
3. **Mutable records** (product name, price, reorder level, settings): last write wins **per field**, decided by the
   central API using `baseVersion`; the losing value is kept in the change log so the owner can see it. Prices are
   the sensitive case: a sale always records the price it was sold at, so a later price change never alters a
   recorded sale.
4. **Deactivation wins over edits** made on an older version (a product deactivated on one device stays inactive).

## Offline changes

- Offline is the normal case: the app works with no network at all, and the outbox simply grows.
- When the network returns (the existing network monitor, `network.monitor.ts`), the sync service sends what is
  waiting, then fetches what other devices sent.
- A device that has been offline for very long, or restored from an old backup, first fetches everything newer
  than its last acknowledged point before sending, so its changes are applied on top of current data.

## Central database responsibilities

- Store every business account's data, keyed by business and device; be the meeting point, not the place where
  shops work (a shop never needs it to sell).
- Authenticate devices; authorise each change against the device's business account; refuse revoked devices.
- Apply changes idempotently and in order per device; assign the central version numbers used for conflict rules.
- Keep the full history (it is already immutable on the devices); serve "changes since version N" to devices.
- Its own backups (the devices keep their own backups as today).
- Schema: the same tables as the device (MySQL), plus `business_id`, `device_id` and version columns; migrations
  versioned together with the app's, so a device and the central API agree on the schema they exchange.

## Business account isolation

- Today each installation is isolated by construction: one edition per database file, enforced by
  `business_settings.edition` (an app of another edition refuses the file).
- Centrally, every row carries `business_id`; every query of the central API filters by the authenticated
  device's business. No endpoint takes a business id from the request body.
- Editions stay separate: a Drug Store device can never join a Supermarket business.

## Unresolved decisions

1. Receipt and delivery numbering with several devices (device prefix, or ranges).
2. Conflict rule for prices and settings (per-field last write wins, or the owner's device always wins).
3. Whether oversold-offline stock creates an automatic review adjustment or only a warning.
4. How a replacement computer restored from backup is registered (new device vs. taking over the old one).
5. Retention of acknowledged outbox entries on the device (keep N days for support, or delete when acknowledged).
6. Which audit events are sent centrally (all, or only business events, not sign-ins).
7. Hosting, authentication method for devices, and the central API's own security review.

## Not done in this release (by decision)

No outbox table, no sync service, no central API, no central MySQL, no device registration. The only schema
addition made now is the `installation` identity row, because it must exist in every database (and survive
backups and restores) before any synchronisation can start.
