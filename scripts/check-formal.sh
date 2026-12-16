#!/usr/bin/env bash
# Runs the EventGrouping formal check and its code bridge.
#
#   bash scripts/check-formal.sh
#
# Components, all run even if an earlier one fails:
#   1. drift     - files changed since the sync commit recorded in the skill
#   2. conformance - node --test apps/worker/test/conformance.test.ts (real code, real Postgres)
#   3. tla       - translate PlusCal and run TLC on specs/EventGrouping.tla
#   4. lean      - scripts/check-lean.sh: Lean 4 proofs for the finding lifecycle
#                  plus the Lean-to-TypeScript transition-table bridge
#
# Summary line: formal: drift=<files> conformance=<0|1> tla=<0|1> lean=<0|1>
set -u

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$ROOT"

TOOLS="$ROOT/.tools"
mkdir -p "$TOOLS"
if command -v cygpath >/dev/null 2>&1; then
  TOOLS_NATIVE="$(cygpath -m "$TOOLS")"
else
  TOOLS_NATIVE="$TOOLS"
fi
SKILL_FILE="$ROOT/.cursor/skills/verify-event-grouping/SKILL.md"
COVERED=(apps/worker/src/worker.ts packages/db/src/index.ts specs/EventGrouping.tla)
BRIDGE_LOG="$TOOLS/formal-bridge.log"
TLC_LOG="$TOOLS/formal-tlc.log"

# --- tool bootstrap ---------------------------------------------------------
is_windows() {
  case "$(uname -s 2>/dev/null)" in
    MINGW*|MSYS*|CYGWIN*) return 0 ;;
    *) return 1 ;;
  esac
}

find_java() {
  if command -v java >/dev/null 2>&1; then
    command -v java
    return 0
  fi
  local candidate
  candidate="$(find "$TOOLS/jre" -path '*/bin/java.exe' 2>/dev/null | head -1)"
  if [ -z "$candidate" ]; then
    candidate="$(find "$TOOLS/jre" -path '*/bin/java' 2>/dev/null | head -1)"
  fi
  if [ -n "$candidate" ]; then
    echo "$candidate"
    return 0
  fi
  return 1
}

ensure_tools() {
  if ! JAVA="$(find_java)"; then
    echo "no java found, downloading Temurin 21 JRE into .tools/jre ..."
    local os_part="linux"
    if is_windows; then os_part="windows"; fi
    curl -sL --max-time 600 -o "$TOOLS/jre.zip" "https://api.adoptium.net/v3/binary/latest/21/ga/${os_part}/x64/jre/hotspot/normal/eclipse" || return 1
    mkdir -p "$TOOLS/jre"
    unzip -q -o "$TOOLS/jre.zip" -d "$TOOLS/jre" || return 1
    rm -f "$TOOLS/jre.zip"
    JAVA="$(find_java)" || return 1
  fi
  if [ ! -s "$TOOLS/tla2tools.jar" ]; then
    echo "downloading tla2tools.jar ..."
    curl -sL --max-time 300 -o "$TOOLS/tla2tools.jar" "https://github.com/tlaplus/tlaplus/releases/latest/download/tla2tools.jar" || return 1
  fi
  return 0
}

# --- 1. drift against the sync commit ---------------------------------------
SYNC_COMMIT=""
if [ -f "$SKILL_FILE" ]; then
  SYNC_COMMIT="$(grep -oE 'sync_commit: [0-9a-f]{7,40}' "$SKILL_FILE" | awk '{print $2}' | head -1)"
fi
DRIFT_COUNT="unknown"
if [ -n "$SYNC_COMMIT" ] && git cat-file -e "${SYNC_COMMIT}^{commit}" 2>/dev/null; then
  DRIFT_FILES="$(git diff --name-only "$SYNC_COMMIT" -- "${COVERED[@]}" 2>/dev/null)"
  if [ -n "$DRIFT_FILES" ]; then
    DRIFT_COUNT="$(printf '%s\n' "$DRIFT_FILES" | wc -l | tr -d ' ')"
    echo "drift: covered files changed since sync_commit $SYNC_COMMIT:"
    printf '%s\n' "$DRIFT_FILES" | sed 's/^/  /'
  else
    DRIFT_COUNT=0
    echo "drift: covered files match sync_commit $SYNC_COMMIT"
  fi
