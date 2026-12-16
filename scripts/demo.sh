#!/usr/bin/env bash
# Runs the Evenfall 0.1 acceptance path against a running stack.
#
#   EVENFALL_URL=http://127.0.0.1:8080 bash scripts/demo.sh
#
# From a source checkout the default project points at tests/fixtures/seed-repo via
# local://. On the compose stack the worker cannot read host paths, so pass a Git URL:
#   EVENFALL_REPO_URL=https://github.com/<you>/<repo>.git bash scripts/demo.sh
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
export EVENFALL_URL="${EVENFALL_URL:-http://127.0.0.1:8080}"
exec node scripts/demo.mjs "$@"
