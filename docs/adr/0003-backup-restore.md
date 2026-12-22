# ADR 0003: Restore into a fresh database and rehearse every upgrade

- Status: Proposed for v0.4.1/v0.5; spike observed on 2026-12-22.
- Evidence: `docs/verification/evidence/roadmap-spike-backup-restore.txt`

## Context

`scripts/backup.sh` runs `pg_dump -Fc` through `docker compose exec`. `scripts/restore.sh` runs `pg_restore --clean --if-exists --no-owner` against the live database while the stack is running. The README tells operators to keep `EVENFALL_SECRET_KEY` with the backup, but no restore drill is in CI or the release gate. The upgrade test starts only from `tests/fixtures/v0.1-upgrade.sql`; there are no v0.3 or v0.4 fixtures.

## Options

1. Keep the in-place `pg_restore --clean` command and tell operators to stop the stack before restore.
2. Restore into a fresh database, verify migrations and row counts, then switch the connection string or database name as a controlled cutover; in-place restore remains a documented fallback during downtime.
3. Add a database-native point-in-time recovery workflow and require WAL archiving.

## Spike observation

A disposable Postgres 17 container with all six migrations and rows in every table produced a 59,905-byte custom dump. Restoring into a fresh database took 704 ms, preserved identical row counts in all 23 tables and all 6 migration rows.

The in-place `--clean` shape did not complete within a 6-second timeout while another session held a read lock on `projects`, matching an active API query. The command blocks on DDL. With no readers the restore path was not tested; the current script assumes the stack is quiet.

## Recommendation

Choose option 2 for the release contract. Define restore as: stop or drain API and worker, take a fresh backup, restore into a new database, verify schema migrations and row counts, then switch the app to the restored database. Keep the in-place command only as a downtime fallback with explicit instructions and `--single-transaction` where compatible. Add a backup/restore drill and one sanitized upgrade fixture per shipped minor to the release checklist. Point-in-time recovery remains a deployment-specific concern for a later release.

## Consequences

- Restore is slower to operate than a one-line command but avoids destroying a live database while requests hold locks.
- The secret key must match the backup; the restore check verifies decryption at boot.
- Every schema change needs a fixture from the previous line, so migration review becomes concrete and testable.
