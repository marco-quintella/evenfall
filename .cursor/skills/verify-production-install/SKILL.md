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
3. The Caddyfile uses internal TLS for this run and serves `GET /healthz` over HTTPS.
4. Plain HTTP is redirected to HTTPS.
5. Login sets a session cookie with `Secure`, `HttpOnly` and `SameSite=Lax`.
6. A backup through `pg_dump` restores into a fresh database with the same project count.

Use `scripts/cleanup.sh` if the process is interrupted. Evidence, if you capture it, belongs
under `docs/verification/evidence/`.
