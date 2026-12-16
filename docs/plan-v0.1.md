# Evenfall 0.1 plan

## Goal and bar

One `docker compose up -d` on a 2 vCPU, 4 GB RAM Linux box gives a working Evenfall at
`http://localhost:8080`. An existing app starts sending errors by setting one Sentry DSN. A
public or private Git repository gets its first security scan from the UI. Both halves land
in one project view, and a release links the errors of a commit to the findings of that same
commit.

The bar for 0.1.0: a person who has never seen the project can go from `git clone` to a
grouped error issue and a triaged security finding in under 10 minutes, reading only the
README.

## What the user gets

| Area | In 0.1 |
| --- | --- |
| Projects | One project per repository. Repo URL, optional token, branch, optional scan schedule |
| Security scan | Gitleaks, Trivy (dependencies and IaC), Semgrep with a bundled ruleset |
| Findings | Normalised list, deduplicated across scans, states open, fixed, ignored, reopened |
| Error ingest | Sentry envelope and store endpoints, DSN per project, gzip and deflate bodies |
| Error issues | Grouping into issues, event counts, first and last seen, stack traces, breadcrumbs, tags, release and environment filters |
| Correlation | Error issue shows findings in the same commit and the same files |
| Alerts | SMTP email and generic JSON webhook, per event type, test button |
| Accounts | Single workspace, first-run admin, session cookie, API tokens |
| Ops | Healthcheck endpoints, daily retention prune, scan job log |

## Non-goals for 0.1

- DAST, API fuzzing, surface or domain monitoring.
- Cloud posture management, Kubernetes scanning, VM scanning.
- Container registry scanning and malware detection. Trivy image scanning comes in 0.2.
- Performance tracing, session replay, profiling, uptime checks, log ingestion.
- User invites, roles, SSO, OIDC, multi-tenancy.
- AI autofix, automatic pull requests, reachability analysis.
- Helm chart. A compose override with Caddy for TLS comes after 0.1.0.

## Architecture

Three containers. Two images, both built from this repository.

| Container | Image | Role |
| --- | --- | --- |
| `postgres` | `postgres:17-alpine` | Database, queue and cache in one |
| `api` | `evenfall/api:0.1.0` (built locally by compose; plan originally named ghcr.io/evenfall/api) | HTTP: UI, JSON API, Sentry ingest |
| `worker` | `evenfall/worker:0.1.0` (built locally by compose; no registry publish workflow in 0.1) | Queue jobs, scanners, alerts, pruning |

Volumes: `pgdata`, `trivy-cache`, and a scratch volume for cloned repositories, wiped after
each scan.

Compose file sets healthchecks on `postgres` and `api`; `worker` has no healthcheck in 0.1.
`api` waits for `postgres` healthy. `worker` waits for `api` healthy so migrations run once, in
the API on boot.

### Stack

- Runtime: Node 24+ running TypeScript directly (type stripping). As built: npm scripts at
  the repo root instead of a pnpm workspace, because the local pnpm shim was broken and the
  root package needs no workspace publish.
- API: Hono on `@hono/node-server`. Small, fast, no framework magic on the ingest path.
- UI: a build-free SPA in `apps/web/public` (`index.html`, `app.js`, `styles.css`) served by
  the API. As built: replaces Nuxt 4 SPA mode so the image has no build step and the UI can be
  driven and inspected as plain files. The UI sits behind a login, so server rendering buys
  nothing.
- Worker: plain Node process, same monorepo packages.
- Queue: the `jobs` table in Postgres claimed with `UPDATE ... FOR UPDATE SKIP LOCKED` inside
  `claimJob` in `packages/db`. As built: replaces pg-boss with about 40 lines of SQL so the
  claim semantics are visible and testable in one place.
- DB access: `pg` with SQL migrations in `packages/db/migrations` and a hand-written migrator
  (advisory lock, `schema_migrations`). As built: replaces Drizzle to avoid a codegen step in
  the verification path.
- Validation at boundaries: explicit checks in `apps/api/src/app.ts` and the worker's scanner
  adapters. As built: no Zod, to keep the dependency surface small.
