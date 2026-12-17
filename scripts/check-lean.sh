#!/usr/bin/env bash
# Checks the Lean 4 proofs for the finding lifecycle and their bridge to the code.
#
#   bash scripts/check-lean.sh
#
# Components:
#   1. proofs  - compile proofs/FindingLifecycle.lean (no sorry, no errors)
#   2. bridge  - run proofs/Bridge.lean to print the model's transition table and
#                compare it with the real decideFindingTransition via
#                packages/core/test/lean-bridge.ts
#
# Summary line: lean: proofs=<0|1> bridge=<0|1>
set -u

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$ROOT"

TOOLS="$ROOT/.tools"
mkdir -p "$TOOLS"
PROOF_LOG="$TOOLS/lean-proofs.log"
BRIDGE_LOG="$TOOLS/lean-bridge.log"
TABLE="$TOOLS/lean-table.tsv"
BUILD="$TOOLS/lean-build"
mkdir -p "$BUILD"

native_path() {
  if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else echo "$1"; fi
}

find_lean() {
  local candidate
  candidate="$(find "$TOOLS/elan-home/toolchains" -maxdepth 4 -type f -name 'lean.exe' 2>/dev/null | head -1)"
  if [ -z "$candidate" ]; then
    candidate="$(find "$TOOLS/elan-home/toolchains" -maxdepth 4 -type f -name 'lean' 2>/dev/null | head -1)"
  fi
  if [ -n "$candidate" ]; then echo "$candidate"; return 0; fi
  if command -v lean >/dev/null 2>&1; then command -v lean; return 0; fi
  return 1
}

bootstrap_lean() {
  echo "lean: installing elan and the stable Lean 4 toolchain into .tools/elan-home ..."
  mkdir -p "$TOOLS/elan" "$TOOLS/elan-home"
  local os_name
  os_name="$(uname -s)"
  case "$os_name" in
    MINGW*|MSYS*|CYGWIN*)
      curl -fsSL --max-time 300 -o "$TOOLS/elan/elan.zip" \
        "https://github.com/leanprover/elan/releases/latest/download/elan-x86_64-pc-windows-msvc.zip" || return 1
      unzip -q -o "$TOOLS/elan/elan.zip" -d "$TOOLS/elan" || return 1
      ELAN_HOME="$(native_path "$TOOLS/elan-home")" "$TOOLS/elan/elan-init.exe" -y --no-modify-path --default-toolchain stable || return 1
      ELAN_HOME="$(native_path "$TOOLS/elan-home")" "$TOOLS/elan-home/bin/lean.exe" --version >/dev/null 2>&1 || return 1
      ;;
    Darwin)
      local darwin_arch="x86_64"
      [ "$(uname -m)" = "arm64" ] && darwin_arch="aarch64"
      curl -fsSL --max-time 300 -o "$TOOLS/elan/elan.tar.gz" \
        "https://github.com/leanprover/elan/releases/latest/download/elan-${darwin_arch}-apple-darwin.tar.gz" || return 1
      tar -xzf "$TOOLS/elan/elan.tar.gz" -C "$TOOLS/elan" || return 1
      chmod +x "$TOOLS/elan/elan-init"
      ELAN_HOME="$(native_path "$TOOLS/elan-home")" "$TOOLS/elan/elan-init" -y --no-modify-path --default-toolchain stable || return 1
      (cd "$TOOLS/elan-home/bin" && ELAN_HOME="$(native_path "$TOOLS/elan-home")" ./lean --version >/dev/null 2>&1) || return 1
      ;;
    *)
      local linux_arch="x86_64"
      case "$(uname -m)" in
        aarch64|arm64) linux_arch="aarch64" ;;
      esac
      curl -fsSL --max-time 300 -o "$TOOLS/elan/elan.tar.gz" \
        "https://github.com/leanprover/elan/releases/latest/download/elan-${linux_arch}-unknown-linux-gnu.tar.gz" || return 1
      tar -xzf "$TOOLS/elan/elan.tar.gz" -C "$TOOLS/elan" || return 1
      chmod +x "$TOOLS/elan/elan-init"
      ELAN_HOME="$(native_path "$TOOLS/elan-home")" "$TOOLS/elan/elan-init" -y --no-modify-path --default-toolchain stable || return 1
      ELAN_HOME="$(native_path "$TOOLS/elan-home")" "$TOOLS/elan-home/bin/lean" --version >/dev/null 2>&1 || return 1
      ;;
  esac
  return 0
}

PROOFS_STATUS=1
BRIDGE_STATUS=1

if ! LEAN="$(find_lean)"; then
  if bootstrap_lean; then
    LEAN="$(find_lean)" || { echo "lean: bootstrap finished but no lean binary was found"; exit 1; }
  else
    echo "lean: could not install Lean 4 (no network?)"
    echo "lean: proofs=0 bridge=0"
    exit 1
  fi
fi

