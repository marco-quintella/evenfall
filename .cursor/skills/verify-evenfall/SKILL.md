---
name: verify-evenfall
description: "Drives a running Evenfall stack (web UI on http://127.0.0.1:3847) through setup, project creation, a real scan, finding triage and error correlation. Use before handing back any change to apps/api, apps/worker, apps/web or packages/*."
---

# Verify Evenfall

Evenfall is a self-hosted security and error-tracking platform: a Hono API (`apps/api`), a
Postgres-backed worker (`apps/worker`) with the real gitleaks, trivy and semgrep binaries, and
a vanilla SPA (`apps/web/public`). The primary surface is the web UI; every UI action goes
through the same JSON API documented in `apps/api/src/app.ts`.

All helper scripts live beside this file in `scripts/` and take no arguments. Run them from
any directory; they resolve the repo root from their own location.

## Launch

```sh
bash .cursor/skills/verify-evenfall/scripts/launch.sh
```

What it does, all isolated from the developer's own database:

1. Creates a fresh database `evenfall_verify_<RUN_ID>` on the Postgres server at
   `EVENFALL_VERIFY_ADMIN_DB` (default `postgres://evenfall:evenfall@127.0.0.1:55432/postgres`).
   The default matches the Postgres container used during development
   (`docker run --name evenfall-pg -e POSTGRES_USER=evenfall -e POSTGRES_PASSWORD=evenfall -e POSTGRES_DB=evenfall -p 55432:5432 postgres:17-alpine`).
2. Starts `node apps/api/src/main.ts` on `EVENFALL_VERIFY_PORT` (default 3847) and
   `node apps/worker/src/main.ts` with `DATABASE_URL` pointing at the fresh database. Both
   apply migrations on boot, so an empty database is enough.
3. Waits for `GET /healthz` to return `{"ok":true,"db":true}` and records the PIDs and
   database URL in `.tmp/verify-evenfall/env`.

Ready means: `/healthz` answers and the UI at `http://127.0.0.1:3847` reaches the setup
screen. The worker is ready when its log shows `evenfall worker started`.

Teardown: `bash .cursor/skills/verify-evenfall/scripts/cleanup.sh`. Run it after every
attempt, failed ones included.

## Doctor

```sh
bash .cursor/skills/verify-evenfall/scripts/doctor.sh
```

Read-only check that answers "is this instance worth driving?". It checks:

- the PIDs recorded in `.tmp/verify-evenfall/env` are alive and belong to this run,
- the recorded port answers `GET /healthz` with `ok: true`,
- the scratch database exists and is the one the env file names,
- the API log shows the expected listening line.

Exit 0 means drive it. Exit 1 prints which check failed. Never drive an instance that was not
started by this run's `launch.sh`.

## Drive

```sh
node .cursor/skills/verify-evenfall/scripts/drive.mjs
```

The driver uses `playwright-core` (resolved from the repo's `node_modules`) with the cached
Chromium under `%LOCALAPPDATA%\ms-playwright` (or `~/.cache/ms-playwright`), opens the real UI
and executes the flow in `features/README.md`:

1. First-run setup at `/` (or login when the database already has a user).
2. New project form: name `verify-store`, repo URL `local://<scratch copy of tests/fixtures/seed-repo>`.
3. `Scan now` on the overview, wait for a scan row with `data-status="done"` (real scanners,
   usually 10-20 s).
4. Findings list: at least 6 rows, severity filter, open `evenfall.js-sql-concat`, ignore it,
   reopen it.
5. Send three Sentry envelope events over HTTP with `release = store-api@1.4.0+<scan commit>`
   and the DSN shown on the project page, then reload the Errors page and open the issue.
6. Assert the issue page shows the release correlation and the SQL finding in the same file.

The driver exits non-zero with a message naming the step that failed. It is safe to re-run
only after `cleanup.sh` and `launch.sh` because the first-run setup state is gone after the
first pass.

## Evidence

The driver writes proof into `docs/verification/evidence/` (absolute path resolved from the
repo root; the directory survives cleanup):

- `drive-overview.png`: project overview right after creation (local-only, gitignored because the repository URL field can show a local path).
- `drive-findings.png`: findings list after the real scan.
- `drive-finding-ignored.png`: finding detail after the ignore action, showing `ignored`.
- `drive-issue-correlated.png`: issue detail showing the stack frame, the same-commit banner
  and the related finding.
- `drive-issue-aria.txt`: ARIA snapshot of the issue page.
- `drive.log`: console transcript of the run.

Proof standard: the driver clicks the real controls, waits for the observable state in the DOM
after the server answers, and reloads pages so the data is read back from the API, not from
in-memory state. Never weaken a journey to make it pass; if a precondition is missing, the
script fails and the gap goes in the feature file's Gotchas.

## Cleanup

```sh
bash .cursor/skills/verify-evenfall/scripts/cleanup.sh
```

Kills only the PIDs recorded in `.tmp/verify-evenfall/env` (HTTP and worker), drops the
scratch database, and removes `.tmp/verify-evenfall/` and the scratch seed repo under
`.tmp/verify-evenfall-scratch/`. It never touches `docs/verification/evidence/` or any
database not named `evenfall_verify_*`.

## Helpers

| Script | Purpose |
| --- | --- |
| `scripts/common.sh` | Sourced. Resolves `EV_ROOT`, state dir, evidence dir, default URLs and port |
| `scripts/launch.sh` | Creates the scratch DB, launches API and worker in the background, waits for `/healthz` |
| `scripts/doctor.sh` | Read-only health and ownership check |
| `scripts/drive.mjs` | Browser driver for the journeys in `features/` |
| `scripts/cleanup.sh` | Stops the recorded processes and drops the scratch database |

## Feature map

- [Features index](features/README.md)
- [Team access](features/team-access.md)
- [First scan](features/first-scan.md)
- [Finding triage](features/triage-finding.md)
- [Error correlation](features/error-correlation.md)
- [Alerts and settings](features/alerts-settings.md)
