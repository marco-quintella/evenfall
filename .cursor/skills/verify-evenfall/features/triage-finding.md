# Triage a finding

An operator filters the findings list, opens a finding, ignores it with a reason, and reopens
it when the risk decision changes.

## Sub-features

- `triage-finding/filter-severity`: the severity dropdown narrows the list to one severity.
- `triage-finding/detail`: the finding page shows severity, rule id, file:line, the raw scanner
  record and any error issues in the same files.
- `triage-finding/ignore`: the Ignore form requires a reason and moves the finding to `ignored`.
- `triage-finding/reopen`: the Reopen finding button returns the finding to `open`.

## How to get to it (user POV)

1. From the project overview click **Findings** (`#/projects/<id>/findings`).
2. Choose a severity in the select on the right.
3. Click a finding row. The browser lands on `#/findings/<finding id>`.
4. In the right-hand card fill **Reason** and click **Ignore**.
5. Click **Reopen finding** to undo.

## Driving it with scripts/drive.mjs

Preconditions: the `first-scan` journey completed in the same run.

- Select `critical` in `[data-testid="filter-severity"]`; wait until every
  `[data-testid="finding-row"] .chip` reads `critical`. Clear the filter and wait for the full
  row count again.
- Click `[data-testid="finding-row"][data-rule="evenfall.js-sql-concat"]`; wait for
  `[data-testid="finding-page"]` and for the H1 to contain "SQL built by string concatenation".
- Fill `#ignore-reason` with `verify-evenfall driver run`, click `[data-testid="ignore-finding"]`
  and wait for `[data-testid="finding-status"]` to read `ignored`. Artifact:
  `docs/verification/evidence/drive-finding-ignored.png`.
- Click `[data-testid="unignore-finding"]` and wait for the same element to read `open`.

## Gotchas

- The finding list is refreshed by `onchange` of the select; wait for the chip texts, not for a
  fixed delay, or you read the previous list.
- Ignoring without a reason is rejected with HTTP 400; the reason input is required.
- The ignore form on the detail page sets an optional "Until" date. The driver leaves it empty.
