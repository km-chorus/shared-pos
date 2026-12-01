# Supermarket edition: overview

Status: planning only (Supermarket Task 1, 2026-11-19). No Supermarket code exists yet.

Related: [SUPERMARKET_REQUIREMENTS.md](SUPERMARKET_REQUIREMENTS.md) · [SUPERMARKET_ARCHITECTURE.md](SUPERMARKET_ARCHITECTURE.md) · [SUPERMARKET_BUILD_PLAN.md](SUPERMARKET_BUILD_PLAN.md)

## What it is

A third business edition of the existing POS platform, alongside Drug Store (MedStock) and Agro-Chemicals (AgroStock). It's for supermarkets, provision shops, mini-marts and general retail.

It's built the same way as the other two:
- the same Electron app, local API, database (SQLite since 2026-11-28) and installer pipeline;
- one installer per edition;
- one database per business;
- the edition fixed at install time and recorded in the database, which refuses any other edition.

What differs is the product model (categories, barcodes, images, selling units, weighed goods) and a till designed for fast, scanner-driven checkout, with its own look.

## What exists today and what doesn't

This comes from reading the code, not the older documents.

| Area | State in the code | Supermarket use |
|---|---|---|
| Owner sign-in, sessions, lock-out | Built (`modules/auth`), one owner account only | Reuse as is |
| Products (one table, edition-specific columns, strict per-edition Zod schemas) | Built | Reuse, adding Supermarket fields and schema |
| Stock ledger, receiving, adjustments with reasons, row locking, retries | Built (`modules/inventory`) | Reuse as is |
| Batches, expiry, FEFO allocation | Built (`modules/batches`) | Reuse: off by default, optional for perishables |
| Checkout: one transaction, duplicate-proof `clientRequestId`, exact cost of goods sold per batch | Built (`modules/sales`) | Reuse, extended for discounts and units |
| Cash and Mobile Money payments (MoMo confirmed by hand) | Built | Reuse as is |
| Receipts | Built in the window, printed through the **system print dialog** (`window.print()`) | Reuse the layout; add printing without the dialog |
| Sales history, dashboard, reports (sales, profit, inventory, movements) | Built (`modules/reports`) | Reuse, adding a category breakdown |
| Shop settings in the database | Built (`modules/settings`) | Reuse |
| Backups (encrypted database copy, USB, restore with rollback), Google Drive, network monitor | Built | Reuse; **images must be added to backups** |
| Installers, the app's own database (SQLite since 2026-11-28), automatic migrations | Built (Task 19b) | Reuse, adding a third edition |
| Audit log | Built | Reuse |
| **Discounts** | **Not built.** Checkout hard-codes `discount = 0`. | New, shared |
| **Returns and refunds** | **Not built.** `SaleStatus.REFUNDED` exists, but no code or route uses it. | New, shared |
| **Categories** | **Not built.** No table. | New |
| **Product images** | **Built** (Supermarket Task 2): on the form, product grid and table, till, cart, sales history and sale details, and inside backups. | Done |
| **Selling units (pack/carton), weighed goods (kg/g)** | **Not built.** Every quantity is a whole number in one unit. | New, needs a design decision |
| **Browsing the catalogue by category** | **Not built.** `/products/sellable` needs a search term and returns at most 50 products. | New endpoint |
| Cashier accounts | Not built. One owner only; user management was excluded earlier. | Open question |
| Tax (VAT) | Not built (`taxSetting` is always `not-configured`). | Open question |

## Decisions needed before building

These change the database, so they must be settled first. Each is explained in [SUPERMARKET_REQUIREMENTS.md](SUPERMARKET_REQUIREMENTS.md#open-decisions).

1. **Weighed goods: decided.** Stock stays in whole numbers of a small base unit (grams, millilitres), and cost columns are widened to 4 decimal places.
2. **Selling units: decided.** Packs, cartons and so on are conversions of one base unit on a single product.
3. **Cashier accounts:** supermarkets usually have several cashiers, but the platform has one owner.
4. **Tax:** whether receipts must show VAT or levies.
5. **Product and brand name** for the edition (the others are MedStock and AgroStock).
6. **Scale barcodes:** price- or weight-embedded labels (prefix 20–29) from a shop scale.

## The reference image

The screenshot supplied shows the kind of till wanted:
- function-key toolbar;
- category list;
- photo catalogue;
- cart table;
- one large Checkout button showing the total.

We take its **layout ideas only**. The edition gets its own name, colours and identity, not that product's.
