# OpenViet-ERP

Enterprise ERP suite built on [`OpenViet-Framework`](https://github.com/nguyentrieu210/OpenViet-Framework). See [application selection and direct links](docs/business-apps.md) and the [Văn phòng số guide](docs/digital-office.md).

## Architecture

`OpenViet-ERP` pins `ovf-core`, `ovf-engine`, `ovf-plugins`, `ovf-server`, and `@openviet-framework/workbench` to Framework **1.3.0** at commit `f2f7572fb2c0b8631707aadf2bae00094001d294`. See the [Framework upgrade and Rauthy operations guide](./docs/framework13-rauthy-upgrade.md).

- `crates/accounting` (`ovf-accounting`): double-entry immutable General Ledger (`rust_decimal`, balanced journals, PostgreSQL immutability trigger on `ovf_acc.gl_entry`, authorized reversals, Cedar RBAC, PostgreSQL `FORCE ROW LEVEL SECURITY`, Trial Balance & Account Ledger JSON/CSV reports).
- `crates/enterprise` (`ovf-enterprise`): P0 approval runtime with GoRules ZEN decisions and optional Temporal worker. See [P0 runtime](docs/p0-runtime.md).
- `crates/erp-server` composes document manifests from `modules/`, mounts enabled accounting and GIS routes, and serves the resolved app list at `GET /api/erp/apps`.
- `apps/web/src/business/` contains six business apps with a shared command registry, identity and Dockview Workbench.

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