- Tests: `node --test` with `node:assert/strict` for unit, integration and browser e2e
  (`playwright-core` against cached Chromium). Integration tests run against a real Postgres.
  `scripts/demo.sh` runs the 0.1 acceptance path against a live stack.

Why this stack: it matches the operator's existing pnpm monorepo workflow, keeps two images,
and avoids a second language on the scan path. Postgres handles both the event store and the
queue at the single-box scale 0.1 targets.

### Repository layout

```
apps/
  api/src/         Hono server (app.ts, util.ts, main.ts), Sentry ingest, static web serving
  worker/src/      job loop (worker.ts, main.ts): scan, group, alerts, prune, schedule
  web/public/      SPA served by the API
packages/
  core/src/        domain: types, severities, fingerprints, grouping, lifecycle, Sentry parser
  db/              SQL migrations and Postgres helpers (pool, tx, queue, settings)
  scanners/        adapters per scanner: run, parse, map to Finding, bundled semgrep rules
specs/             PlusCal/TLA+ EventGrouping.tla and its TLC config
docker/            api.Dockerfile, worker.Dockerfile (scanner binaries inside)
docker-compose.yml, .env.example
tests/             fixtures/seed-repo, e2e/ (HTTP and browser)
scripts/           demo.sh+mjs, check-formal.sh, install-tools.sh
.cursor/skills/    verify-evenfall, verify-event-grouping
```

## Data model

All tables carry `created_at` and `updated_at` where it makes sense.

| Table | Purpose | Key columns |
| --- | --- | --- |
| `users` | Single workspace admin | `email`, `password_hash` (scrypt, built with Node crypto; plan originally said argon2id) |
| `sessions` | Login sessions | `user_id`, `expires_at`, `token_hash` |
| `api_tokens` | CI and automation | `name`, `token_hash`, `project_id` nullable, `last_used_at` |
| `settings` | Instance settings | `key`, `value` jsonb (SMTP, retention, instance URL) |
| `projects` | One repo each | `slug`, `name`, `repo_url`, `repo_token` (plaintext column in 0.1, not encrypted at rest), `branch`, `scan_schedule_seconds` |
| `project_keys` | DSN keys | `project_id`, `public_key`, `active` |
| `scans` | One scan run | `project_id`, `trigger`, `status`, `commit_sha`, `ref`, `scanner_versions`, `error` |
| `findings` | Current finding state | unique `(project_id, fingerprint)`; `category`, `scanner`, `rule_id`, `severity`, `title`, `description`, `file_path`, `line`, `package`, `package_version`, `fixed_version`, `cve`, `status`, `first_seen_at`, `last_seen_at`, `fixed_at`, `raw` |
| `finding_ignores` | Ignore rules | `project_id`, `fingerprint` nullable, `rule_id` nullable, `path_glob` nullable, `reason`, `expires_at`, `created_by` |
| `error_issues` | Grouped error state | unique `(project_id, fingerprint)`; `title`, `culprit`, `level`, `status`, `event_count`, `first_seen_at`, `last_seen_at`, `release_first`, `release_last`, `users_seen` |
| `error_events` | Raw events | `issue_id`, `project_id`, `event_id` uuid, `received_at`, `timestamp`, `release`, `environment`, `payload` jsonb |
| `alerts` | Alert targets | `project_id` nullable, `type`, `target`, `events`, `enabled` |
| `alert_deliveries` | Outbox and log | `alert_id`, `subject`, `body`, `status`, `error`, `sent_at` |

`error_events.payload` stores the parsed envelope event for 30 days. A daily prune job deletes
older rows; `error_issues` rows stay.

Queue tables belong to pg-boss and live in its own schema.

## Sentry compatible ingest

The smallest surface that makes official SDKs work unchanged.

- DSN shape: `http://<public_key>@<host>:<port>/<project_id>`. The key resolves to
  `project_keys`; unknown key gets `401` with `X-Sentry-Error`.
- Endpoints: `POST /api/:projectId/envelope/` and `POST /api/:projectId/store/`.
- Auth: `X-Sentry-Auth` header (`sentry_key`, `sentry_version=7`, `sentry_client`) or the
  `sentry_key` query parameter. Both accepted.
