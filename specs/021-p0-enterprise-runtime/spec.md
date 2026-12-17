# SPEC 021 — P0 Enterprise runtime

## Boundary (FR-001)
The first vertical slice is an approval request denominated in VND. This is a development reference use case, not a complete procurement or financial ledger module. The public API remains read-only until trusted identity mapping is implemented.

## Data and transaction semantics (FR-002)
Each request belongs to exactly one tenant, identified by the composite tenant/request UUID. PostgreSQL is authoritative; SQLx parameterizes all queries. Row-level security denies access outside the transaction's tenant scope; application database roles cannot bypass RLS. A request ID is its idempotency key: identical submit retries return the existing document; mismatched requester or amount conflicts. Submission atomically persists request, audit and outbox. A terminal decision is immutable through the application service. Decisions use expected document version and record actor and audit entry in the same transaction. Repeated identical decisions return the prior result. No external event can change approval state.

## Money and routing (FR-003)
The example accepts positive whole VND amounts up to 1 trillion; decimal strings are parsed without binary floating-point or rounding fractional input to an integer. The versioned JDM rule assigns manager authority below 10 million VND and director authority at or above it. This threshold is sample configuration, not company policy. The selected rule version and authority are snapshotted on submission. A director may approve either tier; the requester cannot decide their own request. All unknown actions or rule failures deny or fail explicitly. The authorizer receives server-derived tenant and actor claims.

## Durable execution (FR-004)
The transactional outbox records one workflow start per request. Temporal workflow IDs are deterministic per tenant and request. The dispatcher records a successful start, retains pending records on errors, and does not create a second execution for a reused ID. A closed duplicate requires reconciliation. The workflow observes the committed decision via an activity and durable timer; polling is bounded to seven days. Timeout returns a pending outcome without deciding the request. Human decisions stay in PostgreSQL and pass Cedar. Temporal history is never the accounting source of truth.

## Deployment (FR-005)
Development infrastructure is isolated from existing ERP/GIS systems and binds to loopback. No production exposure or write API is permitted with demo identities. Production requires OIDC identity mapping, dedicated database runtime privileges, a secured Temporal namespace, monitoring, operational reconciliation and versioned approval rules.
