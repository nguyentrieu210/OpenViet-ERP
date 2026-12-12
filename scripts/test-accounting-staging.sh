#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
scope="erp-staging-${GITHUB_RUN_ID:-local}-${GITHUB_RUN_ATTEMPT:-$$}"
pg="$scope-postgres"
api="$scope-api"
restored_api="$scope-restored"
rollback_api="$scope-rollback"
web="$scope-web"
guard="$scope-runtime-guard"
tenant_a=11111111-1111-4111-8111-111111111111
tenant_b=22222222-2222-4222-8222-222222222222
admin_password="$(openssl rand -hex 24)"
app_password="$(openssl rand -hex 24)"
export OVF_AUTH_SECRET="$(openssl rand -hex 32)"
export ERP_GIS_ORIGIN=https://gis.example.org
export ERP_GIS_PROJECTS='[{"tenant_id":"11111111-1111-4111-8111-111111111111","project":{"reference":{"version":1,"organization_id":"33333333-3333-4333-8333-333333333333","project_id":"44444444-4444-4444-8444-444444444444"},"label":"Survey pilot"}}]'

cleanup() {
  local status=$?
  if (( status != 0 )); then
    for container in "$api" "$restored_api" "$rollback_api" "$web" "$pg" "$guard"; do
      docker logs --tail 25 "$container" 2>/dev/null || true
    done
  fi
  docker rm -fv "$web" "$restored_api" "$rollback_api" "$api" "$pg" "$guard" >/dev/null 2>&1 || true
  docker network rm "$scope" >/dev/null 2>&1 || true
}
trap cleanup EXIT

docker network create "$scope" >/dev/null
docker run -d --name "$pg" --network "$scope" --network-alias postgres \
  -e POSTGRES_DB=openviet_erp -e "POSTGRES_PASSWORD=$admin_password" \
  -e "POSTGRES_APP_PASSWORD=$app_password" \
  --mount "type=bind,src=$PWD/deploy/prod/init-rls-role.sh,dst=/docker-entrypoint-initdb.d/01-role.sh,readonly" \
  --mount "type=bind,src=$PWD/deploy/prod,dst=/erp-ops,readonly" postgres:17 >/dev/null

for _ in {1..60}; do
  if docker exec "$pg" pg_isready -q -h 127.0.0.1 -U postgres -d openviet_erp; then break; fi
  sleep 1
done
docker exec "$pg" pg_isready -h 127.0.0.1 -U postgres -d openviet_erp

expect_rejected_runtime() {
  local diagnostic=$1
  shift
  docker run -d --name "$guard" --network "$scope" \
    -e OVF_ENV=production -e OVF_AUTH_SECRET \
    "$@" "${ERP_API_IMAGE:-erp-api:ci}" >/dev/null
  local result
  result="$(timeout 20s docker wait "$guard")"
  test "$result" != 0
  docker logs "$guard" 2>&1 | grep -F "$diagnostic"
  docker rm "$guard" >/dev/null
}
probe_dsn="postgres://ovf_app:$app_password@postgres:5432/openviet_erp"
expect_rejected_runtime 'HS256 dev tokens (OVF_AUTH_SECRET) are forbidden' \
  -e "DATABASE_URL=$probe_dsn"
expect_rejected_runtime 'OVF_DEV_MEMORY_STORE=1 is forbidden' \
  -e OVF_DEV_MEMORY_STORE=1 -e OVF_ALLOW_HS256_IN_PROD=1
expect_rejected_runtime 'MemoryBlobStore is forbidden' \
  -e "DATABASE_URL=$probe_dsn" -e OVF_BLOB_DIR= -e OVF_ALLOW_HS256_IN_PROD=1
echo 'PASS: ERP production runtime rejected all three disallowed development fallbacks'

start_api() {
  local name=$1 alias=$2 database=$3 migrate=$4
  local image=${5:-${ERP_API_IMAGE:-erp-api:ci}}
  docker run -d --name "$name" --network "$scope" --network-alias "$alias" \
    -p 127.0.0.1::8080 -e OVF_ENV=development -e OVF_AUTH_SECRET -e "OVF_AUTO_MIGRATE=$migrate" \
    -e ERP_GIS_ORIGIN -e ERP_GIS_PROJECTS \
    -e "DATABASE_URL=postgres://ovf_app:$app_password@postgres:5432/$database" "$image" >/dev/null
}

