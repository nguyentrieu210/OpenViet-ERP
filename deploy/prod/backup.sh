#!/usr/bin/env sh
# Production PostgreSQL backup script for OpenViet-ERP.
set -eu

OUT_DIR="${1:-./backups}"
RETENTION_DAYS="${OVF_BACKUP_RETENTION_DAYS:-14}"
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"

if [ -z "${DATABASE_URL:-}" ]; then
  echo "ERROR: DATABASE_URL is required" >&2
  exit 1
fi

mkdir -p "$OUT_DIR"
DUMP_FILE="${OUT_DIR}/erp-${TIMESTAMP}.dump"
SHA_FILE="${DUMP_FILE}.sha256"

echo "[backup] Dumping OpenViet-ERP PostgreSQL database to ${DUMP_FILE}..."
pg_dump \
  --format=custom \
  --compress=6 \
  --no-owner \
  --no-privileges \
  --file="$DUMP_FILE" \
  "$DATABASE_URL"

if command -v sha256sum >/dev/null 2>&1; then
  sha256sum "$DUMP_FILE" > "$SHA_FILE"
elif command -v shasum >/dev/null 2>&1; then
  shasum -a 256 "$DUMP_FILE" > "$SHA_FILE"
fi

echo "[backup] Completed: ${DUMP_FILE}"
[ -f "$SHA_FILE" ] && cat "$SHA_FILE"

if [ "$RETENTION_DAYS" -gt 0 ] 2>/dev/null; then
  find "$OUT_DIR" -type f \( -name 'erp-*.dump' -o -name 'erp-*.dump.sha256' \) -mtime +"$RETENTION_DAYS" -delete || true
fi
