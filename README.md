# Evenfall

<p align="center">
  <img src="assets/logo/evenfall-banner.png" alt="Evenfall: One watch over code and runtime" width="760" />
</p>

**One watch over code and runtime.**

Evenfall is the self-hosted, open source answer to a stack split between Aikido Security and
Sentry. It scans a repository for secrets, vulnerable dependencies, IaC misconfigurations and
code patterns, scans container images from a registry, ingests errors from Sentry-compatible
SDKs, groups them into issues, gates pull requests at their commit, and correlates both halves
by commit and by file.

Status: v0.6.0 implemented and released in this repository.

## Quickstart with Docker Compose

```sh
cp .env.example .env     # set POSTGRES_PASSWORD and PUBLIC_URL
docker compose up -d --build
```

Open `http://localhost:8080`, create the admin account, create a project (an `https://` Git
URL, or `local:///path/to/repo` for a directory the worker container can read), and press
**Scan now**. The project page shows the Sentry DSN to put into any Sentry SDK
(`@sentry/node`, `sentry-sdk`, browsers). Use the **Images** tab to add a remote registry image
and scan it with Trivy. The **Team** page creates single-use invite links for viewers and
maintainers, and each project's **Gate** tab holds the pull request policy and exceptions.

### Production with HTTPS

```sh
cp .env.example .env     # set POSTGRES_PASSWORD, EVENFALL_DOMAIN and EVENFALL_SECRET_KEY
EVENFALL_DOMAIN=evenfall.example.com EVENFALL_SECRET_KEY=... \
  docker compose -f docker-compose.yml -f compose.caddy.yml up -d --build
```

Caddy obtains certificates for the domain and proxies to the API; the API port is no longer
published on the host, registry tokens, repository tokens, SMTP passwords and alert signing
secrets are encrypted at rest with `EVENFALL_SECRET_KEY`, and the worker has a healthcheck.
Back up Postgres with `scripts/backup.sh`. Restore into a fresh database with
`scripts/restore.sh <dump>` and verify it before cutover; add `--replace` during a maintenance
window to stop API/worker, preserve the old database and switch over. Keep `EVENFALL_SECRET_KEY`
with the database backup; see secret rotation below.

### Rotating the secret key

Stored secrets use `enc:v2:<keyId>:...`; legacy `enc:v1` rows still decrypt. To rotate without
losing access, generate a new key, set `EVENFALL_SECRET_KEY` to it and `EVENFALL_ACTIVE_KEY_ID`
to a new id, move the old secret into `EVENFALL_OLD_SECRET_KEYS` (a JSON object such as
`{"old":"..."}`), restart API and worker, then run:

```sh
evenfall keyring status
docker compose exec -T api evenfall keyring rotate --confirm-backup --batch 200
```

Take a database backup first; `rotate` refuses without `--confirm-backup`. It rewrites SMTP,
repository, registry and alert secrets in bounded batches and prints progress. Keep the old key
until a second run reports `rewritten 0`, then remove it from `EVENFALL_OLD_SECRET_KEYS` and
restart. `enc:v1` rows are accepted during rotation only.

### API v1, channels and events

`/api/v1` is the versioned contract surface; `/api` remains a legacy alias. `GET /api/v1/openapi.json`
returns the OpenAPI 3.1 document and a test fails if any app route is missing from it. Alerts support
`slack` and `discord` in addition to `webhook` and `email`; Slack/Discord webhook URLs are encrypted
with the keyring and never returned by the API. `GET /api/v1/events` lists the outbound event catalog,
and `POST /api/v1/events/:id/replay` requires an `Idempotency-Key` header and queues matching alerts
without duplicating work for the same key. API tokens accept optional `expiresInDays`; expired tokens
return 401.

### Readiness, metrics and workers

`GET /healthz` is liveness; `GET /readyz` checks database connectivity and applied migrations.
Setting `EVENFALL_METRICS_TOKEN` enables `GET /metrics` behind a bearer token:

```sh
curl -H "Authorization: Bearer $EVENFALL_METRICS_TOKEN" http://localhost:8080/metrics
```

