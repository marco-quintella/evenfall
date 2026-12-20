# Evenfall 0.2 plan

## Goal and bar

Evenfall 0.1 proves the loop between a repository and Sentry-compatible error tracking in one
self-hosted stack. The 0.2 goal is to cover the artifact that actually ships and put Evenfall in
the team's deploy path. A project has container image targets as well as its repository, a CI
job can block a pull request at its commit, and the stack installs on a clean VPS with automatic
HTTPS.

The bar for 0.2.0 is concrete. A person who has never seen the project reaches a working HTTPS instance, an
admin account, one scanned repository, one scanned container image, and a blocked pull request
with a new high finding in under 15 minutes, reading only the README. The CI gate is a hard stop
for new high or critical risk and does not block a pull request for findings already present on
the default branch.

The release must upgrade a 0.1 database in place without losing projects, scans, findings,
issues, events, alerts or tokens. The existing typecheck, unit and integration tests, browser
e2e, TLA+ and Lean checks stay green.

## Who this is for and what is hard today

The target user is the developer or security-minded teammate who self-hosts Evenfall for a small
team and reviews changes before merge.

The 0.1 loop covers source secrets, dependency vulnerabilities, IaC and SAST. It does not scan
the image that production runs, and it has no first-class pull request gate. An operator can run
a scan from the UI or on a schedule, but a CI job cannot ask Evenfall whether a commit introduces
new risk and get an exit code, SARIF and a job summary. Production also depends on a hand-written
reverse proxy for TLS and a hand-rolled backup recipe.

## What ships in 0.2

| Pillar | What ships | Why now |
| --- | --- | --- |
| Container images | Image targets on a project, Trivy image scanning, container findings in the same triage and alert path | Covers the deployed artifact and follows the 0.1 deferral |
| CI gate | Server-side scan of the PR commit, baseline on the default branch, `evenfall gate`, official GitHub Action, SARIF and distinct exit codes | Puts Evenfall between the developer and the merge button |
| Production install | `compose.caddy.yml`, automatic TLS, secure cookies, worker healthcheck, backup and restore | Turns a working demo into a deployable self-hosted service |

The npm release of `evenfall@0.1.0` is tracked separately and is not part of the 0.2 product scope.

## Product requirements

### Container image targets and scanning

- Image targets are first-class children of a project. A project can have many image targets,
  each with a display name, a registry reference, and a selector of tag or digest.
- Remote registry images are the 0.2 source. The worker scans them without mounting a Docker
  socket. Private registries accept optional credentials, and credentials are write-only in the
  API, omitted from logs, and stored encrypted at rest.
- The worker runs Trivy image scanning and records the resolved image digest, scanner version,
  and scan timestamps on the scan. Trivy findings map into the existing finding shape with the
  new category `container`, severity, package name and version, fixed version, CVE, CWE, and a
  stable target-scoped fingerprint.
- Findings are scoped to their scan target. The same CVE in two images, or in an image and a
  repository dependency, produces two findings. Scanning the same image target again keeps one
  finding identity across tag and digest moves, marks absent findings fixed, and reopens a fixed
  finding when it appears again.
- The UI has an Images area per project. It lists targets with last scan status, digest, open
  findings and severity counts, starts a scan, and shows target detail with finding rows. Every
  finding row and finding detail keeps the existing open, fixed, ignored and reopened controls.
- Critical container findings use the existing alert path. Webhook and email payloads include
  the project, target name, image reference and digest, finding title, severity and rule.
- Scan failures record a visible error in the scan log and do not mark existing findings fixed.

Acceptance:

- A fixture image with a known vulnerable package produces a `container` finding with the
  expected severity, package and fixed version.
- A second scan of the same digest leaves the finding open and produces no new finding.
- A fixed image makes the old finding fixed. A reintroduced vulnerable image reopens it.
- An expired ignore reopens the finding on the next scan.
- Two image targets with the same vulnerable package keep separate findings.
- A private registry target scans with write-only credentials and no credential appears in API
  responses, logs or stored plaintext.

### CI gate at the pull request commit

- The gate runs on the Evenfall server, not on the CI runner. The CI command asks a configured
  Evenfall instance to scan the project at a commit and waits for the result. Scanner binaries
  and the Trivy database stay on the Evenfall host.
- The CLI adds `evenfall gate`. It accepts the instance URL, project, API token, commit, and
  `--fail-on` threshold. The default is `new:high`, covering new or regressed high and critical
  findings. Other values include `new:critical`, `new:medium`, `new:low` and `none`.
