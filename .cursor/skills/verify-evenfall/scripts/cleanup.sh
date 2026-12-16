#!/usr/bin/env bash
# Stops the instance started by launch.sh and removes only its scratch state.
set -u
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/common.sh"

if [ -f "$EV_ENV_FILE" ]; then
  # shellcheck disable=SC1090
  source "$EV_ENV_FILE"
  for pair in "api:$API_PID" "worker:$WORKER_PID"; do
    name="${pair%%:*}"
    pid="${pair##*:}"
    if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
      kill "$pid" 2>/dev/null || true
      for _ in $(seq 1 20); do
        kill -0 "$pid" 2>/dev/null || break
        sleep 0.25
      done
      if kill -0 "$pid" 2>/dev/null; then kill -9 "$pid" 2>/dev/null || true; fi
      echo "cleanup: stopped $name (pid $pid)"
    else
      echo "cleanup: $name (pid ${pid:-none}) was not running"
    fi
  done
  case "$DB_NAME" in
    evenfall_verify_*)
      if (cd "$EV_ROOT_NATIVE" && DB_NAME="$DB_NAME" node -e '
        const pg = require("pg");
        (async () => {
          const client = new pg.Client(process.argv[1]);
          await client.connect();
          await client.query(`drop database if exists "${process.argv[2]}" with (force)`);
          await client.end();
        })().catch((err) => { console.error(err.message); process.exit(1); });
      ' "$EV_DB_ADMIN_URL" "$DB_NAME"); then
        echo "cleanup: dropped database $DB_NAME"
      else
        echo "cleanup: could not drop database $DB_NAME" >&2
      fi
      ;;
    *)
      echo "cleanup: refusing to drop database '$DB_NAME' (not an evenfall_verify_* name)" >&2
      ;;
  esac
  rm -rf "$EV_STATE_DIR"
  echo "cleanup: removed $EV_STATE_DIR"
else
  echo "cleanup: nothing recorded to clean"
fi

rm -rf "$EV_SCRATCH_ROOT"
echo "cleanup: removed scratch repos under $EV_SCRATCH_ROOT"
echo "cleanup: evidence kept in $EV_EVIDENCE_DIR"
