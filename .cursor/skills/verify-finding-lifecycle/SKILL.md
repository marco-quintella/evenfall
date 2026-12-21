---
name: verify-finding-lifecycle
description: "Lean 4 proofs that the finding lifecycle state machine (present/absent, ignore rules, regression, expiry) keeps its promises, plus a bridge that compares the Lean transition table with the real decideFindingTransition. Use when changing packages/core/src/index.ts decideFindingTransition, proofs/*.lean, finding_ignores semantics, or the worker scan apply step."
---

# Verify the finding lifecycle

## The rules, in plain words

**What the code promises** in `decideFindingTransition` (`packages/core/src/index.ts`):

- A finding **seen in the scan is never fixed**. It is `open`, or `ignored` when a rule matches or
  an existing ignore window is still active.
- An **open finding missing from the scan becomes fixed**.
- A **fixed finding stays fixed** while absent; a **fixed finding seen again reopens** with
  `regressed = true`.
- An **ignored finding stays ignored** while it is absent only if its ignore window is active or
  a rule still ignores it; otherwise it becomes fixed.
- `created` is true exactly for a finding that is seen and has no row yet, and an absent finding
  never carries `regressed` or `newlyIgnored`.

**The harm if it breaks:** a seen finding marked fixed hides an open secret or SQL injection
from the next scan; an ignored finding counted twice raises duplicate `newlyIgnored` alerts; a
regressed finding reported as new pages the wrong person. Unit tests sample cases. The Lean
proofs cover every combination and the bridge proves the real function still matches the model.

## Run it

```sh
bash scripts/check-lean.sh
```

From the repo root, about 2 seconds once Lean is cached. It prints:

```
lean: proofs=1 bridge=1
```

`npm run formal` runs this alongside the TLA+ check and prints `formal: drift=0 conformance=1
tla=1 lean=1`. On first run the script downloads elan and the stable Lean 4 toolchain into
`.tools/elan-home` (gitignored) and compiles with the toolchain's own `lean` binary; no
Mathlib and no Lake project are needed. Logs land in `.tools/lean-proofs.log`,
`.tools/lean-bridge.log` and `.tools/lean-table.tsv`.

## What is checked, and which layer catches what

| Layer | File | Catches |
| --- | --- | --- |
| Model proofs | `proofs/FindingLifecycle.lean` | Lean 4 checks 9 theorems about `step` (the model of `decideFindingTransition`) for all inputs. The script refuses to pass if a `sorry` appears anywhere in the file. |
| Lean to TypeScript bridge | `proofs/Bridge.lean` + `packages/core/test/lean-bridge.ts` | `Bridge.lean` prints the model's transition table (7 existing states including expired vs active ignore × present × ruleIgnored = 28 rows). The Node test calls the real `decideFindingTransition` for every row and compares `status`, `created`, `regressed`, `newlyIgnored`. |

A proofs failure means the state machine violates a promise (the Lean error names the theorem
and the remaining goal). A bridge failure means the model is proven but the TypeScript function
diverged from it. Both must be green.

Both layers were seen to fail before this skill was handed over:

- `docs/verification/evidence/formal-lean-proof-mutant.txt`: `step` changed to keep an absent
  open finding open makes `absent_open_becomes_fixed` fail to compile.
- `docs/verification/evidence/formal-lean-code-break.txt`: `decideFindingTransition` changed the
  same way prints `lean: proofs=1 bridge=0` and the Node test reports the exact row
  (`status mismatch for open:0 present=0 ruleIgnored=0`).

## How to read a failure

1. Run `bash scripts/check-lean.sh` and read `.tools/lean-proofs.log`.
2. A theorem error lists the goal left unsolved. Read it as the promise that no longer holds for
   some input; if the model change was intentional the promise in this skill and the theorem
   name must change together with the TypeScript function.
3. If proofs pass but the bridge fails, run the Node test shown in `.tools/lean-bridge.log`. The
   failing row names the existing state, present flag and rule flag; compare the Lean table row
   in `.tools/lean-table.tsv` with the TypeScript branch that handles it.
4. Fix the model, the theorem, or the code so both agree, then re-run until `proofs=1 bridge=1`.

## Coverage record

- `proofs/FindingLifecycle.lean`: `Status`, `Existing`, `Transition`, `resolveIgnore`, `step`
  (mirrors `decideFindingTransition`) and the 9 theorems.
- `proofs/Bridge.lean`: enumerates all inputs and prints the table.
- `packages/core/test/lean-bridge.ts`: compares the table with the real function.
- `packages/core/src/index.ts`: `decideFindingTransition` and `FindingLifecycleInput`.
- `scripts/check-lean.sh`, `scripts/check-formal.sh`: the checks.

sync_commit: c6e9592bbdf5af2c44b49fb921dad34aab7f59f9

## When to update

Run `bash scripts/check-lean.sh` on any change to `decideFindingTransition`, to the ignore
window semantics (`ignoredUntil`, `ruleIgnored`), or to the proofs. The drift counter in
`check-formal.sh` watches `packages/core/src/index.ts` and the proof files against this
skill's `sync_commit`.

- Change that keeps the promises: re-run until green, bump `sync_commit` in a follow-up commit.
- Change that changes a promise: edit the theorem and the model together with the TypeScript
  branch, watch the old proof fail on the new model, then record the new `sync_commit`.
- Never remove or weaken a theorem, or add `sorry`, to get a green run without the user agreeing
  the promise changed.

## Out of scope

- SQL persistence of transitions (upserts, `finding_ignores` rows, `ignored_until` column);
  covered by `apps/worker/test/worker.test.ts` and the scan lifecycle test.
- Glob matching in `globToRegExp`; covered by `packages/core/test/core.test.ts`.
- Alert delivery on lifecycle events; covered by worker and e2e tests.
- Concurrency of scan application; covered by the TLA+ model in the sibling
  `verify-event-grouping` skill.
