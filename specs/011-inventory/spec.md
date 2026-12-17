# SPEC 011 — Inventory and warehouse

## Boundary (FR-001)

Only approved movements affect balances. Validate the chronological quantity per warehouse, item and lot at approval or cancellation, including concurrent operations. A receipt already consumed cannot be cancelled if this leaves negative stock. Draft movements do not reserve stock. Reports use moving average per lot and only visible approved records. If the 10,000 record limit is exceeded, fail explicitly. Manual journal preparation requires a matching approved source and revalidation before posting.

## Records (FR-002)

| Module | Document | Required input |
| --- | --- | --- |
| inventory | Warehouse | code, name_vi, location |
| inventory | Item | code, description_vi, uom, kind |
| inventory | StockMovement | posting_date, direction, warehouse, item, quantity, unit_price, reference |

## Access and lifecycle (FR-003)

Enforce tenant, company, module and document permissions in the application service. For records with an approval workflow, the creator cannot approve and writes must use the current version. Keep the original history after cancellation.

## ERP 005 (FR-004)
Stock documents use public warehouse and item codes consistently across the ledger, stock API and valuation report. Reject a receipt past its stated expiry. For a named lot, reject approval if populated expiry dates disagree. A corrective cancellation is still subject to the chronological no-shortage rule. Do not infer an expiry for a missing field. Unstructured references are manual movements, ineligible for posting as orders.
