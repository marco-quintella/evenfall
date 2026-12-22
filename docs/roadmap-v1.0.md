# Evenfall roadmap to 1.0

Status: decisions recorded on 2026-12-22 from product and architecture agent reviews (ADR 0004); ready for implementation sequencing. Nothing here is implemented beyond v0.4.0. The current baseline is tag `v0.4.0` on commit `ea0f05f` (2026-12-22).

## Goal and bar for 1.0

Evenfall 1.0 is a stable self-hosted contract, not a feature-complete clone of Aikido or Sentry.
The promise is:

- an operator can install, upgrade, back up, restore and rotate secrets without losing data or
  manually editing the database;
- a small team can run the product with local accounts or an identity provider, with auditable
  access changes and no shared admin password;
- the HTTP API, CLI, action inputs, SARIF output, webhook signatures, environment variables and
  SQL schema are versioned and documented, and a patch cannot break them;
- the security scanner and error tracker keep their current strengths: one deploy file, a
  repository baseline gate, container image scanning, error grouping and release/file correlation.

Pre-1.0 minors may add features and additive migrations. From `1.0.0`, SemVer is strict: patches
fix behaviour or security without breaking API, CLI, env, schema or data; breaking changes wait
for 2.0. The roadmap proposes what enters before 1.0 and what waits. Decisions from the product
and architecture review are recorded at the end (ADR 0004).

## Measured baseline

Recorded in `docs/verification/evidence/roadmap-baseline.txt` on 2026-12-22.

| Check | Observed |
| --- | --- |
| Package / tag / release | `evenfall@0.4.0`, tag and GitHub release `v0.4.0`, commit `ea0f05f` |
| npm | `0.1.0`, `0.2.0`, `0.3.0`, `0.4.0`; `latest=0.4.0`; placeholder `0.0.0-stage` from npm staged publishing |
| API surface | 66 route registrations, 6 migrations, 22 application tables plus `schema_migrations` |
| Worker | 6 queues: `event.group`, `scan.run`, `github.check`, `alert.send`, `alert.test`, `prune.run` |
| Typecheck | pass |
| Unit/integration | 58/58 pass, 106.97 s |
| E2E | 10/10 pass, 170.07 s |
| Image scan | 1/1 pass against local Trivy fixture, 1.54 s |
| Docs | 6 pages, 8 assets, 47 search entries |
| Formal | `drift=0 conformance=1 tla=1 lean=1` |
| npm audit | 0 vulnerabilities (root lockfile) |
| Snyk root | 1 medium, `SNYK-JS-PGPROTOCOL-23400642`, `pg-protocol@1.16.1`, `fixedIn: []` |
| Snyk fixtures | `lodash@4.17.15` advisories in `tests/fixtures/seed-repo` and `.tmp` are intentional fixture data; scope release checks to the root lockfile |
| GitHub | no open issues; PR #24 merged; releases exist for v0.2-v0.4, tag v0.1 has no GitHub release |

Limitations of the baseline: timings are one workstation run, not capacity benchmarks; there is
no load test, no upgrade fixture newer than v0.1, and no v0.4 verification evidence in
`docs/verification/evidence/`. Size bands in this roadmap are inferred from the code and gaps, not
from a measured velocity model.

## Release policy

### Version meanings

| Kind | Allowed contents | Not allowed |
| --- | --- | --- |
| Patch `0.x.y` / `1.x.y` | Bug fixes, security fixes, dependency bumps with a compatible API, documentation/evidence corrections, operational scripts, test/fixture additions, additive schema only when a bug cannot be fixed otherwise and upgrade/rollback is proven | New product capability, breaking API/CLI/env/data change, removing a supported path |
| Minor `0.x.0` | New backward-compatible capability, additive migrations, new env/config with safe defaults, deprecations announced before removal | Silent breaking changes; destructive migrations without backup/rollback instructions |
| `1.0.0` | Contract freeze, removal of deprecated pre-1.0 paths, release/security audit, docs and upgrade proof | New feature pillars; use a later minor or 2.0 |
| `1.x.0` / `2.0.0` | 1.x adds compatible features; 2.0 is the next breaking window | Breaking change in a patch |

