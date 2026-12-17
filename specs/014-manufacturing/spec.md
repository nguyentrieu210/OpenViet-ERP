# SPEC 014 — Manufacturing

## Boundary (FR-001)

A material requirement references two distinct stock items with strictly positive consumption. The product and component pair is unique. A work order has positive planned quantity and a warehouse. A production receipt refers to a work order and records positive accepted output and non-negative rejected output. Approval is independent of inventory and accounting. No automatic material issue or production costing is implied.

## Records (FR-002)

| Module | Document | Required input |
| --- | --- | --- |
| manufacturing | MaterialRequirement | product, material, consumption |
| manufacturing | WorkOrder | item, warehouse, due_date, planned |
| manufacturing | ProductionReceipt | work_order, posting_date, output_qty, reject_qty |

## Access and lifecycle (FR-003)

Enforce tenant, company, module and document permissions in the application service. For records with an approval workflow, the creator cannot approve and writes must use the current version. Keep the original history after cancellation.

## ERP 005 (FR-004)
Check component and finished product identities using resolved active records. The same pair cannot appear twice via aliases. Production receipts may be drafted before approval of the work order. Approval requires a submitted parent and cumulative accepted output at or below the planned quantity. Rejects do not count toward accepted output. Cancel approved receipts before cancelling the order.