wait_for_http() {
  local url=$1
  for _ in {1..60}; do
    if curl -fsS "$url/api/health" >/dev/null 2>&1; then return; fi
    sleep 1
  done
  curl -fsS "$url/api/health" >/dev/null
}

start_api "$api" api openviet_erp 1 "${ERP_UPGRADE_FROM_IMAGE:-}"
docker run -d --name "$web" --network "$scope" -p 127.0.0.1::80 \
  -e OVF_SITE_ADDRESS=:80 "${ERP_WEB_IMAGE:-erp-web:ci}" >/dev/null
web_url="http://$(docker port "$web" 80/tcp)"
export OVF_STAGING_URL="$web_url"
wait_for_http "$OVF_STAGING_URL"
export OVF_TENANT_A_TOKEN="$(node scripts/mint-dev-jwt.mjs "$tenant_a" staging-admin admin 900)"
export OVF_TENANT_B_TOKEN="$(node scripts/mint-dev-jwt.mjs "$tenant_b" staging-other admin 900)"
export OVF_APPROVER_TOKEN="$(node scripts/mint-dev-jwt.mjs "$tenant_a" staging-approver approver 900)"
export ERP_GIS_VIEWER_TOKEN="$(node scripts/mint-dev-jwt.mjs "$tenant_a" staging-viewer viewer 900)"
node scripts/accounting-staging-uat.mjs seed
ERP_GIS_TEST_EXPENSE_ID="$(node scripts/gis-reference-staging-uat.mjs seed)"
export ERP_GIS_TEST_EXPENSE_ID

framework_migration() {
  docker exec "$pg" psql -X -v ON_ERROR_STOP=1 -qAt -U postgres -d "$1" \
    -c 'SELECT max(version) FROM public._sqlx_migrations WHERE version < 10000 AND success'
}

if [[ -n "${ERP_UPGRADE_FROM_IMAGE:-}" ]]; then
  test "$(framework_migration openviet_erp)" = 9
fi

source_dsn="postgresql://postgres@/openviet_erp"
restore_dsn="postgresql://postgres@/erp_restored"
incomplete_dsn="postgresql://postgres@/erp_incomplete"
docker exec -e "DATABASE_URL=$source_dsn" "$pg" sh /erp-ops/backup.sh /tmp/erp-staging-backup
docker exec "$pg" psql -X -v ON_ERROR_STOP=1 -U postgres -d postgres \
  -c 'CREATE DATABASE erp_restored' -c 'CREATE DATABASE erp_incomplete' -c 'CREATE DATABASE erp_rejected' \
  -c 'GRANT CREATE ON DATABASE erp_restored, erp_rejected TO ovf_app'
docker exec "$pg" psql -X -v ON_ERROR_STOP=1 -U postgres -d erp_restored \
  -c 'GRANT USAGE, CREATE ON SCHEMA public TO ovf_app'
docker exec "$pg" psql -X -v ON_ERROR_STOP=1 -U postgres -d erp_rejected \
  -c 'GRANT USAGE, CREATE ON SCHEMA public TO ovf_app'
docker exec "$pg" psql -X -v ON_ERROR_STOP=1 -U postgres -d erp_incomplete \
  -c 'CREATE SCHEMA ovf' -c 'CREATE SCHEMA ovf_acc' -c 'CREATE TABLE public.restore_probe (id integer)'
docker exec -e "DATABASE_URL=$incomplete_dsn" "$pg" sh /erp-ops/backup.sh /tmp/erp-incomplete-backup

