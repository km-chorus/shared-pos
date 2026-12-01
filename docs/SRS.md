# Software Requirements Specification

> **Note (2026-11-28):** the local database is now **SQLite** (one file per installation, no database server), not MySQL. MySQL is planned only as a future central database for synchronisation. Current design: [DATABASE.md](DATABASE.md) and [FUTURE_SYNC_ARCHITECTURE.md](FUTURE_SYNC_ARCHITECTURE.md). This document is kept as it was written; where it says MySQL for the local database, read SQLite.

## Document Status

**Status:** Initial draft for project-owner review. This document records the supplied project overview and identifies unresolved decisions. It is not approval to implement. No application code, database design, or architecture is specified here. Requirements marked **TBD** require an owner decision; they must not be resolved by silently choosing a default.

## 1. Purpose and Scope

The system will provide point-of-sale and inventory management for two retail businesses: a drug store/pharmacy and an agro-chemicals shop. Both editions use one shared codebase but are installed on separate computers, with separate local application installations, users, configuration, and databases. The installations do not communicate or synchronize.

Neither business currently uses dedicated POS or inventory software, and there is no existing digital product or customer database to integrate with or migrate. The system must support starting from a blank installation, manually registering products, and recording opening stock. Product/customer data migration is not a project prerequisite. Customer record management is not implied by the absence of customer data and requires a separate scope decision if needed.

The system must support normal operations without internet access. It is an inventory and retail management tool, not a replacement for applicable Ghana FDA, Pharmacy Council, professional dispensing, tax, or accounting obligations.

### 1.1 Project constraints

- Total agreed budget: GH₵5,000 for both installations (GH₵2,500 per business).
- Windows desktop deployment is the current assumption, pending confirmation.
- Required stack in the overview: Electron, React, TypeScript, Tailwind CSS, Node.js/Express, MySQL, Prisma, and Zod or equivalent validation.
- Frontend code must not connect directly to MySQL; it communicates through backend API endpoints.
- No cloud hosting, cross-installation synchronization, online payment processing, or internet dependency in normal business operations for the initial version.
- The client should launch the system from a desktop shortcut without manually starting services or using development/database tools.

### 1.2 Terms

| Term | Meaning |
| --- | --- |
| Edition | Drug Store or Agro-Chemicals configuration of the shared application. |
| Batch | A quantity of a product received under an identified batch/lot, potentially with manufacture and expiry dates. |
| FEFO | First Expiry, First Out: allocate eligible stock with the earliest expiry first. |
| Stock movement | A traceable event that increases or decreases available inventory. |
| COGS | Cost of goods sold: the recorded acquisition cost attributed to sold quantities. |
| Owner / Cashier | The two user roles named in the overview; detailed permissions remain subject to owner approval. |

## 2. Stakeholders and User Classes

- **Business owner:** Owns the installation and business records; requires operational control, financial visibility, user administration, backup, and recovery.
- **Cashier:** Processes permitted sales and related operations. Exact access beyond restricted cashier permissions is TBD.
- **Installer/maintainer:** Sets up or services the local installation. This is not a business application role; access and support procedures are TBD.
- **Business/accounting or regulatory adviser:** May confirm tax, receipt, and recordkeeping obligations. The client must identify who approves these rules.

## 3. User Roles and Permission Requirements

| Capability | Owner | Cashier |
| --- | --- | --- |
| Sign in/out with an individual account | Required | Required |
| Manage products, categories, prices, suppliers, and business settings | Full access expected | TBD; restricted by default until approved |
| Record and complete sales | Yes | Yes, subject to allowed POS actions |
| Apply discounts, void sales, process returns/refunds | Yes or owner-authorized | TBD; do not assume authority |
| View sales history and reprint receipts | Yes | TBD, including whether limited to own transactions |
| Record purchases, receive stock, and adjust stock | Yes | TBD; restricted until approved |
| Record/view expenses and financial reports | Yes | TBD; owner-only by default pending confirmation |
| Manage users and permissions | Yes | No |
| Back up or restore data | Owner authorization required for restore; backup access policy TBD | No unless explicitly approved |

**UR-001:** The system shall authenticate users before granting protected access.

**UR-002:** The owner shall have full access to the installation's permitted business functions.

**UR-003:** Cashier capabilities shall be restricted to owner-approved operations.

