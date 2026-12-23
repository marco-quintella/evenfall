#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../../../.." && pwd)"
cd "$ROOT"
mkdir -p .tmp
START=$SECONDS
PROJECT="${EVENFALL_VERIFY_COMPOSE_PROJECT:-evenfall-verify}"
export POSTGRES_PASSWORD="verify-postgres-password"
export EVENFALL_DOMAIN="localhost:18443"
export EVENFALL_SECRET_KEY="verify-secret-key-not-for-production"
export EVENFALL_HTTP_PORT="18080"
export EVENFALL_HTTPS_PORT="18443"
export EVENFALL_CADDYFILE="./deploy/Caddyfile.internal"
export EVENFALL_METRICS_TOKEN="verify-metrics-token"
COMPOSE=(docker compose -p "$PROJECT" -f docker-compose.yml -f compose.caddy.yml)

cleanup() {
  "${COMPOSE[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
}
trap cleanup EXIT

"${COMPOSE[@]}" config >.tmp/evenfall-prod-config.yml
if grep -q 'published: "8080"' .tmp/evenfall-prod-config.yml; then
  echo "FAIL: api port 8080 is still published in the HTTPS override" >&2
  exit 1
fi
echo "ok: compose config valid and API port is not published"

"${COMPOSE[@]}" up -d --build
for _ in $(seq 1 60); do
  if curl -fsS --max-time 2 -k https://localhost:18443/healthz >.tmp/evenfall-health.json 2>/dev/null; then break; fi
  sleep 2
done
grep -q '"ok":true' .tmp/evenfall-health.json
echo "ok: HTTPS healthz"
curl -fsS -k https://localhost:18443/readyz >.tmp/evenfall-ready.json
grep -q '"ok":true' .tmp/evenfall-ready.json && grep -q '"migrations":7' .tmp/evenfall-ready.json
echo "ok: HTTPS readyz reports migrations"
curl -fsS -k -H "Authorization: Bearer ${EVENFALL_METRICS_TOKEN}" https://localhost:18443/metrics >.tmp/evenfall-metrics.txt
grep -q 'evenfall_queue_jobs' .tmp/evenfall-metrics.txt
echo "ok: authenticated metrics expose queue gauges"
curl -fsS -k https://localhost:18443/api/v1 >.tmp/evenfall-v1.json
grep -q '"version":"v1"' .tmp/evenfall-v1.json
curl -fsS -k https://localhost:18443/api/v1/openapi.json >.tmp/evenfall-openapi.json
grep -q '"/api/v1/events/{id}/replay"' .tmp/evenfall-openapi.json
echo "ok: v1 contract and OpenAPI served"

WORKER_HEALTH=""
for _ in $(seq 1 45); do
  WORKER_ID="$("${COMPOSE[@]}" ps -q worker 2>/dev/null || true)"
  if [ -n "$WORKER_ID" ]; then
    WORKER_HEALTH="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{end}}' "$WORKER_ID" 2>/dev/null || true)"
  fi
  if [ "$WORKER_HEALTH" = "healthy" ]; then break; fi
  sleep 2
done
if [ "$WORKER_HEALTH" != "healthy" ]; then
  echo "FAIL: worker healthcheck is $WORKER_HEALTH" >&2
  exit 1
fi
echo "ok: worker healthcheck healthy"

for service in api worker; do
  for key in EVENFALL_SECRET_KEY EVENFALL_ACTIVE_KEY_ID EVENFALL_OLD_SECRET_KEYS EVENFALL_WEBHOOK_ALLOW_PRIVATE PUBLIC_URL GITHUB_APP_ID GITHUB_APP_PRIVATE_KEY GITHUB_APP_SLUG GITHUB_WEBHOOK_SECRET; do
    "${COMPOSE[@]}" exec -T "$service" printenv "$key" >/dev/null || { echo "FAIL: $service missing $key" >&2; exit 1; }
  done
done
"${COMPOSE[@]}" exec -T api printenv EVENFALL_METRICS_TOKEN >/dev/null || { echo "FAIL: api missing EVENFALL_METRICS_TOKEN" >&2; exit 1; }
echo "ok: api and worker received secrets, keyring, webhook and GitHub App env"

STATUS="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 5 http://localhost:18080/healthz || true)"
if [ "$STATUS" = "301" ] || [ "$STATUS" = "308" ]; then
  echo "ok: HTTP redirects to HTTPS"