It exposes `evenfall_queue_jobs`, `evenfall_queue_oldest_pending_seconds`, `evenfall_scans_active`,
`evenfall_scans_oldest_active_seconds` and `evenfall_build_info`. Worker replicas are supported:
jobs claim with `SKIP LOCKED`, while scheduled scans, sweeps and pruning run under one Postgres
advisory lock. Each worker keeps its own heartbeat healthcheck. Run one API process per install
for now: login throttling and ingest rate limits are per-process memory; use a reverse proxy for
shared limits if you run API replicas, or wait for a shared limiter.

### CI gate

```sh
evenfall gate --url https://evenfall.example.com --token "$EVENFALL_TOKEN" \
  --project my-app --commit "$GITHUB_SHA" --sarif evenfall.sarif
```

The gate scans the commit on the Evenfall server, compares against the default branch baseline
and exits `0` on pass, `1` on new risk allowed by the policy, `2` on bad arguments or auth and
`3` on a scan or infrastructure error. Without `--fail-on`, the project Gate policy applies;
passing `--fail-on new:medium` overrides it for that run. The composite Action in
`.github/actions/gate/` wraps the same command and writes a job summary and SARIF. Set
`pr-comment: true` to create or update one sticky Markdown comment on a pull request and
`upload-sarif: true` to upload with `github/codeql-action/upload-sarif`. Those inputs default
to off; see the Action's input descriptions for the permissions they need.

Against a running stack the acceptance path runs with a Git URL the worker can clone. The
default `local://` seed repository only works when the worker runs from this source tree:

```sh
EVENFALL_URL=http://localhost:8080 EVENFALL_REPO_URL=https://github.com/<you>/<repo>.git bash scripts/demo.sh
```

It creates the admin and a project, runs a real scan, sends a crash over the DSN with the
scanned commit in the release tag, and prints the correlated URLs.

## Install from npm

The `evenfall` package ships the API, worker, domain packages and web console. It needs Node 24
or newer, a Postgres database, and the Gitleaks, Trivy and Semgrep executables on `PATH` or
set through `GITLEAKS_BIN`, `TRIVY_BIN` and `SEMGREP_BIN`.

```sh
DATABASE_URL=postgres://evenfall:evenfall@127.0.0.1:5432/evenfall npx evenfall
```

That starts the API and worker together. Install it globally to keep the `evenfall` command:

```sh
npm install -g evenfall
evenfall api      # HTTP API, runs migrations on boot
evenfall worker   # scans, event grouping, alerts and pruning
```

`evenfall --help` lists the environment variables. The Docker Compose path above remains the
recommended all-in-one install; the npm package runs the Node processes directly.

## Run from source

Requirements: Node 24 or newer (the code runs TypeScript directly), Postgres 17, git, and the
three scanners. `scripts/install-tools.sh` downloads gitleaks and trivy into `.tools/` and
installs semgrep with uv or prints the pip command.

Start a development Postgres on the port the tests and defaults use:

```sh
docker run --name evenfall-pg -e POSTGRES_USER=evenfall -e POSTGRES_PASSWORD=evenfall \
  -e POSTGRES_DB=evenfall -p 55432:5432 -d postgres:17-alpine
```

```sh
export DATABASE_URL=postgres://evenfall:evenfall@127.0.0.1:55432/evenfall
npm install
bash scripts/install-tools.sh
node apps/api/src/main.ts      # http://localhost:8080, applies migrations on boot
node apps/worker/src/main.ts   # scans, grouping, alerts, pruning
```

The worker finds binaries through `GITLEAKS_BIN`, `TRIVY_BIN`, `SEMGREP_BIN`, or `.tools/`.
The Trivy vulnerability database is cached in `.tools/trivy-cache` and needs network access
the first time.

## What v0.4 ships

