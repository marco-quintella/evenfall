# UI prototypes (v0.4)

Throwaway prototypes built before v0.4 native GitHub checks, image digest gate and project-scoped access work
starts. They are static HTML/CSS/JS with mock data and no dependency on the app. Nothing under `apps/`,
`packages/` or `site/` imports them.

Open `gallery.html` for the click-through viewer, or open any `0N-*.html` file directly. Screens with an A/B
choice have a switcher in the prototype bar. Screenshots for every screen and variant are in `shots/`.
The plan these prototypes inform is `docs/plan-v0.4.md`.

## Screens prototyped

| # | Screen | Options | File |
| --- | --- | --- | --- |
| 01 | GitHub App connection, repo mapping and recent checks | A Integrations page · B Project GitHub tab | `01-github-app.html` |
| 02 | Image digest gate with baseline result and missing-baseline state | A Images tab · B Gate tab | `02-image-gate.html` |
| 03 | Restricted project access, effective roles and add-member form | A Access tab · B Project settings | `03-project-access.html` |
| 04 | GitHub-native pull request check and inline annotation | single view | `04-pr-checks.html` |

Screenshots:

- `shots/01-github-app-integrations.png`, `shots/01-github-app-project.png`
- `shots/02-image-gate-images.png`, `shots/02-image-gate-gate.png`
- `shots/03-project-access-tab.png`, `shots/03-project-access-settings.png`
- `shots/04-pr-checks-default.png`

## Decisions

### 01 GitHub connection: Integrations top-bar page

Chosen A. The installation is workspace-wide and one table maps repositories to projects across the workspace.
A project GitHub tab would duplicate the connection status six times, add another tab to a project nav that
already carries Access, Gate and Images, and hide the cross-project installation context. Integrations sits
beside Team and Settings for owners, while project pages show a single "GitHub checks enabled" link.

The page separates configuration from reader information. Claiming, mapping and unmapping are owner-only;
viewers can read the mapping and the last 20 checks. The page names the exact App permissions including the
absent Contents access, and says the scan uses the existing project git target credentials. The mapping form
spells out that a repository URL must match the project target. After a passkey helper check, one installed
repository is called out as unmapped so the selected-repository count and mapped rows reconcile.

### 02 Image digest gate: Images tab card per target

Chosen A. The repository, tag, baseline scan and encrypted registry credentials belong to the image target, so
the digest input and verdict live on Images. Putting the control in Gate would force a target picker there and
mix artifact context with merge policy. Gate stays for policy, exceptions and PR runs, and the Images result
links to the gate run.

The failure state leads with the verdict and a red-tinted result panel; three counts and the blocking package
row follow. The digest is shown as `repo@sha256:...` with Copy and Open gate run controls. A target with no
baseline scan is unmistakably disabled, with the amber reason above the field and both buttons dimmed. The
prototype's first pass had an active-looking primary button and three new findings but only two rows; both are
fixed.

### 03 Project access: project Access tab

Chosen A. Restricted mode changes who can open the project at all, not just who may edit it. A dedicated tab
gives the mode cards, the warning, the effective-role table and the grant form full width and mirrors the
workspace Team page. Folding it into project settings would bury the decision under general fields and squeeze
the grants table into a narrow column.

The table shows workspace role, project grant and effective role side by side; the workspace viewer promoted
to maintainer on one project makes the "higher of the two" rule legible without prose. Owners are implicit and
locked. The warning states that switching back hides the restriction immediately and that existing grants stay
dormant, and a note explains the two members omitted from the table. The Add member form starts blank with the
button disabled until a workspace email is entered; the helper names the Team invite prerequisite and that
owner is not grantable.

### 04 GitHub PR feedback: native check run with annotations

Single view. GitHub controls the Checks tab and Files changed, so the mock uses native check rows, a summary
table, a plain diff and annotation blocks, with no custom Evenfall cards or buttons inside GitHub. A required
`Evenfall Gate` check blocks merge and lists blocking findings first; inline annotations carry the exact
path, line and reason. The summary links back to the Evenfall gate run.

The prototype calls out the App/action boundary. The App never posts a sticky comment. The Action's plain
Markdown comment and SARIF upload stay opt-in for workflows that still use the Action.

## Feedback folded into the prototypes

- The GitHub connection card had three selected repositories but only two mapped rows; the connection details
  now show one unmapped repository and the helper names `marco-quintella/marketing-site`.
- The page-level "owner controls" pill looked like a floating action; removed in favor of inline owner-only
  helper text on the mapping form.
- The Images no-baseline card looked enabled; it now shows the reason above a dimmed field and disabled Copy
  and Gate buttons.
- The digest result claimed three new findings with two rows; added the third medium row. Added Copy digest
  and a clearer verdict glyph.
- The Access workspace mode copy said "like 0.3"; rewritten. Unselected radios now use the dark theme.
- The Access add-member form looked prefilled and enabled; placeholder and disabled button state are now clear
  and enable only after a valid email is typed. The right rail was widened and timestamps kept together.

## Verification

`node docs/prototypes/v0.4/shoot.mjs` renders all four screens and seven variants at 1280x900, writes the
screenshots above, and fails on page errors or horizontal overflow. It exited with `no page errors` after the
final fixes; all final screenshots were inspected visually. The prototypes are throwaway: not reviewed for
security, not wired to the API, and mock data need not reconcile with seed fixtures. Production behavior is
covered by the tests named in `docs/plan-v0.4.md`.