else
  echo "FAIL: expected HTTP redirect, got $STATUS" >&2
  exit 1
fi

curl -sS -k -D .tmp/evenfall-headers.txt -c .tmp/evenfall-cookies.txt -H 'content-type: application/json' \
  -d '{"email":"verify@example.com","password":"verify-password-123"}' \
  https://localhost:18443/api/auth/setup >.tmp/evenfall-setup.json
grep -q 'verify@example.com' .tmp/evenfall-setup.json
if ! grep -qi '^set-cookie:.*secure' .tmp/evenfall-headers.txt; then
  echo "FAIL: session cookie is missing Secure" >&2
  exit 1
fi
grep -qi '^set-cookie:.*httponly' .tmp/evenfall-headers.txt
echo "ok: HTTPS login sets Secure and HttpOnly cookie"

curl -sS -k -b .tmp/evenfall-cookies.txt -c .tmp/evenfall-cookies.txt -H 'content-type: application/json' \
  -d '{"name":"verify-app","repoUrl":"local:///nonexistent-verify-repo","branch":"main","repoToken":"verify-repo-token-secret"}' \
  https://localhost:18443/api/projects >.tmp/evenfall-project.json
if grep -q 'verify-repo-token-secret' .tmp/evenfall-project.json; then
  echo "FAIL: project response leaked the repository token" >&2
  exit 1
fi
grep -Eq '"dsn":"https://[0-9a-f]+@localhost:18443/' .tmp/evenfall-project.json
PROJECT_ID="$(python3 -c 'import json; print(json.load(open(".tmp/evenfall-project.json"))["id"])')"
echo "ok: HTTPS DSN uses the public origin"

curl -sS -k -b .tmp/evenfall-cookies.txt -H 'content-type: application/json' -X PUT \
  -d '{"smtp":{"host":"smtp.example.com","port":587,"from":"evenfall@example.com","user":"verify","pass":"verify-smtp-secret"}}' \
  https://localhost:18443/api/settings >.tmp/evenfall-settings.json
grep -q '"passSet":true' .tmp/evenfall-settings.json
if grep -q 'verify-smtp-secret\|verify-repo-token-secret' .tmp/evenfall-settings.json || grep -q 'verify-repo-token-secret' .tmp/evenfall-project.json; then
  echo "FAIL: settings response leaked a secret" >&2
  exit 1
fi
REPO_STORED="$("${COMPOSE[@]}" exec -T postgres psql -At -U evenfall -d evenfall -c "select t.repo_token from scan_targets t where t.project_id = '${PROJECT_ID}' and t.is_default")"
SMTP_STORED="$("${COMPOSE[@]}" exec -T postgres psql -At -U evenfall -d evenfall -c "select value->>'pass' from settings where key = 'smtp'")"
case "$REPO_STORED" in enc:v2:*) ;; *) echo "FAIL: repo token is not encrypted at rest" >&2; exit 1;; esac
case "$SMTP_STORED" in enc:v2:*) ;; *) echo "FAIL: SMTP password is not encrypted at rest" >&2; exit 1;; esac
echo "ok: repo token and SMTP password are encrypted at rest and write-only"

curl -sS -k -b .tmp/evenfall-cookies.txt -H 'content-type: application/json' \
  -d '{"name":"verify-hook","type":"webhook","target":"https://example.com/hook","secret":"verify-alert-secret","events":["issue.new"]}' \
  https://localhost:18443/api/alerts >.tmp/evenfall-alert.json
ALERT_ID="$(python3 -c 'import json; print(json.load(open(".tmp/evenfall-alert.json"))["id"])')"
if grep -q 'verify-alert-secret' .tmp/evenfall-alert.json; then
  echo "FAIL: alert response leaked the signing secret" >&2
  exit 1
fi
ALERT_STORED="$("${COMPOSE[@]}" exec -T postgres psql -At -U evenfall -d evenfall -c "select secret from alerts where id = '${ALERT_ID}'")"
case "$ALERT_STORED" in enc:v2:*) ;; *) echo "FAIL: alert signing secret is not encrypted at rest" >&2; exit 1;; esac
echo "ok: alert signing secret is encrypted at rest and write-only"
curl -sS -k -b .tmp/evenfall-cookies.txt -H 'content-type: application/json' \
  -d '{"name":"verify-slack","type":"slack","target":"https://hooks.slack.com/services/verify-channel-secret","events":["issue.new"]}' \
  https://localhost:18443/api/v1/alerts >.tmp/evenfall-slack.json
