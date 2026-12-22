# Evenfall 0.4 plan

## Goal and bar

Evenfall 0.3 made the workspace and the pull request gate something a small team can operate. Three gaps are
still visible in daily use. The gate still needs a workflow file and cannot annotate the diff, so GitHub
reviewers see a red check without a line-level reason. The gate covers commits and the default branch, but a
container built from that commit is deployed by tag or digest and its CVEs never block the artifact. Workspace
roles apply to every project, so an owner cannot invite a contractor to one project without opening the rest.

The 0.4 goal is to make the gate native to GitHub, let it block an exact image digest, and let an owner scope a
project to selected members while keeping 0.3 behavior by default.

The bar for 0.4.0 is concrete. An owner connects a repository through the GitHub App, opens a pull request with
a new secret, and gets a failed `Evenfall Gate` check and an inline annotation on the offending line without
adding a workflow, with the check linking to the gate run. A maintainer runs `evenfall gate --image-target
store --digest sha256:...`, and a vulnerable digest fails while a fixed digest passes; no findings are
persisted for either CI scan. An owner restricts one project to two members; a workspace member without a
grant gets 404 and the project disappears from lists, a granted viewer reads it, and a granted maintainer
operates scans and triage but cannot change access. Existing projects remain visible to every workspace
member, the Action and sticky comment still work, secrets remain `enc:v1:` and an upgraded 0.3 database keeps
every record.

## Who this is for and what is hard today

The target is the same small self-hosted team, now reviewing changes in GitHub and shipping images.

The reviewer gets a failed check from a workflow someone had to copy and maintain. SARIF upload is a second
opt-in step with extra permissions, and the line annotation is not guaranteed. The container built from a
passing commit can ship the next day with a new base image and a critical CVE; the image scanner sees it only
after someone remembers to scan the tag. Meanwhile the Team page cannot answer "who can see the billing
service?" A workspace maintainer sees every project, including a client project that should stay with two
people, and the permissive mode is the only mode.

## What ships in 0.4

| Pillar | What ships | Why now |
| --- | --- | --- |
| Native GitHub gate | Installable GitHub App, signed webhook, check runs with inline annotations, Integrations page and project mapping | Removes the workflow and SARIF prerequisites from the core PR gate |
| Image digest gate | Immutable digest gate on existing image targets, baseline diff, exceptions, policy, CLI and Action support, Images tab result | Blocks the exact artifact being deployed, not just the source commit |
| Project-scoped access | Per-project restricted mode, viewer/maintainer grants, effective role rules, audit, project Access tab | Lets an owner scope a project without changing the workspace default |

## Product requirements

### Native GitHub gate

#### Setup and permissions

The App is configured by environment, not by database secret. Required variables are `GITHUB_APP_ID`,
`GITHUB_APP_PRIVATE_KEY` (PEM, newlines allowed as `\n`), `GITHUB_APP_SLUG` and `GITHUB_WEBHOOK_SECRET`.
When they are absent, GitHub routes return `503 {"error":"github app not configured"}`, the Integrations page
explains the missing setup and every other feature works as in 0.3. The private key and webhook secret are
never stored in Postgres, logged or returned; tests use generated keys.

The App requests `Checks: read and write`, `Pull requests: read` and `Metadata: read`. It does not request
Contents or Code access. The mapped repository must match the project's default git scan target, and the
existing target credentials remain the only way Evenfall clones code. The App JWT is short-lived, installation
tokens are cached in process memory only until one minute before expiry, and tokens never enter rows, logs or
job payloads.

Setup URL points at `/#/integrations/github?installation_id=<id>&setup_action=install`. The page is visible
to every signed-in member as read-only; only an owner can claim an installation, map or unmap a repository.
The claim endpoint verifies the installation with the App JWT before storing it. A signed state value ties the
claim to an owner session and the setup URL is never trusted as the only proof.

#### Data model

Migration `005_project_access.sql` and `006_github_app.sql` are applied in order. GitHub reuses the existing
project git target and the existing gate pipeline.

