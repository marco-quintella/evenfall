# Alerts and settings

An operator configures a webhook target, receives a delivery in the log, saves SMTP settings
and issues an API token scoped to one project.

## Sub-features

- `alerts-settings/webhook-crud`: create, list, test and delete a webhook alert.
- `alerts-settings/delivery-log`: deliveries appear in the Delivery log with status and attempts.
- `alerts-settings/smtp`: SMTP host, port, from and password are saved; the password is never
  returned to the browser.
- `alerts-settings/tokens`: an API token can be created scoped to a project and is shown once.

## How to get to it (user POV)

1. Click **Settings** in the top bar (`#/settings`).
2. Under **Alerts**, fill Name, Type, Target URL or email and optionally a signing secret, then
   click **Add alert**. The alert appears in the list above the form.
3. Click **Test** to queue a test delivery; the Delivery log shows the result after the worker
   processes it.
4. Under **SMTP**, fill host, port and From and click **Save SMTP**.
5. Under **API tokens**, fill Token name, pick a Scope and click **Create token**. The token
   appears once in a box under the form.

## Driving it with scripts/drive.mjs

This journey is not part of the default driver run; drive it after `triage-finding` when
needed:

- Open `#/settings` after signing in; wait for `[data-testid="settings-page"]`.
- Fill `#token-name` and click `[data-testid="create-token"]`; wait for
  `[data-testid="token-value"]` and require it to start with `evt_`.
- For a webhook, point Target at a local HTTP listener and assert the delivery row in the
  Delivery log shows status `200` (the API test `apps/e2e` suite covers the signature check:
  `X-Evenfall-Signature: sha256=<hmac>`).

## Gotchas

- Adding a webhook requires an `http://` or `https://` URL; a malformed target returns 400.
- Delivery attempts run in the worker, so the Delivery log only changes after the worker
  polls. `doctor.sh` confirms the worker is alive.
- Saving SMTP with an empty password keeps the stored password (`passSet: true` in the GET
  response).
