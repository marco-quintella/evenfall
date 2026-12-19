#!/usr/bin/env bash
set -euo pipefail
# Dump the Evenfall Postgres volume into a custom-format file.
cd "$(dirname "$0")/.."
OUT="${1:-evenfall-backup-$(date -u +%Y%m%dT%H%M%SZ).dump}"
docker compose exec -T postgres pg_dump -U evenfall -d evenfall -Fc > "$OUT"
echo "backup written to $OUT"