- The baseline is the latest completed scan of the project's default git target on the default
  branch. A finding is gated when its transition is new or regressed relative to that baseline
  and its status is open. Findings already present on the baseline do not fail the gate. Ignored
  findings are excluded while their ignore is active and return when it expires.
- If no baseline exists, the gate bootstraps one by scanning the default branch first. If the
  baseline cannot be established, the command exits with a configuration error, never a silent
  pass.
- Exit codes are stable contract: `0` for pass, `1` for gate failure, `2` for bad arguments or
  configuration, `3` for an unavailable instance, scan error or timeout. Output can be human text
  with a summary link, JSON, and SARIF 2.1.0. SARIF maps each finding to a rule, severity level
  and the best available location or image reference for GitHub Code Scanning.
- The official GitHub Action is a composite Action wrapping the same CLI. Inputs mirror the CLI.
  It writes the SARIF file, job summary, exit code and link to the scan. The Action contains no
  extra policy logic.
- Scans triggered by the gate are marked with trigger `ci`, commit SHA and source metadata.
  Existing API tokens remain accepted and a project-scoped token is enough to run a gate.

Acceptance:

- A pull request that adds a new high or critical finding fails with exit code 1 and a SARIF
  result that identifies the commit and finding.
- A pull request with only a finding already open on the default branch passes with exit code 0.
- A new medium finding passes with the default threshold and fails with `--fail-on new:medium`.
- A fixed-then-reintroduced high finding is regressed and fails.
- An ignored finding does not fail until its ignore expires.
- An unreachable instance, scan error or timeout exits 3 and does not look like a policy pass.
- A missing baseline bootstraps from the default branch. A failed bootstrap exits 2 or 3.
- The composite Action runs the CLI in a sample workflow and leaves the SARIF and summary
  artifacts readable by the next workflow step.

### Production HTTPS install

- `compose.caddy.yml` is an override for the existing Compose stack. It places Caddy in front of
  the API, exposes ports 80 and 443, obtains automatic certificates for the configured domain,
  and keeps the API and Postgres off host ports.
- `EVENFALL_DOMAIN` and `PUBLIC_URL` configure the public origin. Session cookies become secure
  and use the correct SameSite and HttpOnly flags when the public URL is HTTPS or the proxy sends
  the forwarded protocol. DSNs and links use the public HTTPS origin.
- The override adds a worker healthcheck and documents persistent volumes for Postgres, Trivy
  cache and any generated state. Caddy's data volume persists certificates.
- A backup script and a restore script cover Postgres, plus any state needed to bring a clean
  host back to the same project, finding, issue and settings state. The restore path is tested,
  not just documented.
- The README and docs site explain a clean-host install and an upgrade from 0.1. The local
  Compose path without a domain remains supported for development.

Acceptance:

- `docker compose -f docker-compose.yml -f compose.caddy.yml config` validates with a domain.
- A local run with Caddy internal TLS redirects HTTP to HTTPS, serves a valid certificate for
  the test origin, sets secure session cookies, logs in, scans a repository and a container
  image, and serves DSNs with the HTTPS public URL.
- Backup then restore onto a clean database reproduces the same project, scan, finding, issue,
  event and settings counts and allows a subsequent scan.
- No secret appears in Compose config output committed to docs or in container logs.

## Data model changes

- Add a `scan_targets` table under each project. Kinds are `git` and `image`. A git target has
  branch and repository URL. An image target has registry reference, selector kind (`tag` or
  `digest`), selector value, and write-only registry credentials. A project has one default git
  target; image targets are named and many.
- Backfill every 0.1 project's `repo_url` and `branch` into its default git target. The API
  accepts 0.1 create and update payloads as a boundary mapping and writes the git target. After
  the migration, `projects` no longer carries a second copy of repository URL and branch as a
  read source.
- Scans reference a target. A git scan stores the commit SHA; an image scan stores the resolved
  digest and the requested tag or digest. Existing scans are attached to their project's default
  git target.
- Findings reference the target. Existing findings are attached to the
  default git target. Finding ignore rules stay project-wide in 0.2 (manual ignore per finding and
  rule/path ignores across the project) and are intentionally not target-scoped. Container
  findings use a stable target-scoped fingerprint built from the
  target identity, rule or vulnerability, package, installed version and relevant path or
  location. Digests and tags are scan metadata, not finding identity, so a tag move does not
  create a duplicate that hides a fix.
