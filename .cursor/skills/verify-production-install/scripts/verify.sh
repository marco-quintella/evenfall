#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../../../.." && pwd)"
cd "$ROOT"
PROJECT="${EVENFALL_VERIFY_COMPOSE_PROJECT:-evenfall-verify}"
export POSTGRES_PASSWORD="verify-postgres-password"
export EVENFALL_DOMAIN="localhost:18443"
export EVENFALL_SECRET_KEY="verify-secret-key-not-for-production"
export EVENFALL_HTTP_PORT="18080"
export EVENFALL_HTTPS_PORT="18443"
export EVENFALL_CADDYFILE="./deploy/Caddyfile.internal"
COMPOSE=(docker compose -p "$PROJECT" -f docker-compose.yml -f compose.caddy.yml)

cleanup() {
  "${COMPOSE[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
}
trap cleanup EXIT

"${COMPOSE[@]}" config >/tmp/evenfall-prod-config.yml
if grep -q 'published: "8080"' /tmp/evenfall-prod-config.yml; then
  echo "FAIL: api port 8080 is still published in the HTTPS override" >&2
  exit 1
fi
echo "ok: compose config valid and API port is not published"

"${COMPOSE[@]}" up -d --build
for _ in $(seq 1 60); do
  if curl -fsS --max-time 2 -k https://localhost:18443/healthz >/tmp/evenfall-health.json; then break; fi
  sleep 2
done
grep -q '"ok":true' /tmp/evenfall-health.json
echo "ok: HTTPS healthz"

STATUS="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 5 http://localhost:18080/healthz || true)"
if [ "$STATUS" = "301" ] || [ "$STATUS" = "308" ]; then
  echo "ok: HTTP redirects to HTTPS"
else
  echo "FAIL: expected HTTP redirect, got $STATUS" >&2
  exit 1
fi

curl -sS -k -D /tmp/evenfall-headers.txt -c /tmp/evenfall-cookies.txt -H 'content-type: application/json' \
  -d '{"email":"verify@example.com","password":"verify-password-123"}' \
  https://localhost:18443/api/auth/setup >/tmp/evenfall-setup.json
grep -q 'verify@example.com' /tmp/evenfall-setup.json
if ! grep -qi '^set-cookie:.*secure' /tmp/evenfall-headers.txt; then
  echo "FAIL: session cookie is missing Secure" >&2
  exit 1
fi
grep -qi '^set-cookie:.*httponly' /tmp/evenfall-headers.txt
echo "ok: HTTPS login sets Secure and HttpOnly cookie"

"${COMPOSE[@]}" exec -T postgres pg_dump -U evenfall -d evenfall -Fc >/tmp/evenfall-verify.dump
"${COMPOSE[@]}" exec -T postgres createdb -U evenfall evenfall_restore
"${COMPOSE[@]}" exec -T postgres pg_restore --no-owner -U evenfall -d evenfall_restore < /tmp/evenfall-verify.dump
ORIGINAL="$("${COMPOSE[@]}" exec -T postgres psql -At -U evenfall -d evenfall -c 'select count(*) from projects')"
RESTORED="$("${COMPOSE[@]}" exec -T postgres psql -At -U evenfall -d evenfall_restore -c 'select count(*) from projects')"
if [ "$ORIGINAL" != "$RESTORED" ]; then
  echo "FAIL: restore project count $RESTORED != $ORIGINAL" >&2
  exit 1
fi
echo "ok: backup and restore round trip"
echo "verify-production-install PASSED"