| Table | Columns that matter |
| --- | --- |
| `github_installations` | `id`, `installation_id bigint unique`, `account_login`, `account_type`, `claimed_by uuid`, `claimed_at`, `created_at`; unclaimed rows are metadata only |
| `github_repositories` | `id`, `installation_id references github_installations`, `project_id unique references projects on delete cascade`, `repo_full_name unique per installation`, `default_branch`, `mapped_by`, `created_at` |
| `github_check_runs` | `id`, `project_id`, `repo_full_name`, `pr_number`, `head_sha`, `scan_id references scans`, `check_run_id bigint`, `status`, `conclusion`, `annotations_count`, `created_at`, `updated_at`, unique `(repo_full_name, head_sha)` |
| `github_webhook_deliveries` | `delivery_id text primary key`, `event`, `received_at`; duplicate deliveries return 202 without a second job |

Audit events are `github.installation_claimed`, `github.repo_mapped` and `github.repo_unmapped`, recorded
with the acting owner and project id. Check outcomes are product data, not access audit.

#### Webhook and check run

`POST /api/webhooks/github` reads the raw body, verifies `X-Hub-Signature-256` with the webhook secret in
constant time, records the delivery id once and returns `202`. Missing or wrong signatures return `401`;
unknown events return `202` without work. Supported events are `pull_request` with actions `opened`,
`synchronize`, `reopened` and `ready_for_review`. Drafts, closed PRs and fork PRs (`head.repo.full_name` not
the mapped repo) are ignored in 0.4.

A matching PR event creates a `github.check` job. The worker reuses the gate evaluation from 0.3 with the
project policy, default branch baseline, ignore exceptions and ephemeral `ci` scan. It creates or updates one
check run named `Evenfall Gate` for the head SHA, first `in_progress`, then completed `success` or `failure`.
The check output title is the verdict, the summary carries counts, policy and a link to the gate run, and
blocking findings with a file path become inline annotations in `Files changed`. Annotations are capped at
50 per check run: blocking findings first, then new non-blocking findings; overflow is counted in the summary.
Missing file paths stay in the summary. A gate error or scan failure completes the check as `failure` with
the error in the summary, never as success. Re-delivered webhooks and a second event for the same head SHA
update the existing check run instead of creating another one.

The existing Action stays supported. A repository can use the App, the Action, or both; the App does not
disable the Action and does not post a sticky comment. The Action's `pr-comment` and `upload-sarif` inputs
remain opt-in. Forks and GitHub rulesets/merge queue are out of scope.

#### API and Integrations screen

| Route | Who | Behavior |
| --- | --- | --- |
| `GET /api/github` | any signed-in member | App configured flag, installations visible to workspace, project mappings and last 20 check runs with project access filtering; no tokens or private config |
| `POST /api/github/installations/claim` | owner | `{ installationId, state }`; verifies signed state and installation via App JWT, stores claim; idempotent for the same account |
| `POST /api/projects/:id/github` | owner with project access | `{ repoFullName }`; verifies installation is claimed, repository belongs to installation, and normalized repo matches the project default git target |
| `DELETE /api/projects/:id/github` | owner with project access | removes mapping; existing check history remains for audit and future events are ignored |

The Integrations top-bar page shows connection status, the GitHub App install link when configured, a table of
mapped repositories with project, branch and last check, and the recent check runs with links to the gate run.
A narrow "recent checks" list is visible to viewers; claim, map and unmap controls are owner-only. The project
overview shows a single "GitHub checks enabled" line linking to Integrations, not a new project tab.

#### Acceptance criteria

- With App env set, a claim verifies the installation, maps a repo whose URL matches the project target and
  rejects a repo from another project or installation with `400`.
- A signed PR webhook creates one job; a duplicate delivery does not enqueue a second one; a bad signature
  gets `401`; a fork or draft PR is ignored.
- A new secret in the PR makes the check fail with an inline annotation carrying path, line and message; a
  follow-up push with the secret removed makes the new head check pass.
- The check summary links to a real gate run, CI findings are not persisted, exceptions suppress annotations
  for their scope, and an expired exception brings the blocking finding back.
- Without App env, GitHub routes return 503 and no other check or test changes behavior.

#### Verification

