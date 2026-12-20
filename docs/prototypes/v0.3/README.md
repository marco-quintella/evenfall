# UI prototypes (v0.3)

Throwaway prototypes built before the v0.3 team access, gate policy and PR feedback work starts. They are
static HTML/CSS/JS with mock data and no dependency on the app. Nothing under `apps/`, `packages/` or `site/`
imports them.

Open `gallery.html` for the click-through viewer, or open any `0N-*.html` file directly. Each screen with an
A/B choice has a switcher in the prototype bar. Screenshots for every screen and variant are in `shots/`.
The plan these prototypes inform is `docs/plan-v0.3.md`.

## Screens prototyped

| # | Screen | Options | File |
| --- | --- | --- | --- |
| 01 | Team access, pending invites, invite link and audit activity | A top-bar Team page · B Settings / People | `01-team-access.html` |
| 02 | Project gate policy, exceptions table and add-exception form | A Gate tab · B Project settings | `02-gate-policy.html` |
| 03 | Gate run detail for a failed CI commit | single view | `03-gate-run.html` |
| 04 | GitHub PR feedback surface | A check only · B sticky Markdown comment | `04-pr-feedback.html` |

Screenshots:

- `shots/01-team-access-team.png`, `shots/01-team-access-settings.png`
- `shots/02-gate-policy-tab.png`, `shots/02-gate-policy-settings.png`
- `shots/03-gate-run-default.png`
- `shots/04-pr-feedback-check.png`, `shots/04-pr-feedback-comment.png`

## Decisions

### 01 Team access: top-bar Team page

Chosen A. A dedicated Team page keeps the member table and pending invitations at full width and gives access
management a direct nav target. Settings already carries instance, alerts and tokens; People would be the
fourth section on a page users visit for configuration, and the team table would compete with unrelated
settings cards. Viewers and maintainers can land on Team to see who exists; only owner controls change.

The invite panel shows the never-delivered email label, role and expiry before generating the link. The result
shows the single-use URL, a copy button and the statement that only a hash is stored. The pending invitation
row uses the email label the owner typed, not an email the server sent. The invite role select has no owner
option. Owners are made by promoting an existing member, so a leaked link cannot grant owner.

The last owner row disables the role select and explains why. Audit activity sits beside the roster so a
promotion or removal can be checked without leaving the page.

### 02 Gate policy: project Gate tab

Chosen A. A Gate tab gives policy, exceptions and the latest CI run one place. Project settings in the
shipped UI is a card on the overview; folding a five-option policy and an exceptions table into it would bury
the controls that block merges. The tab also gives the gate run a natural parent route.

Policy is shown as explicit choices with consequences, not a bare select. The default stays
`new:high`. The helper line says the baseline branch is `main` and that CI findings are compared without
persisting. The exceptions table carries owner and expiry; an active exception with three days left reads as
active, and expired rows remain visible without suppressing anything. The form is blank and clearly titled
Add exception so it cannot be mistaken for editing the first row.

### 03 Gate run detail

The failed state is the first thing on the page: verdict badge, blocking banner naming the file, then four
counts. The findings table separates blocking rows from new but non-blocking rows. A note says CI scans are
previews and do not persist findings, which prevents an operator from expecting the merge to happen
automatically.

The exceptions card names the path scope. A `tests/**` exception for the same rule as a `src/config.ts`
finding does not explain the block. The run details card carries commit, baseline, effective policy, trigger,
duration and scanner versions so a reviewer can reproduce the decision.

### 04 PR feedback: sticky Markdown comment plus opt-in SARIF

Chosen B. A failed check alone is easy to miss in the conversation. A single sticky Markdown comment carries
the verdict, counts, blocking finding and a link to the gate run and policy. It uses a hidden marker and is
edited in place on later pushes, and updates to a passed summary instead of leaving a stale failure. The
comment is plain Markdown because GitHub sanitises HTML. Custom pill buttons and dashboard styling cannot be
posted, so they stay out of the real comment. SARIF upload and inline annotations remain a separate opt-in step
in the Checks tab, and the merge button stays blocked by the failing check, not by the comment.

The check-only variant stays as the backwards-compatible default. `pr-comment: true` and `upload-sarif: true`
are explicit opt-ins in the Action so existing workflows do not suddenly post comments or need
`pull-requests: write` and `security-events: write` permissions.

## Feedback folded into the prototypes

- Form inputs in the first pass rendered as browser white; all controls now use the dark prototype theme and
  full-width fields.
- The first invite panel had no copy button and an awkward URL split; it now has a copy state and separated
  caption.
- The add-exception form prefilled values that matched an existing row; it is blank and labelled Add
  exception.
- The first PR comment mock used styled pills and looked like an embedded Evenfall card; it now uses plain
  Markdown-like table text, standard link styling and a disabled merge button.
- The first gate run mock showed an active exception for the same rule without scope; it now says
  `tests/**` does not match `src/config.ts:3`.

## Verification

`node docs/prototypes/v0.3/shoot.mjs` renders all screens and variants at 1280x900, writes the screenshots
above, and fails on page errors or horizontal overflow. Screens were also checked visually for clipping,
contrast and hierarchy. The prototypes are throwaway: not reviewed for security, not wired to the API, and
their mock data need not reconcile with seed fixtures. Production behavior is covered by the tests named in
`docs/plan-v0.3.md`.
