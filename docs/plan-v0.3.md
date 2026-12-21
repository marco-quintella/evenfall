# Evenfall 0.3 plan

## Goal and bar

Evenfall 0.2 covers the deployed artifact and the pull request gate, but it is still a single-admin tool. One
account has every permission, repository tokens and SMTP passwords sit in plaintext in Postgres, gate policy
lives only in a CI flag, and the gate result is visible only inside Evenfall. The 0.3 goal is to make Evenfall
usable by a small team without sharing the owner password, make stored credentials defensible, and make the
gate something the team can operate and read.

The bar for 0.3.0 is concrete. An owner invites a viewer in under two minutes using a link, and the viewer
signs in read-only with every mutation refused. A maintainer can scan, triage and edit projects, but cannot
change members, instance settings or API tokens. The last owner cannot be demoted or removed. Every stored
repository token and SMTP password is encrypted with `EVENFALL_SECRET_KEY` and never returned by the API. An
owner sets a project gate policy in the UI, adds an exception with an owner and expiry, and a CI gate without
`--fail-on` uses that policy. A failing gate shows its blocking finding in a dedicated run view and in one
sticky PR comment, while SARIF stays in the Checks tab. Upgrading a 0.2 database keeps projects, targets,
scans, findings, issues, events, ignores, alerts, tokens, settings and users.

## Who this is for and what is hard today

The target is the small self-hosted team from 0.2, now with more than one person touching security work.

The security-minded owner currently has two bad choices. Share the admin password and lose accountability,
or do everything alone and become the bottleneck. Viewers cannot be invited safely, so developers either see
nothing or see too much. Repository tokens for private repositories and the SMTP password are stored as
plaintext columns or JSON values. Gate thresholds can only be changed by editing every workflow or
remembering a CLI flag, and an exception has no owner and is invisible on the gate screen. A reviewer who
sees a red check has to leave GitHub to learn what blocked the change.

## What ships in 0.3

| Pillar | What ships | Why now |
| --- | --- | --- |
| Team access | Workspace roles, single-use invite links, last-owner protection, minimal access audit log, Team screen | Removes the shared-password blocker for small teams |
| Secret hardening | Encrypt repository tokens and SMTP passwords at rest, migrate existing plaintext on boot, keep writes one-way | A security product cannot leave its own credentials in plaintext |
| Gate operations | Project gate policy, accountable exceptions, gate run detail, sticky PR comment and opt-in SARIF upload in the Action | Turns the gate from a CLI flag into a team workflow |

The npm release of `evenfall@0.2.0` remains blocked by npm account authentication and stays a separate release
task. It is not part of the 0.3 product scope.

## Product requirements

### Team roles, invitations and audit

#### Role model

Roles are workspace-wide in 0.3. Every member sees every project. Project-scoped per-user access waits for the
multi-tenant work.

| Capability | Owner | Maintainer | Viewer |
| --- | --- | --- | --- |
| Read projects, findings, images, errors, scans and gate runs | yes | yes | yes |
| Manage targets, scans, image triggers and finding triage | yes | yes | no |
| Ignore or resolve findings, manage gate exceptions | yes | yes | no |
| Create and edit projects | yes | yes | no |
| Delete projects, change gate policy, manage alerts and SMTP | yes | no | no |
| Manage members, invites and roles | yes | no | no |
| Manage API tokens | yes | no | no |
| Read the access audit log | yes | yes | yes |

Viewer responses remain useful: the UI hides or disables mutating controls, and the API rejects mutations with
403 regardless of what the UI renders. The first account created by setup is the owner. Existing single-admin
databases migrate that user to owner.

#### Invitations

- Only owners create invitations. A link carries a role of `maintainer` or `viewer`, an optional email label,
  an expiry between 1 hour and 30 days, and a created-by user. Owner is never granted by link; it is granted by
  promoting an existing member.
- The raw token appears once in the create response. Only a hash is stored. The invite landing page is public
  until consumed and asks for name, email and password. If the invite has an email label, the accepted account
  must use that email.
- Links are single use. Accepting, revoking or expiring a link makes it unusable. Pending invitations are listed
  with role, optional email, creator and expiry, and can be revoked by an owner.
