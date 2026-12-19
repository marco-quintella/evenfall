#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../../../.." && pwd)"
cd "$ROOT"
docker compose -p evenfall-verify -f docker-compose.yml -f compose.caddy.yml down -v --remove-orphans
rm -f /tmp/evenfall-verify.dump /tmp/evenfall-cookies.txt