Unit tests cover HMAC verification, App JWT construction with a generated key, delivery idempotency, event
filtering and the check payload with annotation cap and ordering. A local fake GitHub API and webhook client
in `tests/github` exercise the real server, worker and Postgres through `/api/webhooks/github` without
external credentials. The browser e2e seeds a fake claim and mapping through the API, visits Integrations in
Chromium, maps a repo through the UI and sees a failed check row. CI gains a `github` job that starts the fake
API, Postgres, API and worker, sends signed PR payloads twice and asserts one check run, one annotation and a
failed conclusion. Before release, the App is exercised once against a sandbox GitHub repository with App
credentials supplied out of band; the evidence note records the run id and check id without secrets.

### Image digest gate

#### Behavior and API

Reuse `scan_targets` kind `image`, `scans.trigger='ci'`, `scans.image_digest`, `scans.gate`,
`projects.gate_fail_on`, `finding_ignores` and the existing gate result. Digest gating targets one image target
in a project; the repository comes from the target `image_ref`, credentials stay the encrypted target fields,
and the `--digest` value selects the immutable reference scanned for that run. A digest is exactly
`sha256:` plus 64 lowercase hex characters.

`POST /api/projects/:id/gate` accepts either the existing `{ commit, failOn? }` or `{ targetId, digest,
failOn? }`. `targetId` must be an image target in the project. Missing baseline is `409
{"error":"image target has no baseline scan"}`; bad digest is `400`. The server takes the latest completed
non-CI scan of that image target as the baseline, creates an ephemeral CI scan of `<repository>@<digest>`,
compares fingerprints to that baseline, suppresses active project ignore exceptions, applies the project
policy unless `failOn` is supplied, records the gate JSON on the CI scan and returns the same gate shape as a
git gate. No finding rows or image target selector rows are changed. A missing baseline is an error; 0.4 does
not auto-bootstrap an image digest.

CLI and Action add `--image-target <name-or-id>` and `--digest <sha256:...>`. They are accepted only together
and are mutually exclusive with `--commit`; an omitted `fail-on` still uses project policy and an explicit one
still wins. Errors stay `2` for usage and digest validation and `3` for missing baseline or scan failure,
consistent with 0.3. The Action exposes `image-target` and `digest` inputs alongside its existing inputs.

#### Images screen

The Images tab gains a "Gate digest" control per image target, with a digest input, a result card showing
verdict, baseline scan, counts, policy and blocking findings, and a link to the gate run. It is disabled for
viewers and for targets with no baseline scan, with the reason shown. The Gate tab stays focused on project
policy and the latest PR run. A digest run appears in the scan history as `ci` and in the Gate run view with
its digest and target, without mutating open findings.

#### Acceptance criteria and verification

- A vulnerable digest against a baseline with the same findings yields no blocking finding and passes under
  the diff policy; a digest with a new high CVE fails under the default policy; a new medium CVE passes under
  default `new:high` and fails under `new:medium`.
- An active exception with matching rule and owner suppresses the blocking finding; expiry or a narrower path
  restores it.
- A target without a completed non-CI scan returns 409; a malformed digest returns 400; no rows are inserted
  into `findings` for either gate scan.
- Unit tests cover digest parsing, target validation, gate shape and errors. API integration tests seed a
  baseline scan and findings, then exercise pass/fail, exceptions and policy. A real Trivy digest test extends
  `tests/image/image.test.ts` with a second patched fixture image or local registry manifest, and the `image`
  CI job runs it. E2E drives the Images result card and gate-run link. `verify-production-install` adds a
  baseline image scan followed by a digest gate request against its local registry fixture and asserts the
  gate response without persisting findings.

### Project-scoped access

#### Roles and effective permissions

`projects.access_mode` is `workspace` by default, preserving 0.3 semantics for every existing project. In
`workspace` mode, workspace roles apply to all projects. In `restricted` mode only workspace owners and users
with a `project_members` grant can see or use the project. The effective project role is the higher of the
workspace role and the grant role, except that workspace owners are always owner and cannot be locked out.

