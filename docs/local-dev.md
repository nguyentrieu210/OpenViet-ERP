# OpenViet-ERP Local Development Guide

## 1. Ephemeral dev mode (Memory store)

```sh
export OVF_AUTH_SECRET="replace-with-a-local-random-32-byte-secret"
export OVF_DEV_MEMORY_STORE=1

cargo run -p ovf-erp-server
corepack pnpm install
corepack pnpm dev
```

API: http://127.0.0.1:8080 ; Web: http://127.0.0.1:5173.

## 2. PostgreSQL 17 with Row-Level Security & Temporal

Start the local ERP dev stack (PostgreSQL `127.0.0.1:55432`, Valkey `127.0.0.1:56379`, Temporal `127.0.0.1:7233`):

```sh
POSTGRES_ADMIN_PASSWORD="<local-password>" docker compose -f deploy/dev/compose.yaml up -d
```

Create a non-superuser `NOBYPASSRLS` application role:

```sql
CREATE ROLE ovf_app LOGIN PASSWORD '<local-app-password>' NOSUPERUSER NOBYPASSRLS;
GRANT CREATE ON DATABASE openviet_framework TO ovf_app;
GRANT USAGE, CREATE ON SCHEMA public TO ovf_app;
```

Run live PostgreSQL Accounting RLS tests and start the server:

```sh
export DATABASE_URL="postgres://ovf_app:<local-app-password>@127.0.0.1:55432/openviet_framework"
export OVF_AUTH_SECRET="replace-with-a-local-random-32-byte-secret"

cargo test -p ovf-accounting --test postgres_rls -- --ignored
cargo run -p ovf-erp-server
```

## 3. Production OIDC (Rauthy RS256 JWKS)

```sh
export OVF_OIDC_JWKS_URL="https://auth.example.com/auth/v1/oidc/certs"
export OVF_OIDC_ISSUER="https://auth.example.com/auth/v1/"
export OVF_OIDC_AUDIENCE="openviet-erp"
export OVF_OIDC_CLIENT_ID="openviet-erp"
export OVF_OIDC_AUTHORIZE_URL="https://auth.example.com/auth/v1/oidc/authorize"
export OVF_OIDC_TOKEN_URL="https://auth.example.com/auth/v1/oidc/token"
export OVF_OIDC_SCOPES="openid profile email ovf_tenant"
export DATABASE_URL="postgres://ovf_app:<password>@127.0.0.1:55432/openviet_framework"

cargo run -p ovf-erp-server
```