- Encodings: gzip, deflate, identity. Body limit 1 MiB compressed, 4 MiB inflated.
- Envelope items: `event` processed. `session`, `client_report`, `attachment`, `transaction`
  are accepted, counted as ignored, and dropped.
- `store` answers `200 {"id": "<event_id>"}`. `envelope` answers `200` with the SDK's expected
  envelope response.
- CORS: `*` on ingest paths so browser SDKs work.
- Grouping: use the SDK `fingerprint` when present. Otherwise hash exception type plus the top
  in-app frame (module, function, normalised file path) plus a message template with numbers,
  hex and UUIDs replaced by placeholders. `culprit` is the top in-app frame.
- Audit tag: every event carries `received_at` from the server clock. SDK timestamps are kept
  but never trusted for ordering.

Acceptance proven with `@sentry/node` 10.x, `@sentry/browser` 10.x and `sentry-sdk` Python
3.x. Same five repeated crashes from each SDK must yield one issue with count 5.

## Scanners

All three binaries ship inside the worker image and run as subprocesses with a fixed timeout
of 10 minutes per scanner and a 2 GB memory cap. Each adapter writes scanner output to JSON
and maps it into `FindingInput`.

| Tool | License | Finds | Command in 0.1 |
| --- | --- | --- | --- |
| Gitleaks | MIT | Secrets in git history and working tree | `gitleaks git --report-format json` |
| Trivy | Apache-2.0 | Dependency CVEs from lockfiles, IaC misconfigurations | `trivy fs --scanners vuln,misconfig --format json` |
| Semgrep | LGPL-2.1 engine | Code patterns, our bundled ruleset | `semgrep scan --json --config <bundled>` |

Semgrep ruleset decision: the community `semgrep-rules` repository reports `NOASSERTION` on
its license, and the registry rules carry usage restrictions. 0.1 ships an original ruleset
in `packages/scanners/rules/`, 18 high-signal rules across JavaScript and TypeScript, Python
and Go, under the project license. Users can add their own Semgrep config paths or URLs in
project settings. The exact Semgrep rule license is re-checked before any third-party rule
is bundled.

Trivy needs its vulnerability database. The worker fetches it on first run into `trivy-cache`
and refreshes it daily. The README states that first scan requires outbound network access
unless the operator mounts a pre-seeded cache.

Scan flow: job `scan.run` clones the branch shallow with the project token, strips
credentials from the remote URL, runs the three adapters in parallel, writes findings, then
deletes the checkout.

## Findings lifecycle

Fingerprints are stable across scans, so a second scan of the same commit creates zero new
findings.

| Category | Fingerprint input |
| --- | --- |
| secret | `secret`, rule id, file path, hash of the secret value |
| dependency | `dep`, ecosystem, package, version, CVE id |
| iac | `iac`, rule id, file path, resource address |
| sast | `sast`, rule id, file path, normalised code snippet, enclosing function |

Rules:

- Seen again in the current scan: update `last_seen_at`, keep status.
- Absent from the current scan while `open`: set `fixed`, record `fixed_at`.
- Present again after `fixed` or `ignored` expired: set `open` and raise a regression alert.
- Ignore: per finding or by rule id and path glob, with a required reason and optional expiry
  date. Expired ignores reactivate the finding on the next scan.
- Critical and high findings never come from a scanner without a CWE or CVE reference when the
  scanner provides one. Findings without an id keep the raw scanner payload linked.

Each finding detail page shows the raw scanner record behind a disclosure, the first and last
scan, and the remediation text when the scanner supplies one.

## Correlation

Two joins, both cheap enough to do at read time in 0.1.

1. **Release to scan.** Extract a commit SHA from the event `release` field with a tolerant
   regex (7 to 40 hex characters). Find the latest finished scan whose `commit_sha` starts
   with that prefix. If found, the error issue header shows the security summary of that
   commit: counts by severity, and a link to the filtered findings list.
2. **Frame to finding.** Normalise up to five in-app stack frames of the latest event to
   repo-relative paths, using the scan's repo root recorded in `scans.raw`. Match against
   `findings.file_path` in the same project. The issue page lists matching findings with
   their severity and line.

Correlation results are labelled as matches, never as causal claims.

## Alerts

