# Supermarket edition: requirements

Status: planning (Supermarket Task 1). "Must" is required for the first release, "Should" is wanted but not blocking, and "Later" is out of the first release.

## 1. Products

| # | Requirement | Priority | Notes |
|---|---|---|---|
| P1 | Name, SKU, barcode, category, brand, description, cost price, selling price, unit, minimum stock level, status (active or inactive) | Must | Every column already exists except category. |
| P2 | Barcode: EAN-13, EAN-8, UPC-A, or a store code; unique | Must | `products.barcode` is `VarChar(14)` unique, which fits these. Longer GS1-128 codes are Later. |
| P3 | One main product image and a thumbnail | Must | See section 5. |
| P4 | Category, chosen from the owner's own list | Must | New `categories` table. |
| P5 | Selling units: base unit plus pack, carton or box conversions, each with its own price and optionally its own barcode | Must | See section 3. |
| P6 | Weighed goods sold by kg or g, and liquids by L or ml where sold loose | Should | Depends on decision D1. |
| P7 | Expiry and batches for perishables (dairy, bakery) | Should | Off by default; reuses the existing batches and FEFO. |
| P8 | Inactive products leave the till but keep their history; no physical delete | Must | Already the rule. |
| P9 | Bulk import of products from CSV | Later | Very useful for supermarkets with thousands of items. |

## 2. Categories

- The owner creates, renames, reorders and deactivates categories. Supermarket Task 1 lists examples only: Food and Groceries, Beverages, Household Products, Personal Care, Toiletries, Snacks, Dairy Products, Cleaning Supplies, Stationery.
- A first-run choice offers to create those examples, which the owner can then edit.
- Names are unique, ignoring case.
- A category in use can't be deleted, only deactivated. Its products keep it.
- A product has at most one category; "Uncategorised" is allowed.
- One level only for the first release. Sub-categories are Later.

## 3. Units of measure and conversions

**Rule: stock is always counted in one base unit per product, as a whole number.** Every other unit is an exact whole-number multiple of it. This keeps the existing integer stock ledger, row locks and FEFO allocation exact, with no rounding drift.

| Product | Base unit | Selling units (factor) |
|---|---|---|
| Coca-Cola 330 ml can | Can | Can (1), 6-pack (6), Carton (24) |
| Rice, loose | g | kg (1000), 500 g (500) |
| Cooking oil, loose | ml | L (1000) |
| Bread | Loaf | Loaf (1) |

- Each selling unit has a name, a factor (a whole number of base units, at least 1), a price, an optional barcode (often printed on a carton) and an active flag.
- **Receiving** can be in any unit and is converted to base units in the ledger.
- **Selling:** stock out equals quantity × factor. Price is per selling unit.
- **Cost of goods sold:** base units × the batch's base-unit cost. Gross profit stays exact.
- **Fractions:** a quantity like 1.25 kg is accepted at the till only for weighed products, and only if it converts to a whole number of base units (1250 g). Otherwise the till refuses it.
- **Precision:** cost per base unit can be tiny (a gram of rice costs about GH₵0.012). Existing cost columns are `Decimal(12,2)` and would round that to 0.01. This must be resolved; see D1.

## 4. Point of sale

| # | Requirement | Priority |
|---|---|---|
| S1 | Photo catalogue with category navigation and search (name, SKU or barcode) | Must |
| S2 | A USB barcode scanner (keyboard wedge) adds the item at once, or one more if it's already in the cart. A carton barcode adds the carton unit. | Must. Detection already exists (`useBarcodeScanner`, `createScanDetector`). |
| S3 | Cart: change quantity, remove item, change selling unit, line discount | Must |
| S4 | Cart discount (amount or percent), within limits set by the owner, with a reason | Must |
| S5 | Subtotal, discounts and total payable always on screen | Must |
| S6 | Payment: Cash (amount received, change) or Mobile Money (reference); split Cash plus MoMo where the existing model allows it (one payment per method per sale) | Must |
| S7 | Checkout is one database transaction and duplicate-proof (existing behaviour) | Must |
| S8 | Receipt printed automatically to the chosen receipt printer, without a dialog, with reprint from history | Must |
| S9 | Keyboard operation: function keys for new sale, search, quantity, discount, payment, hold and recall, reprint | Must |
| S10 | Hold a cart and recall it (a queue of parked customers) | Should |
| S11 | Works fully offline | Must. Already true. |
| S12 | Cash drawer opening (through the receipt printer) | Later |
| S13 | Customer display, loyalty | Later |