| Capability | Workspace owner | Maintainer (workspace/project) | Viewer | No grant in restricted |
| --- | --- | --- | --- | --- |
| See project and read findings, scans, images, errors, gate runs, GitHub status | yes | yes | yes | 404 and omitted from lists |
| Scan, manage targets, triage findings, add exceptions, run gate | yes | yes | no | 404 |
| Change project access or grant roles | workspace owner only | no | no | 404 |
| Manage workspace team, settings, tokens and GitHub App claim/map | workspace owner only | no | no | 404 |

Grants may be `viewer` or `maintainer`; owner is never grantable. A workspace viewer granted maintainer can
operate that one project while still read-only elsewhere. A workspace maintainer without a grant loses the
restricted project, even though they keep global access to workspace-mode projects. Project deletion stays
owner-only. Existing project-scoped API tokens keep their bound project's service access; user sessions use
the effective role.

Every project route resolves access through one `effectiveProjectRole(user, projectId)` helper and one
`requireProjectCapability` guard at the API boundary. An ungranted member gets `404 {"error":"project not
found"}` on direct routes, projects are filtered out of `GET /api/projects`, and findings, scans, targets,
events, issues and gate endpoints apply the same project predicate. Inside a visible project a denied action
returns the existing `403 {"error":"forbidden"}`. Alerts and workspace settings stay owner-only; an alert
with no project id stays workspace-wide and its delivery list follows existing permissions.

#### Data, API and audit

Migration `005_project_access.sql` adds `projects.access_mode` default `workspace` and `project_members
(project_id, user_id, role, granted_by, created_at, primary key(project_id, user_id))`. Existing rows default
to `workspace`. Revoking a grant is a hard delete; no owner row is ever written for an implicit owner.

| Route | Who | Behavior |
| --- | --- | --- |
| `PATCH /api/projects/:id/access` | workspace owner with project access | `{ mode: 'workspace' | 'restricted' }`; changing mode is audited; grants stay dormant in workspace mode |
| `GET /api/projects/:id/members` | anyone who can see the project | mode, workspace owners, active grants and dormant grants; no secrets |
| `POST /api/projects/:id/members` | workspace owner | `{ email, role }`; user must already exist in the workspace, role `viewer` or `maintainer`; upsert grant; 404 for unknown user; 409 for owner |
| `PATCH /api/projects/:id/members/:userId` | workspace owner | change grant role; no owner target |
| `DELETE /api/projects/:id/members/:userId` | workspace owner | revoke grant; idempotent 204 |

Switching to `workspace` keeps existing grants as dormant rows shown in the Access tab; switching back to
`restricted` requires owner confirmation and shows which dormant grants will become active. Audit actions are
`project.access_mode_changed`, `project.member_granted`, `project.member_changed` and `project.member_revoked`,
visible in the existing Team audit list with the project name and acting owner. No new invitation path is
introduced; a user must be invited to the workspace through the 0.3 flow first.

#### Access screen

The project nav gains an Access tab. It shows the current mode, an explanation of who has access, the workspace
owners as implicit locked rows, the grant table and an Add member form with role `viewer` or `maintainer`.
The owner toggle to Restricted warns that existing workspace members will be hidden and lists active grants;
the Workspace mode view marks grants as dormant. Viewers and maintainers see the same information read-only.
The form is blank when adding; it never reuses the first row's values.

#### Acceptance criteria and verification

- A fresh 0.3 project reads `access_mode='workspace'` after migration and remains visible to every member.
- After restricting, an ungranted workspace maintainer gets 404 on project, findings, target, gate and scan
  routes and sees no project in the browser list; a granted viewer can read but gets 403 on mutation; a
  granted maintainer can scan and triage but gets 403 on access, team, settings and token routes.
- The owner always keeps access and cannot be locked out; grants return 404 for unknown emails, 409 for owner
  role, and actions appear in audit. Switching to workspace restores global access and dormant grants do not
  grant anything until restricted again.
- API matrix tests cover every capability and route family. Upgrade test starts from a sanitized v0.3 fixture
  (`tests/fixtures/v0.3-upgrade.sql`), applies 005/006, asserts every existing project is `workspace`, no
  grants exist and users, sessions, targets, encrypted secrets, scans, findings and gate policies survive.