- Event types: `finding.new_critical`, `finding.regression`, `issue.new`, `issue.regression`.
- Targets: SMTP email and generic webhook. Webhook body is JSON with `type`, `project`,
  `title`, `url`, `severity`, and an `event` object. An `X-Evenfall-Signature` header carries
  an HMAC-SHA256 of the body with the target secret.
- Delivery goes through pg-boss with three retries and exponential backoff. Every attempt is
  written to `alert_deliveries` and visible in the UI.
- Alerts are off by default. The settings page has a test button per target.

## UI surfaces

1. `/setup` first-run admin creation. Shown only while `users` is empty.
2. `/login`.
3. `/` overview: two columns, one per half. Findings (Watch blue) and Errors (Ember), each with
   open counts by severity and a 14-day bar strip.
4. `/projects` and `/projects/:slug` project setup: repo, branch, DSN with copy button, API
   token creation, scan schedule.
5. `/projects/:slug/findings` filterable list: category, severity, status, scanner, path.
6. `/projects/:slug/findings/:id` detail: code context, raw record, ignore action, linked
   error issues for the same file.
7. `/projects/:slug/errors` issue list: status, level, events, last seen, release filter.
8. `/projects/:slug/errors/:id` detail: latest stack trace, breadcrumbs, tags, event count
   chart, linked findings for the same release and files.
9. `/projects/:slug/scans` scan history with per-scanner duration and errors.
10. `/settings` tokens, alerts, SMTP, event retention.

Design rules come from `docs/identity.md`. Dark theme only in 0.1.

## Milestones

Each milestone ends in a check that a script or a person can run.

### M0: Skeleton and compose (2 days)

Monorepo, migration runner, healthchecks, Dockerfiles, compose file, CI with typecheck, tests
and formal checks (`.github/workflows/ci.yml`; no separate lint step in 0.1), LICENSE, README
quickstart.

Check: `docker compose up -d` builds from clean, `curl localhost:8080/healthz` returns ok,
CI is green on push, `docker compose down -v` leaves no volumes.

### M1: Accounts, projects, UI shell (3 days)

Setup, login, sessions, API tokens, project CRUD, DSN key generation, Nuxt shell with the
identity applied: palette, type, mark, sidebar.

Check: fresh volume shows `/setup`, creating an admin logs in, a project created through the
UI has a working key and token, logout ends the session.

### M2: Error tracking (5 days)

Envelope and store ingest, queue handoff, grouping, issue list and detail, release and
environment filters, daily prune.

Check: the three SDKs from the ingest section send to the compose stack. Five identical
crashes make one issue with count 5. Bad key returns 401. A 1.5 MiB gzipped event is rejected
with 413. After forcing the prune job, events older than retention are gone and the issue
stays.

### M3: Security scanning (6 days)

Worker image with the three binaries, clone with token, adapters, fingerprinting, lifecycle,
ignores, findings list and detail, scan history.

Check: a seed repository with a planted `AKIA` style key, a lockfile pinning a CVE version, a
Dockerfile running as root and a SQL string concatenation returns one finding in each
category on first scan. A second scan of the same commit adds zero findings. Fixing the
Dockerfile and rescanning marks that finding fixed. An ignore with a 1-day expiry keeps it
ignored, and an expired ignore reactivates it on the next scan.

### M4: Correlation, alerts, release polish (4 days)

Release to scan and frame to finding joins, email and webhook alerts, settings pages, README
with screenshots, `scripts/demo.sh`, tag `v0.1.0`.

Check: `scripts/demo.sh` on a clean compose stack prints the demo path end to end. A new
error issue triggers the webhook once and the delivery log shows 200. An error event whose
release is the seeded commit shows the scan summary for that commit. A frame in
`src/checkout.ts` lists the seeded finding in that file.

Total: roughly 20 working days for one developer.

## Risks and mitigations

