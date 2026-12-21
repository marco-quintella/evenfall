# UI prototypes

Throwaway prototypes built before the production UI direction for Evenfall was settled, kept here as the
design record. They are static HTML/CSS/JS with mock data and no dependency on the app. Nothing under
`assets/`, `apps/`, or `packages/` imports them.

- `v0.1/` holds the ten screens that settled the v0.1 shell and overview. Open `v0.1/gallery.html` or read
  the v0.1 notes below.
- `v0.3/` holds the team access, gate policy, gate run and PR feedback prototypes for the 0.3 cycle. Open
  `v0.3/gallery.html`; decisions and screenshots are in `v0.3/README.md`.
- `v0.4/` holds the GitHub App checks, image digest gate, project access and GitHub PR check prototypes for
  the 0.4 cycle. Open `v0.4/gallery.html`; decisions and screenshots are in `v0.4/README.md`.

## Screens prototyped

| # | Screen | File |
| --- | --- | --- |
| 01 | First-run setup (auth) | `v0.1/01-auth-setup.html` |
| 02 | Sign in (auth) | `v0.1/02-auth-login.html` |
| 03 | Projects list with new-project form | `v0.1/03-projects.html` |
| 04 | Project overview (the two halves) | `v0.1/04-overview.html` |
| 05 | Findings list | `v0.1/05-findings.html` |
| 06 | Finding detail with ignore form | `v0.1/06-finding-detail.html` |
| 07 | Errors list with SDK hint | `v0.1/07-errors.html` |
| 08 | Issue detail with stack trace and correlation | `v0.1/08-issue-detail.html` |
| 09 | Scans list | `v0.1/09-scans.html` |
| 10 | Settings (alerts, SMTP, retention, tokens) | `v0.1/10-settings.html` |

## The decision

**Shell: A (top bar), not B (left rail).** Both were prototyped on every shell screen.

- A keeps the 1280 px content width for the two-column overview and the findings table; B gives
  a persistent 232 px rail, which is cleaner for navigation but squeezes the main column and
  pushes long DSNs and scanner versions into wraps (seen in `shots/04-overview-b.png`).
- A is already the shipped shell, so the prototype-to-production change stays inside the
  overview screen instead of rewriting navigation and the test handles that pin it.
- B is the better next step if Evenfall grows project-level settings pages; the rail markup is
  in `v0.1/04-overview.html` (`shellB` in `v0.1/proto.js`).

**Overview layout: two semantic column stacks.** Left column is the security half (Findings
card, then Latest scan). Right column is the runtime half (Errors card, then Sentry DSN). The
earlier production layout put DSN under Findings and Latest scan under Errors, which broke the
watch/ember mental model; the prototype put them in the right halves.

**Other choices carried into production.**

- Big open count with a unit caption, then severity bars with visible colored fills (the first
  prototype render had inline spans so the fills did not paint; fixed in `v0.1/proto.css`).
- The Errors card shows the latest unresolved issue in an ember banner with Open issue and All
  errors actions. The overview API now returns `errors.latest` for it.
- One primary action per page (Scan now in the header; Save in project settings).
- Stack trace frames sit in their own container with no blank lines; Resolve appears once.
- Full-page screenshots showed a white band under the fold because only `body` had the
  background; production `styles.css` now gives `html` the Night background too.
- Copy follows `docs/identity.md`: counts and facts first, file and line as mono, no exclamation
  marks.

## Production changes driven by the prototypes

- `apps/api/src/app.ts`: overview response gains `errors.latest` (id, title, culprit, level,
  eventCount, lastSeenAt).
- `apps/web/public/app.js`: `renderProject` builds the two-column stacks, severity bars,
  Latest scan card, Errors banner and DSN card; keeps all existing `data-testid` handles and adds
  `open-findings-link`, `scan-history-link`, `open-latest-issue`.
- `apps/web/public/styles.css`: `.stack`, `.card.watch-top`/`.ember-top`, `.metric`, `.sev-bars`,
  `.banner`, `.btn.ghost`, and the fixed full-document background.
- Evidence: live app screenshots in `docs/verification/evidence/` (`drive-findings.png`, `drive-scan-done.png`, `drive-issue-correlated.png`). The overview screenshot from the verification run is not committed because its repository URL field showed a local user path.

The prototype artifacts are throwaway: not reviewed for security, not wired to the API, and
their mock data does not need to reconcile with the seed fixture. The live app is covered by
`npm test`, `npm run test:e2e` and the `verify-evenfall` skill.