### Patch lanes

Patches are operation, not roadmap filler. A patch number is assigned only when a real trigger
exists. Each minor line gets three lanes:

1. **Security/dependency lane**: advisories with a fixed version, auth bypass, secret handling,
   injection, SSRF, denial of service in a shipped path. Target: patch as soon as the fix is
   verified; keep a documented workaround for anything unfixed.
2. **Correctness/upgrade lane**: data corruption, broken migration, restore/backup failure,
   scheduler or queue duplicate, regression in a supported release path.
3. **Release truth lane**: stale docs/evidence, wrong image tags, missing fixture, broken
   quickstart or package metadata that would mislead an operator.

There is no pre-assigned patch calendar. For every line `0.N.y`, the first patch is triggered by
the items below, then only by new triggers. A minor may ship with no patch if none fires; the
release gate still runs.

Known patch candidate: **0.4.1** (release truth and scheduling safety). Current advisory state
adds no second patch: root Snyk has one medium with no fixed version (`pg-protocol`); watch it and
publish `0.4.2` only when upstream provides a fixed release or a validated mitigation is needed.
The fixture `lodash` advisories are excluded by scope, not suppressed by code changes.

### Support, upgrade and rollback contract

- Supported upgrade path: every release migrates in place from the previous minor and from the
  current sanitized fixture set. The v0.1 fixture remains the long path; add a fixture for each
  shipped minor before the next minor (v0.3, v0.4, then v0.5...).
- Migrations are forward-only and additive where possible. A release that removes or rewrites a
  column must have a backup/restore rehearsal and an upgrade test; rollback is restore from the
  pre-upgrade backup with the matching `EVENFALL_SECRET_KEY`, not a reverse migration.
- Patch releases do not change the public HTTP contract or require a new migration unless a
  documented migration is unavoidable; in that case publish upgrade notes and a restore test.
- Deprecation: announce in release notes and docs, keep at least one minor of overlap before
  removal, and list removals in the next minor's `Out of scope / Removed` section. A 1.x breaking
  removal is never allowed in a patch.
- Support window (D6): current minor plus previous minor for security/correctness fixes; older
  lines best-effort and no new features. Patch releases are trigger-driven. Verified security
  fixes target 14 days when an upstream fix or mitigation exists; otherwise publish a mitigation.

### Release gates (every patch and minor)

1. `npm run typecheck`, `npm test`, `npm run test:e2e`, `npm run test:image`, `npm run formal`,
   `npm run docs:build`.
2. `npm run test:upgrade` covers the previous line fixture; new migrations require a new fixture.
3. `npm pack` from a clean tree; install the tarball in a clean directory and run `--version` and
   a CLI smoke.
4. Compose quickstart smoke with `.env` values actually reaching `api` and `worker`; verify
   `EVENFALL_SECRET_KEY`, `PUBLIC_URL` and optional `GITHUB_APP_*` wiring.
5. Backup/restore drill per minor and before the 1.0 tag; verify row counts and boot decryption.
6. CI `test`, `e2e`, `github`, `image`, `action`, plus Snyk root lockfile scope and GitGuardian.
7. Release checklist: version bump in package/lock/healthz/SARIF/CLI, README/docs site update,
   refreshed evidence, tag, GitHub release, npm publish, digest-pinned container images with
   SBOM/provenance from 0.9 onward, upgrade notes.

## What v0.4.0 leaves on the table

These are observable gaps, not feature wishes. Sources are in the baseline evidence file.