LEAN_NATIVE="$(native_path "$LEAN")"
BUILD_NATIVE="$(native_path "$BUILD")"
TABLE_NATIVE="$(native_path "$TABLE")"

echo "== Lean 4 proofs (proofs/FindingLifecycle.lean)"
EXPECTED_THEOREMS="present_never_fixed absent_open_becomes_fixed absent_fixed_stays_fixed absent_ignored_stays_ignored rule_ignored_present_is_ignored fixed_regresses_when_present ignored_stays_ignored_under_rule created_iff_new_and_present absent_no_flags"
if grep -qE '(^|[^a-zA-Z])sorry([^a-zA-Z]|$)' "$ROOT/proofs/FindingLifecycle.lean"; then
  echo "lean: proofs/FindingLifecycle.lean contains sorry; an unfinished proof is not a proof"
  grep -n 'sorry' "$ROOT/proofs/FindingLifecycle.lean" | head -5 | sed 's/^/  /'
else
  (
    cd "$ROOT/proofs" && "$LEAN_NATIVE" -o "$BUILD_NATIVE/FindingLifecycle.olean" FindingLifecycle.lean
  ) >"$PROOF_LOG" 2>&1
  PROOF_EXIT=$?
  MISSING=""
  for name in $EXPECTED_THEOREMS; do
    if ! grep -qE "^theorem ${name}([[:space:]]|$)" "$ROOT/proofs/FindingLifecycle.lean"; then MISSING="$MISSING $name"; fi
  done
  THEOREM_COUNT=$(grep -cE '^theorem ' "$ROOT/proofs/FindingLifecycle.lean")
  FORBIDDEN="$(grep -nE '(^|[^A-Za-z_])(axiom|native_decide)([^A-Za-z_]|$)' "$ROOT/proofs/FindingLifecycle.lean" | head -3)"
  if [ "$PROOF_EXIT" -eq 0 ] && ! grep -q "error" "$PROOF_LOG" && [ -z "$MISSING" ] && [ -z "$FORBIDDEN" ] && [ "$THEOREM_COUNT" -eq 9 ]; then
    PROOFS_STATUS=0
    echo "lean: proofs PASS (log: $PROOF_LOG)"
    echo "  theorems: $THEOREM_COUNT (all expected names present)"
    grep -q "warning" "$PROOF_LOG" && echo "  warnings: $(grep -c 'warning' "$PROOF_LOG") (see log)"
  else
    echo "lean: proofs FAIL (log: $PROOF_LOG)"
    [ -n "$MISSING" ] && echo "  missing theorems:$MISSING"
    [ -n "$FORBIDDEN" ] && printf '  forbidden construct:\n%s\n' "$FORBIDDEN"
    [ "$THEOREM_COUNT" -ne 9 ] && echo "  expected 9 theorems, found $THEOREM_COUNT"
    head -12 "$PROOF_LOG" | sed 's/^/  /'
  fi
fi

echo "== Lean to TypeScript bridge (packages/core/test/lean-bridge.ts)"
if [ "$PROOFS_STATUS" -eq 0 ]; then
  (
    cd "$ROOT/proofs" && LEAN_PATH="$BUILD_NATIVE" "$LEAN_NATIVE" --run Bridge.lean
  ) >"$TABLE" 2>"$TOOLS/lean-bridge-eval.log"
  EVAL_STATUS=$?
  ROWS=$(($(wc -l <"$TABLE" | tr -d ' ') - 1))
  if [ "$EVAL_STATUS" -ne 0 ] || [ "$ROWS" -ne 28 ]; then
    echo "lean: bridge table generation FAIL (exit $EVAL_STATUS, rows $ROWS, log: $TOOLS/lean-bridge-eval.log)"
    head -6 "$TOOLS/lean-bridge-eval.log" | sed 's/^/  /'
  else
    EV_LEAN_TABLE="$TABLE_NATIVE" node --test --test-reporter=spec packages/core/test/lean-bridge.ts >"$BRIDGE_LOG" 2>&1
    NODE_STATUS=$?
    if [ "$NODE_STATUS" -eq 0 ]; then
      BRIDGE_STATUS=0
      echo "lean: bridge PASS ($ROWS rows compared with decideFindingTransition, log: $BRIDGE_LOG)"
    else
      echo "lean: bridge FAIL (log: $BRIDGE_LOG)"
      grep -E "not ok|AssertionError|mismatch|✖" "$BRIDGE_LOG" | head -6 | sed 's/^/  /'
    fi
  fi
else
  echo "lean: bridge skipped because the proofs did not compile"
fi

echo "lean: proofs=$([ "$PROOFS_STATUS" -eq 0 ] && echo 1 || echo 0) bridge=$([ "$BRIDGE_STATUS" -eq 0 ] && echo 1 || echo 0)"
if [ "$PROOFS_STATUS" -ne 0 ] || [ "$BRIDGE_STATUS" -ne 0 ]; then
  exit 1
fi
exit 0