- The unique key for findings becomes project, target and fingerprint. The Lean finding
  lifecycle model stays valid per finding. The bridge only changes if the lifecycle transitions
  themselves change.

## Verification plan

Verification ships with each pillar, not after it. The 0.1 base stays in place: `npm run
typecheck`, `npm test`, `npm run test:e2e`, `npm run formal`, the three project-local
verification skills, and CI.

| Mechanism | Command or artifact | What it proves |
| --- | --- | --- |
| Image harness | `npm run test:image` | Real Trivy image findings, target isolation, lifecycle transitions and failure visibility against a versioned OCI fixture and a local registry |
| CI gate contract | `npm run test:ci-gate` | CLI and composite Action behavior against real API, worker and Postgres, including baseline, thresholds, exit codes, JSON and SARIF |
| Production install skill | `.cursor/skills/verify-production-install/` | Compose override starts, TLS redirect and certificate work, cookies are secure, login and scans work, backup and restore round-trip |
| Upgrade fixture | `npm run test:upgrade` | A 0.1 schema and data fixture migrates to 0.2 with targets backfilled and no data loss |
| Existing e2e browser flow | `npm run test:e2e` | The operator path still works in Chromium, extended for image targets and gate results |
| Existing formal checks | `npm run formal` | Event grouping concurrency and finding lifecycle proofs remain green |

### Image harness

- Keep a small OCI image fixture in the repository, built from a Dockerfile with a pinned
  vulnerable dependency and a known fixed replacement. Do not pull a floating tag from a public
  registry.
- Run one integration path through the real Trivy binary against the fixture input and one path
  through a local registry service so the registry adapter and auth handling are exercised.
- Pin or cache the Trivy vulnerability database in CI. The test must fail on a parser or mapping
  regression, not on a registry or database outage; network failures get their own visible error.
- Verify through the public API and UI. Assertions cover category, severity, package, fixed
  version, target scope, digest recording, no new findings on a repeat scan, fixed on the fixed
  image, reopened on regression, ignore expiry, and alert creation. Do not assert on private
  helper calls or fingerprint internals.

### CI gate contract

- Start the real API, worker and Postgres. Create a project with a baseline and run the CLI as a
  child process. Assert exit code, stdout, JSON fields, SARIF schema and stored scan metadata.
- Cover every threshold and state transition in the acceptance list, plus a bootstrap of a
  missing baseline and failures for unreachable server, scan error and timeout.
- Validate SARIF against the SARIF 2.1.0 schema and run the composite Action in a local GitHub
  Actions-compatible step harness so the Action is tested as users consume it.
- Test behavior, not implementation. A policy change that breaks the gate changes an exit code,
  SARIF result or summary. Renaming internal helpers keeps the tests green.

### Production install skill

- Add a project-local skill following the existing verify skills. It launches the production
  override with a local domain and Caddy internal TLS, drives login, settings, a repository
  scan and an image scan, and checks the public origin in the browser.
- It checks the HTTP to HTTPS redirect, certificate chain, cookie flags, DSN and link origin,
  worker health, backup and restore, and cleanup of containers and volumes.
- The skill keeps evidence under `docs/verification/evidence/` and can be rerun with one command.

### Upgrade fixture

- Store a sanitized 0.1 database dump with a project, scan, findings across the four old
  categories, an issue, events, an alert, a token and settings.
- Apply the 0.2 migrations, verify the default git targets and target-scoped findings are
  backfilled, then run a new scan and read the records back through the API.
- The fixture runs in CI and in `npm test` without external services beyond Postgres.

### Formal scope

TLA+ stays on event grouping and Lean stays on the finding lifecycle. Neither proves YAML,
Caddy configuration or CLI flags. Extend the Lean bridge only if finding transitions or target
scope change the lifecycle model; otherwise keep the proofs and conformance tests green.

## Milestones

### M0. Targets and image proof

Add `scan_targets`, migrate 0.1 projects and findings, build the image fixture and the real
Trivy adapter. Exit when `npm run test:upgrade` and the parser/image portion of `npm run
test:image` are green and existing tests still pass.

### M1. Image scanning end to end

Worker image scan lifecycle, target API and validation, Images UI, finding detail and alerts.
Exit when `npm run test:image` passes against the fixture and local registry and the browser
e2e covers adding an image, scanning it, triaging and seeing a fixed finding.

### M2. CI gate

Baseline handling, CI scan trigger and wait, `evenfall gate`, SARIF output, composite Action
and job summary. Exit when `npm run test:ci-gate` passes and a sample workflow shows pass,
policy failure and infrastructure failure as distinct results.

