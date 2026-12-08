# OpenViet-ERP Production Deployment Guide

Deploy the complete ERP stack (PostgreSQL 17 with `NOBYPASSRLS` role, MinIO S3 object storage, Valkey 8, `ovf-erp-server` with auto-migration & background outbox worker, Caddy 2 SPA + SSE proxy, and optional Rauthy OIDC):

```sh
cp deploy/prod/.env.example deploy/prod/.env
# Replace all placeholder passwords and secrets in deploy/prod/.env
docker compose --env-file deploy/prod/.env -f deploy/prod/compose.yaml up -d --build
```

Verify health:

```sh
curl -fsS http://127.0.0.1:8089/api/health
```

For production deployments, remove `OVF_AUTH_SECRET` and configure `OVF_OIDC_JWKS_URL`, `OVF_OIDC_ISSUER`, and `OVF_OIDC_AUDIENCE`.
