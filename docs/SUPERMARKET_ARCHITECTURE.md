# Supermarket edition: architecture

Status: planning (Supermarket Task 1). How the edition fits the existing platform ([ARCHITECTURE.md](ARCHITECTURE.md)). Nothing here is built yet.

## 1. Principle

One codebase, one local API, one schema. The edition is a configuration value (`BUSINESS_EDITION=supermarket`, set into the installer as `pos.edition`) that selects:
- which product fields and validation apply;
- which modules and screens appear;
- the look;
- the receipt prefix and names.

Each installation has its own database (`supermarket_db`), which the edition claims on first connection, as today.

```text
Electron main (edition from packaged config) --> API utility process (edition from env)
   | window ?edition=supermarket                     | productInputSchema('supermarket'), RECEIPT_PREFIX 'SM'
Renderer: EDITION_PROFILES.supermarket            SQLite supermarket.db (BusinessSettings.edition = SUPERMARKET)
   | supermarket theme + Supermarket till            %APPDATA%\<AppName>\product-images\ (files) + backups
```

## 2. Adding a third edition: what must change

Most per-edition values are `Record<BusinessEdition, …>` maps, so the TypeScript compiler will point out every one once `'supermarket'` is added to `BusinessEdition`. These places use two-way `? :` checks instead, which the compiler **will not catch**; each must be made explicit:

| Place | Today | Change |
|---|---|---|
| `packages/shared-validation/src/index.ts:13` | `drug_store ? 'drug-store' : 'agro-chemicals'` | A map of all three |
| `apps/api/src/modules/products/product.schemas.ts:168, 200, 214, 215` | Drug schema, otherwise Agro | A map of three schemas |
| `apps/desktop/src/main/index.ts:65, 345, 350` | Anything not Agro becomes Drug Store; database name | Maps |
| `apps/desktop/electron-builder.config.cjs:8` | Anything not Agro becomes Drug Store | Map, plus a Supermarket entry with appId and productName |
| `apps/desktop/src/renderer/src/components/ui/BrandMark.tsx:11` | Agro mark, otherwise Drug | Superseded: every edition now shows the Chorvex POS mark |
| `apps/api/src/modules/backup/backup.service.ts:644` | Edition-mismatch wording | Edition names from a map |

Also:
- **Prisma `Edition` enum:** add `SUPERMARKET`. In MySQL this was an additive `ALTER … ENUM` (migration); on SQLite (since 2026-11-28) enums are text and the value is part of the baseline.
- **`EDITION_TO_DB`, `RECEIPT_PREFIX` (`SM`), `DEFAULT_BUSINESS_NAME`, `EDITION_FOLDER`:** Drive folder "Supermarket".
- **Main:** `APP_NAMES`, `WINDOW_TITLES`. Icons: every edition uses the Chorvex POS mark (`scripts/make-brand.cjs`).
- **Packaging:** `package:super` scripts.

Separation is kept in four places:
1. the database claim (`edition-guard.ts`);
2. the backup header edition check;
3. the Drive folder and the edition tag;
4. the per-edition data folder.

## 3. Database changes (additive migrations only)

All changes add tables or nullable columns, or widen columns. No existing data is rewritten, so the installed app's automatic migration with snapshot and rollback (Task 19b) applies them safely.

| Change | Purpose |
|---|---|
| `Edition` enum + `SUPERMARKET` | Third edition |
| `categories` (id, name unique, sortOrder, status, timestamps) | Owner-defined categories |
| `products.categoryId` (nullable FK) + index `(categoryId, status, name)` | Catalogue by category |
| `products.baseUnit`, `products.weighed` (Supermarket only, nullable or defaulted) | Unit model (section 3 of Requirements) |
| `product_units` (id, productId, name, factor Int ≥ 1, sellingPrice, barcode unique nullable, active, sortOrder) | Packs, cartons, kg |
| **Built:** `products.imageFileName`, `imageThumbFileName`, `imageSha256`, `imageMimeType`, `imageWidth`, `imageHeight`, `imageBytes`, `imageUpdatedAt`, all nullable (migrations `20261119210000_product_images`, `20261121090000_product_image_type`) | One photo per product. The files stay on disk. Columns instead of a table, so every existing product query returns the photo with no extra join. A gallery would add a table later. |
| `sale_items.unitName`, `sale_items.unitFactor`, `sale_items.baseQuantity`, `sale_items.discountAmount`, `sale_items.discountReason` (defaults keep old rows valid) | Units and line discounts on the record of the sale |
| `sales.discountReason`, `sales.discountById` | Cart discount accountability (`discountTotal` exists) |
| `refunds`, `refund_items`, `refund_item_allocations`, `MovementType` + `RETURN` | Returns and refunds, shared |
| **D1 (decided):** widen `unitCost` columns (`product_batches`, `sale_items`, `sale_item_allocations`, `inventory_movements`) and `products.costPrice` to `Decimal(14,4)` | Exact cost per gram or millilitre |