| Area | Gap | Source |
| --- | --- | --- |
| Compose wiring | images still `0.3.0`; `EVENFALL_SECRET_KEY` only in caddy override; `GITHUB_APP_*` not passed to api/worker; worker lacks `PUBLIC_URL`; base compose falls back to dev secret key | `docker-compose.yml`, `compose.caddy.yml`, `.env.example` |
| Docs and support | site pages say 0.3.0 and omit GitHub App variables; SECURITY says 0.1.x; evidence files are v0.3 runs | `site/pages/configuration.html`, `verification.html`, `overview.html`, `SECURITY.md`, `docs/verification/evidence/` |
| Upgrade fixtures | only `tests/fixtures/v0.1-upgrade.sql`; no v0.3/v0.4 fixture; next migration has no previous-line rehearsal | `tests/fixtures/`, `packages/db/test/upgrade.test.ts` |
| Worker scheduling | every worker ticks the scheduler; concurrent ticks create duplicate scheduled scans | `apps/worker/src/worker.ts`; ADR 0002 |
| Backup/restore | in-place `--clean` restore blocks under an active reader; no drill in the gate; restore docs assume a quiet stack | `scripts/restore.sh`; ADR 0003 |
| Secret rotation | one key, no key id; changing `EVENFALL_SECRET_KEY` makes stored secrets unreadable at boot | `packages/db/src/secrets.ts`, `packages/core/src/index.ts`; ADR 0001 |
| Session/data lifecycle | 30-day sessions with no list/revoke or cleanup; no retention for scans/findings/audit/check rows/webhook deliveries; rate limits are per-process memory | `apps/api/src/app.ts`, `apps/api/src/util.ts`, `packages/db/src/index.ts` |
| Alert visibility and secrets | `GET /api/alerts` and `GET /api/alert-deliveries` require only a session and return all projects; alert `secret` is plaintext in Postgres | `apps/api/src/app.ts` (`/api/alerts`, `/api/alert-deliveries`), architecture review |
| Integration contract | no API version prefix/OpenAPI artifact; CLI/action/API drift is only caught by tests; no Slack/Discord channel; no token expiry/rotation | route list, alert delivery, `site/pages/configuration.html` |
| Identity | local password accounts only; no SSO/OIDC, SCIM, or session management | auth code, out-of-scope lists |
| Deployment | no registry images, no Helm/Kubernetes path; Compose builds local tags | `docker-compose.yml`, README |
| Error tracking depth | no issue assignment/ownership or bulk triage workflow; no source-map upload; no SBOM export | UI/API routes, schema, out-of-scope lists |

## Candidate catalog and traceability

Each candidate points to its origin and the proposed home. Items not selected before 1.0 are
explicitly deferred; this is a cutline, not a backlog dump.

