# Error correlation

A Sentry-SDK-shaped client sends three envelopes for the same crash with a release tag that
contains the scanned commit. Evenfall groups them into one issue and the issue page shows the
scan of that commit and the security finding in the same file.

## Sub-features

- `error-correlation/ingest`: `POST /api/<publicId>/envelope/` accepts a gzipped envelope with
  `X-Sentry-Auth` and queues the event.
- `error-correlation/grouping`: three crashes whose messages differ only by numbers become one
  issue with `eventCount = 3`.
- `error-correlation/release-scan`: the issue page shows a "Same commit was scanned" card with
  the short commit SHA and the scan summary.
- `error-correlation/same-file`: the issue page lists the SQL finding from `src/checkout.ts`
  under "Findings in the same files".

## How to get to it (user POV)

1. Take the DSN shown on the project overview (`#/projects/<id>`).
2. Configure any Sentry SDK with that DSN, or post an envelope as described in
   `docs/plan-v0.1.md` (Sentry compatible ingest).
3. Open **Errors** in the top navigation (`#/projects/<id>/errors`).
4. Click the issue row. The detail page shows the stack trace, the release correlation card
   and the related findings.

## Driving it with scripts/drive.mjs

Preconditions: `first-scan` and `triage-finding` completed in the same run.

- The driver parses the DSN captured on the project page and posts three gzipped envelope
  events with `release = store-api@1.4.0+<seed commit first 7>`.
- It then reloads `#/projects/<id>/errors` until `[data-testid="issue-row"]` appears (up to
  60 s), clicks the row and waits for `[data-testid="issue-page"]`.
- It requires `[data-testid="release-correlation"]` to contain the 7-character commit SHA and
  `[data-testid="related-findings"]` to contain "SQL built by string concatenation".
- Artifacts: `docs/verification/evidence/drive-issue-correlated.png` and
  `drive-issue-aria.txt`.

## Gotchas

- Release tags only correlate when they contain a 7 to 40 character hex token with at least one
  letter a-f, and a finished scan exists for a commit with that prefix.
- Stack frame paths must normalise to a repo-relative path (for example `src/checkout.ts`);
  paths under `node_modules` are ignored for the files list.
- Envelopes must be an item list: header line, then item header with `length`, then payload.
  The store endpoint (`/api/<publicId>/store/`) takes one bare event JSON.
- The worker groups events asynchronously; the driver reloads the page until the row exists
  instead of assuming the first load has it.
