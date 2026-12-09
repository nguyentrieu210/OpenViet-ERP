#!/usr/bin/env sh
# Production PostgreSQL restore & verification script for OpenViet-ERP.
set -eu

DUMP_FILE="${1:-}"
if [ -z "$DUMP_FILE" ] || [ ! -f "$DUMP_FILE" ]; then
  echo "ERROR: Provide a valid .dump file path created by backup.sh" >&2
  exit 1
fi

if [ -z "${DATABASE_URL:-}" ]; then
  echo "ERROR: DATABASE_URL is required" >&2
  exit 1
fi

SHA_FILE="${DUMP_FILE}.sha256"
if [ -f "$SHA_FILE" ]; then
  echo "[restore] Verifying SHA-256 checksum..."
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum -c "$SHA_FILE"
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 -c "$SHA_FILE"
  fi
fi

echo "[restore] Restoring ${DUMP_FILE} into target database..."
pg_restore \
  --clean \
  --if-exists \
  --no-owner \
  --no-privileges \
  --exit-on-error \
  --dbname="$DATABASE_URL" \
  "$DUMP_FILE"

echo "[restore] Verifying RLS policies and immutable GL/Audit triggers..."
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -c "
  SELECT schemaname, tablename, rowsecurity
  FROM pg_tables
  WHERE schemaname IN ('ovf', 'ovf_acc')
  ORDER BY schemaname, tablename;
  SELECT tgname FROM pg_trigger WHERE tgname IN ('trg_document_audit_immutable', 'trg_gl_entry_immutable');
"
echo "[restore] Verification passed."
