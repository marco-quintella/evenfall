#!/usr/bin/env bash
# Runs the Evenfall 0.1 acceptance path against a running stack.
#
#   EVENFALL_URL=http://127.0.0.1:8080 bash scripts/demo.sh
#
# With a compose stack running, that is all you need.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
export EVENFALL_URL="${EVENFALL_URL:-http://127.0.0.1:8080}"
exec node scripts/demo.mjs "$@"