| Risk | Mitigation |
| --- | --- |
| Sentry envelope edge cases across SDK versions | Tolerate unknown items, never fail the whole envelope on one bad item. 0.1 tests hand-built envelopes covering the SDK shape; no real SDK fixture test shipped |
| Trivy database fetch fails behind a proxy or offline | Document the cache volume and pre-seed path, surface the download error in the scan log |
| Scanner licence surprises | Only MIT and Apache-2.0 binaries and an original Semgrep ruleset shipped; licence check noted in the repo |
| Worker image size from Python plus Semgrep | Multi-stage build, no pip cache, check image under 900 MB |
| Repo clone credentials leak into logs | Remote URL is built in memory, credentials stripped before any log line. 0.1 stores `repo_token` plaintext in Postgres (no encryption at rest yet) |
| Postgres as queue and event store contends on small boxes | Indexes on `project_id, status` and `received_at`; event payloads pruned daily; swap to a dedicated queue service only if measured |

## After 0.1

Container image scanning, SARIF upload for CI, GitHub App for pull request checks, default
branch diff on push, OTel trace ingest, Slack and Discord formatting, a `compose.caddy.yml`
override for automatic HTTPS, read-only viewer accounts.

## License

AGPL-3.0-only. The copyleft keeps a hosted, closed fork from competing with the project while
leaving self-hosting, internal modification and contribution unrestricted. The decision is
revisited only if adoption data argues for a permissive licence.

## As built (0.1.0)

Everything in M0 through M4 is implemented and verified in this repository. The main
deviations from the plan above are recorded in the Stack section: npm scripts, a build-free
SPA instead of Nuxt, `pg` with SQL migrations instead of Drizzle, a `jobs` table claimed with
`SKIP LOCKED` instead of pg-boss, no Zod, `node --test` instead of Vitest, scrypt instead of
argon2id, plaintext `repo_token` instead of encrypted at rest, local-built images instead of
ghcr.io, no worker healthcheck, hand-built Sentry envelopes instead of real SDK fixtures, and
no lint script in CI (typecheck, unit tests and formal checks run in the workflow). README
screenshots and the `v0.1.0` tag are added with the release on `main`.

Verified on 2026-12-16:

- `npm test` covers domain rules, migrations, queue claim, scanner parsers, API routes and the
  worker: grouping, webhook/email alerts with retries, prune, schedule, and the scan lifecycle
  with the real gitleaks, trivy and semgrep binaries (findings in all four categories, no new
  findings on a second scan of the same commit, fixed findings on a Dockerfile fix, ignore
  with expiry, regression on reopen).
- `npm run test:e2e` runs the real HTTP server, worker and Postgres: setup, API-token scan
  trigger, five Sentry envelopes grouped into one issue, release to scan correlation, file to
  finding correlation, webhook signature, and the same story through Chromium in the real UI.
  Screenshots are in `docs/verification/evidence/` (`findings.png`, `issue-correlated.png`).
- Docker Compose: both images build and the stack comes up healthy; a scan ran inside the
  worker container with gitleaks 8.30.1, trivy 0.77.0 and semgrep 1.189.0
  (`docs/verification/evidence/compose-smoke.txt`).
- Formal check: `bash scripts/check-formal.sh` prints `formal: drift=0 conformance=1 tla=1
  lean=1`. The PlusCal model `specs/EventGrouping.tla` is checked by TLC (2 workers, 2 events,
  235 states generated) for `ExactlyOnce`, and the Postgres conformance bridge runs the real
  `processEventGroup` concurrently. Both layers were seen to fail on mutants
  (`docs/verification/evidence/formal-spec-mutant.txt`,
  `docs/verification/evidence/formal-code-break.txt`).
- Lean 4: `proofs/FindingLifecycle.lean` models `decideFindingTransition` and proves 9 theorems
  (seen findings never fixed, absent open findings fixed, fixed stays fixed, ignored stays
  ignored while active, rule ignores, regression on reopen, no double `newlyIgnored`, `created`
  only for seen new findings, absent never flagged). `proofs/Bridge.lean` prints the 28-row
  transition table and `packages/core/test/lean-bridge.ts` compares it with the real
  TypeScript function. Proof and bridge mutants both fail
  (`docs/verification/evidence/formal-lean-proof-mutant.txt`,
  `docs/verification/evidence/formal-lean-code-break.txt`). Skill:
  `.cursor/skills/verify-finding-lifecycle/`.
- Verification skills: `.cursor/skills/verify-evenfall/` drove an isolated stack (launch,
  doctor, browser drive, cleanup) and kept its evidence in `docs/verification/evidence/`.

