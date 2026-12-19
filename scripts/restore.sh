#!/usr/bin/env bash
set -euo pipefail
# Restore a backup previously produced by scripts/backup.sh into a running stack.
cd "$(dirname "$0")/.."
if [ "$#" -lt 1 ]; then
  echo "usage: scripts/restore.sh <backup.dump>" >&2
  exit 2
fi
if [ ! -f "$1" ]; then
  echo "backup not found: $1" >&2
  exit 2
fi
docker compose exec -T postgres pg_restore --clean --if-exists --no-owner -U evenfall -d evenfall < "$1"
echo "restore complete from $1"
