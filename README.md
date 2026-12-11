# OpenViet-ERP

Enterprise ERP application suite (Accounting, HRM, Expense & Approval Runtime) built on top of [`OpenViet-Framework`](https://github.com/nguyentrieu210/OpenViet-Framework).

## Architecture

`OpenViet-ERP` pins `ovf-core`, `ovf-engine`, `ovf-plugins`, `ovf-server`, and `@openviet-framework/workbench` to release **`v1.2.1`** of `OpenViet-Framework` (inheriting Dynamic Report & Dashboard Builder, Visual Workflow Designer, Notification Center, Background Job Engine, Wasmtime Plugin Manager, Identity/App/Backup Admin, and strict Desktop CORS), and layers ERP business domains on top:

- `crates/accounting` (`ovf-accounting`): double-entry immutable General Ledger (`rust_decimal`, balanced journals, PostgreSQL immutability trigger on `ovf_acc.gl_entry`, authorized reversals, Cedar RBAC, PostgreSQL `FORCE ROW LEVEL SECURITY`, Trial Balance & Account Ledger JSON/CSV reports).
- `crates/enterprise` (`ovf-enterprise`): P0 approval runtime with GoRules ZEN decisions and optional Temporal worker. See [P0 runtime](docs/p0-runtime.md).
- `crates/erp-server` (`ovf-erp-server`): Axum server composing `ovf-server`'s framework router (`/api/openapi.json`, `/api/custom-doctypes`, `/api/docs/*`, `/api/plugins/*`) with `/api/accounting/*` endpoints and ERP manifests (`modules/erp-core/app.json`, `modules/hrm/app.json`).
- `modules/erp-core/app.json` & `modules/hrm/app.json`: declarative ERP DocTypes (`Department`, `Employee`, `ExpenseClaim`, `LeaveRequest`, `AttendanceLog`).
- `apps/web` (`@openviet-erp/web`): thin ERP shell mounting `AccountingPanel` into `@openviet-framework/workbench`'s extensible `WorkbenchApp` (zero duplicated workbench code).

## Local development

```sh
cargo test --workspace
cargo run -p ovf-erp-server
corepack pnpm install
corepack pnpm dev
```

See [docs/local-dev.md](docs/local-dev.md) for PostgreSQL 17 RLS, OIDC JWKS, and Temporal setup.

## Specifications

See [GIS survey expense references](docs/gis-expense-reference.md) for the optional pilot that links a saved ExpenseClaim to a mapped OpenVietGIS project.

See [specs/README.md](specs/README.md) for ERP domain specifications ([SPEC 010](specs/010-accounting-and-finance/spec.md), [SPEC 021](specs/021-p0-enterprise-runtime/spec.md)). Core framework specifications (SPEC 001–009, 019, 022) live in `OpenViet-Framework`.

