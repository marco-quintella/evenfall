# Evenfall v0.6 plan: automation contract

Goal: give integrations a stable HTTP contract, Slack/Discord alert channels with encrypted targets,
and a recorded outbound event stream with bounded replay, without changing existing `/api` clients
or adding another scanner.

## Delivered

- **A-01 API v1 + OpenAPI**: `/api/v1` serves the same handlers through an alias layer; `/api` stays
  compatible. `/api/v1/openapi.json` serves OpenAPI 3.1 built from the route manifest. A test reads
  `apps/api/src/app.ts` and fails if any registered `/api` route is missing from the document.
- **A-02 Channels**: alert types `slack` and `discord`; targets are validated as http(s) URLs with the
  same private-host guard and encrypted as `enc:v2`; API responses never return channel URLs.
  Worker formatting emits Slack `{text}` and Discord `{content}`; generic job retries handle failures
  such as 429.
- **A-03 Events and replay**: migration 007 adds `outbound_events`, `event_replays`, delivery
  `event_id`/`replay_of`, alert `config` and `api_tokens.expires_at`. Alerts enqueue with the event
  id and version 1 in webhook envelopes. `GET /api/v1/events` lists events; replay requires an
  `Idempotency-Key`, records `(event_id, key)` and returns the queued count without duplicate jobs.
  Token creation accepts optional `expiresInDays`; expired bearer tokens return 401.

## Prototype observations

- Route aliasing by a single rewrite middleware kept one handler per endpoint and achieved full
  coverage of the extracted route set; duplicating route registrations would have doubled drift risk.
- Plain `{text}`/`{content}` payload formatting is enough for alert summaries; rich block payloads
  add size and escaping surface without evidence of need. Retry behavior is verified against a
  429-then-success fake endpoint.
- Replay idempotency is enforced by a primary key on `(event_id, idempotency_key)` inside the same
  transaction that enqueues jobs; a duplicate key performs zero additional inserts.

## Out of scope

GitLab/Bitbucket, fork PRs, SCIM, generic routing/IPaaS, OTLP, source maps, autofix, AI actions,
and changing the default `/api` deprecation window.

## Evidence

`docs/verification/evidence/{production-install,restore-drill,upgrade-fixture,oci-image,compose-smoke}.txt`
and the 0.6 test suites (OpenAPI coverage, v1 alias, Slack/Discord retry, event replay idempotency,
token expiry, v0.5 fixture upgrade).