| Half | Capability | Status |
| --- | --- | --- |
| Before it ships | Secret scanning (Gitleaks) | yes |
| Before it ships | Dependency vulnerabilities (Trivy) | yes |
| Before it ships | Infrastructure as code misconfigurations (Trivy) | yes |
| Before it ships | Static analysis (Semgrep, 18 bundled rules, own license) | yes |
| After it ships | Sentry SDK compatible ingest (`/envelope/` and `/store/`, gzip/deflate) | yes |
| After it ships | Issue grouping, stack traces, breadcrumbs, tags, releases | yes |
| Together | Release to scan by commit, error issue to findings by file | yes |
| Alerts | Email over SMTP and JSON webhook with HMAC signature, retries, delivery log | yes |
| Accounts | First-run admin, sessions, API tokens scoped to a project | yes |
| Ops | Healthcheck, daily retention prune, optional scan schedule, scan log | yes |
| v0.2 Before it ships | Container image targets, remote registry scanning with Trivy, container category, target-scoped findings and alerts | yes |
| v0.2 Before merge | `evenfall gate`, baseline on the default branch, `fail-on` thresholds, SARIF 2.1.0, composite GitHub Action, server-side CI scans | yes |
| v0.2 Ops | `compose.caddy.yml` with automatic HTTPS, secure cookies, worker healthcheck, encrypted registry credentials, backup and restore scripts | yes |
| v0.3 Team | Workspace roles (owner, maintainer, viewer), single-use invite links, last-owner protection, access audit, Team screen | yes |
| v0.3 Secrets | Repository tokens and SMTP passwords encrypted at rest (`enc:v1:`), idempotent boot rewrite of legacy plaintext, write-only API fields | yes |
| v0.3 Gate | Project gate policy, exceptions with owner and expiry, gate run detail, sticky PR comment and opt-in SARIF upload in the Action | yes |
| v0.4 GitHub App | Installation claim with signed state, one repository mapping per project, pull request webhooks with delivery dedupe, one native `Evenfall Gate` check per head commit with inline annotations, no sticky comment, no workflow required | yes |
| v0.4 Image gate | Gate an immutable image digest against the latest completed non-CI scan of an image target, with project policy and exceptions, without persisting CI findings; CLI `--image-target` and `--digest` plus Action inputs | yes |
| v0.4 Project access | Project access mode `workspace` (default, grants dormant) or `restricted` (ungranted members get 404), per-project member grants, effective role is the higher of workspace role and grant, workspace owners cannot be locked out, access audit and Access tab | yes |
| v0.4.1 Safety patch | Compose passes secrets, GitHub App variables and worker `PUBLIC_URL`; image tags track the package; scheduled maintenance uses a Postgres advisory lock; alert routes are owner-only and alert signing secrets encrypt at rest; restore targets a fresh database; v0.4 upgrade fixture and release checklist | yes |
| v0.5 Keyring | `enc:v2` with key id, `EVENFALL_ACTIVE_KEY_ID` and `EVENFALL_OLD_SECRET_KEYS` keyring, mixed v1/v2 decrypt, `evenfall keyring rotate --confirm-backup` bounded rewrite with progress | yes |
| v0.5 Operations | Retention cleanup for expired sessions/invitations and old webhook deliveries/check runs; `/readyz`; bearer-protected Prometheus `/metrics`; documented worker replicas and single-API rate-limit limit; restore drill via `scripts/restore-drill.sh` | yes |
| v0.6 API v1 | `/api/v1` aliases over the existing app with legacy `/api` kept, OpenAPI 3.1 route coverage test and `/api/v1/openapi.json` | yes |
| v0.6 Channels | Slack and Discord alert channels with channel-specific payload formatting, `enc:v2` webhook URLs, retry on failure | yes |
| v0.6 Events | `outbound_events` catalog, versioned webhook/event envelope, replay API with `Idempotency-Key`, delivery event linkage, optional API token expiry | yes |

Out of scope for 0.4: fork pull requests, repository rulesets, merge queues, a standalone GitHub App
comment, autofix, Code Scanning replacement, gating mutable image tags, SBOM, DAST, CSPM, session
replay, AI chat, Slack and Discord formatters, Helm and Kubernetes, OTLP tracing, SSO/OIDC, SCIM,
multi-tenant billing, organization roles, session management as a feature, and local Docker socket
scanning.

### Native GitHub checks (optional)

Set `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY` (PEM; literal `\n` accepted), `GITHUB_APP_SLUG` and
`GITHUB_WEBHOOK_SECRET`, restart the API and worker, then open **Integrations** in the console to
finish the installation and map one repository per project. The App needs Checks write, Pull
requests read and Metadata read; it never requests Contents, so scans keep using the project git
target and its encrypted credentials. Without these variables GitHub routes return
`503 {"error":"github app not configured"}` and every other feature works unchanged.

### Gate a container image digest

