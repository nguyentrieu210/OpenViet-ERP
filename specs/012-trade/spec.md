# SPEC 012 — Procurement and selling

## Boundary (FR-001)

A supplier or customer and a stock item are required. An order covers a single item in one warehouse. Amount equals positive quantity times unit price. A quotation can precede a sales order. Delivery and receipt require separate stock documents. Accounting must reject a mismatched or over-delivered order during journal preparation. Orders do not imply payment or receipt.

## Records (FR-002)

| Module | Document | Required input |
| --- | --- | --- |
| purchasing | Supplier | code, supplier_name, contact |
| purchasing | PurchaseOrder | supplier, item, warehouse, delivery_date, quantity, unit_price |
| sales | Quotation | customer, item, valid_until, quantity, unit_price |
| sales | SalesOrder | customer, item, warehouse, delivery_date, quantity, unit_price |

## Access and lifecycle (FR-003)

Enforce tenant, company, module and document permissions in the application service. For records with an approval workflow, the creator cannot approve and writes must use the current version. Keep the original history after cancellation.

## ERP 005 (FR-004)
A linked sales order must match the quotation's customer, item and exact unit price. Its quantity cannot exceed the quoted quantity. A draft may reference a draft quotation. Approval requires an approved quotation. Separate orders are allowed. The quotation is not an aggregate reservation. For numbered PO and SO movement references use the full issued number, correct direction, item, warehouse and exact price. Require an approved order and enforce its cumulative quantity on stock approval even with concurrent requests. Reverse the dependent approved movement before cancelling its source. An approved sale also protects its quotation.