Barcode lookup must search both `products.barcode` and `product_units.barcode`. One uniqueness check across both is done in the service, inside the product lock.

## 4. Backend reuse and extensions

| Module | Reuse | Supermarket work |
|---|---|---|
| auth | As is | Cashiers only if D3 says so |
| products | Service, routes, list and search, status | `supermarketProductSchema`; categories; units; barcode lookup across units; `GET /products/catalogue?categoryId&cursor&limit` (browsing, which `/sellable` can't do because it needs a search term) |
| categories (new module) | – | CRUD without delete; in-use check |
| inventory | Receiving, adjustments, ledger, locks, reconciliation | Accept `{unitId, quantity}`, converted to base units before the existing code runs |
| batches | FEFO planner, expiry | None: products default to `trackBatches=false` (one untracked batch row), and perishables can turn it on |
| sales | Transaction, locks, `clientRequestId`, allocations, payments, receipt numbers | Units (base quantity into the planner), line and cart discounts with owner limits, `SM-000001` |
| refunds (new, shared) | Allocations tell which batch to return to; payments | Full and partial refunds, `RF-` counter, `RETURN` movements, audit; available to every edition, switched on per edition |
| reports | Every existing report | Category breakdowns, discounts, refunds subtracted |
| settings | As is | Supermarket preferences: discount limits, auto-print, scanner behaviour |
| backup, cloud, network | As is | **Image folder added to the backup** (section 6) |

## 5. Frontend structure

The renderer stays one app. The edition is read once (`edition/edition.ts`).

- **`EDITION_PROFILES.supermarket`:** name, units, copy, and a `features` flag set (categories, images, units, weighed goods, refunds).
- **Navigation (`config/navigation.ts`), filtered by features:**
  - Dashboard, Products, Categories, Inventory, POS, Sales History, Returns, Reports, Settings;
  - no Batches page by default.
- **Theme:** the existing design system uses CSS custom properties in `app.css` (with Tailwind 4 present). The Supermarket look is a set of token overrides under `:root[data-edition="supermarket"]`: palette, accent, radius and density. It isn't a separate stylesheet, so the other editions stay byte-for-byte the same.
- **Shared components reused:** forms, tables, dialogs, badges, receipt, settings sections and the backup UI.
- **Till:** `pages/Pos/supermarket/` holds the Supermarket till. `PosPage` picks the layout by edition; `CartContext` and checkout calls are shared.

```text
+--------------------------------------------------------------------------------+
| F1 Help  F2 Search  F3 Qty  F4 Unit  F6 Discount  F8 Hold  F9 Recall  F10 Pay  |
+-----------+--------------------------------------------+-----------------------+
| Categories| [search / scan .........................]  | Cart (5)              |
|  All      | +------+ +------+ +------+ +------+        | item   qty  price tot |
|  Beverages| | img  | | img  | | img  | | img  |        | ...                   |
|  Snacks   | | name | | name | | name | | name |        |-----------------------|
|  ...      | | price| | price| | price| | price|        | Subtotal / Discount   |
|           | +------+ +------+ +------+ +------+        | TOTAL         GH₵ x   |
+-----------+--------------------------------------------+ [ Pay (F10)  GH₵ x ] |
```

- **Scanner:** the existing detector already ignores keystrokes typed into fields and catches fast scanner bursts. Supermarket additions:
  - keep focus away from the search field after a scan;
  - look up both product and unit barcodes;
  - give clear "not found" feedback with a sound.
- **Images:** shown through a custom `pos-image:` protocol registered in Electron main, which serves only files from `product-images` by SHA-256 name. The page's CSP gains `img-src 'self' data: pos-image:`. No file paths, no `file:` access, no weakening of `contextIsolation` or `sandbox`.

## 6. Images and backups (built: Supermarket Task 2)

```text
Owner: Choose photo ──▶ Electron main: native picker → read file (≤ 5 MB) → real type from its first bytes
   → width × height from its header (refuses oversized pictures before decoding)
   → hidden sandboxed window decodes and resizes (Chromium: JPEG, PNG, WebP) → 1200 px copy + 320 px thumbnail
   → %APPDATA%\MartStock\uploads\products\<sha256>.<ext>, <sha256>-thumb.<ext> (atomic, written once)
   → one-time token to the page ──▶ Save ──▶ PUT /api/v1/products/:id/image (names, type, size; audited)
Every screen: <img src="pos-image://img/<name>"> ──▶ main serves only IMAGE_NAME files from that folder
Backup: photos the products use go inside the encrypted .posbk (format 2), each checked against its SHA-256
```

- **Decoding.** Electron's `nativeImage` cannot read WebP, so pictures are decoded and resized by Chromium in a hidden window:
  - sandboxed, with no Node, no preload, a content policy that allows nothing, and no navigation or new windows;
  - untrusted pictures are therefore never decoded in main;
  - no new dependency;
  - the window closes with the main window.
- **The window.**
  - `pos-image:` is registered as a standard, secure scheme and serves names matching `IMAGE_NAME` from the photo folder only, with `immutable` caching (a name always means the same picture).
  - The page's policy is `img-src data: pos-image:`. `'self'` is dropped because the page is loaded from `file://`, where `'self'` would let it show any picture on the computer.
  - `connect-src` does not include `pos-image:`, so the page can show photos but not read them as data.
- **Saving.**
  - `products:choose-image` returns a one-time token and preview addresses; `products:set-image` and `products:remove-image` follow.
  - The photo channels are registered only in the Supermarket edition.
  - The API checks that the names are exactly the SHA-256 with the extension of the declared type, within the size limits, then records and audits the photo.
  - A photo is attached after the product is saved. If that step fails, the product is still saved and the owner is told.
- **Clean-up.** Files no product uses are removed after a one-hour grace period, after a photo is set or removed, never at the moment of the change.
- **Backup format 2.**
  - Inside the encryption: `photo list length | photo list [{name, size, sha256}] | photo bytes | mysqldump` (format 2). Since 2026-11-28 the database part is a SQLite database file (format 3; BACKUP_AND_RECOVERY.md).
  - Every check, restore test and restore verifies each photo's SHA-256, and the GCM tag covers it all.
  - A restore stages the photos and places them (never overwriting or deleting) once the restored database has passed its checks.
  - Putting back the safety copy after a failed restore also puts back its photos.
  - Format 1 backups still restore. Google Drive uploads the same single file, so photos are never uploaded one by one.
  - Expected size: 2,000 products × about 150 KB ≈ 300 MB per backup. An images-only incremental backup is a possible later improvement.
- **Sales screens.** Names, prices and quantities always come from the sale's own record. The photo is looked up from the product only to show it.

## 7. Receipt printing without the dialog

Today's `window.print()` opens the system dialog for every sale, which is too slow for a supermarket queue. Add:
- an IPC channel `receipt:print` in main that prints the receipt with `webContents.print({ silent: true, deviceName })` to the printer chosen once in Settings;
- a fallback to the dialog when no printer is set.

The receipt layout (`components/receipt`) is reused. ESC/POS cash-drawer opening is Later.

## 8. Concurrency and integrity

These are unchanged and stay mandatory:
- checkout, receiving, adjustments and refunds lock the affected product rows (`SELECT … FOR UPDATE`, in id order), in READ COMMITTED transactions, retrying deadlocks;
- every stock change is one ledger row with before and after totals;
- the reconciliation report must stay at zero differences.

Unit conversions happen **before** the lock-protected code runs, so the existing guarantees cover them unchanged.

## 9. Testing strategy

- **Unit:** unit conversion and refusal of fractional base units; discount limits and rounding in pesewas; barcode lookup across products and units; theme token presence; navigation per edition.
- **API integration (real MySQL, throwaway database `pos_super_test_db`; since 2026-11-28 a temporary SQLite file):**
  - product and category rules;
  - catalogue browsing;
  - receiving and selling in packs, cartons and kg, with the ledger and reconciliation;
  - concurrent checkouts on the same product;
  - discounts in totals and profit;
  - full and partial refunds returning stock to the right batch;
  - the database claim refusing other editions, and the reverse.
- **Regression:** the whole existing suite (Drug Store and Agro-Chemicals) passes unchanged after every step.
- **Backup:** version 2 backup and restore with images, a tampered image detected, a version 1 backup still restored, Drive upload of a version 2 file.
- **Desktop:** IPC validation for images and silent print; the security test's channel list; the scanner on the till.
- **Packaged:** a Supermarket installer run through the same automated checks (Task 19b style): first install, a sale with a scan, receipt print to a PDF printer, backup and restore with images, update with rollback.
