# Open Questions

## Status

These questions identify important business or operational decisions not answered by the project overview. No answer is assumed. To keep review manageable, answer **Group 1 first**; groups 2-5 can follow in order. A choice marked “recommendation” is a prompt for discussion, not a selected rule.

## Group 1: Sales, Returns, and Money (Blocking)

1. **Sales settlement:** Can a sale be fully paid only, or are split tender, partial payments, customer credit, and suspended/unpaid carts required? (Payment methods are decided: Cash and Mobile Money only, 2026-11-16.) If credit sales are required, what minimum customer information must be recorded? No existing customer database is available.
2. **Returns/refunds:** Are returns and refunds required in the MVP? If yes, what is the return window/eligibility, may a sale be partially returned, who authorizes it, how is the refund paid, and when can returned goods re-enter stock? Must returned goods go back to their original batch?
3. **Voids/corrections:** Can a completed sale be voided or edited? Who may do so, what reason is required, and how should stock and payments be reversed? Should correction require owner authorization?
4. **Discounts:** Are discounts item-level, sale-level, or both? Are there maximum amounts/percentages? Which users may apply them, and is owner approval/password needed above a limit?
5. **Tax and receipts:** Are prices tax-inclusive or tax-exclusive? Which taxes/fields must be shown on receipts under the business's applicable Ghana requirements? What business name, address, contact, registration details, numbering format, and duplicate receipt notation are required?
6. **Profit/COGS:** Which cost method should the reports use? For batch-managed items, should COGS use the actual received cost for the deducted batch? How should supplier discounts, purchase costs that change, returns, sales discounts, and refunds affect cost and net revenue? Who will approve sample calculations?
7. **Operating profit:** Which expenses count in the estimate, and should it be defined simply as gross profit minus recorded expenses? Should taxes, owner withdrawals, or other non-operating items be excluded or shown separately?

## Group 2: Catalog, Purchasing, and Stock (Blocking)

8. **Product setup:** Manual product registration is required and there is no existing digital catalog to migrate. What fields are mandatory for products in each business? Can products have multiple barcodes, brands, categories, suppliers, or sale units? How should duplicate product codes be handled? Is optional spreadsheet-assisted/bulk entry needed for initial setup?
9. **Categories:** Which starting categories are needed for each business, and can the owner create, rename, deactivate, or nest categories?
10. **Packaging and units:** What are representative products and packages in each shop? For example, can stock bought by a case be sold by a bottle? Which unit conversions and fractional quantities must be supported? Can a product's package/conversion change after transactions exist?
11. **Purchase workflow:** Are purchases first recorded as orders, or only when goods arrive? Are partial deliveries, cancellations, supplier returns, purchase corrections, and supplier balances/payments required?
12. **Receiving rules:** What fields must be entered at receiving time (supplier invoice/reference, date, unit cost, quantity, batch, manufacture/expiry)? When should goods become available for sale?
13. **Opening stock and quantities:** Opening-stock entry is required because no digital inventory source exists. Should it be entered product-by-product or through a guided stocktake? Who verifies/signs off the opening balances? Which quantity, unit, cost, batch/expiry, and effective-date details are available and required? How should discrepancies, damaged/lost goods, transfers between packages, and write-offs be approved and recorded?
14. **Stock availability:** Should checkout ever allow negative stock or backorders? If not, should unavailable quantity block the whole sale or allow the cashier to reduce/remove that line?

## Group 3: Batches and Expiry (Blocking for Drug Store)

15. **Batch policy:** Which Drug Store products require batch and expiry tracking? Are batch numbers mandatory for every receipt? What should happen to initial stock without known batch details?
16. **Expiry behavior:** Is an item sellable through the printed expiry date or must it be blocked starting that date? How many days ahead should “near expiry” alerts begin? Should expired stock be automatically excluded from available stock or require a recorded quarantine/write-off?
17. **FEFO exceptions:** May an owner/cashier select a different eligible batch than FEFO? If yes, who can override, what reason is recorded, and should the override be visible in reports/audit?
18. **Agro-chemicals controls:** Which agro products have expiry/batch requirements, and are any categories subject to extra sale or storage restrictions that the system must record?

## Group 4: Users and Daily Operations

19. **Account model:** Is there one owner account per installation, or can there be multiple? Who creates the first owner account and recovers access if the owner forgets the password?
20. **Cashier permissions:** Can cashiers view their own sales history, all sales, or only receipts they printed? Can they record purchases, receive stock, record expenses, change prices, apply discounts, process returns, or perform stock adjustments?
21. **Shift accountability:** Is opening/closing a cashier shift, cash drawer reconciliation, cash paid-in/out, or end-of-day cash report required? Is more than one cashier expected to use the computer concurrently or share a Windows login?
22. **Sessions:** How quickly should an inactive session lock? Should users re-enter a password for refunds, overrides, or other sensitive actions?

## Group 5: Backups, Hardware, Installation, and Acceptance

23. **Backup schedule/retention:** At what time should daily backups run, how many days/versions should be retained, and should backups run when the main application is closed? What should happen if the computer was off at the scheduled time?
24. **Backup destination/security:** Should backup default to the computer, USB drive, or both? Is encryption required? Who holds any recovery key/password? What should happen if the USB drive is absent or full?
25. **Restore policy:** Who may authorize restoration, should a second confirmation or password be required, and what is the recovery procedure if restoring fails after the current database has been backed up?
26. **Hardware:** What are the barcode scanner and receipt printer make/model, connection, paper width, and driver? Is a cash drawer required? Are keyboard-wedge scanners sufficient, or is camera scanning a real MVP need?
27. **Deployment:** (Database part answered 2026-11-28: the app uses its own SQLite file; no MySQL is installed or managed. See DATABASE.md.) Which Windows versions and computer specifications are in use? Is administrator access available for installation? Should the installer install/manage MySQL or use an existing service? Who will maintain Windows/MySQL and provide support?
28. **Business settings:** Confirm each business's legal/display name and contact details, currency (GHS is suggested by the budget but not explicitly confirmed as the configured currency), timezone/date format, receipt language, and local tax/business identifiers.
29. **Scale and speed:** Approximate product count, expected daily sales/peak checkout volume, number of users, and acceptable response time for search and checkout?
30. **MVP acceptance and budget:** Which named requirements may be deferred, if any, to fit the fixed GH₵5,000 total budget? Who signs off each installation, provides test data, and confirms operational acceptance? No feature should be silently dropped to fit budget.

## Recommended Response Order

Please answer Group 1 first. It determines sale, refund, authorization, receipt, and profit rules. Then answer Groups 2 and 3 for stock correctness, Group 4 for access/workflow, and Group 5 for deployment and acceptance. “Not needed for MVP” is a valid answer where a feature is optional, provided it is recorded as deferred rather than left ambiguous.