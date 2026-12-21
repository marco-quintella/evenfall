---
name: verify-production-install
description: "Verify the production Compose stack with Caddy HTTPS, secure cookies, login, backup and restore. Use after changing compose.caddy.yml, deploy/, session cookies or public URL handling."
---

# Verify production install

This skill proves the `compose.caddy.yml` path works as a deployment, not only as a config file.
It runs an isolated Compose project on high ports with Caddy internal TLS.

## Run

```sh
bash .cursor/skills/verify-production-install/scripts/verify.sh
```

Requirements: Docker Engine with Compose v2.24 or newer, ports 18080 and 18443 free, and a local
checkout of the repository. The script builds the API and worker images, starts Postgres, API,
worker and Caddy, and tears the stack down on exit with its volumes.

What it checks:

1. `docker compose config` accepts the production override with a domain and secret key.
2. The API port is not published on the host in the override.
3. Caddy internal TLS serves `GET /healthz` over HTTPS, plain HTTP redirects and the worker reports healthy.
4. Login sets a session cookie with `Secure` and `HttpOnly`.
5. The project DSN uses the HTTPS public origin, and the repository token and SMTP password are stored as `enc:v1:`, write-only in responses.
6. A real image target scans `nginx:1.25` and stores open container findings.
7. A backup through `pg_dump` restores into a fresh database with the same project and finding counts.

Record a run with:

```sh
bash .cursor/skills/verify-production-install/scripts/verify.sh 2>&1 | tee docs/verification/evidence/production-install.txt
```

Use `scripts/cleanup.sh` if the process is interrupted.