**UR-004:** Every permission restriction shall be enforced by the backend, not only by hiding frontend controls.

**UR-005:** The system shall maintain separate user accounts and credentials for each installation. The same account must not implicitly grant access to the other business installation.

## 4. Functional Requirements

Requirement IDs are used for review and acceptance. “Overview” means directly stated in the supplied project overview; “Derived” means needed to make a stated requirement verifiable; “TBD” means a business policy is unresolved.

### 4.1 Authentication, users, and audit

- **FR-AUTH-01 (Overview):** Provide secure login and logout for owner and cashier accounts.
- **FR-AUTH-02 (Overview):** Store passwords using Argon2id or an appropriately secure alternative.
- **FR-AUTH-03 (Overview):** Enforce role-based authorization on backend operations.
- **FR-AUTH-04 (Overview):** Support account management and restricted cashier permissions.
- **FR-AUTH-05 (Derived):** Record significant user actions, including actor, time, action, and affected record, without recording passwords or secrets.
- **FR-AUTH-06 (TBD):** Define session timeout, failed-login policy, owner recovery/reset procedure, and whether more than one owner account is permitted.

### 4.1.1 First-use setup and operational guidance

- **FR-SET-01 (Overview):** Support initial setup without importing or migrating records from an existing POS or inventory system.
- **FR-SET-02 (Overview):** Let an authorized user register products and enter opening stock for the business before routine purchasing and sales begin.
- **FR-SET-03 (Derived):** Provide a clear first-use workflow for required setup tasks, with straightforward navigation, useful field validation, and actionable error messages suitable for users transitioning from manual processes.
- **FR-SET-04 (Derived):** Provide concise in-application operational instructions or equivalent user documentation for common tasks, including product registration, opening stock, receiving purchases, completing sales, printing/reprinting receipts, recording expenses, and backup/restore.
- **FR-SET-05 (TBD):** Confirm whether opening stock is entered product-by-product, through a guided stocktake, or by another approved workflow; define who may confirm the opening balances and whether an opening-stock report/sign-off is required.
- **FR-SET-06 (TBD):** Confirm the minimum data needed for opening stock, including quantity/unit, valuation cost, batch/expiry details where applicable, and effective date. Do not require unavailable legacy data without owner approval.
- **FR-SET-07 (TBD):** Confirm whether optional spreadsheet-assisted/bulk product entry is desired. Manual product registration remains required even if bulk entry is later added.

### 4.2 Product catalog and business configuration

- **FR-CAT-01 (Overview):** Create, view, and edit products; assign categories; maintain product status; and view stock levels.
- **FR-CAT-02 (Overview):** Support product names, descriptions, codes/barcodes, supplier association, purchase price, and selling price.
- **FR-CAT-03 (Overview):** Support packaging and units appropriate to each business.
- **FR-CAT-04 (Derived):** Preserve the product/unit/price information used by historical purchases and sales when current catalog information changes.
- **FR-CAT-05 (TBD):** Define required fields, unique identifiers, duplicate handling, category rules, starting-price workflow, price-change authority, and whether products may have multiple barcodes or sale units.
- **FR-CAT-06 (TBD):** Define the supported packaging conversion model and how stock is counted when a product is bought in one package size and sold in another.
- **FR-CAT-07 (Overview):** Allow authorized users to create the initial product catalog directly in the new application; no pre-existing product file or customer database shall be assumed.

### 4.3 Suppliers, purchases, and receiving

- **FR-PUR-01 (Overview):** Add and edit supplier information.
- **FR-PUR-02 (Overview):** Record purchases with products, quantities, costs, and relevant batch/expiry details.
- **FR-PUR-03 (Overview):** Update available stock after a confirmed purchase record.
- **FR-PUR-04 (Derived):** Keep purchase records and related stock increases traceable to a user and source transaction.
- **FR-PUR-05 (TBD):** Define draft, ordered, partially received, received, and cancelled purchase states; when stock becomes available; and how corrections or supplier returns are recorded.
- **FR-PUR-06 (TBD):** Define whether supplier payments, balances, partial payments, or accounts payable are in scope. The overview requires purchase records but does not define settlement tracking.

### 4.4 Inventory and stock control