| ID | Candidate | Origin / evidence | Classification | Proposed home |
| --- | --- | --- | --- | --- |
| R-01 | Compose env pass-through (`EVENFALL_SECRET_KEY`, `GITHUB_APP_*`, worker `PUBLIC_URL`), image tags, `.env.example` | baseline, compose files | patch (release truth) | 0.4.1 |
| R-02 | Scheduler leader lock + concurrent-scheduler regression test | ADR 0002, spike | patch (correctness) | 0.4.1 |
| R-03 | Safe restore procedure + restore drill evidence; document key retention | ADR 0003, spike | patch/ops | 0.4.1 then gate |
| R-04 | Refresh docs site, SECURITY supported versions, v0.4 evidence, v0.4 upgrade fixture | baseline | patch (release truth) | 0.4.1 |
| R-05 | Release checklist/script for version/docs/evidence/fixture checks | baseline drift | patch/ops | 0.4.1 |
| R-06 | Alert routes owner-only/project-scoped and alert `secret` encrypted with the existing `enc:v1` envelope, per the v0.4 plan | baseline, architecture review | patch (security) | 0.4.1 |
| S-01 | Secret keyring + `enc:v2` key id + bounded rotation (covers scan tokens, SMTP and alert secrets) | ADR 0001, spike | minor security | 0.5.0 |
| S-02 | Restore-to-fresh-database tool and backup/restore gate; retention cleanup for expired sessions/invitations/webhook/check rows | ADR 0003, baseline | minor ops | 0.5.0 |
| S-03 | Worker scale-out documentation + readiness/metrics for queue and worker; rate-limit/session state limits documented or shared | ADR 0002, spike, architecture review | minor ops | 0.5.0 |
| S-04 | Session list/revoke/idle expiry, logout all, token expiry/rotation | baseline auth gaps | minor identity/security | 0.7.0 (tokens split optional) |
| A-01 | Versioned HTTP API (`/api/v1` + compatibility alias), OpenAPI 3.1 artifact and route contract tests | 66 routes, CLI/action callers | minor contract | 0.6.0 |
| A-02 | Alert channels: Slack and Discord formatters, target encryption/routing; keep JSON webhook/email | 0.3/0.4 out-of-scope list | minor integration | 0.6.0 (D4) |
| A-03 | Outbound event catalog and delivery replay/retry inspection; token expiry | alerts/deliveries, API tokens | minor integration | 0.6.0 |
| I-01 | OIDC authorization-code + PKCE login, discovery, email/domain/group claim mapping, local fallback | out-of-scope list repeated in 0.3/0.4 | minor identity | 0.7.0 (D1) |
| I-02 | Session management UI/API and audit coverage for identity events | baseline sessions | minor identity | 0.7.0 |
| I-03 | SCIM 2.0 provisioning and organization roles | out-of-scope lists | enterprise; deferred post-1.0 | D1/D3 |
| T-01 | Issue ownership/assignment, bulk triage, saved filters/views, notes/activity | error issue routes/UI; Sentry parity gap | minor workflow | 0.8.0 (D4) |
| T-02 | SBOM export (CycloneDX/SPDX) and scanner provenance for git/image scans | Trivy capability, out-of-scope list (SBOM) | minor evidence | 0.8.0 |
| T-03 | Fork pull request checks, rulesets/merge queue, standalone App comments, Code Scanning replacement | 0.4 out-of-scope list, architecture review | deferred post-1.0 | D7 |
| P-01 | Helm chart / Kubernetes manifests, external Postgres chart path | deployment gap, repeated out-of-scope | deferred post-1.0/1.x | D2 |
| P-02 | Cursor pagination and load/soak tests for findings/issues/scans; connection/job limits | fixed `limit` queries in `app.ts` | minor scale | 0.9.0 |
| P-03 | Registry-published API/worker images with digest + SBOM/provenance; single version source; digest-pinned Compose install | compose local tags, architecture review | release ops | 0.9.0 / 1.0.0 (D5) |
| C-01 | 1.0 contract freeze: API/CLI/env/SARIF/schema migration policy, deprecation removals, security review, upgrade matrix, restore and fresh-install proof | roadmap bar | release | 1.0.0 |
| D-01 | DAST, CSPM, image gate by mutable tag, auto-bootstrap image baseline, local Docker socket scanning | 0.2-0.4 out-of-scope lists | post-1.0 | deferred |
| D-02 | OTLP trace ingestion, replay, AI autofix, source maps, deeper automation | out-of-scope lists, D4 | post-1.0 | deferred |
| D-03 | External secret-manager integrations beyond key rotation; SCIM/billing/multi-tenant/org roles | out-of-scope lists, D1/D3 | post-1.0 | deferred |
| D-04 | Helm/Kubernetes as a supported deployment matrix | D2 | post-1.0/1.x | deferred |

### Version map

Each minor is capped at three pillars. Acceptance is phrased as an observable check. Size bands
are `S` (small), `M` (medium), `L` (large), inferred from touched surfaces and migration count.

