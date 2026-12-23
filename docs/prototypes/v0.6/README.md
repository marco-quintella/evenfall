# v0.6 prototypes and observed decisions

These are throwaway probes, not production code. They settled the three 0.6 design forks before the
contract was frozen.

1. **API v1 aliasing**
   - Probe: compare one rewrite middleware (`/api/v1/*` -> `/api/*`) against duplicating route
     registrations for all app routes.
   - Observed: the middleware keeps one handler per endpoint; the OpenAPI coverage test extracts
     registered `/api` routes from `app.ts` and passes with the alias layer. Duplicate routes would
     drift whenever a handler or validation is added.
   - Decision: keep the rewrite alias and make `/api/v1/openapi.json` the machine-readable truth.

2. **Slack and Discord payloads**
   - Probe: fake HTTP servers for both channels receiving real formatted issue alerts; first call to
     Slack returns 429, second succeeds.
   - Observed: alert summary text fits under the 1,900-character cap; Slack receives `{text}` and
     Discord `{content}`; the generic worker retry sends the second Slack attempt and records both
     delivery rows; webhook URLs stored in the DB start with `enc:v2:` and never appear in API JSON.
   - Decision: plain text summary formatting, encrypted target, worker retry without provider SDKs.

3. **Event replay idempotency**
   - Probe: insert an event, replay it with an `Idempotency-Key`, then replay again with the same key
     while checking the `jobs` table.
   - Observed: first request queues one job per matching alert; duplicate returns `duplicate: true`
     and adds zero new jobs; a missing key is rejected with 400. The primary key on
     `(event_id, idempotency_key)` lives in the same transaction as the enqueue.
   - Decision: require `Idempotency-Key`, record replay rows in Postgres, link deliveries by event id.

Product choices left to the owner after observation: whether new Slack/Discord channels are enabled
by default, whether `/api` gets a dated deprecation policy, and whether replay stays owner-only.
