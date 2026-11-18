# Feature Matrix and Scope Priorities

## Priority Definitions

- **Essential MVP:** Needed to satisfy the stated MVP priorities of accurate inventory, reliable sales, secure permissions, correct core financial reporting, local operation, or data protection. Omitting one requires explicit owner approval and a documented scope change.
- **Deferrable:** Requested or potentially useful, but may be delivered after core workflows if the owner explicitly approves the reduced first release. Deferral is not automatic.
- **Future / separately approved:** Not required for the initial offline version, or explicitly presented as optional. No budget or delivery commitment is implied.
- **Decision required:** Business policy is not yet defined; priority alone does not resolve it.

## Requirements Matrix

| Feature | Shared | Drug Store | Agro-Chemicals | Priority / decision |
| --- | --- | --- | --- | --- |
| Separate local desktop installation, users, settings, database, and backups per business | Yes | Edition config | Edition config | Essential MVP |
| Offline routine operation and desktop shortcut launch | Yes | Yes | Yes | Essential MVP |
| First-time setup from blank records; no existing POS/product/customer database migration | Yes | Yes | Yes | Essential MVP; no migration dependency |
| Guided setup, beginner-friendly navigation, validation, and simple operational instructions | Yes | Yes | Yes | Essential MVP |
| Owner/cashier login, restricted permissions enforced on backend | Yes | Yes | Yes | Essential MVP; cashier capabilities TBD |
| Products: name, description, code/barcode, category, price, status, stock view | Yes | Shared fields | Shared fields | Essential MVP; detailed fields TBD |
| Manual product registration and verified opening-stock entry | Yes | Yes | Yes | Essential MVP; opening-stock workflow and capture fields TBD |
| Product categories and supplier association | Yes | Medicine categories | Agricultural product categories | Essential MVP; initial category list TBD |
| Packaging, units, product identifiers, conversion-safe stock/pricing | Yes | Packs/strength combinations | ml, L, g, kg, bags, configurable units | Essential MVP; real product examples needed |
| Suppliers and purchase records | Yes | Yes | Yes | Out of scope for the initial release: left out of both editions by the owner (2026-11-17) |
| Stock receiving and traceable movement history | Yes | Batch-capable | Batch-capable | Essential MVP; receiving states TBD |
| Stock adjustments with reason/authorized user | Yes | Yes | Yes | Essential MVP; cashier/owner policy TBD |
| Barcode lookup via USB keyboard-wedge scanner | Yes | Yes | Yes | Essential MVP |
| POS cart, totals, checkout, recorded payments | Yes | Yes | Yes | Essential MVP; split tender/credit TBD |
| Cash and Mobile Money (MoMo) payment records only | Yes | Yes | Yes | Essential MVP; MoMo confirmed manually by the owner; no Card, no Other, no online processing (scope decision 2026-11-16) |
| Discounts | Yes | Yes | Yes | Essential capability requested; authorization/rules TBD |
| Sale receipt printing and reprint | Yes | Yes | Yes | Essential MVP; printer model/layout details TBD |
| Completed sale, sale items, payment, stock deduction are all-or-nothing | Yes | Yes | Yes | Essential MVP |
| Sale history and transaction references | Yes | Yes | Yes | Essential MVP; cashier visibility TBD |
| Batch/lot number and manufacture/expiry tracking | Optional by product policy | Required capability | Where applicable | Essential capability; per-product rule TBD |
| FEFO stock allocation | Shared mechanism where relevant | Specifically required where appropriate | Not explicitly required | Essential for applicable Drug Store items; exceptions TBD |
| Block sale of expired stock | Where expiry tracking applies | Required | Policy TBD | Essential Drug Store requirement |
| Near-expiry/expired stock alerts | Where expiry tracking applies | Required | Where applicable | Essential capability; alert horizon TBD |
| Low-stock alerts and inventory reports | Yes | Yes | Yes | Essential MVP |
| Expense records and expense history | Yes | Yes | Yes | Essential MVP; cashier access TBD |
| Dashboard and sales/purchase/expense/inventory reports | Yes | Yes | Yes | Essential core; details and report access TBD |
| Daily/weekly/monthly, product sales, expiry, gross/operating profit reports | Yes | Expiry applicable | Expiry applicable | Requested; essential reporting outcomes, export/format TBD |
| COGS, gross profit, operating profit distinction | Yes | Yes | Yes | Essential; cost method and formula details TBD |
| Manual backup, daily automatic backup, history/status, verified success | Yes | Separate database | Separate database | Essential data protection; schedule/retention TBD |
| External USB backup and missed-run recovery | Yes | Yes | Yes | Requested; essential protection outcome; implementation policy TBD |
| Owner-authorized restore with confirmation and pre-restore backup | Yes | Yes | Yes | Essential MVP |
| Audit records for important operations | Yes | Yes | Yes | Essential for financial/stock accountability |
| Thermal receipt printer integration | Yes | Yes | Yes | Essential MVP; model/width/connection TBD |
| Configurable payment methods and receipt layout | Yes | Yes | Yes | Basic support required; depth can be phased with approval |
| Camera-based barcode scanning | Optional | Optional | Optional | Future / separately approved; overview says consider if required |
| Advanced financial/accounting integrations or online payments | No for initial release | No | No | Future / out of scope initially |
| Cloud hosting or cross-business synchronization | No | No | No | Explicitly out of scope for initial release |
| Loyalty, payroll, multi-currency, advanced analytics | Not specified | Not specified | Not specified | Not in current scope; require separate request and budget review |

## Budget and Scope Control

The fixed GH₵5,000 budget covers both installations, but no effort estimate or supplier quote is provided. The listed MVP is already broad. The project owner must identify approved deferrals before implementation if cost or time is constrained. Do not silently remove data integrity, backend authorization, expired-stock prevention, correct financial definitions, or verified restore protection to meet a price target.

Neither business has a dedicated existing system or digital product/customer database. Manual initial product registration and opening-stock entry are baseline requirements, not data migration work. Optional spreadsheet-assisted entry requires separate approval and is not a prerequisite.

Potential deferrals requiring explicit agreement include report export/printing beyond required receipts, advanced filtering, extensive permission customization, advanced purchase settlement tracking, and camera scanning. Returns/refunds, tax/receipt compliance, and scheduled backup behavior remain policy decisions; they cannot be treated as excluded or included until answered.