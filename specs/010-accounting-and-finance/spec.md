# SPEC 010 — Accounting and finance

## Purpose

`ovf-accounting` implements a double-entry general ledger isolated behind typed application services, enforcing exact decimal monetary arithmetic, balanced journals, immutable posted ledgers, and authorized reversals rather than mutation.

## Company hierarchy and internal consolidation (FR-001)

A tenant may contain several company ledgers. Authorized users select a ledger only when more than one exists. Existing codes stay intact. Only accounting administrators may edit the acyclic parent tree. A parent can report its whole current subtree once per company, for a single currency. Each included entity requires report access. A period worksheet contains balanced manual eliminations with reasons, revision checks and a membership snapshot. A scope change requires review. Worksheets never post into a legal entity or produce closing instructions. This internal report does not automatically value acquisitions, allocate minority interests, translate currencies or reconstruct historical ownership.

## Tenant, company, and chart of accounts (FR-002)

- Every accounting record carries both `tenant_id` (isolation boundary) and `company_code` (legal/accounting entity within the tenant).
- `Account` defines `(tenant_id, company_code, code, name, account_type, currency, is_active)` with `account_type` in `asset | liability | equity | income | expense | closing`. Account codes are unique per `(tenant_id, company_code)`.

## Period reports and closing (FR-003)

- The closing class is reserved for account 911. Existing accounts are never reclassified automatically.
- The financial report reads posted ledger lines only, for one company, currency and inclusive date range. Income and expense activity excludes closing journals and their reversals. Balances include all postings through the end date.
- The suggested closing journal clears supported outstanding income and expense balances through 911 and transfers the difference to 4212. Unresolved production costs, unknown accounts, nonzero opening results or incompatible target accounts require review. A preview does not post or lock a period.
- Posting a 911 journal checks its complete ordered proposal again against the current ledger in the posting transaction. A stale or duplicate closing must not post. Reversals use the normal immutable reversal flow.

## Journal entries and ledger invariants (FR-004)

- Journal amounts must fit numeric(20,4) before summation, without rounding input to fit. Monetary quantities use exact `rust_decimal::Decimal` strings (never binary floating-point). Each line declares non-negative `debit` and `credit` where exactly one side is strictly positive (`> 0`) and the other is `0`.
- A `JournalEntry` requires at least 2 lines, valid ISO `posting_date` (`YYYY-MM-DD`), explicit `currency` matching all referenced active accounts in the same `(tenant_id, company_code)`, and balanced totals: `sum(debit) == sum(credit) > 0`.
- Entries start as `draft` (`version = 1`) with optional `idempotency_key` scoped to `(tenant_id, company_code)`.
- Draft creation and reversal share the same key space. Keys are trimmed, blank keys are absent and nonblank keys have at most 200 characters. Matching draft requests, including concurrent retries, return one journal with its current status. A match requires the same creator, posting date, currency, memo and ordered lines after normalization. Reusing a key with different input or for a different operation returns a conflict. Rejected writes do not reserve keys.
- **Posting (`post_journal`)**: requires optimistic `expected_version`, re-validates balance and active accounts, atomically allocates a monotonic `entry_no` (`JE-YYYY-####`), transitions `draft -> posted`, inserts immutable `ovf_acc.gl_entry` ledger rows, and writes a transactional outbox event (`accounting.journal_posted`).
- **Immutability**: Once posted, a journal entry and its `gl_entry` rows cannot be updated or deleted. PostgreSQL enforces this via `BEFORE UPDATE OR DELETE` triggers on `ovf_acc.gl_entry` in addition to application-service checks.
- **Reversal (`reverse_journal`)**: corrections on a `posted` entry require `reversal_date`, non-blank `reason`, and `expected_version`; atomically creates and posts an offsetting reversal entry swapping `debit <-> credit` on every line, links `reverses_id` / `reversed_by_id`, transitions the original entry `posted -> reversed`, appends offsetting immutable `gl_entry` rows, and writes an outbox event (`accounting.journal_reversed`). A reversed entry cannot be reversed a second time.

## Authorization and storage (FR-005)

- All accounting tables (`ovf_acc.account`, `ovf_acc.journal_entry`, `ovf_acc.journal_line`, `ovf_acc.gl_entry`, `ovf_acc.naming_counter`, `ovf_acc.outbox`) enforce `ENABLE + FORCE ROW LEVEL SECURITY` by `app.tenant_id`.
- Cedar policy (`crates/accounting/policies/accounting.cedar`) is deny-by-default: `viewer` (`read`, `list`, `report`), `editor` (`read`, `list`, `report`, `create_draft`), `approver` (`read`, `list`, `report`, `post`, `reverse`), `admin` (all actions including `manage_accounts`). Cross-tenant access is unconditionally forbidden.

## Related employee expense requests (FR-006)
An employee request uses whole positive VND. Quantity is a positive integer. Each row carries a line total, not a unit price. The header must equal the exact sum of the rows before entering approval routing. Rejected input must not reserve a submission key. This is separate from posting an accounting journal and from the SPEC 021 reference runtime.

## Interrupted manual journal writes (039) (FR-007)

A manual draft retry uses the original key and ordered lines. A new intentional draft receives its own key. The ledger does not assume that a lost receipt authorizes a second posting or reversal. GET /api/accounting/journals/{id}?company=CODE retrieves a single entry independently of the latest 100 entries, requiring the authenticated tenant and current company read access. Never cache that response. Reconcile the original and offset by their reciprocal identifiers. Posted lines stay immutable.
