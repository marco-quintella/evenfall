#!/usr/bin/env bash
set -euo pipefail
# Restore a backup into a fresh database, verify it, and optionally cut over.
# Usage: scripts/restore.sh <backup.dump> [--into <database>] [--replace]
# Default only creates a fresh database; --replace stops api/worker, renames the
# old database to evenfall_pre_restore_<timestamp>, and starts api/worker again.
cd "$(dirname "$0")/.."
if [ "$#" -lt 1 ]; then
  echo "usage: scripts/restore.sh <backup.dump> [--into <database>] [--replace]" >&2
  exit 2
fi
BACKUP="$1"
shift
INTO=""
REPLACE=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --into)
      [ "$#" -ge 2 ] || { echo "--into needs a database name" >&2; exit 2; }
      INTO="$2"
      shift 2
      ;;
    --replace)
      REPLACE=1
      shift
      ;;
    *)
      echo "unknown argument: $1" >&2
      exit 2
      ;;
  esac
done
if [ ! -f "$BACKUP" ]; then
  echo "backup not found: $BACKUP" >&2
  exit 2
fi
PROJECT="${EVENFALL_COMPOSE_PROJECT:-evenfall}"
COMPOSE=(docker compose -p "$PROJECT")
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
DB="${INTO:-evenfall_restore_${STAMP}}"
if ! [[ "$DB" =~ ^[a-z_][a-z0-9_]*$ ]]; then
  echo "invalid database name: $DB" >&2
  exit 2
fi
if [ "$REPLACE" = "1" ] && [ "$DB" = "evenfall" ]; then
  echo "--replace requires a fresh target database, not evenfall" >&2
  exit 2
fi

"${COMPOSE[@]}" exec -T postgres pg_restore --list < "$BACKUP" >/dev/null
EXISTS="$("${COMPOSE[@]}" exec -T postgres psql -At -U evenfall -d postgres -v ON_ERROR_STOP=1 -c "select 1 from pg_database where datname = '${DB}'")"
if [ -n "$EXISTS" ]; then
  echo "target database already exists: $DB" >&2
  exit 2
fi
"${COMPOSE[@]}" exec -T postgres createdb -U evenfall "$DB"
"${COMPOSE[@]}" exec -T postgres pg_restore --no-owner --no-privileges -U evenfall -d "$DB" < "$BACKUP"

TABLES="$("${COMPOSE[@]}" exec -T postgres psql -At -U evenfall -d "$DB" -v ON_ERROR_STOP=1 -c "select count(*) from information_schema.tables where table_schema = 'public'")"
USERS="$("${COMPOSE[@]}" exec -T postgres psql -At -U evenfall -d "$DB" -v ON_ERROR_STOP=1 -c "select count(*) from users")"
if [ "${TABLES:-0}" -lt 1 ]; then
  echo "restore verification failed: no tables restored into $DB" >&2
  exit 1
fi
echo "restored $BACKUP into fresh database $DB (tables=$TABLES, users=$USERS)"
echo "keep EVENFALL_SECRET_KEY with the backup or encrypted secrets stay unreadable"

if [ "$REPLACE" = "1" ]; then
  OLD="evenfall_pre_restore_${STAMP}"
  "${COMPOSE[@]}" stop api worker
  "${COMPOSE[@]}" exec -T postgres psql -U evenfall -d postgres -v ON_ERROR_STOP=1 >/dev/null <<SQL
select pg_terminate_backend(pid) from pg_stat_activity
 where datname in ('evenfall', '${DB}') and pid <> pg_backend_pid();
alter database evenfall rename to ${OLD};
alter database ${DB} rename to evenfall;
SQL
  "${COMPOSE[@]}" start api worker
  echo "cut over to restored database; previous database kept as $OLD"
else
  echo "verify the fresh database, then either point DATABASE_URL at $DB or rerun"
  echo "with --replace during a maintenance window (api/worker are stopped for the rename)"
fi