docker exec -i -e "DATABASE_URL=$restore_dsn" "$pg" sh -s <<'RESTORE_TEST'
set -eu
set -- /tmp/erp-staging-backup/*.dump
archive=$1
set -- /tmp/erp-incomplete-backup/*.dump
incomplete=$1

expect_failure() {
  if sh /erp-ops/restore.sh "$1" > /tmp/erp-restore-negative.log 2>&1; then
    echo "Unexpected successful restore for $1" >&2
    exit 1
  fi
  if grep -q 'Verification passed' /tmp/erp-restore-negative.log; then
    echo "Failed restore printed success for $1" >&2
    exit 1
  fi
  if ! grep -Fq "$3" /tmp/erp-restore-negative.log; then
    cat /tmp/erp-restore-negative.log >&2
    exit 1
  fi
  printf 'PASS: restore rejected %s\n' "$2"
}

cp "$archive" /tmp/no-checksum.dump
expect_failure /tmp/no-checksum.dump "an archive without checksum" "Missing SHA-256 sidecar"
cp "$archive" /tmp/bad-checksum.dump
cp "$archive.sha256" /tmp/bad-checksum.dump.sha256
printf 'modified' >> /tmp/bad-checksum.dump
expect_failure /tmp/bad-checksum.dump "an archive with changed bytes" "SHA-256 checksum mismatch"
sh /erp-ops/restore.sh "$archive"
export DATABASE_URL=postgresql://postgres@/erp_rejected
expect_failure "$incomplete" "a valid-checksum database without ERP invariants" "Missing table, application-role ownership, FORCE RLS or tenant policy"
probe="$(psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -Atc "SELECT to_regclass('public.restore_probe') IS NULL")"
test "$probe" = t
echo 'PASS: failing restore did not retain DDL from the incomplete archive'
RESTORE_TEST

if mutation_log="$(docker exec -e "PGPASSWORD=$app_password" "$pg" psql -X -v ON_ERROR_STOP=1 \
  -h 127.0.0.1 -U ovf_app -d erp_restored -c "SET app.tenant_id TO '$tenant_a'" \
  -c 'UPDATE ovf_acc.gl_entry SET debit = debit' 2>&1)"; then
  echo 'Restored GL unexpectedly allowed an update' >&2
  exit 1
fi
grep -Fq 'posted GL entries are immutable' <<< "$mutation_log"
echo 'PASS: restored GL trigger blocked an update by the application role'

restore_auto_migrate=0
if [[ -n "${ERP_UPGRADE_FROM_IMAGE:-}" ]]; then restore_auto_migrate=1; fi
start_api "$restored_api" restored-api erp_restored "$restore_auto_migrate"
export OVF_STAGING_URL="http://$(docker port "$restored_api" 8080/tcp)"
wait_for_http "$OVF_STAGING_URL"
node scripts/accounting-staging-uat.mjs restored
node scripts/gis-reference-staging-uat.mjs restored
gis_counts="$(docker exec -e "PGPASSWORD=$app_password" "$pg" psql -X -v ON_ERROR_STOP=1 -qAt \
  -h 127.0.0.1 -U ovf_app -d erp_restored \
  -c 'SELECT count(*) FROM ovf.expense_gis_reference' \
  -c "SET app.tenant_id TO '$tenant_b'" -c 'SELECT count(*) FROM ovf.expense_gis_reference' \
  -c "SET app.tenant_id TO '$tenant_a'" -c 'SELECT count(*) FROM ovf.expense_gis_reference')"
test "$gis_counts" = "$(printf '0\n0\n1')"
echo 'PASS: restored reference RLS scoped the same application connection by tenant'
echo 'PASS: restored ERP read reports with its regular application role and preserved tenant isolation'

if [[ -n "${ERP_UPGRADE_FROM_IMAGE:-}" ]]; then
  test "$(framework_migration erp_restored)" = 24
  test "$(framework_migration openviet_erp)" = 9
  echo 'PASS: Framework 1.3 migrated a restored Framework 1.2.1 database and read the existing ERP accounting and GIS reference data'
  docker exec "$pg" psql -X -v ON_ERROR_STOP=1 -U postgres -d postgres \
    -c 'CREATE DATABASE erp_rollback' -c 'GRANT CREATE ON DATABASE erp_rollback TO ovf_app'
  docker exec "$pg" psql -X -v ON_ERROR_STOP=1 -U postgres -d erp_rollback \
    -c 'GRANT USAGE, CREATE ON SCHEMA public TO ovf_app'
  docker exec -i -e DATABASE_URL=postgresql://postgres@/erp_rollback "$pg" sh -s <<'ROLLBACK_TEST'
set -eu
set -- /tmp/erp-staging-backup/*.dump
sh /erp-ops/restore.sh "$1"
ROLLBACK_TEST
  start_api "$rollback_api" rollback-api erp_rollback 0 "$ERP_UPGRADE_FROM_IMAGE"
  OVF_STAGING_URL="http://$(docker port "$rollback_api" 8080/tcp)"
  wait_for_http "$OVF_STAGING_URL"
  node scripts/accounting-staging-uat.mjs restored
  node scripts/gis-reference-staging-uat.mjs restored
  test "$(framework_migration erp_rollback)" = 9
  echo 'PASS: the pre-upgrade archive restored into a separate database and the previous ERP runtime read its accounting and GIS data'
fi

if [[ -n "${ERP_GIS_BROWSER_SOURCE:-}" ]]; then
  OVF_STAGING_URL="$web_url" node scripts/gis-erp-browser-uat.mjs
fi
