# ADR 0002: Worker replicas and a single scheduler owner

- Status: Proposed for the v0.4.1 patch and v0.5 scale work; spike observed on 2026-12-22.
- Evidence: `docs/verification/evidence/roadmap-spike-queue.txt`

## Context

Workers claim jobs with `FOR UPDATE SKIP LOCKED`, and each running worker calls `enqueueScheduledScans`, `sweepStuckWork` and `enqueueDailyPrune` every 15 seconds from `runLoop`. The v0.4 documentation treats the worker as a single service, but there is no guard against starting two replicas. Scheduled scans and the daily prune are both query-then-insert sequences with no lock around them.

## Options

1. Document one worker only and keep the current scheduling loop.
2. Allow multiple worker replicas for independent jobs, and give scheduling/sweeping a single owner through a Postgres advisory lock or leader claim.
3. Introduce a separate scheduler process or external queue service.

## Spike observation

With 120 simulated jobs and 20 ms of work per job, one worker drained 120 jobs in 3741 ms (32.1 jobs/s), two in 1885 ms (63.7 jobs/s), and four in 950 ms (126.4 jobs/s). Claimed ids were unique in every run; no duplicate claims were observed.

With a project due for a scheduled scan and three concurrent `enqueueScheduledScans` calls, all 10 rounds created 3 scans each: 30 scans total where one per project was intended. The race is deterministic at this shape.

## Recommendation

Choose option 2. Keep SKIP LOCKED job claiming for worker replicas, but wrap the schedule/sweep/prune tick in one advisory-lock section so only one replica performs it. Add a regression test that runs two schedulers concurrently and asserts one queued scan per project and one eligible prune job. Same-project scan findings remain serialised by the project row lock; document that as a per-project throughput limit until measured otherwise.

## Consequences

- Operators can run more workers for independent work without duplicate scheduled scans.
- The worker heartbeat stays per process, while the scheduler lock is held only for the short tick, not for the whole worker lifetime.
- A future separate scheduler becomes an internal refactor, not a data-model change.