SLACK_ID="$(python3 -c 'import json; print(json.load(open(".tmp/evenfall-slack.json"))["id"])')"
if grep -q 'verify-channel-secret' .tmp/evenfall-slack.json; then echo "FAIL: slack target leaked in response" >&2; exit 1; fi
SLACK_STORED="$("${COMPOSE[@]}" exec -T postgres psql -At -U evenfall -d evenfall -c "select target from alerts where id = '${SLACK_ID}'")"
case "$SLACK_STORED" in enc:v2:*) ;; *) echo "FAIL: slack target is not encrypted at rest" >&2; exit 1;; esac
echo "ok: Slack target is encrypted at rest and hidden from responses"

curl -sS -k -b .tmp/evenfall-cookies.txt -H 'content-type: application/json' \
  -d '{"name":"nginx-prod","imageRef":"nginx:1.25"}' \
  "https://localhost:18443/api/projects/${PROJECT_ID}/targets" >.tmp/evenfall-image-target.json
TARGET_ID="$(python3 -c 'import json; print(json.load(open(".tmp/evenfall-image-target.json"))["id"])')"
curl -sS -k -b .tmp/evenfall-cookies.txt -H 'content-type: application/json' \
  -d "{\"targetId\":\"${TARGET_ID}\"}" \
  "https://localhost:18443/api/projects/${PROJECT_ID}/scans" >.tmp/evenfall-image-scan.json
SCAN_ID="$(python3 -c 'import json; print(json.load(open(".tmp/evenfall-image-scan.json"))["id"])')"
SCAN_STATUS="queued"
for _ in $(seq 1 120); do
  SCAN_STATUS="$("${COMPOSE[@]}" exec -T postgres psql -At -U evenfall -d evenfall -c "select status from scans where id='${SCAN_ID}'")"
  if [ "$SCAN_STATUS" = "done" ] || [ "$SCAN_STATUS" = "failed" ]; then break; fi
  sleep 2
done
if [ "$SCAN_STATUS" != "done" ]; then
  echo "FAIL: image scan status $SCAN_STATUS" >&2
  "${COMPOSE[@]}" exec -T postgres psql -At -U evenfall -d evenfall -c "select error from scans where id='${SCAN_ID}'" >&2 || true
  exit 1
fi
FINDINGS="$("${COMPOSE[@]}" exec -T postgres psql -At -U evenfall -d evenfall -c "select count(*) from findings where category='container' and status='open'")"
if [ "${FINDINGS:-0}" -lt 1 ]; then
  echo "FAIL: expected at least one open container finding" >&2
  exit 1
fi
echo "ok: production worker scanned nginx:1.25 and stored ${FINDINGS} container findings"

"${COMPOSE[@]}" exec -T postgres pg_dump -U evenfall -d evenfall -Fc >.tmp/evenfall-verify.dump
EVENFALL_COMPOSE_PROJECT="$PROJECT" bash scripts/restore.sh .tmp/evenfall-verify.dump --into evenfall_restore
ORIGINAL="$("${COMPOSE[@]}" exec -T postgres psql -At -U evenfall -d evenfall -c 'select count(*) from projects')"
RESTORED="$("${COMPOSE[@]}" exec -T postgres psql -At -U evenfall -d evenfall_restore -c 'select count(*) from projects')"
ORIGINAL_FINDINGS="$("${COMPOSE[@]}" exec -T postgres psql -At -U evenfall -d evenfall -c 'select count(*) from findings')"
RESTORED_FINDINGS="$("${COMPOSE[@]}" exec -T postgres psql -At -U evenfall -d evenfall_restore -c 'select count(*) from findings')"
if [ "$ORIGINAL" != "$RESTORED" ] || [ "$ORIGINAL_FINDINGS" != "$RESTORED_FINDINGS" ]; then
  echo "FAIL: restore mismatch projects ${ORIGINAL}->${RESTORED}, findings ${ORIGINAL_FINDINGS}->${RESTORED_FINDINGS}" >&2
  exit 1
fi
echo "ok: fresh restore via scripts/restore.sh (${ORIGINAL} project, ${ORIGINAL_FINDINGS} findings)"
echo "verify-production-install PASSED in $((SECONDS - START))s"
