# Engineering rules

- Read the relevant SPEC before implementation. SPEC describes required behavior and invariants, not implementation plans, CI instructions or task checklists.
- Modular monolith; native Rust runtime, Cargo workspace, pnpm workspace. Do not introduce Python as a server runtime or Tailwind as a UI dependency.
- Metadata is versioned. Generated forms are not an authorization boundary: enforce tenant, row, field and workflow permissions on the server.
- Use exact decimals for money; enforce balanced journals, immutable posted ledgers and reversal rather than mutation. Use transactions, optimistic concurrency, idempotency and durable outbox events for writes.
- Modules must call typed application services, not bypass invariants with direct SQL. Do not accept arbitrary SQL or unrestricted scripts from users.
- Use one command registry, module registry and Dockview workbench. Avoid duplicate page shells and duplicate tabs. Preserve explicit layout state and keyboard navigation.
- Frappe/ERPNext/HRMS are reference systems for behavior. Do not copy or mechanically translate upstream code without checking license obligations and recording provenance.
- No secrets, customer data or copied production databases in this public repository. Keep existing OpenVietGIS, Lotus and Finance AI independent.
- Verify the full assigned scope before reporting completion; distinguish implemented behavior, passing tests and unimplemented work.
