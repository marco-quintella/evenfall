#!/usr/bin/env bash
# Downloads gitleaks and trivy into .tools/ and prints how to install semgrep.
# The API and worker pick the binaries up from .tools/ automatically.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
TOOLS="$ROOT/.tools"
mkdir -p "$TOOLS"

GITLEAKS_VERSION="${GITLEAKS_VERSION:-8.30.1}"
TRIVY_VERSION="${TRIVY_VERSION:-0.77.0}"

case "$(uname -s)" in
  MINGW*|MSYS*|CYGWIN*)
    OS=windows
    ;;
  Darwin)
    OS=macos
    ;;
  *)
    OS=linux
    ;;
esac

if [ "$OS" = "windows" ]; then
  [ -x "$TOOLS/gitleaks.exe" ] || {
    curl -fsSL -o "$TOOLS/gitleaks.zip" "https://github.com/gitleaks/gitleaks/releases/download/v${GITLEAKS_VERSION}/gitleaks_${GITLEAKS_VERSION}_windows_x64.zip"
    unzip -q -o "$TOOLS/gitleaks.zip" gitleaks.exe -d "$TOOLS"
    rm -f "$TOOLS/gitleaks.zip"
  }
  [ -x "$TOOLS/trivy.exe" ] || {
    curl -fsSL -o "$TOOLS/trivy.zip" "https://github.com/aquasecurity/trivy/releases/download/v${TRIVY_VERSION}/trivy_${TRIVY_VERSION}_windows-64bit.zip"
    unzip -q -o "$TOOLS/trivy.zip" trivy.exe -d "$TOOLS"
    rm -f "$TOOLS/trivy.zip"
  }
elif [ "$OS" = "macos" ]; then
  [ -x "$TOOLS/gitleaks" ] || {
    curl -fsSL -o "$TOOLS/gitleaks.tar.gz" "https://github.com/gitleaks/gitleaks/releases/download/v${GITLEAKS_VERSION}/gitleaks_${GITLEAKS_VERSION}_darwin_arm64.tar.gz"
    tar -xzf "$TOOLS/gitleaks.tar.gz" -C "$TOOLS" gitleaks
    rm -f "$TOOLS/gitleaks.tar.gz"
  }
  [ -x "$TOOLS/trivy" ] || {
    curl -fsSL -o "$TOOLS/trivy.tar.gz" "https://github.com/aquasecurity/trivy/releases/download/v${TRIVY_VERSION}/trivy_${TRIVY_VERSION}_macOS-ARM64.tar.gz"
    tar -xzf "$TOOLS/trivy.tar.gz" -C "$TOOLS" trivy
    rm -f "$TOOLS/trivy.tar.gz"
  }
else
  [ -x "$TOOLS/gitleaks" ] || {
    curl -fsSL -o "$TOOLS/gitleaks.tar.gz" "https://github.com/gitleaks/gitleaks/releases/download/v${GITLEAKS_VERSION}/gitleaks_${GITLEAKS_VERSION}_linux_x64.tar.gz"
    tar -xzf "$TOOLS/gitleaks.tar.gz" -C "$TOOLS" gitleaks
    rm -f "$TOOLS/gitleaks.tar.gz"
  }
  [ -x "$TOOLS/trivy" ] || {
    curl -fsSL -o "$TOOLS/trivy.tar.gz" "https://github.com/aquasecurity/trivy/releases/download/v${TRIVY_VERSION}/trivy_${TRIVY_VERSION}_Linux-64bit.tar.gz"
    tar -xzf "$TOOLS/trivy.tar.gz" -C "$TOOLS" trivy
    rm -f "$TOOLS/trivy.tar.gz"
  }
fi

if ! command -v semgrep >/dev/null 2>&1 && [ ! -x "$TOOLS/semgrep" ] && [ ! -x "$TOOLS/semgrep.exe" ]; then
  if command -v uv >/dev/null 2>&1; then
    echo "semgrep not found: installing with uv tool install semgrep"
    uv tool install semgrep
    if [ -x "$HOME/.local/bin/semgrep.exe" ]; then cp "$HOME/.local/bin/semgrep.exe" "$TOOLS/semgrep.exe"; fi
    if [ -x "$HOME/.local/bin/semgrep" ] && [ "$OS" != "windows" ]; then cp "$HOME/.local/bin/semgrep" "$TOOLS/semgrep"; fi
  elif [ "$OS" != "windows" ] && command -v python3 >/dev/null 2>&1; then
    echo "semgrep not found: installing into .tools/semgrep-venv with pip"
    python3 -m venv "$TOOLS/semgrep-venv"
    "$TOOLS/semgrep-venv/bin/python" -m pip install --quiet --upgrade pip
    "$TOOLS/semgrep-venv/bin/python" -m pip install --quiet semgrep
    ln -sf "$TOOLS/semgrep-venv/bin/semgrep" "$TOOLS/semgrep"
  else
    echo "semgrep not found: install it with 'pip install semgrep' or 'uv tool install semgrep'"
  fi
fi

echo "tools in $TOOLS:"
ls -1 "$TOOLS" | grep -E '^(gitleaks|trivy|semgrep)' || true