| Version | Theme | Pillars / scope | Out / cutline | Schema and migration | Acceptance and evidence | Size / risk |
| --- | --- | --- | --- | --- | --- | --- |
| **0.4.1** | Release truth and safety patch | R-01 compose/env/tags; R-02 scheduler lock; R-06 alert visibility/scoping + encrypted alert secrets; R-03/R-04/R-05 docs, evidence, v0.4 fixture, restore procedure, release checklist | No new product feature; no schema rewrite | No new migration expected; fixture and scripts only | Fresh Compose quickstart sees secret key and optional GitHub env; two concurrent schedulers create one scan; non-owner cannot read alerts or deliveries and alert secrets are `enc:v1:` at rest; restore drill passes; docs site has no 0.3/0.4 contradictions; `npm pack` smoke; all gates green; evidence refreshed under v0.4.1 | S / medium: touches release surface and worker lock, high blast radius if rushed |
| **0.5.0** | Trust the operator | S-01 keyring + `enc:v2` rotation (scan tokens, SMTP, alert secrets); S-02 restore-to-fresh + cleanup/retention; S-03 worker replicas + readiness/metrics + documented/shared rate-limit state | No SSO, no new scanners, no Kubernetes; findings/scans stay until project deletion unless retention is chosen | Additive: key id in ciphertext, optional cleanup indexes; v0.4 fixture upgrade | Keyring round-trip with mixed v1/v2 and old-key decrypt; rotation rewrite command with progress; restore-to-new-db drill; two-worker soak and scheduler race test; queue metrics observed; single-API limits documented or shared limiter tested; upgrade fixture v0.4 passes | M / medium: secret path and retention have data-loss risk |
| **0.6.0** | Automation contract | A-01 `/api/v1` + OpenAPI contract; A-02 Slack/Discord channels + encrypted target config via keyring; A-03 versioned outbound event catalog/replay + token expiry | No GitLab/Bitbucket, no fork PRs, no SCIM, no routing-rule engine or generic iPaaS | Additive: channel config/secrets and token expiry columns; migration 007; v0.5 fixture | OpenAPI route coverage test; old `/api` alias tests; Slack/Discord fake endpoint delivery + retry with encrypted webhook URL round-trip; dev log and UI never show target secret; expired token returns 401 and rotation works; docs/CLI/action updated; upgrade fixture | M / medium: API contract and notification secrets |
| **0.7.0** | Identity for teams | I-01 OIDC authorization-code + PKCE with local fallback; I-02 session management; SCIM and org roles remain post-1.0 | No SCIM, no SAML, no multi-tenant billing, no org roles, no password-reset scope creep | Additive `user_identities(issuer, subject, user_id)` plus session metadata; migration 008; v0.6 fixture | Mock IdP + local OIDC discovery/login/logout tests; strict issuer/audience/nonce/signature checks; verified-email linking; disabled user rejected; session list/revoke/idle expiry; audit events; local login still works; docs and browser e2e; upgrade fixture | M/L / high: auth security and account-linking edge cases; mock-IdP spike before code |
| **0.8.0** | Triage and evidence | T-01 issue assignment/ownership, bulk triage, saved views/notes; T-02 SBOM export + scanner provenance | No autofix, no DAST/CSPM, no fork PR/rulesets, no source maps, no case management | Additive issues/views/sbom metadata; migration 009; v0.7 fixture | Bulk action API/UI tests; saved view filters; SBOM validates CycloneDX/SPDX shape for a real fixture; no change to gate rules; browser e2e; upgrade fixture | M / medium: UI surface and data model additions |
| **0.9.0** | Proven at scale and release artifacts | P-02 cursor pagination + load/soak tests and measured limits; P-03 GHCR images by digest with CycloneDX/SPDX SBOM + provenance, single version source, digest-pinned Compose install | No Helm/Kubernetes (post-1.0/1.x), no cloud marketplace, no multi-tenant | Additive query indexes/pagination only; migration 010 if needed; v0.8 fixture | Clean-host Compose install from published digest-pinned images; image digest/SBOM/provenance attached to release; pagination tests and load/soak report with measured limits; upgrade fixture; no new Helm matrix | L / medium: release pipeline and load findings |
| **1.0.0** | Stable contract | C-01 contract freeze, deprecation cleanup, security review/threat model, full upgrade and restore matrix, release images/package, docs and fresh-install bar | No new feature pillars; no DAST/CSPM/OTLP/autofix/fork PRs/multi-tenant; no unproven breaking change | No migration unless necessary; final schema frozen and documented; fixtures from v0.1 and every shipped minor | Fresh clone quickstart under 10 minutes; `npm pack` and registry install smoke; upgrade path v0.1→1.0 and each minor→1.0; restore drill; all CI gates; security review findings closed or documented; API/CLI/SARIF schemas checked; release notes and SECURITY supported versions updated | L / high: integration risk; no new features allowed in stabilization |

