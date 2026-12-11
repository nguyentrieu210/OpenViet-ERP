#!/usr/bin/env sh
# Production PostgreSQL restore & verification script for OpenViet-ERP.
set -eu
umask 077

DUMP_FILE="${1:-}"
APP_ROLE="${OVF_RESTORE_APP_ROLE:-ovf_app}"
if [ -z "$DUMP_FILE" ] || [ ! -f "$DUMP_FILE" ]; then
  echo "ERROR: Provide a valid .dump file path created by backup.sh" >&2
  exit 1
fi

if [ -z "${DATABASE_URL:-}" ]; then
  echo "ERROR: DATABASE_URL is required" >&2
  exit 1
fi

SHA_FILE="${DUMP_FILE}.sha256"
if [ ! -f "$SHA_FILE" ]; then
  echo "ERROR: Missing SHA-256 sidecar: $SHA_FILE" >&2
  exit 1
fi
if ! read -r EXPECTED_SHA _ < "$SHA_FILE" ||
  [ "${#EXPECTED_SHA}" -ne 64 ] ||
  printf '%s' "$EXPECTED_SHA" | LC_ALL=C grep -q '[^0-9a-fA-F]'; then
  echo "ERROR: Invalid SHA-256 sidecar: $SHA_FILE" >&2
  exit 1
fi

if command -v sha256sum >/dev/null 2>&1; then
  checksum() { sha256sum; }
elif command -v shasum >/dev/null 2>&1; then
  checksum() { shasum -a 256; }
else
  echo "ERROR: sha256sum or shasum is required" >&2
  exit 1
fi

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/erp-restore.XXXXXX")"
cleanup() {
  rm -f -- "$WORK_DIR/archive.dump" "$WORK_DIR/archive.list" "$WORK_DIR/preflight.sql" "$WORK_DIR/restore.sql"
  rmdir -- "$WORK_DIR"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

# Verify and restore the same archive bytes even if the source file is replaced.
echo "[restore] Verifying SHA-256 checksum..."
cp -- "$DUMP_FILE" "$WORK_DIR/archive.dump"
ACTUAL_SHA="$(checksum < "$WORK_DIR/archive.dump")"
EXPECTED_SHA="$(printf '%s' "$EXPECTED_SHA" | tr 'A-F' 'a-f')"
if [ "${ACTUAL_SHA%% *}" != "$EXPECTED_SHA" ]; then
  echo "ERROR: SHA-256 checksum mismatch: $DUMP_FILE" >&2
  exit 1
fi

# Require the archive itself to contain both ERP schemas, even on a populated target.
pg_restore --list "$WORK_DIR/archive.dump" > "$WORK_DIR/archive.list"
if ! awk '
  $4 == "SCHEMA" && $5 == "-" && $6 == "ovf" { core = 1 }
  $4 == "SCHEMA" && $5 == "-" && $6 == "ovf_acc" { accounting = 1 }
  END { exit !(core && accounting) }
' "$WORK_DIR/archive.list"; then
  echo "ERROR: Missing ovf or ovf_acc schema in the archive" >&2
  exit 1
fi

pg_restore \
  --clean \
  --if-exists \
  --no-owner \
  --no-privileges \
  --exit-on-error \
  --file="$WORK_DIR/restore.sql" \
  "$WORK_DIR/archive.dump"

cat > "$WORK_DIR/preflight.sql" <<'SQL'
SET LOCAL ROLE :"erp_app_role";
DO $check$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_roles
        WHERE rolname = current_user AND rolcanlogin AND NOT rolsuper AND NOT rolbypassrls
    ) THEN
        RAISE EXCEPTION 'Restore requires an application LOGIN role with NOSUPERUSER and NOBYPASSRLS';
    END IF;

    IF NOT pg_catalog.has_database_privilege(current_database(), 'CREATE')
       OR NOT pg_catalog.has_schema_privilege('public', 'USAGE')
       OR NOT pg_catalog.has_schema_privilege('public', 'CREATE') THEN
        RAISE EXCEPTION 'The application role requires CREATE on the target database and USAGE and CREATE on schema public';
    END IF;
END;
$check$;
SQL

# Keep data, ownership and verification in one transaction. With --no-owner
# the role selected above owns the recreated schemas and their objects.
echo "[restore] Restoring and verifying the target database in one transaction..."
psql --no-psqlrc --no-password --dbname="$DATABASE_URL" --single-transaction \
  --set=ON_ERROR_STOP=on --set=erp_app_role="$APP_ROLE" \
  --file="$WORK_DIR/preflight.sql" --file="$WORK_DIR/restore.sql" --file=- <<'SQL'
DO $check$
DECLARE
    expected record;
BEGIN
    FOR expected IN
        SELECT * FROM (VALUES
            ('ovf', 'document', 'tenant_documents'),
            ('ovf', 'document_audit', 'tenant_document_audit'),
            ('ovf', 'document_outbox', 'tenant_document_outbox'),
            ('ovf_acc', 'account', 'tenant_acc_account'),
            ('ovf_acc', 'journal_entry', 'tenant_acc_journal'),
            ('ovf_acc', 'journal_line', 'tenant_acc_line'),
            ('ovf_acc', 'gl_entry', 'tenant_acc_gl'),
            ('ovf_acc', 'naming_counter', 'tenant_acc_counter'),
            ('ovf_acc', 'outbox', 'tenant_acc_outbox')
        ) AS required(schema_name, table_name, policy_name)
    LOOP
        IF NOT EXISTS (
            SELECT 1
            FROM pg_catalog.pg_class AS c
            JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
            JOIN pg_catalog.pg_policy AS p ON p.polrelid = c.oid
            WHERE n.nspname = expected.schema_name AND c.relname = expected.table_name
              AND c.relkind = 'r' AND c.relrowsecurity AND c.relforcerowsecurity
              AND pg_catalog.pg_get_userbyid(n.nspowner) = current_user
              AND pg_catalog.pg_get_userbyid(c.relowner) = current_user
              AND p.polname = expected.policy_name AND p.polcmd = '*'
              AND p.polqual IS NOT NULL AND p.polwithcheck IS NOT NULL
        ) THEN
            RAISE EXCEPTION 'Missing table, application-role ownership, FORCE RLS or tenant policy on %.%',
                expected.schema_name, expected.table_name;
        END IF;
    END LOOP;

    FOR expected IN
        SELECT * FROM (VALUES
            ('ovf', 'document_audit', 'trg_document_audit_immutable', 'forbid_audit_mutation'),
            ('ovf_acc', 'gl_entry', 'ovf_acc_gl_immutable', 'forbid_gl_mutation')
        ) AS required(schema_name, table_name, trigger_name, function_name)
    LOOP
        IF NOT EXISTS (
            SELECT 1
            FROM pg_catalog.pg_trigger AS t
            WHERE t.tgrelid = pg_catalog.to_regclass(format('%I.%I', expected.schema_name, expected.table_name))
              AND t.tgname = expected.trigger_name AND NOT t.tgisinternal
              AND t.tgenabled IN ('O', 'A')
              -- ROW (1) + BEFORE (2) + DELETE (8) + UPDATE (16).
              AND t.tgtype = 27
              AND t.tgfoid = pg_catalog.to_regprocedure(format('%I.%I()', expected.schema_name, expected.function_name))
        ) THEN
            RAISE EXCEPTION 'Missing or invalid immutable trigger %.%.%',
                expected.schema_name, expected.table_name, expected.trigger_name;
        END IF;
    END LOOP;
END;
$check$;
SQL
echo "[restore] Verification passed."
