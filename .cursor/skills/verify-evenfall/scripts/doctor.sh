#!/usr/bin/env bash
# Read-only health and ownership check for the running verify-evenfall instance.
set -u
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/common.sh"

failures=0
fail() { echo "doctor: FAIL - $1"; failures=$((failures + 1)); }

if [ ! -f "$EV_ENV_FILE" ]; then
  echo "doctor: FAIL - no running instance recorded at $EV_ENV_FILE (run launch.sh first)"
  exit 1
fi
# shellcheck disable=SC1090
source "$EV_ENV_FILE"

for pair in "api:$API_PID" "worker:$WORKER_PID"; do
  name="${pair%%:*}"
  pid="${pair##*:}"
  if [ -z "$pid" ] || ! kill -0 "$pid" 2>/dev/null; then
    fail "$name process (pid $pid) is not alive"
  else
    echo "doctor: $name pid $pid alive"
  fi
done

health="$(curl -fsS --max-time 3 "$EV_BASE_URL/healthz" 2>/dev/null || true)"
if printf '%s' "$health" | grep -q '"ok":true'; then
  echo "doctor: /healthz ok at $EV_BASE_URL"
else
  fail "/healthz on $EV_BASE_URL did not return ok:true (got: ${health:-no response})"
fi

if grep -q "evenfall api listening on http://localhost:${EV_PORT}" "$EV_STATE_DIR/api.log" 2>/dev/null; then
  echo "doctor: api log matches port $EV_PORT"
else
  fail "api log does not show the expected listening line for port $EV_PORT"
fi

if grep -q "evenfall worker started" "$EV_STATE_DIR/worker.log" 2>/dev/null; then
  echo "doctor: worker log shows the worker started"
else
  fail "worker log does not show 'evenfall worker started'"
fi

if (cd "$EV_ROOT_NATIVE" && DB_NAME="$DB_NAME" EV_DATABASE_URL="$EV_DATABASE_URL" node -e '
  const pg = require("pg");
  (async () => {
    const client = new pg.Client(process.env.EV_DATABASE_URL);
    await client.connect();
    const r = await client.query("select current_database() as db, (select count(*)::int from information_schema.tables where table_name = $1) as has_projects", ["projects"]);
    await client.end();
    if (r.rows[0].db !== process.env.DB_NAME || r.rows[0].has_projects !== 1) process.exit(1);
  })().catch((err) => { console.error(err.message); process.exit(1); });
'); then
  echo "doctor: scratch database $DB_NAME reachable and migrated"
else
  fail "scratch database $DB_NAME not reachable or not migrated"
fi

if [ "$failures" -eq 0 ]; then
  echo "doctor: OK - drive $EV_BASE_URL"
  exit 0
fi
echo "doctor: $failures check(s) failed"
exit 1