```sh
evenfall gate --url https://evenfall.example.com --token "$EVENFALL_TOKEN" \
  --project my-app --image-target web --digest "sha256:<64 lowercase hex>"
```

The server requires an image target in that project with a completed non-CI baseline scan; it
runs a CI scan of `image-ref@sha256:...`, evaluates the project gate policy and returns the gate
result without replacing findings. The composite Action accepts `image-target` and `digest` in
place of `commit`.

## Tests and verification

| Command | What it proves | Needs |
| --- | --- | --- |
| `npm run typecheck` | Strict TypeScript across the repo | Node |
| `npm test` | Unit and integration: domain rules, role matrix, single-use invites, last-owner protection, secret keyring, legacy v1/v2 decrypt, rotation, gate policy and exceptions, project-scoped access and effective roles, image digest gate, SQL migrations and job queue, scanner parsers, image findings, API routes, v1 aliases and OpenAPI route coverage, Slack/Discord payloads and retry, event replay idempotency, token expiry, readiness/metrics, target CRUD and credential handling, CLI keyring and gate, sticky PR comment and SARIF, worker grouping, alerts, pruning, two-worker drain, image lifecycle and CI gate without mutating findings, scan lifecycle with the real scanners, concurrency bridge | Postgres at `DATABASE_URL` (default `postgres://evenfall:***@127.0.0.1:55432/evenfall`), git, `.tools/` scanners (`scripts/install-tools.sh`), network for the first Trivy database download |
| `npm run test:e2e` | Real HTTP server, worker and Postgres: setup, scan, ingest, correlation, webhook, policy-driven gate, owner invites viewer, viewer reads gate and policy controls, project-scoped access in the browser, GitHub App claim/map/webhook/check run against a fake GitHub API, plus the browser flow in Chromium with screenshots, and the built documentation site (links, search, drawer navigation, mobile layout) | Postgres, `.tools/` scanners, cached Playwright Chromium |
| `npm run docs:build` | Static documentation site in `_site/` from `site/`, with relative links for GitHub Pages | Node |
| `npm run test:upgrade` | Sanitized v0.1 data applies the 0.2 through 0.6 migrations, and a v0.5 fixture preserves GitHub checks and project access across the 0.6 migration; both encrypt legacy repository tokens and alert secrets | Postgres (also runs inside `npm test`) |
| `npm run check:release` | Package, lockfile, healthz, SARIF, compose tags, docs version, support policy, v0.4 fixture and release evidence all agree | Node |
| `npm run test:restore` | Starts an isolated Compose Postgres, dumps it, restores through `scripts/restore.sh` into a fresh database, compares counts and checks the live database was untouched | Docker Compose |
| `npm run test:image` | Real Trivy scans a versioned OCI fixture from a registry and reports lodash 4.17.15 with a resolved digest | Docker or an existing registry fixture, `.tools/` Trivy; run by the `image` CI job |
| CI `action` job | Starts Postgres, API and worker inside the runner and exercises the composite gate Action against localhost for a passing baseline and a blocked PR | Runs in GitHub Actions with `.tools/` scanners; no external instance or secrets |
| CI `github` job | Runs the GitHub App and Integrations e2e flows against a local fake GitHub API with no repository secrets | Runs in GitHub Actions with `.tools/` scanners and Playwright Chromium |
| `npm run formal` | TLA+/PlusCal model checked by TLC (`specs/EventGrouping.tla`), the Postgres conformance bridge, and Lean 4 proofs for the finding lifecycle (`proofs/FindingLifecycle.lean`) with a Lean-to-TypeScript transition-table bridge | Node, Postgres; downloads a portable JRE, `tla2tools` and Lean 4 (`elan`) into `.tools/` on first run |

Three project-local skills teach agents how to verify changes:

- `.cursor/skills/verify-evenfall/` launches an isolated stack on port 3847, checks it, drives
  the browser through setup, a real scan, triage and error correlation, and keeps evidence in
  `docs/verification/evidence/`.
- `.cursor/skills/verify-event-grouping/` owns the concurrency property: concurrent grouping
  counts each error event exactly once (TLA+ plus the Postgres bridge). Run its check with
  `bash scripts/check-formal.sh`.
