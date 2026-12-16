#!/usr/bin/env bash
# Starts an isolated Evenfall API and worker for verification.
set -euo pipefail
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/common.sh"

if [ -f "$EV_ENV_FILE" ]; then
  # shellcheck disable=SC1090
  old_pids="$(grep -E '^(API_PID|WORKER_PID)=' "$EV_ENV_FILE" | cut -d= -f2 | tr '\n' ' ')"
  echo "state file already exists for a previous run (pids: $old_pids). Run cleanup.sh first." >&2
  exit 1
fi

rm -rf "$EV_STATE_DIR"
mkdir -p "$EV_STATE_DIR" "$EV_EVIDENCE_DIR" "$EV_SCRATCH_ROOT"

DB_NAME="evenfall_verify_${EV_RUN_ID}"
DB_NAME="$(printf '%s' "$DB_NAME" | tr -c 'a-zA-Z0-9_' '_')"
EV_DATABASE_URL="${EV_DB_ADMIN_URL%/*}/${DB_NAME}"

echo "launch: database $DB_NAME"
(cd "$EV_ROOT_NATIVE" && node -e '
  const pg = require("pg");
  const [admin, name] = process.argv.slice(1);
  (async () => {
    const client = new pg.Client(admin);
    await client.connect();
    await client.query(`drop database if exists "${name}" with (force)`);
    await client.query(`create database "${name}"`);
    await client.end();
  })().catch((err) => { console.error("database setup failed:", err.message); process.exit(1); });
' "$EV_DB_ADMIN_URL" "$DB_NAME")

(
  cd "$EV_ROOT_NATIVE"
  DATABASE_URL="$EV_DATABASE_URL" PORT="$EV_PORT" PUBLIC_URL="$EV_BASE_URL" \
    nohup node apps/api/src/main.ts >"$EV_STATE_DIR/api.log" 2>&1 &
  echo $! >"$EV_STATE_DIR/api.pid"
  DATABASE_URL="$EV_DATABASE_URL" \
    nohup node apps/worker/src/main.ts >"$EV_STATE_DIR/worker.log" 2>&1 &
  echo $! >"$EV_STATE_DIR/worker.pid"
)

API_PID="$(cat "$EV_STATE_DIR/api.pid")"
WORKER_PID="$(cat "$EV_STATE_DIR/worker.pid")"

ready=0
for _ in $(seq 1 60); do
  if curl -fsS --max-time 2 "$EV_BASE_URL/healthz" 2>/dev/null | grep -q '"ok":true'; then
    ready=1
    break
  fi
  if ! kill -0 "$API_PID" 2>/dev/null; then
    echo "launch: API process exited early:" >&2
    tail -20 "$EV_STATE_DIR/api.log" >&2 || true
    exit 1
  fi
  sleep 0.5
done
if [ "$ready" -ne 1 ]; then
  echo "launch: API did not answer /healthz on $EV_BASE_URL" >&2
  tail -20 "$EV_STATE_DIR/api.log" >&2 || true
  exit 1
fi

for _ in $(seq 1 20); do
  if grep -q "evenfall worker started" "$EV_STATE_DIR/worker.log" 2>/dev/null; then break; fi
  sleep 0.25
done

cat >"$EV_ENV_FILE" <<EOF
RUN_ID=$EV_RUN_ID
DB_NAME=$DB_NAME
EV_DATABASE_URL=$EV_DATABASE_URL
EV_PORT=$EV_PORT
EV_BASE_URL=$EV_BASE_URL
API_PID=$API_PID
WORKER_PID=$WORKER_PID
EV_SCRATCH_ROOT=$EV_SCRATCH_ROOT
EOF

echo "launch: api pid=$API_PID worker pid=$WORKER_PID on $EV_BASE_URL (db $DB_NAME)"
echo "launch: logs in $EV_STATE_DIR"