- Email delivery is not required. The owner copies the link. SMTP remains only for alert email.

#### Last-owner protection and session behavior

- Demoting or removing the only owner is refused with a clear error. Removing yourself is allowed only when
  another owner exists.
- Role changes take effect on the next request; existing sessions keep working with the new role and no
  re-login is required.
- Audit events record invite created, invite revoked, invite accepted, role changed, member removed and sign-in
  of a new or existing session. Events keep actor, subject, role or action and timestamp, never tokens or
  passwords. The Team screen shows recent events; the API returns the newest 50.

#### Team screen

The prototype settled the placement. A dedicated top-bar **Team** page is chosen over hiding People under
Settings (see `docs/prototypes/v0.3/README.md`). The page shows members with role selects, pending
invitations, an invite panel that generates and copies a link, and recent access activity. The last owner's
role select is visibly disabled with a note explaining why.

#### Schema and API

- `users` gains nullable-to-not-null `role` with `owner`, `maintainer`, `viewer`; existing users become owner.
- `invitations` stores `id`, `token_hash`, `role`, `email_label`, `created_by`, `created_at`, `expires_at`,
  `accepted_at`, `accepted_by`, `revoked_at`.
- `audit_events` stores `id`, `actor_user_id`, `action`, `subject_user_id`, `detail`, `created_at`.
- API adds `GET /api/team`, `POST /api/team/invitations`, `DELETE /api/team/invitations/:id`,
  `PATCH /api/team/members/:id/role`, `GET /api/team/audit`, and public
  `GET /api/invitations/:token` and `POST /api/invitations/:token/accept`.
- API tokens stay workspace credentials. Only owners create or revoke them. Project-scoped tokens still work
  for scans and gate. Token creation is not a path for a maintainer or viewer to gain owner rights.

Acceptance:

- An invite link creates exactly one account with the role and email label embedded in the invitation.
- An expired, revoked or consumed link returns 410 or 404 with a clear message and creates no account.
- A viewer gets 200 on read endpoints and 403 on every mutation endpoint, including scan, triage, target,
  policy, token, member and settings calls.
- A maintainer can operate projects and findings but gets 403 on member, token, SMTP, alert and delete-project
  calls.
- Demoting or removing the last owner fails; promoting a second owner then demoting the first succeeds.
- An owner role change is reflected in the existing member session on the next request.
- Audit rows exist for invite create, role change and invite accept, with no secret values.

### Secret hardening

- Repository tokens in `scan_targets.repo_token` and the SMTP password in `settings` key `smtp` `pass` use the
  existing AES-256-GCM `enc:v1:` envelope and `EVENFALL_SECRET_KEY`.
- An idempotent boot migration in `packages/db` rewrites any plaintext legacy value lacking `enc:v1:` under a
  Postgres advisory lock. API and worker both run it at startup before serving or claiming jobs, so a worker
  never waits on the API to be safe. Existing encrypted values are untouched; values that fail to decrypt stop
  the boot with a clear error rather than silently scanning without credentials.
- Reads go through a decrypt helper at the points of use. Scans decrypt the repository token when composing
  the clone or fetch URL; SMTP mail decrypts the password when creating the transport. No decrypt output is
  logged.
- API responses keep write-only fields write-only: `hasRepoToken` or `hasRegistryToken` booleans and
  `passSet` only. Empty or absent fields on PATCH leave the stored secret intact, matching 0.2 target
  behavior. Clearing a secret stays an explicit action.
- Production compose requires a non-default `EVENFALL_SECRET_KEY`; local development keeps the documented
  fallback. Rotating the key is out of scope; the docs say to back up the key with the database and how to
  restore both.
- URL credentials embedded in repository URLs are not a supported field in 0.3; the UI continues to point at
  the dedicated token field. Redacting credentials inside arbitrary URLs is covered by a regression test if
  present.

Acceptance:

- A 0.2 database fixture with plaintext `repo_token` and `smtp.pass` boots, shows no plaintext in either
  location, decrypts both to their original values, and scans a private-looking local repo fixture.
- Booting twice does not double-encrypt or change an already encrypted value.
- A wrong `EVENFALL_SECRET_KEY` fails startup with an explicit error.
- API responses, audit rows and captured logs contain neither the token nor the SMTP password after saving.
- Saving an empty secret field via PATCH preserves the previous secret; a clear operation removes it.