- **FR-INV-01 (Overview):** Track available quantities, receipts, sales, adjustments, and stock movement history.
- **FR-INV-02 (Overview):** Require a traceable transaction or adjustment for every stock quantity change.
- **FR-INV-03 (Overview):** Provide low-stock alerts and inventory reports.
- **FR-INV-04 (Derived):** Prevent a sale from reducing available stock below the allowed quantity; policy for negative stock is TBD and must be explicitly confirmed.
- **FR-INV-05 (TBD):** Define the authoritative quantity calculation, opening-stock confirmation and reconciliation process, adjustment reasons, approval rules, and treatment of damaged, missing, quarantined, or expired stock. The capability to enter opening stock is required; its detailed workflow is TBD.
- **FR-INV-06 (TBD):** Define whether quantities are displayed in base units, sellable packages, or both, and how fractional quantities and rounding are handled.

### 4.5 Batch and expiry management

- **FR-BAT-01 (Overview):** Drug Store edition shall record batches, batch quantities, manufacture dates where applicable, and expiry dates.
- **FR-BAT-02 (Overview):** Drug Store edition shall alert on expired and near-expiry stock and shall prevent sale of expired stock.
- **FR-BAT-03 (Overview):** Drug Store stock deduction shall support FEFO where appropriate.
- **FR-BAT-04 (Overview):** Agro-Chemicals edition shall support batch and expiry information where applicable.
- **FR-BAT-05 (Derived):** Stock received, sold, returned, or adjusted for batch-tracked products must remain attributable to the relevant batch.
- **FR-BAT-06 (TBD):** Define which products require batch tracking; whether expiry is mandatory; the near-expiry warning horizon; whether stock is sellable on its expiry date; manual batch selection/override rights; and how batchless opening stock is represented.

### 4.6 Point of sale and sales

- **FR-POS-01 (Overview):** Provide fast product search and support USB barcode scanners that behave as keyboard input devices.
- **FR-POS-02 (Overview):** Support adding products to a cart, changing quantities, removing lines, and calculating totals.
- **FR-POS-03 (Overview):** Support discounts where authorized.
- **FR-POS-04 (Overview):** Complete sales, produce/print receipts, show sales history, and reprint receipts.
- **FR-POS-05 (Overview):** Provide a transaction number, date, purchased items, quantities, prices, and payment method on the receipt.
- **FR-POS-06 (Decided 2026-11-16):** Record payment method. Only Cash and Mobile Money (MoMo) are accepted. Cash records the amount received and change. MoMo is recorded only after the owner manually confirms the payment arrived; it is never marked paid automatically. Card and Other are not accepted for new sales; any existing record that carries them is kept unchanged and labelled as no longer accepted. No payment gateway (for example Paystack) is integrated.
- **FR-POS-07 (Derived):** A completed sale must save sale details, payment records, and inventory deductions together, or save none of them.
- **FR-POS-08 (Derived):** Repeating a checkout request after a timeout or uncertain response must not silently create a duplicate sale.
- **FR-POS-09 (TBD):** Define split tender, partial payment, credit sales, suspended carts, receipt number format, sale voids, and what may be changed after checkout.
- **FR-POS-10 (TBD):** Define discount types, maximums, whether discounts apply per line or whole sale, who can authorize/override them, and audit requirements.

### 4.7 Returns, refunds, and corrections

- **FR-RET-01 (TBD):** The overview does not define returns or refunds. The owner must decide whether they are in scope and specify eligibility, approval, restocking, batch attribution, partial returns, refund method, and receipt/audit behavior.
- **FR-RET-02 (Derived if approved):** A return/refund must be linked to the original sale, preserve its history, and record any stock change as a traceable movement. It must not rewrite the original completed sale.

### 4.8 Expenses and financial reporting

- **FR-FIN-01 (Overview):** Record expenses with category, description, amount, and date; view expense history and expense reports.
- **FR-FIN-02 (Overview):** Provide daily, weekly, and monthly sales reports; sales history; product sales; inventory; low-stock; expiry; purchase; expense; gross-profit; and estimated-operating-profit reports.
- **FR-FIN-03 (Overview):** Show dashboard indicators including today's sales, sales count, expenses, gross profit, estimated operating profit, low stock, near expiry where relevant, recent transactions, and inventory summary.
- **FR-FIN-04 (Overview):** Distinguish revenue, COGS, gross profit, and operating expenses; do not calculate profit using revenue alone.
- **FR-FIN-05 (Derived):** Report totals must be calculated from persisted business records and reconcile to the underlying sales, purchase/cost, return, and expense records.
- **FR-FIN-06 (TBD):** Define the COGS valuation method, handling of purchase discounts and returns, discount/refund treatment in net revenue, exact operating-profit formula, tax treatment, rounding, date boundary/time zone, and report access by role.
- **FR-FIN-07 (TBD):** Define report filters, printing/export formats, and retention requirements.

