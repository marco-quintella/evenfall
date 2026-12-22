---
name: verify-event-grouping
description: "Formally verifies that concurrent event grouping counts each error event exactly once (TLA+/PlusCal model plus a Postgres conformance bridge). Use when changing apps/worker/src/worker.ts processEventGroup, the tx helper in packages/db, specs/EventGrouping.tla, or the error_events / error_issues schema."
---

# Verify event grouping

## The rule, in plain words

**What the code promises:** when two workers group the same error event at the same time (a
duplicated job after a crash between commit and ack, or a retried delivery), the issue's
`event_count` still grows by exactly one.

**The harm if it breaks:** a double count inflates every alert and every "events in the last
24 hours" number on the overview. Operators page the wrong people and lose trust in the
counts. Tests with sequential calls never reach this case because it needs two transactions
in flight at once.

## Run it

```sh
bash scripts/check-formal.sh
```

From the repo root, one command, about 10 seconds once the tools are cached. It prints and
exits non-zero on any failure, and ends with a summary line:

```
formal: drift=0 conformance=1 tla=1 lean=1
```

- `drift` is the number of covered files that differ from their skill's sync commit (`verify-event-grouping` covers worker, queue and TLA files; `verify-finding-lifecycle` covers core lifecycle and proof files). `0` means both verifications still describe the code as it is now.
- `conformance` is the Postgres bridge test (`node --test apps/worker/test/conformance.test.ts`).
- `tla` is the PlusCal translation plus TLC on `specs/EventGrouping.tla` with
  `specs/EventGrouping.cfg` (2 workers, 2 events).
- `lean` is the sibling `verify-finding-lifecycle` check (`scripts/check-lean.sh`): Lean 4
  proofs for the finding lifecycle plus the Lean-to-TypeScript bridge.

The script downloads a portable Temurin 21 JRE and `tla2tools.jar` into `.tools/` on first
run; both are gitignored. Logs land in `.tools/formal-bridge.log`, `.tools/formal-pcal.log`
and `.tools/formal-tlc.log`.

## Read the results with /statechart

Read every TLC result with the pstack `/statechart` skill. When `tla` passes, `/statechart`
draws how the model moves between states (Pick, Lock, Check, Count, Unlock). When `tla` fails,
`/statechart` turns TLC's counterexample into the shortest path in plain words: which worker
did what, in which order, and where `count` diverged from the number of processed events.
Tell a counterexample as a short sequence in the code's words: "worker A and worker B both
read processed_at as null, then each incremented event_count" means the row lock is gone.

`/statechart` commands, options and paths change between releases; do not copy them here.
Use it by name.

## What is checked, and which layer catches what

| Layer | Tool | Catches |
| --- | --- | --- |
| Model | PlusCal in `specs/EventGrouping.tla`, checked by TLC (`EventGrouping.cfg`) | Every interleaving of two workers across Lock / Check / Count / Unlock; invariant `ExactlyOnce` (`count = |{e : processed[e]}|`) |
| Code bridge | `apps/worker/test/conformance.test.ts` on real Postgres | The real `processEventGroup` with a barrier releasing two transactions at once on the same event row; four concurrent events on an existing issue; reprocessing a processed event; first-event unique-constraint race plus retry |

The model is the proof of the protocol; the bridge proves the code still implements that
protocol. A model pass with a broken bridge is a `conformance=0 tla=1` failure, and vice
versa.

Both checks were seen to fail before this skill was handed over:

- `docs/verification/evidence/formal-spec-mutant.txt`: the spec copy with the `await` lock
  guard replaced by `await TRUE` fails TLC with `Invariant ExactlyOnce is violated`.
- `docs/verification/evidence/formal-code-break.txt`: `for update` removed from the event
  `SELECT` in `processEventGroup` makes the bridge fail
  (`two concurrent workers on the same event row increment event_count exactly once`).

## Coverage record

Covered code (the drift check watches these files):

- `apps/worker/src/worker.ts`: `processEventGroup` — the `select ... from error_events where id = $1 for update`,
  the `if (event.processed_at) return ... duplicate` guard, the `event_count = event_count + 1`
  update, and the `files` / alert side effects that ride the same transaction.
- `packages/db/src/index.ts`: `tx` (BEGIN / COMMIT / ROLLBACK) which defines the transaction
  boundary the model's Lock..Unlock slice represents.
- `specs/EventGrouping.tla` and `specs/EventGrouping.cfg`: the model and its bounds.

sync_commit: 5d1510ae9dea09bc1c5f78c8223f77b160245061

## When to re-run and how to update

Run `bash scripts/check-formal.sh` (or `bash scripts/check-lean.sh` alone for the Lean side) on any change to the covered files, to the jobs or
`error_events` / `error_issues` tables, or when `drift` is non-zero.

- If the change does not alter the transaction protocol (for example a new alert type or a
  renamed local variable), re-run until `drift=0 conformance=1 tla=1`, then move
  `sync_commit` to the commit that contains the change. Update the sync commit in its own
  follow-up commit — never amend the commit the record names.
- If the change alters the protocol (another lock, a different conflict target, a conditional
  update), update the PlusCal actions and the bridge test first, watch the old model fail
  against the new shapes where it should, then move `sync_commit`.
- If a check fails, report the counterexample as a finding. Do not weaken `ExactlyOnce`, the
  model, or the bridge to make it pass without the user agreeing the promise changed.

## Out of scope

- Issue creation for a brand new fingerprint: handled by the unique constraint and job retry,
  covered by the bridge test, not by the TLA+ model.
- Queue claiming (`claimJob` with `FOR UPDATE SKIP LOCKED`) and job retry timing.
- Alert fan-out, delivery and e-mail; those are covered by the API, worker and e2e tests.
- Postgres isolation-level changes; the model assumes READ COMMITTED plus row locks as used in
  `processEventGroup`.
