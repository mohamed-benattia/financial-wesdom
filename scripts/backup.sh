#!/usr/bin/env bash
# Encrypted logical backup of the production database.
#   DATABASE_URL=postgres://…  BACKUP_AGE_RECIPIENT=age1…  scripts/backup.sh [output-dir]
# Requires: pg_dump (same major version as the server or newer) and age (https://age-encryption.org).
# The dump is encrypted before it touches the disk; only the holder of the age private key can read it.
set -euo pipefail
: "${DATABASE_URL:?DATABASE_URL is required}"
: "${BACKUP_AGE_RECIPIENT:?BACKUP_AGE_RECIPIENT (age public key) is required}"
OUT_DIR="${1:-backups}"
KEEP_DAYS="${BACKUP_KEEP_DAYS:-35}"
mkdir -p "$OUT_DIR"
FILE="$OUT_DIR/fcc-$(date -u +%Y%m%dT%H%M%SZ).dump.age"
pg_dump --format=custom --no-owner --no-privileges "$DATABASE_URL" | age -r "$BACKUP_AGE_RECIPIENT" -o "$FILE"
test -s "$FILE"
echo "✓ $FILE ($(wc -c < "$FILE") bytes)"
find "$OUT_DIR" -name 'fcc-*.dump.age' -mtime +"$KEEP_DAYS" -print -delete