### Patch plan through 1.0

| Line | Patch candidates / triggers | Exit gate |
| --- | --- | --- |
| `0.4.x` | **0.4.1** now: R-01/R-02/R-03/R-04/R-05/R-06. Later `0.4.2+` only security/correctness triggers (including a fixed `pg-protocol` advisory when available; fixture Snyk data is out of scope) | Patch installs over 0.4.0, passes full gates, refreshes affected evidence; no new feature |
| `0.5.x` | Security/dependency, key rotation/restore bug, scheduler/metrics bug; no new capability | Upgrade from 0.4 line fixture; restore drill remains green |
| `0.6.x` | API contract regression, channel delivery defect, token expiry/security fix | OpenAPI contract test stays green; old `/api` alias not broken |
| `0.7.x` | Auth bypass/lockout, session revocation bug, OIDC claim/email edge case | Local fallback remains usable; audit events still recorded; identity tests with mock IdP |
| `0.8.x` | Triage data loss, SBOM shape regression, permission regression | Project access and gate behavior unchanged |
| `0.9.x` | Release artifact/load-limit regression, image provenance or packaging fix; optionally `0.9.1`... as stabilization before 1.0 | Published image install and upgrade pass; no breaking contract change |
| `1.0.x` | Security/correctness patches only; current-plus-previous-minor policy applies | SemVer check: no API/CLI/env/schema break; patch release must keep 1.0 compatibility fixtures green |

No dates are assigned. Patch releases are trigger-driven; the support window and security targets
are recorded in D6 below. Each minor plan is still written as its own `docs/plan-v0.N.md` with the
required prototypes and upgrade fixture before implementation.

## Spike outcomes and prototype decisions

The three experiments below are disposable and recorded with exact observations in
`docs/verification/evidence/` and ADRs in `docs/adr/`.

| Question | Experiment | Observation | Recommendation |
| --- | --- | --- | --- |
| How should secret rotation work? | 20,000-row `enc:v1` vs `enc:v2` keyring prototype | v2 encrypt 17,123 rows/s, decrypt 18,097 rows/s, rewrite 9,191 rows/s; mixed v1/v2 decrypt works; wrong key rejected | Adopt `enc:v2` key id + keyring + bounded rewrite, keep v1 decrypt until migrated (ADR 0001, 0.5.0) |
| Can we run more workers? | 1/2/4 worker claim throughput + 3 concurrent schedulers | 32.1→63.7→126.4 jobs/s with unique claims; 10/10 rounds created 3 scans instead of 1 | Allow replicas for job claims but put scheduler/sweep/prune tick behind an advisory lock; add race test (ADR 0002, 0.4.1) |
| How should restore and upgrades work? | Postgres 17 dump/restore drill on 23 seeded tables, in-place restore under active reader | Fresh restore 704 ms with zero row-count mismatch; in-place `--clean` blocked >6 s under a reader | Restore into a fresh database with a controlled cutover; drill in gate; fixture per shipped minor (ADR 0003, 0.4.1/0.5.0) |