### M3. Production install

`compose.caddy.yml`, secure cookies and public URL handling, worker healthcheck, backup and
restore scripts. Exit when `verify-production-install` passes from a clean Docker state.

### M4. Release

Upgrade and regression pass, docs site and README updated, verification evidence recorded,
`v0.2.0` tagged. Exit when the 15-minute clean-VPS bar is demonstrated in a recorded run and
the release notes list the three pillars, upgrade steps and known limits.

## Risks and mitigations

| Risk | Mitigation |
| --- | --- |
| A tag move hides a fixed finding or a digest change creates duplicates | Scope findings by target, exclude tags and digests from finding identity, keep digest on the scan, test fixed and reintroduced images |
| Private registry credentials leak through API, logs or database | Write-only API fields, encrypted at rest, redaction in logs and tests asserting absence from responses and logs |
| CI gate flakes on network or baseline races | Server-side scans, explicit baseline bootstrap, stable exit code 3 for infrastructure, idempotent waits and concurrency test |
| SARIF locations are wrong for package and image findings | Build SARIF from target-aware findings, validate against the schema, test the Action output in GitHub-compatible ingestion |
| Trivy database or image layers make tests flaky or slow | Versioned image fixture, cached or pinned Trivy database, separate image job with honest infrastructure errors |
| Caddy and secure cookie configuration differs behind proxies | One public-origin helper tested over HTTP and HTTPS, forwarded proto and secure cookie checks in the install skill |
| The 0.1 to 0.2 target migration loses or duplicates findings | Fixture dump migration test, backfill ids, run an old-style API update and verify one target and one finding per identity |

## Non-goals for 0.2

- Viewer, maintainer and owner roles, invites, SSO, OIDC and multi-tenancy. Read-only viewer
  accounts are the first item for 0.3.
- Slack and Discord message formatters. The generic signed webhook and SMTP stay the alert
  channels in 0.2.
- Helm charts and Kubernetes installs.
- A GitHub App with inline review comments and native checks. SARIF and the composite Action are
  the 0.2 GitHub integration.
- OTLP trace ingest, performance tracing, session replay, DAST, CSPM, auto-fix and billing.
- Scanning images from a local Docker socket or an uploaded OCI archive. 0.2 scans remote
  registry images only. The OCI archive fixture is a test input.
- Gating on a container image built during the pull request. The 0.2 gate runs on the repository
  commit. Image gate by digest can follow in 0.3.

## Implementation status

Shipped in v0.2 on `main`:

- Scan targets migration with default git target backfill, target-scoped findings and a
  scan_targets table for image targets. Registry credentials are write-only and encrypted at
  rest. Finding ignore rules remain project-wide by design.
- Trivy image parsing and worker image lifecycle, target API, Images UI and container alerts.
- `evenfall gate`, synchronous server-side CI scan endpoint, baseline bootstrap, SARIF 2.1.0,
  composite Action and job summary. The real HTTP gate path, baseline bootstrap, Images tab and
  CLI exit codes are covered by e2e and contract tests.
- `compose.caddy.yml`, production and internal Caddyfiles, worker healthcheck, backup and
  restore scripts, plus the `verify-production-install` skill. The skill passes on Docker with
  internal TLS, HTTPS health, worker health, secure cookies, HTTPS DSN, a real `nginx:1.25`
  image scan and a backup restore round trip; the recorded run is in
  `docs/verification/evidence/production-install.txt`.
- Docs site, README and verification evidence reflect v0.2. The full Compose build exposed and
  fixed the worker Dockerfile base image. A fourth CI job starts Postgres, API and worker inside
  the runner and runs the composite gate Action against localhost for a passing baseline and a
  blocked pull request.

Remaining verification follow-ups from this plan: none. A CI job builds and pushes the versioned
OCI fixture to a local registry and runs `npm run test:image`; a sanitized v0.1 data fixture runs
through the real 003 migration in `npm run test:upgrade`. External user workflows still need an
Evenfall URL reachable from their runner; the repo's `action` job proves the wrapper against an
in-job instance.

## After 0.2

- Read-only viewer accounts and invitations, then maintainer roles.
- Slack and Discord alert presets on top of the existing webhook delivery.
- Helm chart and Kubernetes install.
- GitHub App checks and inline comments after SARIF and the Action prove the gate.
- OTLP trace ingest and release correlation.
- Image gate by digest in CI, plus policy controls for allowed severity and expiry windows.
