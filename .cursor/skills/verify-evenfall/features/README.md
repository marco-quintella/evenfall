# verify-evenfall feature map

This directory is the maintained source for verifying the user-facing behavior of Evenfall.
Read this index before driving the app, then use the matching feature file as the recipe.

## Baseline preconditions

- Launch the instance with `bash .cursor/skills/verify-evenfall/scripts/launch.sh`. It creates
  a fresh database `evenfall_verify_<RUN_ID>` and starts the API on
  `http://127.0.0.1:3847` plus one worker, both from this repo.
- Run `bash .cursor/skills/verify-evenfall/scripts/doctor.sh` and require `doctor: OK`.
- The baseline state is an empty database: no admin user, no projects. The first browser
  visit shows the setup screen.
- Seed data comes from `tests/fixtures/seed-repo`, copied to a git repository under
  `.tmp/verify-evenfall-scratch/` by the driver.
- Never drive an instance that was not started by this run's `launch.sh`.

## Driving conventions

- Start every journey from the baseline state unless its preconditions say otherwise.
- Prefer `data-testid` handles and the visible labels in the UI over coordinates.
- Run browser actions with `node .cursor/skills/verify-evenfall/scripts/drive.mjs`.
- Run HTTP-only checks (health, ingest) with `curl` against `http://127.0.0.1:3847`.
- Restore seeded state after a mutation (the driver reopens what it ignores). Do not remove
  proof artifacts during cleanup.

## Proof and skip reporting

- Capture the user action and the resulting state, not only the final screen.
- UI proof includes a full-page screenshot with the Evenfall top bar visible.
- Mutation proof includes a second view after the mutation and after the revert (finding
  ignored, then open again).
- Record the feature ID and entry point with every artifact.
- Report an unreachable path with the attempted selector or URL and the unmet precondition.
- Do not report a skipped entry point as verified through a different path.

## Features

- [First scan](./first-scan.md) covers project creation, DSN display, manual scan, and the
  findings produced by the real gitleaks, trivy and semgrep runs.
- [Triage a finding](./triage-finding.md) covers filtering, the finding detail page, ignore
  with a reason and reopening.
- [Error correlation](./error-correlation.md) covers Sentry-compatible ingest, issue grouping,
  the same-commit banner and the same-file finding list.
- [Alerts and settings](./alerts-settings.md) covers webhook alerts, SMTP settings and API
  tokens.