### Gate policy, exceptions, gate run and PR feedback

#### Project gate policy

- `projects.gate_fail_on` stores `none`, `new:critical`, `new:high`, `new:medium` or `new:low`; new projects
  and existing projects default to `new:high`.
- Precedence is explicit CLI `--fail-on`, then the project policy, then `new:high` for a missing value. The CLI
  sends no threshold when the flag is absent. The server resolves and returns the effective policy in the gate
  response. The composite Action input becomes optional and its default is blank.
- The Gate tab shows the policy choices and why each blocks. The first save writes the setting and audit event.
  Only owners change policy.
- Baseline behavior stays as in 0.2: latest completed non-CI scan on the default git target's branch. Bootstrap
  scans on a missing baseline stay allowed and remain visible in scan history.

#### Accountable exceptions

- Rule and path exceptions reuse `finding_ignores` rather than a parallel table. Add `owner_user_id` and
  `created_by` columns. Existing ignores migrate to the workspace owner as owner. New exceptions require a
  rule id, an optional path glob or target selector, an owner, a reason and an expiry; expiry cannot exceed 180
  days in 0.3.
- Owners and maintainers manage exceptions from the Gate tab. The existing per-finding ignore controls keep
  working. Active exceptions suppress matching findings from blocking; expired exceptions return automatically
  on the next gate or scan and remain listed as expired.
- The gate response and run detail name active exceptions separately from blocking findings. A rule that has
  an exception for `tests/**` does not explain away a finding in `src/config.ts`. The UI must show that path
  scope, not just the rule id.

#### Gate run detail

- `GET /api/scans/:id` returns scan metadata, trigger, commit, baseline commit, effective policy, counts,
  blocking/new/regressed/fixed summaries, the gate findings list and applied exceptions. The existing scan
  list uses the same shape where it already returns gate summaries.
- Scans triggered by CI remain preview scans and still do not persist findings. The run detail says so and links
  blocking rows to finding context where a persisted equivalent exists; for a new PR-only finding it shows the
  file, rule, severity and baseline explanation.
- UI adds a Gate run detail view reached from the Scans list, project overview and Gate tab. The prototype's
  failed layout is the target: verdict, blocking banner, counts, gate findings table, run details, and
  exceptions applied with scope clarification.

#### Action feedback in GitHub

- The Action adds two optional boolean inputs, both off by default for backwards compatibility:
  `upload-sarif` and `pr-comment`. The repo's smoke job keeps them off.
- `upload-sarif: true` calls the official `github/codeql-action/upload-sarif` step with the generated file.
  Workflows need `security-events: write`; the README documents the permission.
- `pr-comment: true` uses `GITHUB_TOKEN` with `pull-requests: write` on pull request events to create one
  comment containing a hidden marker, then update that same comment on later pushes. The body is plain
  Markdown, not sanitised HTML: verdict, counts, one table of blocking findings, links to the gate run and
  policy, and a line that SARIF annotations live in the Checks tab. If the gate passes, the same comment updates
  to a passed summary instead of leaving a stale failure. The API base comes from `GITHUB_API_URL` so the
  flow can be tested against a local stub and works on GitHub Enterprise Server. Non-PR events skip the
  comment.
- The check step still fails on policy failure; the comment never changes the exit code. No GitHub App and no
  custom check run API in 0.3.

Acceptance:

- A gate without `fail-on` uses the project policy; an explicit CLI flag overrides it; invalid values return
  the existing 400 error.
- An exception with an owner and future expiry suppresses a matching finding; the expired fixture does not
  suppress it and appears as expired.
- A run detail response matches the scan's stored gate JSON and lists blocking findings, counts and exceptions.
- The Action smoke job still passes. A new contract test runs the comment path against a local GitHub API stub:
  first call creates one comment with the marker, second updates the same comment, a passing gate updates it in
  place, a non-PR event makes no API call. SARIF upload stays covered by the file structure and the documented
  Action input, not by granting code scanning write in pull request CI.
- A real PR comment is verified once on the repository PR used to finish 0.3, then checked that it edited in
  place on a second push.