- `.cursor/skills/verify-finding-lifecycle/` owns the Lean 4 proofs: the finding lifecycle never
  fixes a seen finding, fixes absent open ones, reopens regressions and respects ignore windows.
  Run its check with `bash scripts/check-lean.sh`.

## Documentation site

The docs site in `site/` builds to `_site/` with no framework:

```sh
npm run docs:build
```

Open `_site/index.html`, or serve `_site/` with any static server. All links are relative, so
the same output works from a GitHub Pages project path. `.github/workflows/pages.yml` builds
and deploys `_site/` on pushes to `main` that touch the site; the repository's Pages source
must be set to GitHub Actions.

## Repository layout

```
apps/api/            Hono API: auth, projects, findings, issues, alerts, Sentry ingest, static web
apps/worker/         pg-backed job loop: scan.run, event.group, alert.send, prune.run, schedule
apps/web/public/     SPA (app.js, styles.css, index.html) served by the API
packages/core/       domain types, fingerprints, grouping, findings lifecycle, Sentry parser
packages/db/         SQL migrations and Postgres helpers (pool, tx, queue)
packages/scanners/   Gitleaks / Trivy / Semgrep adapters and the bundled Semgrep ruleset
specs/               PlusCal/TLA+ model for event grouping
proofs/              Lean 4 model, 9 theorems and the transition-table bridge
docker/              api and worker images
scripts/             check-formal.sh, check-lean.sh, build-site.mjs, demo.sh, install-tools.sh
site/                Documentation site source: page fragments, styles, app.js, config
tests/fixtures/      seed-repo with one planted problem per scanner category
tests/e2e/           HTTP, browser and documentation-site end-to-end tests
.cursor/skills/      verify-evenfall, verify-event-grouping, verify-finding-lifecycle
docs/                identity, naming, plan, verification evidence
bin/evenfall.js      CLI: start/api/worker plus the CI gate command
deploy/              Caddyfile for production and internal TLS verification
compose.caddy.yml    production HTTPS override
```

Stack as built: Node 24+ running TypeScript directly, Hono, Postgres (schema and queue in one
database, `FOR UPDATE SKIP LOCKED` job claiming), a build-free vanilla SPA, and `pg` with plain
SQL migrations. `docs/plan-v0.1.md` lists where that differs from the original plan and why.

## Screenshots

| Findings | Ignored finding | Correlated issue |
| --- | --- | --- |
| ![Findings](docs/verification/evidence/drive-findings.png) | ![Ignored finding](docs/verification/evidence/drive-finding-ignored.png) | ![Issue detail](docs/verification/evidence/drive-issue-correlated.png) |

More in `docs/verification/evidence/` and the design record in `docs/prototypes/`.

## Documentation

- [docs/identity.md](docs/identity.md): name, story, voice, palette, type, logo rules
- [docs/naming.md](docs/naming.md): naming research and rejected candidates
- [docs/plan-v0.1.md](docs/plan-v0.1.md): scope, architecture, data model, milestones, as built
- [docs/plan-v0.2.md](docs/plan-v0.2.md): container images, CI gate, production install and verification plan
- [docs/plan-v0.3.md](docs/plan-v0.3.md): team access, secret hardening, gate policy and PR feedback plan
- [docs/plan-v0.4.md](docs/plan-v0.4.md): native GitHub checks, image digest gate and project-scoped access plan
- [docs/plan-v0.5.md](docs/plan-v0.5.md): keyring rotation, operator cleanup, readiness and queue metrics plan
- [docs/plan-v0.6.md](docs/plan-v0.6.md): API v1, Slack/Discord channels, event catalog and replay plan
- [docs/prototypes/v0.6/](docs/prototypes/v0.6/): v0.6 contract, channel and replay prototype notes
- [docs/roadmap-v1.0.md](docs/roadmap-v1.0.md): measured v0.4 baseline, version policy, patch lanes and recorded releases decisions through 1.0.0
- [docs/adr/](docs/adr/): architecture decision records for the v1.0 roadmap (key rotation, worker scheduling, backup and restore)
- [docs/prototypes/](docs/prototypes/): the v0.1, v0.3 and v0.4 UI prototypes and their design decision records
- [docs/verification/evidence/](docs/verification/evidence/): screenshots, formal proofs, compose smoke
- [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md), [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)

## License

AGPL-3.0-only. See [LICENSE](LICENSE).
