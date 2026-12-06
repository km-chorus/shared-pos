# Supermarket edition: build plan

Status: planning (Supermarket Task 1). Each step ends with the whole existing test suite passing (Drug Store and Agro-Chemicals unchanged) and waits for review before the next starts.

| Step | Contents | Depends on | Main risks |
|---|---|---|---|
| **0. Decisions** | D1 and D2 decided (whole-number base units with `Decimal(14,4)` costs; unit conversions per product). D3 multiple cashiers, D4 VAT and levies on receipts, D5 name MartStock. Still open: D6 (scale barcodes); see [Requirements](SUPERMARKET_REQUIREMENTS.md#open-decisions) | – | Building before D1 and D2 means migrating twice |
| **1. Third edition plumbing** (done 2026-11-19, awaiting review) | `'supermarket'` in types and validation; `Edition.SUPERMARKET` migration; the two-way checks listed in [Architecture §2](SUPERMARKET_ARCHITECTURE.md#2-adding-a-third-edition-what-must-change) replaced by maps; edition profile, receipt prefix `SM`, Drive folder, data folder, window title, icon, `package:super`; minimal Supermarket product schema (existing shared fields) | 0 (name) | A missed two-way check sends Supermarket down a Drug Store path; tests cover each place |
| **2. Categories** | `categories` table and module; `products.categoryId`; owner screens; first-run example list; category filter in Products and Inventory | 1 | – |
| **3. Units and weighed goods** | `product_units`, base units, cost columns widened to `Decimal(14,4)` (D1); receiving, selling and adjusting in units; barcode lookup across units | 1, D1, D2 | Widening `Decimal` columns touches shared tables: check existing reports and rounding in both editions |
| **4. Product images** (done 2026-11-22 as Supermarket Task 2, awaiting review) | `product_images`; image picking and resizing in main; `pos-image:` protocol and CSP; image management on the product form; clean-up | 1 | The protocol must serve nothing outside the folder (path tests) |
| **5. Backups with images** (done 2026-11-22 with Step 4, awaiting review) | Backup format version 2 (dump + images), verify, restore with staging and rollback; version 1 still restores; Drive unchanged | 4 | The largest risk to data safety; full restore tests, including interrupted restores |
| **6. Discounts** (shared, off for the other editions until wanted) | Line and cart discounts, owner limits, reasons, audit; totals and profit after discount; receipts and reports | 1 | Pesewa rounding; profit reports |
| **7. Supermarket till** | Catalogue endpoint (paged by category); new till layout and theme; scanner flow; keyboard map; hold and recall; checkout using steps 3 and 6 | 2, 3, 4, 6 | Speed with 10,000 products; focus handling with the scanner |
| **8. Silent receipt printing** | `receipt:print` IPC, printer choice in Settings, fallback to the dialog | 7 | Printer drivers differ; test with a real 80 mm printer |
| **9. Returns and refunds** (shared) | `refunds` tables, `RF-` numbers, partial or full, stock back to the original batches or written off, money back by method, audit, Sales History screens | 6 | Refunds of discounted lines (pro-rata); concurrent refunds of one sale |
| **10. Dashboard and reports** | Category sales and profit, discounts, refunds, stock value by category; dashboard tuned for the supermarket | 2, 6, 9 | – |
| **11. Packaging and acceptance** | Supermarket installer; automated packaged checks (install, scan sale, print, backup and restore with images, update rollback); docs | All | Installer size with images in backups |

**Cashier accounts (D3) and tax (D4) were chosen.** They are scheduled after Step 1 and before Step 7, because they change sign-in, checkout and receipts:
- **1a. Cashier accounts:** *done 2026-12-06 for all three editions (owner and attendant roles, sign-in, own sales only, the attendant on every sale and audit entry; see [Progress](PROGRESS_TRACKER.md#staff-accounts-2026-12-06)). Discount limits and refunds wait for those features.* Owner and cashier roles, cashier sign-in, rights such as discount limits and refunds needing the owner, and the cashier on every sale and audit entry. This replaces the single-owner rule (`ownerSlot`, `requireOwner`) with roles.
- **1b. Tax:** owner-configured tax lines (for example VAT and the levies), stored per sale and per line as charged, and shown on receipts and in reports.

## Working rules for every step

- Additive migrations only. They are applied automatically by the installed app, with snapshot and rollback (Task 19b).
- Tests run against throwaway databases only (temporary SQLite files since 2026-11-28), never the user's real data.
- Nothing is physically deleted from sales, payments, stock movements or refunds.
- No new dependency unless it's justified in the step's review. Image resizing uses Electron's `nativeImage`.
- No change to how the Drug Store or Agro-Chemicals editions look or behave, unless it's a shared feature (discounts, refunds) that is switched off for them until you enable it.
