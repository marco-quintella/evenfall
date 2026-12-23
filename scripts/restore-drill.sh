#!/usr/bin/env bash
set -euo pipefail
# Isolated restore drill: seed a disposable Postgres, back it up with pg_dump,
# restore through scripts/restore.sh into a fresh database and compare counts.
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
VERSION="$(node -p "require('./package.json').version")"
echo "restore drill (v${VERSION}, $(date -u +%Y-%m-%dT%H:%M:%SZ))"
PROJECT="${EVENFALL_DRILL_PROJECT:-evenfall-restore-drill}"
export EVENFALL_COMPOSE_PROJECT="$PROJECT"
COMPOSE=(docker compose -p "$PROJECT")
DUMP="$(mktemp "${TMPDIR:-/tmp}/evenfall-restore-drill.XXXXXX.dump")"
cleanup() {
  "${COMPOSE[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
  rm -f "$DUMP"
}
trap cleanup EXIT

"${COMPOSE[@]}" up -d postgres >/dev/null
for _ in $(seq 1 30); do
  if "${COMPOSE[@]}" exec -T postgres pg_isready -U evenfall -d evenfall >/dev/null 2>&1; then break; fi
  sleep 1
done
"${COMPOSE[@]}" exec -T postgres pg_isready -U evenfall -d evenfall >/dev/null
"${COMPOSE[@]}" exec -T postgres psql -U evenfall -d evenfall -v ON_ERROR_STOP=1 >/dev/null <<'SQL'
create table users (id integer primary key, email text not null);
create table projects (id integer primary key, name text not null);
create table findings (id integer primary key, project_id integer not null);
insert into users values (1, 'drill@example.com');
insert into projects values (1, 'alpha'), (2, 'beta');
insert into findings values (10, 1), (11, 1), (12, 2);
SQL
"${COMPOSE[@]}" exec -T postgres pg_dump -U evenfall -d evenfall -Fc > "$DUMP"
BEFORE_PROJECTS="$("${COMPOSE[@]}" exec -T postgres psql -At -U evenfall -d evenfall -c 'select count(*) from projects')"
BEFORE_FINDINGS="$("${COMPOSE[@]}" exec -T postgres psql -At -U evenfall -d evenfall -c 'select count(*) from findings')"
bash scripts/restore.sh "$DUMP" --into evenfall_restore_drill
AFTER_PROJECTS="$("${COMPOSE[@]}" exec -T postgres psql -At -U evenfall -d evenfall_restore_drill -c 'select count(*) from projects')"
AFTER_FINDINGS="$("${COMPOSE[@]}" exec -T postgres psql -At -U evenfall -d evenfall_restore_drill -c 'select count(*) from findings')"
if [ "$BEFORE_PROJECTS" != "$AFTER_PROJECTS" ] || [ "$BEFORE_FINDINGS" != "$AFTER_FINDINGS" ]; then
  echo "FAIL: restore mismatch projects ${BEFORE_PROJECTS}->${AFTER_PROJECTS}, findings ${BEFORE_FINDINGS}->${AFTER_FINDINGS}" >&2
  exit 1
fi
echo "ok: fresh restore projects=${AFTER_PROJECTS} findings=${AFTER_FINDINGS}"
# Confirm the live database was left untouched by the default fresh restore.
LIVE_PROJECTS="$("${COMPOSE[@]}" exec -T postgres psql -At -U evenfall -d evenfall -c 'select count(*) from projects')"
if [ "$LIVE_PROJECTS" != "$BEFORE_PROJECTS" ]; then
  echo "FAIL: live database changed without --replace" >&2
  exit 1
fi
echo "ok: live database unchanged without --replace"
