# OpenViet-ERP

ERP services for accounting, people, digital office, operations and GIS survey expenses, built on [`OpenViet-Framework`](https://github.com/nguyentrieu210/OpenViet-Framework). See [application selection and direct links](docs/business-apps.md) and the [Văn phòng số guide](docs/digital-office.md).

[Bản đồ mã nguồn ERP](docs/ban-do-ma-nguon.md) · [13 phân hệ](docs/business-apps.md) · [Ký tay nội bộ](docs/internal-signing.md)

## Architecture

See [local Framework, GIS and ERP verification](docs/qa-framework-gis.md) for building the pinned sources and testing the survey-to-ledger workflow on isolated databases.

`OpenViet-ERP` pins `ovf-core`, `ovf-engine`, `ovf-plugins`, and `ovf-server` to Framework **1.3.0** at commit `f71f0769ca7029e63f086601f1120b87d5cb8604`. See the [Framework upgrade and Rauthy operations guide](./docs/framework13-rauthy-upgrade.md).

- `crates/accounting` (`ovf-accounting`): double-entry immutable General Ledger (`rust_decimal`, balanced journals, PostgreSQL immutability trigger on `ovf_acc.gl_entry`, authorized reversals, Cedar RBAC, PostgreSQL `FORCE ROW LEVEL SECURITY`, Trial Balance & Account Ledger JSON/CSV reports).
- `crates/enterprise` (`ovf-enterprise`): P0 approval runtime with GoRules ZEN decisions and optional Temporal worker. See [P0 runtime](docs/p0-runtime.md).
- `crates/erp-server` composes document manifests from `modules/`, mounts enabled accounting and GIS routes, and serves the resolved app list at `GET /api/erp/apps`.
- [Framework web](https://github.com/nguyentrieu210/OpenViet-Framework/tree/f71f0769ca7029e63f086601f1120b87d5cb8604/apps/web/src/erp) owns the six default and seven optional business workspaces, branding and Workbench. The `frameworkWeb` commit in `package.json` selects the frontend independently of the Rust libraries. The build wrapper requires Git, Node.js and Corepack and produces only generated files under `apps/web/dist`.

See [company access and migration notes](docs/company-access.md) before enabling multiple companies.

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

