#!/usr/bin/env sh
# Production PostgreSQL backup script for OpenViet-ERP.
set -eu
umask 077

OUT_DIR="${1:-./backups}"
RETENTION_DAYS="${OVF_BACKUP_RETENTION_DAYS:-14}"
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"

if [ -z "${DATABASE_URL:-}" ]; then
  echo "ERROR: DATABASE_URL is required" >&2
  exit 1
fi

if command -v sha256sum >/dev/null 2>&1; then
  checksum() { sha256sum "$@"; }
elif command -v shasum >/dev/null 2>&1; then
  checksum() { shasum -a 256 "$@"; }
else
  echo "ERROR: sha256sum or shasum is required" >&2
  exit 1
fi

mkdir -p "$OUT_DIR"
WORK_DIR="$(mktemp -d "$OUT_DIR/.erp-backup.XXXXXX")"
DUMP_NAME="erp-${TIMESTAMP}-${WORK_DIR##*.}.dump"
DUMP_FILE="${OUT_DIR}/${DUMP_NAME}"
SHA_FILE="${DUMP_FILE}.sha256"

cleanup() {
  rm -f -- "$WORK_DIR/$DUMP_NAME" "$WORK_DIR/$DUMP_NAME.sha256"
  rmdir -- "$WORK_DIR"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

echo "[backup] Dumping OpenViet-ERP PostgreSQL database..."
pg_dump --no-password \
  --format=custom \
  --compress=6 \
  --no-owner \
  --no-privileges \
  --file="$WORK_DIR/$DUMP_NAME" \
  "$DATABASE_URL"

(cd -- "$WORK_DIR" && checksum "$DUMP_NAME" > "$DUMP_NAME.sha256")
mv -- "$WORK_DIR/$DUMP_NAME" "$DUMP_FILE"
mv -- "$WORK_DIR/$DUMP_NAME.sha256" "$SHA_FILE"

echo "[backup] Completed: ${DUMP_FILE}"
cat "$SHA_FILE"

if [ "$RETENTION_DAYS" -gt 0 ] 2>/dev/null; then
  find "$OUT_DIR" -type f \( -name 'erp-*.dump' -o -name 'erp-*.dump.sha256' \) -mtime +"$RETENTION_DAYS" -delete || true
fi
