# First scan

A new project points Evenfall at a repository; one click on Scan now runs gitleaks, trivy and
semgrep against that repository and lands the normalized findings on the project.

## Sub-features

- `first-scan/create-project`: create a project from the Projects page with a name, repo URL and branch.
- `first-scan/dsn`: the project overview shows the Sentry DSN for the project.
- `first-scan/run`: Scan now queues a scan and the Scans page lists it until it finishes.
- `first-scan/findings`: the Findings page lists findings in all four categories: secret, dependency, sast, iac.

## How to get to it (user POV)

1. Open the base URL after setting up the admin account. The Projects page is at `#/`.
2. Click **New project**, fill Name, Repository URL (`local://<path>` for a local repo) and
   Branch, and click **Create project**. The browser lands on `#/projects/<id>`.
3. On the overview, read the DSN under **Sentry DSN**.
4. Click **Scan now**. The browser lands on `#/projects/<id>/scans`.
5. Wait for a row with status `done`, then click **Findings** in the top navigation.

## Driving it with scripts/drive.mjs

Preconditions: instance launched from an empty database, `doctor: OK`.

- Create the project with `create-project`: opens the new-project form, fills `#project-name`
  with `verify-store` and `#project-repo-url` with the scratch copy of the seed repo, clicks
  `[data-testid="create-project"]`, and waits for `[data-testid="project-page"]`.
- Read the DSN from `[data-testid="dsn"]`. Expected: it matches
  `^http://<32 hex>@<host>/<numeric project id>$`.
- Run the scan with `scan-real-repository`: clicks `[data-testid="scan-now"]`, then waits for
  `[data-testid="scan-row"][data-status="done"]` (up to 180 s on first run while trivy
  downloads its database). Artifact: `docs/verification/evidence/drive-scan-done.png`.
- List findings as part of `triage-finding` step 1: waits for `[data-testid="finding-row"]` and
  requires at least 6 rows. Artifact: `docs/verification/evidence/drive-findings.png`.

## Gotchas

- The seed repo contains a lodash 4.17.15 lockfile, a Dockerfile with no USER/HEALTHCHECK, and
  SQL concatenation plus innerHTML in `src/checkout.ts`. The tests and this driver write the
  secret fixtures (an AWS-style key in `src/config.ts` and a private key block in
  `src/deploy_key.pem`) into a temporary copy at run time so the repository itself carries no
  secret-shaped files. If trivy reports `DS-0002` or `DS-0026`, Dockerfile checks are available
  in the installed trivy version.
- First scan needs outbound network access for the trivy database unless
  `.tools/trivy-cache` already exists. A failed database download shows up in the scan row's
  Error column and the scan still completes with gitleaks and semgrep findings.
- The local repo URL must be absolute and forward-slashed on Windows
  (`local://C:/Users/...`).