## Data model and migration

Migration `004_team_and_policy.sql` adds `users.role`, `invitations`, `audit_events`,
`projects.gate_fail_on`, and `finding_ignores.owner_user_id` / `created_by`. Existing users become owner,
existing projects become `new:high`, and existing ignore rules get the first owner as owner. Indexes cover
invite token hash, audit time and ignore owner. No finding or scan columns change. The boot-time secret rewrite
runs in application code because encryption needs the key, not in SQL.

## Out of scope for 0.3

- GitHub App checks, inline review annotations beyond SARIF upload, and check run API.
- Project-scoped per-user access, multi-tenant workspaces and organization billing.
- SSO/OIDC, SCIM and session management across devices.
- Helm/Kubernetes install and OTLP trace ingestion.
- Image gating by digest in CI, DAST, CSPM, replay and AI autofix.
- Slack and Discord formatters. Webhook and email remain the alert paths.
- Key rotation automation and secret-manager integrations.
- Publishing `evenfall@0.2.0` to npm, tracked separately.

## Milestones and verification

1. **Team access.** Add the migration, role middleware, invite and audit APIs, Team screen and e2e permission
   matrix. The skill `verify-evenfall` gains a viewer read-only and last-owner check.
2. **Secret hardening.** Add the boot rewrite, decrypt points, write-only checks, 0.2-to-0.3 fixture and log
   redaction tests. Extend `verify-production-install` to assert the stored `repo_token` and `smtp.pass` begin
   with `enc:v1:` and that the API still reports only `hasRepoToken` and `passSet`.
3. **Gate operations.** Add gate policy API and UI, exceptions ownership and expiry, gate run API/detail,
   Action optional inputs, comment stub test and action smoke updates. Extend browser e2e for policy, exception
   and gate run. No new TLA+ or Lean models: permissions, policy precedence and markdown formatting are
   deterministic and covered by behavior tests. Existing formal checks stay green with a `sync_commit` update.
4. **Release.** Version 0.3.0, images, README and docs site, the existing v0.1 upgrade fixture
   running through the 0.2 and 0.3 migrations, CLI contract tests for the comment stub and policy
   precedence, tag and release notes. CI keeps test, e2e, image and action jobs.

## Implementation status

Shipped in v0.3 on `main`:

- Workspace roles (`owner`, `maintainer`, `viewer`), single-use invite links with optional email label and
  expiry, last-owner protection, access audit, the Team screen and invite acceptance route. Role checks sit
  in the API capability table and the UI hides or disables mutations for the current role.
- Repository tokens and SMTP passwords use the `enc:v1:` envelope. `encryptStoredSecrets` rewrites legacy
  plaintext under an advisory lock on API and worker boot, validates existing values with the current key,
  and stays idempotent. Responses expose only `hasRepoToken` and `passSet`. The secret encryption tests and the
  production skill cover stored `enc:v1:` values.
- Project gate policy with explicit CLI and Action precedence, exceptions with owner and expiry up to 180
  days, gate run detail, and the Action's opt-in sticky PR comment and SARIF upload. The comment path has a
  local GitHub API stub in the CLI contract tests.
- Migrations, the v0.1 fixture through the 0.2 and 0.3 migrations, README, docs site and the production skill
  updated. The existing TLA+ and Lean checks stay green with the moved `sync_commit`.
- Not built: GitHub App check runs and inline review comments beyond SARIF upload, project-scoped access,
  SSO, Slack/Discord, Helm, OTLP, key rotation automation and npm publishing.

## Prototypes and decisions

Four prototype screens live in `docs/prototypes/v0.3/` with screenshots in `shots/` and decisions in
`docs/prototypes/v0.3/README.md`.

| Decision | Chosen | Rejected |
| --- | --- | --- |
| Team placement | Top-bar Team page | Settings People tab |
| Gate policy placement | Project Gate tab | Project settings card |
| PR feedback | Sticky Markdown comment plus opt-in SARIF upload and checks tab | Check step only |
| Exceptions | Reuse `finding_ignores`, add owner and expiry | New parallel exception model |

Prototypes do not ship. They settle layout, copy and surface behavior before implementation; if implementation
changes a decision, update this plan and the prototype README in the same PR.
