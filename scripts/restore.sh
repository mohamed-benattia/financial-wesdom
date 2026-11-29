#!/usr/bin/env bash
# Restore an encrypted backup into an EMPTY database (restore drill or disaster recovery).
#   TARGET_DATABASE_URL=postgres://…  AGE_IDENTITY=~/fcc-backup-key.txt  scripts/restore.sh backups/fcc-….dump.age
# Then verify: open the app against TARGET_DATABASE_URL and compare net worth / account balances
# with the figures noted at backup time.
set -euo pipefail
: "${TARGET_DATABASE_URL:?TARGET_DATABASE_URL is required}"
: "${AGE_IDENTITY:?AGE_IDENTITY (path to the age private key) is required}"
FILE="${1:?usage: restore.sh <backup.dump.age>}"
age -d -i "$AGE_IDENTITY" "$FILE" | pg_restore --no-owner --no-privileges --exit-on-error -d "$TARGET_DATABASE_URL"
psql "$TARGET_DATABASE_URL" -tAc "select count(*) || ' transactions, ' || (select count(*) from accounts) || ' accounts' from transactions"
echo "✓ restored into target database"