### Choices an experiment can still settle before later versions freeze

- **0.6 API versioning**: prototype `/api/v1` alias and an OpenAPI route-contract test against
  the current Hono routes; measure how many route/handler changes the alias needs and whether
  generated types fit the SPA/CLI. Recommend based on diff size, not preference.
- **0.6 channels and events**: render Slack and Discord messages from one real finding and one
  error issue, and verify the outbound event envelope, encrypted target round-trip and replay
  against fake endpoints before freezing their shapes.
- **0.7 identity**: build a disposable OIDC provider + PKCE login spike (discovery, token
  signature/issuer/audience/nonce validation, verified-email/group claim mapping, logout,
  disabled-user rejection) before committing the dependency or migration 008. Measure login
  latency, local-fallback complexity and failure modes.
- **0.8 triage scale**: seed a realistic finding/issue volume and measure filter/list query plans
  and browser render time before choosing saved-view schema and pagination; keep the existing
  `/api` behavior until the measured threshold is known.
- **0.9 release images and load**: dry-run building API/worker images with pinned bases and
  checksummed scanner downloads, publishing by digest with SBOM/provenance, then pulling by
  digest on a clean host with Compose. Also run the pagination/load test against the published
  image. A Helm/Kind spike is only triggered if a named design partner reverses D2.

## Risks and mitigations

| Risk | Evidence / trigger | Mitigation / owner |
| --- | --- | --- |
| Release drift repeats (compose/docs/evidence stale) | v0.4.0 baseline has 0.3.0 tags and docs | 0.4.1 release checklist script; gate checks docs/evidence version; release owner signs the checklist |
| Multi-worker duplicate scheduled scans | ADR 0002, 10/10 duplicate rounds | Advisory lock in 0.4.1; regression test; document per-project scan lock |
| Restore under load destroys or stalls live data | ADR 0003, restore blocked >6 s | Fresh-db restore and downtime instructions; backup/restore drill in every release gate |
| Key rotation makes stored secrets unreadable | ADR 0001, single-key boot check | Keyring + `enc:v2`; backup required; bounded rewrite command; maintain v1 read compatibility |
| Pre-1.0 scope creep slips 1.0 indefinitely | long deferred lists from v0.1-v0.4 | Three-pillar cap per minor; explicit cutline; post-1.0 list frozen in this doc |
| Auth/OIDC account takeover or lockout | 0.7 scope | Mock-IdP spike, strict issuer/audience/nonce checks, email verification rule, local fallback, audit, last-owner protection; external review of auth diff |
| Unfixed dependency advisory (`pg-protocol`) | fresh Snyk root result | Track upstream; patch lane when fixed; document accepted risk in SECURITY/release notes if unresolved at 1.0 |
| API contract drift breaks CLI/Action | 66 routes, no OpenAPI artifact | OpenAPI contract test and `/api/v1` in 0.6; CLI/action smoke in every release; freeze at 1.0 |
| Upgrade from an old line fails | only v0.1 fixture exists | v0.4 fixture in 0.4.1; one fixture per shipped minor; backup/restore proof in 1.0 |
| Fixture Snyk noise hides real advisories | fixture lodash rows in Snyk output | Scope release scan to root lockfile or explicit exclusion; never commit real secrets or runtime advisories as test data |

## Decisions recorded (2026-12-22)

Product and architecture agents reviewed the seven questions independently and agreed on every
recommendation. Full reasons, guardrails and reversal conditions are in
[ADR 0004](adr/0004-v1-roadmap-decisions.md); the scope changes are already applied above.