- Browser e2e covers owner restricting one project, granting viewer and maintainer, ungranted member seeing
  no project, and viewer controls disabled. `verify-evenfall` gains the restricted-project scenario with a
  copy of the owner invite/viewer flow.

## Schema and API summary

`005_project_access.sql` adds access mode and grants, with an index on `project_members(user_id)` and
`(project_id)`. `006_github_app.sql` adds installations, repositories, check runs and webhook deliveries.
No existing table is renamed or dropped. Upgrading from 0.3 runs both migrations; the 0.1 upgrade fixture
continues through all migrations. New capabilities `manage_integrations`, `manage_project_access`,
`run_image_gate`, and the existing read/operate capabilities stay in `packages/core` so `roleCan` remains the
single role matrix.

## Out of scope for 0.4

- Slack and Discord formatters, chat routing and alert target encryption beyond existing behavior.
- Helm charts, Kubernetes manifests, OTLP trace ingestion, SSO/OIDC, SCIM, multi-tenant billing,
  session management and organization roles; those wait for a later version.
- GitHub fork PRs, rulesets, merge queue, GitHub App pull-request comments, auto-fix and Code Scanning
  replacement; the Action's sticky comment and SARIF upload remain opt-in.
- Image gate by mutable tag, auto-bootstrap of an image baseline, SBOM export, DAST, CSPM, replay and AI
  autofix.
- Key rotation automation and secret-manager integrations.
- Publishing `evenfall` versions to npm, tracked separately while the npm account suspension is resolved.

## Milestones and verification

1. **Project-scoped access.** Add `005_project_access.sql`, effective-role helper, project filtering, access
   routes, audit and Access screen. Playwright e2e and API role matrix must pass, then `npm run test:upgrade`
   from the new v0.3 fixture.
2. **Image digest gate.** Extend the gate API/CLI/Action, Images gate card and gate run display; add unit and
   API tests, real Trivy digest fixture in `npm run test:image`, and production skill assertion. Gate run and
   e2e must pass before GitHub work touches the worker.
3. **GitHub App.** Add `006_github_app.sql`, signed webhook, fake GitHub API, check-run worker, Integrations
   screen, audit and live sandbox checklist. CI `github` job, browser e2e mapping flow and contract tests must
   pass.
4. **Release.** Version 0.4.0, images, docs site, README, `docs/verification/evidence/` (production install,
   OCI digest, v0.3 upgrade fixture, fake GitHub job log and sandbox run note), formal sync commit refresh if
   core changes touch watched files, tag and release notes. CI keeps test, e2e, image, action and adds github;
   confirm CI, release and live Pages before calling 0.4 done.

## Prototypes and decisions

Prototypes are in `docs/prototypes/v0.4/` with the decision record and screenshots in `docs/prototypes/v0.4/README.md`.

| # | Screen | Chosen | Rejected | Why |
| --- | --- | --- | --- | --- |
| 01 | GitHub connection and repo mapping | A Integrations top-bar page | B Project GitHub tab | Installation is workspace-wide and the mapping table needs width; keeps the project nav at seven tabs |
| 02 | Image digest gate | A Images tab card per target | B Gate tab section | Repository, baseline scan and registry credentials are target context; Gate stays policy and PR runs |
| 03 | Project access | A Access tab | B Project settings card | Mode, warning, effective-role table and audit need room; mirrors Team; owner-only controls stay visible |
| 04 | GitHub PR feedback | Native check run with inline annotations | Custom PR HTML or App sticky comment | GitHub controls Checks and Files changed; the Action's plain Markdown comment stays opt-in |

The harness `node docs/prototypes/v0.4/shoot.mjs` renders every screen and variant at 1280x900, fails on page errors or horizontal overflow, and writes seven screenshots to `docs/prototypes/v0.4/shots/`. Each screenshot was inspected visually and the first pass fixes were re-captured.

## Implementation status

Implemented in v0.4.0. All three pillars ship: native GitHub App checks and inline annotations,
image digest gating against the target baseline without persisting CI findings, and project-scoped
access with dormant grants in workspace mode. The prototype decisions above are implemented in the
console.
