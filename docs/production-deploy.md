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

For production deployments, remove `OVF_AUTH_SECRET` and configure the issuer, audience, JWKS and browser PKCE options in the [Framework 1.3 and Rauthy guide](./framework13-rauthy-upgrade.md).

The ERP document and accounting stores use the Framework production configuration check. Production rejects an in-memory document store, development JWTs without the explicit staging override, and an in-memory blob store with PostgreSQL. One `OVF_RATE_LIMIT_PER_MIN` quota applies across Framework document APIs and ERP extension routes. The health route remains available for probes.

## Database recovery drill

Use a trusted backup and an isolated PostgreSQL target. Run both scripts with PostgreSQL client tools matching the server version. Recover MinIO files from the corresponding object-storage backup.

Set `DATABASE_URL` to the target administrative connection. Before restoring, provision the ERP application role with `LOGIN NOSUPERUSER NOBYPASSRLS`, grant it `CREATE` on the target database and `USAGE, CREATE` on `public`, and give the restore connection permission to assume it. The default is `ovf_app`. Set `OVF_RESTORE_APP_ROLE` when the target uses another role. Prefer an empty target. When replacing ERP schemas on an existing target, stop the application and make sure the application role owns the objects being replaced.

```sh
sh deploy/prod/restore.sh /path/to/erp-backup.dump
```

Keep the matching `.dump.sha256` beside the archive. The restore needs temporary disk space for the archive and generated SQL. It recreates objects under the application role and commits only after verifying the core ERP tables, forced row-level security, tenant policies, and ledger and audit immutability triggers.