| ID | Decision | What changes in this roadmap | Reverse if |
| --- | --- | --- | --- |
| D1 | OIDC authorization-code + PKCE in 0.7 with local-password fallback; SCIM and organization roles post-1.0. | 0.7 uses additive `user_identities(issuer, subject, user_id)` and session metadata; auth resolves to `users.id` at one boundary; mock-IdP spike before code. | No target team needs an IdP, or the spike exposes unacceptable account-linking/lockout risk. |
| D2 | Compose is the only supported deployment through 1.0.0; Helm/Kubernetes defer to 1.x. 0.9 uses pagination, load/soak and release artifacts. | P-01 and D-04 move post-1.0; 0.9 acceptance no longer includes a Kind/Helm matrix; migration/backup/restore commands become usable outside Compose. | A named design partner blocks on Kubernetes and a Kind install/upgrade/rollback spike proves the chart worth the support cost. |
| D3 | Stay self-hosted single-workspace through 1.0.0; multi-tenant, billing and org roles stay post-1.0. | New project-owned tables carry `project_id`; auth stays behind `requireProjectAccess`; no global singletons added. | An approved hosted/SaaS plan or multi-org customer requirement appears before the 1.0 schema freeze. |
| D4 | Slack/Discord channels, versioned outbound event catalog and replay in 0.6; issue assignment/ownership, bulk triage, saved views and notes in 0.8; deeper automation/AI post-1.0. | 0.6 channel secrets use the 0.5 keyring; event envelope is versioned with ids; alert visibility and plaintext alert secrets fixed in 0.4.1; triage/saved-view prototype before 0.8. | Users stay on email/webhook, or a target user requires rule routing/escalation/two-way chat before 1.0. |
| D5 | GHCR-published API/worker images by digest with CycloneDX/SPDX SBOM and provenance are a 1.0 promise, delivered in 0.9; npm remains supported. | 0.9 includes release pipeline, single version source, pinned bases/checksummed scanner downloads and digest-pinned Compose install; 1.0 fresh-install proof uses published images. | Publishing/signing cannot be staffed or target operators are air-gapped; fall back to documented reproducible builds plus SBOM artifacts. |
| D6 | Support current plus previous minor for security/correctness fixes; older lines best-effort; releases on triggers, not a calendar; target verified security fixes within 14 days when an upstream fix or mitigation exists; focused external review of auth/OIDC, secrets, restore and webhook/ingest before 1.0. Full penetration test only if a customer requires it. | SECURITY.md and release metadata derive from one supported-versions source; each shipped minor gets a fixture; patch lanes in this document apply; 1.0 exit requires review findings closed or documented. | Two lines cannot be maintained with fixtures/patches (shrink to current minor); external review finds blocking auth issues near 1.0 (delay 1.0 rather than waive); no review budget (run documented threat model plus line-by-line auth review and state it). |
| D7 | Keep current native GitHub App PR check, image digest gate and Action/SARIF contract as the 1.0 GitHub story; defer fork PR checks, rulesets/merge queue, standalone App comments and Code Scanning replacement to post-1.0. | T-03 and D-02 remain post-1.0; 0.4/0.5 keep normalized check request/GitHub adapter boundary; no App permission expansion in 1.0. | A named adoption blocker requires fork PRs or merge queue; fork support needs an explicit untrusted-input threat model and isolated credentials first. |

## Immediate next steps

1. Ship **0.4.1** as the first patch: fix Compose wiring/tags, scheduler lock, restore procedure,
   alert route visibility/scoping and alert secret encryption, docs/site/SECURITY/evidence, and add
   the v0.4 upgrade fixture.
2. For each minor in the recorded sequence, follow the existing process: write
   `docs/plan-v0.N.md`, prototype every UI/contract fork (0.6 channel formatter, 0.7 mock IdP,
   0.8 triage volume, 0.9 release-image dry run), add acceptance tests and an upgrade fixture,
   then implement and release.
3. Keep the post-1.0 list frozen in this document; do not pull DAST, CSPM, OTLP, autofix,
   multi-tenant billing, SCIM, source maps or fork PRs into 1.0 without replacing a pillar and
   updating ADR 0004.
