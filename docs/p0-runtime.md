# P0 development runtime

Native dependencies: SQLx/PostgreSQL, rust_decimal, Cedar Policy, GoRules ZEN, optional Temporal Rust SDK. All rule and actor values are synthetic; the approval threshold is a demonstration, not a real business policy.

## Build prerequisites

The Temporal feature uses Protocol Buffers code generation. Install `protoc` and expose it on PATH or set `PROTOC` to its absolute executable path and `PROTOC_INCLUDE` to the matching include directory. The local Windows verification uses the official Protobuf v36.2 distribution. Keep tools and environment overrides outside Git.

```sh
cargo check --locked -p ovf-enterprise --all-features --all-targets
cargo build --locked -p ovf-enterprise --features temporal --bin erp-p0-workflow
```

## Local use (isolated database)
Start the development PostgreSQL and Temporal services using deploy/dev/compose.yaml, providing POSTGRES_ADMIN_PASSWORD in the shell. In the dedicated database create a non-superuser NOBYPASSRLS login with a locally generated password and grant it CREATE on the openviet_framework database (development migration owner). Set DATABASE_URL to that role, not postgres. No real secrets belong in Git. Production needs separate migration/operation roles and append-only audit grants.

Set ERP_P0_DEMO=1 for local CLI use only. Run:
```sh
cargo run -p ovf-enterprise --bin demo -- migrate
cargo run -p ovf-enterprise --bin demo -- submit 11111111-1111-4111-8111-111111111111 22222222-2222-4222-8222-222222222222 10000000
cargo run -p ovf-enterprise --features temporal --bin erp-p0-workflow -- worker
cargo run -p ovf-enterprise --features temporal --bin erp-p0-workflow -- dispatch 11111111-1111-4111-8111-111111111111
cargo run -p ovf-enterprise --bin demo -- approve 11111111-1111-4111-8111-111111111111 22222222-2222-4222-8222-222222222222 1 director
```
Worker and dispatch run in separate terminals. The worker observes the final state at the next durable timer. Dispatch is a one-shot drain, not a production scheduler. Never expose demo identities to HTTP. The existing Axum server still exposes metadata only. Do not point this demonstration at an existing production database.

References: https://docs.cedarpolicy.com/auth/authorization.html ; https://gorules.io/open-source/rust-rules-engine ; https://docs.temporal.io/develop/rust/workers/worker-process ; https://docs.temporal.io/develop/rust/workflows/basics .
