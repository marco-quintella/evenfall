# Evenfall v0.5 plan: trust the operator

Goal: make a self-hosted install safe to operate through key rotation, bounded cleanup and
observable worker scale-out without adding new scanners or changing the 0.4 data model.

## Bar

An operator can rotate `EVENFALL_SECRET_KEY` without downtime or secret loss, prune expired
sessions/invitations and stale GitHub/webhook rows on a schedule, see queue health at `/readyz`
and `/metrics`, and add worker replicas without duplicate scheduled scans. One API process per
install is documented because login/ingest rate limits are in-memory.

## Delivered

- **S-01 keyring**: `enc:v2:<keyId>:...` AES-256-GCM envelopes; `EVENFALL_ACTIVE_KEY_ID` and
  `EVENFALL_OLD_SECRET_KEYS` (JSON id->secret); mixed `enc:v1`/old `enc:v2` decrypt; boot
  validation; `evenfall keyring status` and `evenfall keyring rotate --confirm-backup --batch N`
  rewrite SMTP, repository, registry and alert secrets in bounded transactions with progress.
- **S-02 cleanup and restore**: daily prune deletes expired sessions, expired or old
  accepted/revoked invitations, webhook deliveries older than 30 days and check runs older than
  90 days alongside existing event/alert/job retention. `scripts/restore.sh` restores into a
  fresh database and verifies; `scripts/restore-drill.sh` (`npm run test:restore`) proves it.
- **S-03 operations**: `/readyz` reports DB and migration readiness; `/metrics` requires
  `EVENFALL_METRICS_TOKEN` and exposes queue gauges, oldest pending jobs, active scans and build
  version. Two-worker drain and scheduler lock tests cover replica behavior; Compose and docs
  pass `PUBLIC_URL`, secret keyring and metrics token.

## Out of scope

SSO/OIDC, SCIM, new scanners, Kubernetes/Helm, multi-tenant/billing, shared API rate-limit
store, OTLP, Slack/Discord channels, source maps, findings/scans deletion before project
deletion, and KMS integrations.

## Evidence

`docs/verification/evidence/production-install.txt` (HTTPS Compose, readiness, protected metrics,
keyring env, encrypted secrets, image scan, fresh restore), `restore-drill.txt`,
`upgrade-fixture.txt`, `oci-image.txt`, `compose-smoke.txt`; CI test/e2e/github/image/action,
Snyk/GitGuardian and `npm run formal`.
