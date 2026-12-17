# Security policy

## Reporting a vulnerability

Report security issues privately through GitHub's [private vulnerability reporting](https://github.com/marco-quintella/evenfall/security/advisories/new) on this repository. Do not open a public issue for a vulnerability.

Include the affected version or commit, the route, function or container involved, and the smallest reproduction you have. You should get an acknowledgement within a few days.

## Scope

In scope: the API and Sentry ingest, authentication and API tokens, the worker and scanner adapters, alert delivery, the shipped Docker images and compose file, and the web UI.

Out of scope: vulnerabilities in third-party scanners (Gitleaks, Trivy, Semgrep), in Postgres or the base images, and findings from scanning your own repositories with Evenfall.

## Supported versions

0.1.x receives security fixes on the `main` branch.
