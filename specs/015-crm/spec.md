# SPEC 015 — CRM and projects

## Boundary (FR-001)

An opportunity and each contact log reference an existing customer. A sales order can use the same customer. Activity stage and communication channel must be selected from the configured values. General project management is reserved for a later specification. Survey project expenses use the separate GIS integration contract.

## Records (FR-002)

| Module | Document | Required input |
| --- | --- | --- |
| crm | Customer | code, customer_name |
| crm | Opportunity | subject, customer, stage, estimate, next_contact |
| crm | ContactLog | customer, contact_date, channel, summary |

## Access and lifecycle (FR-003)

Enforce tenant, company, module and document permissions in the application service. For records with an approval workflow, the creator cannot approve and writes must use the current version. Keep the original history after cancellation.

## ERP 005 (FR-004)
From the customer record, create an opportunity or contact with the customer prefilled and locked. Preserve separate drafts per target, customer, version, actor and tenant. Re-read the source before saving. Permission and channel checks remain server-side.