### 4.9 Business-specific requirements

**Drug Store edition**

- **FR-DRUG-01 (Overview):** Support medicine and healthcare products, medicine categories, product details, dosage strength, and pack sizes.
- **FR-DRUG-02 (Overview):** Support batch number, manufacture date where applicable, expiry date, batch-level stock, near-expiry/expired alerts, and FEFO deduction where appropriate.
- **FR-DRUG-03 (Overview):** Prevent sale of expired stock.
- **FR-DRUG-04 (Overview):** Display an appropriate statement that the application is not a substitute for applicable Ghana FDA, Pharmacy Council, or professional dispensing requirements.

**Agro-Chemicals edition**

- **FR-AGRO-01 (Overview):** Support herbicides, pesticides, insecticides, fertilizers, seeds, and other agricultural products.
- **FR-AGRO-02 (Overview):** Support product categories, brands/manufacturers, descriptions, codes/barcodes, and multiple packaging sizes.
- **FR-AGRO-03 (Overview):** Support configurable units such as ml, litres, grams, kilograms, bags, and other units.
- **FR-AGRO-04 (Overview):** Keep stock quantities and selling prices unambiguous across different product packaging sizes.
- **FR-AGRO-05 (Overview):** Support batches and expiry dates where applicable.
- **FR-AGRO-06 (TBD):** Define how the owner designates expiry/batch-controlled products and any product-specific handling or sale restrictions.

### 4.10 Backup and restore

- **FR-BR-01 (Overview):** Provide automatic daily and manual database backups, backup history/status, and backup-failure notification.
- **FR-BR-02 (Overview):** Support backups to an external USB drive.
- **FR-BR-03 (Overview):** Verify a backup before reporting success.
- **FR-BR-04 (Overview):** If a scheduled backup was missed while the computer was off, attempt it when the application or computer starts again.
- **FR-BR-05 (Overview):** Require owner authorization and confirmation to restore; preserve a backup of the current database before restoring another backup.
- **FR-BR-06 (Derived):** A failed backup or restore must be reported as failed/unknown, not as successful; errors must be visible to the owner.
- **FR-BR-07 (TBD):** Define backup schedule/time, retention, destination defaults, removable-drive behavior, encryption/key recovery, verification standard, restore failure recovery, and whether backups must run while the UI is closed.

### 4.11 Hardware and user interface

- **FR-HW-01 (Overview):** Support USB keyboard-wedge barcode scanners for rapid product lookup/cart addition.
- **FR-HW-02 (Overview):** Support thermal receipt printing, reprinting, and configurable receipt layout including business identity/contact information.
- **FR-HW-03 (TBD):** Confirm printer make/model, interface, paper width, cash drawer need, barcode scanner model, and supported Windows printer driver.
- **FR-UI-01 (Overview):** Provide a clean, professional, light-themed desktop interface with clear navigation, readable tables, useful status indicators, validation messages, and an efficient POS workflow.
- **FR-UI-02 (Overview):** Avoid clutter, unnecessary gradients/animations, decorative emojis, and unnecessarily complicated navigation.
- **FR-UI-03 (Derived):** A printer failure after checkout must not lose or duplicate the completed sale; the receipt must remain available for retry/reprint.

## 5. Shared and Edition-Specific Scope

The detailed classification, MVP priority, and optional features are in [FEATURE_MATRIX.md](FEATURE_MATRIX.md). Shared features include identity/permissions, product and supplier records, purchases, POS, recorded payments, inventory movements, expenses, reports, dashboard, audit, backup/restore, and local desktop operation. Drug Store-specific requirements include medicine attributes and strict expired-stock prevention. Agro-Chemicals-specific requirements include agricultural categories and configurable package/unit handling.

## 6. Non-Functional Requirements

