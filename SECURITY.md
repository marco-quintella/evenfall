# Security policy

## Reporting a vulnerability

Report security issues privately through GitHub's [private vulnerability reporting](https://github.com/marco-quintella/evenfall/security/advisories/new) on this repository. Do not open a public issue for a vulnerability.

Include the affected version or commit, the route, function or container involved, and the smallest reproduction you have. You should get an acknowledgement within a few days.

## Scope

In scope: the API and Sentry ingest, authentication and API tokens, the worker and scanner adapters, alert delivery, the shipped Docker images and compose file, and the web UI.

Out of scope: vulnerabilities in third-party scanners (Gitleaks, Trivy, Semgrep), in Postgres or the base images, and findings from scanning your own repositories with Evenfall.

## Supported versions

Current support: **0.6.x** (current minor) and **0.5.x** (previous minor) receive security and
correctness fixes. Older lines are best-effort and get no new features. Patch releases are
triggered by verified defects, not a calendar. When an upstream fix or mitigation exists, a
verified security fix targets 14 days.

Keep `EVENFALL_SECRET_KEY` with database backups: encrypted secrets cannot be recovered without it.
Restore into a fresh database with `scripts/restore.sh <backup.dump>`; use `--replace` only in a
maintenance window.