## 5. Product images (built: Supermarket Task 2)

- **Storage:** files in the app's data folder, `%APPDATA%\MartStock\uploads\products\`, which survives updates and uninstalls (`deleteAppDataOnUninstall: false`). The database keeps only the file names and details (`products.image*` columns): name, thumbnail name, SHA-256, MIME type, width, height, size and when it was stored.
- **Accepted:** JPEG, PNG or WebP, at most 5 MB. What a file is comes from its first bytes, never its name. The app stores a copy at most 1200 px on its longest side, plus a 320 px thumbnail, in the original format, and never enlarges a picture.
- **Names:** each file is named by its SHA-256, so names never collide, an identical picture is stored once, and a name can never point outside the folder.
- **Choosing:** a native Windows file picker in Electron main. The page never supplies or sees a file path.
- **Backups:** photos are included in every backup and restored with it.
- **No photo:** the product shows a neutral tile with its initials. The till never waits for photos.

## 6. Inventory

Reused unchanged:
- receiving (GRN numbers), with supplier as plain text;
- adjustments with reason codes (damaged, expired, lost, correction, returned, other);
- low-stock and out-of-stock lists;
- the movement ledger and reconciliation.

Additions:
- receiving and counting in any selling unit;
- a filter by category.

## 7. Financial rules (all editions keep these)

- Completed sales, payments and stock movements are never deleted or edited. Corrections are new rows: refunds, reversals and adjustments.
- Sale, stock and payment change together in one transaction, under the existing per-product row locks.
- Discounts are stored per line and per sale, with the reason and who gave them. Gross profit is calculated after discounts.
- **Returns and refunds** (new; shared by every edition, switched on per edition):
  - a full or partial return of a completed sale;
  - stock goes back to the batches it was sold from (the allocations already record them), or is written off as damaged;
  - money goes back by the same method;
  - each refund gets its own number (`RF-…`), is audited, and is limited to what is still refundable;
  - the original sale stays as it was;
  - reports show sales minus refunds.

## 8. Reports (Supermarket additions)

- Sales and gross profit by category.
- Top products by quantity and by revenue (reuses the existing performance report).
- Discounts given, by cashier and by reason.
- Refunds.
- Stock value by category.

## 9. Non-functional

- Till response under 150 ms for a scan on a typical shop PC with 10,000 products.
- The catalogue loads page by page, one category at a time, with thumbnails cached.
- Light theme only, and Lucide icons:
  - no gradients, emojis or decorative animation;
  - colours, logo and name distinct from the other two editions.
- Nothing in the Drug Store or Agro-Chemicals editions changes behaviour, look or data.

## Open decisions

| # | Decision | Options | Recommendation |
|---|---|---|---|
| D1 | **Decided 2026-11-19: (a).** Weighed goods and cost precision | (a) Whole-number base units (g, ml), and widen cost columns from 2 to 4 decimal places (`Decimal(14,4)`). (b) Change every quantity column to decimals. | **(a).** Widening keeps every existing value, and integer stock stays exact. (b) touches every ledger column, lock and test in all editions. |
| D2 | **Decided 2026-11-19: conversions.** Selling units | Conversions per product (section 3), or separate products per pack size | **Conversions.** Separate products per pack size make stock wrong. |
| D3 | **Decided 2026-11-19: multiple cashiers.** Cashier accounts | Keep owner-only, or add cashier accounts with limited rights | A supermarket with more than one till will need cashiers. This reverses the earlier "no user management" rule, so it's your decision. |
| D4 | **Decided 2026-11-19: receipts show VAT and levies.** Rates and names are owner settings, not fixed in code; still to confirm: prices tax-inclusive or tax-exclusive, and standard or flat-rate VAT scheme. Tax | None, or VAT and levies shown on the receipt | No tax until you confirm the rules that apply. |
| D5 | **Decided 2026-11-19: MartStock (Supermarket edition).** Name and brand | For example "MartStock", or your choice | Needed before icons and the installer. |
| D6 | Scale barcodes (prefix 20–29) | Support now, or later | Later, unless the first client uses a label scale. |