- **NFR-01 Availability/offline:** Normal sales and inventory operations shall not require internet access.
- **NFR-02 Data isolation:** Each installation shall have its own users, credentials, settings, data, and backup/restore process; no inter-business communication is in scope.
- **NFR-03 Integrity:** Critical operations shall be all-or-nothing. Stock shall not change without a traceable business transaction or adjustment.
- **NFR-04 Security:** Use secure password hashing, backend authorization, input validation, safe ORM access, protected local API configuration, Electron context isolation, disabled renderer Node integration, restricted preload/IPC, and non-privileged frontend access to the database.
- **NFR-05 Privacy:** Do not expose database administrator credentials, database passwords, or privileged backend operations to the frontend. Error messages must not disclose secrets or unnecessary sensitive information.
- **NFR-06 Maintainability:** Use the shared codebase without duplicating business logic unnecessarily; use modular code, strict TypeScript, meaningful tests, centralized error handling, structured logging, and documented technical decisions.
- **NFR-07 Upgrade safety:** Application updates must not delete or overwrite business data. Keep data/backups outside the application install directory and apply migrations without silently replacing data.
- **NFR-08 Usability:** Users must be able to launch using a desktop shortcut without starting a terminal, VS Code, MySQL Workbench, or backend manually. The application must be beginner-friendly for users transitioning from manual records, with clear task flows, straightforward navigation, useful validation messages, and simple operational instructions.
- **NFR-09 Performance/capacity (TBD):** Catalog size, transaction volume, hardware profile, and acceptable response times are not specified and require confirmation before measurable performance acceptance targets are set.
- **NFR-10 Recovery:** Backup verification and restore must be tested on the target installation before handover.
- **NFR-11 Localization (TBD):** Confirm currency, timezone, date/time format, decimal/grouping separators, and language. Ghana and GHS are contextually indicated but are not fully specified in the overview.

## 7. Deployment and Maintenance Requirements

- **DEP-01 (Overview):** Produce a Windows desktop installer, subject to confirmation of operating system.
- **DEP-02 (Overview):** Installation must handle or guide MySQL service/database setup, migrations, backend configuration, initial owner creation, edition selection, and desktop shortcut creation.
- **DEP-03 (Overview):** The desktop application must start required local components without requiring a terminal.
- **DEP-04 (Overview):** Keep business database files and backups outside the application installation directory.
- **DEP-05 (Overview):** Upgrades must preserve data and must not silently overwrite it.
- **DEP-06 (TBD):** Confirm Windows versions, administrator rights, MySQL install/upgrade ownership, whether MySQL is installed by the application installer or pre-existing, service startup/recovery expectations, and who provides ongoing maintenance.
- **DEP-07 (Overview):** MySQL Workbench may be used for administration but is optional and is not required for daily business use.

## 8. Acceptance Conditions

The initial release is not accepted until the owner verifies, on both editions, that:

1. The correct edition installs on the intended computer, starts from a shortcut, and operates without internet; a first-time user can register products, enter and verify opening stock, and complete essential daily tasks using the provided guidance without relying on data migration.
4. Product registration, opening stock, purchase receiving, stock movement, and stock adjustment records reconcile to displayed quantities.
2. The two installations have separate data and accounts and cannot inadvertently display or modify each other's records.
3. Owner/cashier permissions are verified through both UI workflows and direct backend authorization tests.
4. Product, purchase receiving, stock movement, and stock adjustment records reconcile to displayed quantities.
5. Sales process correctly, record payment methods and receipts, and do not oversell or duplicate a transaction under failure/retry conditions.
6. Drug Store expired stock is unsellable and applicable stock follows the approved batch allocation rule.
7. Reports reconcile to approved definitions for sales, COGS, gross profit, expenses, and estimated operating profit.
8. A backup is verified before success is reported; a restore requires owner confirmation and preserves the pre-restore database.
9. Printing and reprinting work with the agreed printer, and printer failure does not invalidate a committed sale.
10. Upgrade and recovery tests preserve business data.

Specific numerical performance, report examples, roles, receipt/tax rules, and recovery targets remain TBD until the owner supplies the information in [OPEN_QUESTIONS.md](OPEN_QUESTIONS.md).

## 9. Approval Gate

This SRS is an initial requirements artifact only. The project owner must review and approve requirements, resolve priority questions, and explicitly approve any exclusions from the stated overview before architecture/database design or implementation proceeds. Budget allocation and delivery feasibility must be reviewed against the GH₵5,000 total constraint; this document does not promise that every requested feature fits that budget.