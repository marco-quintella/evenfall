# shellcheck shell=bash
# Resolve repo paths and shared settings for the verify-evenfall scripts.

SKILL_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
EV_ROOT="$(cd "$SKILL_DIR/../../.." && pwd)"
if command -v cygpath >/dev/null 2>&1; then
  EV_ROOT_NATIVE="$(cygpath -m "$EV_ROOT")"
else
  EV_ROOT_NATIVE="$EV_ROOT"
fi

EV_STATE_DIR="$EV_ROOT/.tmp/verify-evenfall"
EV_ENV_FILE="$EV_STATE_DIR/env"
EV_SCRATCH_ROOT="$EV_ROOT/.tmp/verify-evenfall-scratch"
EV_EVIDENCE_DIR="$EV_ROOT/docs/verification/evidence"
EV_DB_ADMIN_URL="${EVENFALL_VERIFY_ADMIN_DB:-postgres://evenfall:evenfall@127.0.0.1:55432/postgres}"
EV_PORT="${EVENFALL_VERIFY_PORT:-3847}"
EV_BASE_URL="http://127.0.0.1:${EV_PORT}"
EV_EMAIL="${EVENFALL_VERIFY_EMAIL:-verify@evenfall.local}"
EV_PASSWORD="${EVENFALL_VERIFY_PASSWORD:-verify-password-123}"
EV_RUN_ID="${EVENFALL_VERIFY_RUN_ID:-$(date +%s)}"

# run_sql <sql> — runs one statement against the admin URL from the repo root
# so node resolves `pg` from the repo's node_modules.
ev_pg_exec() {
  local sql="$1"
  (cd "$EV_ROOT_NATIVE" && node -e '
    const pg = require("pg");
    const sql = process.argv[2];
    (async () => {
      const client = new pg.Client(process.argv[1]);
      await client.connect();
      try { await client.query(sql); } finally { await client.end(); }
    })().catch((err) => { console.error(err.message); process.exit(1); });
  ' "$EV_DB_ADMIN_URL" "$sql")
}