else
  echo "drift: sync_commit not recorded or not found ($SYNC_COMMIT); skipping drift comparison"
fi

# --- 2. conformance bridge ---------------------------------------------------
echo "== conformance bridge (node --test apps/worker/test/conformance.test.ts)"
node --test --test-reporter=spec apps/worker/test/conformance.test.ts >"$BRIDGE_LOG" 2>&1
BRIDGE_STATUS=$?
if [ "$BRIDGE_STATUS" -eq 0 ]; then
  echo "conformance: PASS (log: $BRIDGE_LOG)"
else
  echo "conformance: FAIL (exit $BRIDGE_STATUS, log: $BRIDGE_LOG)"
  grep -E "^(✖|not ok|Error|AssertionError)" "$BRIDGE_LOG" | head -8 | sed 's/^/  /'
fi

# --- 3. TLA+ model -----------------------------------------------------------
TLA_STATUS=1
if [ "${EVENFALL_FORMAL_SKIP_TLA:-0}" = "1" ]; then
  echo "tla: skipped by EVENFALL_FORMAL_SKIP_TLA=1"
else
  if ensure_tools; then
    echo "== translating PlusCal (specs/EventGrouping.tla)"
    (
      cd "$ROOT/specs" && "$JAVA" -cp "$TOOLS_NATIVE/tla2tools.jar" pcal.trans -nocfg EventGrouping.tla
    ) >"$TOOLS/formal-pcal.log" 2>&1
    if ! grep -q "Translation completed" "$TOOLS/formal-pcal.log"; then
      echo "tla: PlusCal translation failed (log: $TOOLS/formal-pcal.log)"
      tail -5 "$TOOLS/formal-pcal.log" | sed 's/^/  /'
    else
      echo "== model checking (TLC, 2 workers, 2 events)"
      (
        cd "$ROOT/specs" && "$JAVA" -XX:+UseParallelGC -cp "$TOOLS_NATIVE/tla2tools.jar" tlc2.TLC \
          -config EventGrouping.cfg -metadir "$TOOLS_NATIVE/tlc-states" -workers 1 EventGrouping.tla
      ) >"$TLC_LOG" 2>&1
      if grep -q "No error has been found" "$TLC_LOG"; then
        TLA_STATUS=0
        echo "tla: PASS (log: $TLC_LOG)"
        grep -E "states generated|distinct states" "$TLC_LOG" | sed 's/^/  /'
      else
        echo "tla: FAIL (log: $TLC_LOG)"
        grep -E "Error:|Invariant .* violated|states generated" "$TLC_LOG" | head -6 | sed 's/^/  /'
      fi
    fi
  else
    echo "tla: could not bootstrap Java/TLA+ tools (log: $TLC_LOG empty)"
  fi
fi

# --- 4. Lean 4 proofs --------------------------------------------------------
LEAN_STATUS=1
if [ "${EVENFALL_FORMAL_SKIP_LEAN:-0}" = "1" ]; then
  echo "lean: skipped by EVENFALL_FORMAL_SKIP_LEAN=1"
else
  if bash "$ROOT/scripts/check-lean.sh"; then
    LEAN_STATUS=0
  fi
fi

echo "formal: drift=${DRIFT_COUNT} conformance=$([ "$BRIDGE_STATUS" -eq 0 ] && echo 1 || echo 0) tla=$([ "$TLA_STATUS" -eq 0 ] && echo 1 || echo 0) lean=$([ "$LEAN_STATUS" -eq 0 ] && echo 1 || echo 0)"
if [ "$BRIDGE_STATUS" -ne 0 ] || [ "$TLA_STATUS" -ne 0 ] || [ "$LEAN_STATUS" -ne 0 ]; then
  exit 1
fi
exit 0
