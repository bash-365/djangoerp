# Record to report

The [cycle runner](../../../verify/cycles.mjs) built a fresh demo company, signed in through the workspace, posted capital, converted confirmed demand through MRP, purchased and paid for components, produced and shipped five widgets, invoiced and collected from ACME, then saved the ledger and cash flow and regenerated cash flow. The [desktop and mobile scenario](../../../verify/cycles/record-to-report.yml) passed on 2027-01-01 for DJERP-004, DJERP-017 and DJERP-018. The [step log](report.json) records the assertions and viewports.

Run `node verify/cycles.mjs` after the [one-time setup](../../../README.md#record-the-four-business-cycles). The recorder creates a new password in memory and uses only its temporary local company. Two independent runs produced identical journal, stock and trial balance CSVs. The full video and transaction exports are generated locally.

| Desktop | Mobile | What to check |
| --- | --- | --- |
| [Sales postings](desktop-sales-postings.png) | [Sales postings](mobile-sales-postings.png) | The order links to balanced shipment and invoice entries. |
| [Saved reports](desktop-saved-reports.png) | [Saved reports](mobile-saved-reports.png) | Both cash reconciliation and the account ledger completed. |
| [Balance sheet](desktop-balance-sheet.png) | [Balance sheet](mobile-balance-sheet.png) | Cash 10,200 and inventory 700 equal assets of 10,900. |
| [Income statement](desktop-income-statement.png) | [Income statement](mobile-income-statement.png) | Sales 1,250 less cost of sales 350 leaves net income of 900. |

## Not covered

This exercises the development stack with SQLite and eager Celery. Supplier settlement is a manual journal linked by reference. There is no vendor bill, fiscal close, real bank transfer or external service in this scenario.
