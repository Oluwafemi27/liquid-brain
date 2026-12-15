# Customer-connected n8n workflows

## Current deployment model

ADUF connects to each owner's own n8n instance using that owner's saved instance URL and API key. ADUF does **not** currently host an n8n service. Setting `N8N_HOSTED=true` does not create or route to an ADUF-hosted instance and is ignored by the current strategy selector.

New workflows are relay-only: they use n8n Webhook and HTTP Request nodes and call `POST {APP_URL}/api/n8n-relay`. ADUF does not copy Composio credentials into a customer-owned n8n server. The legacy credential-injection and scheduled credential-refresh code is disabled; `GET /api/cron/n8n-credentials` remains for old schedules but returns `disabled: true` and performs no refresh.

## Paid entitlement and execution

Creating or activating an ADUF workflow requires all of the following:

- The account is on the Growth or Scale plan and that plan's n8n feature flag is enabled.
- The subscription source is Paystack, status is active, and the current period end is in the future.
- The latest successful subscription payment is for the current plan, in NGN, and has a positive amount. A zero-value checkout, top-up, trial, promo/admin grant, past-due subscription, or expired term does not qualify.

ADUF rechecks this entitlement on each relay invocation and before forwarding Composio events. Owners can always deactivate a workflow, including after downgrade or expiry. The existing Growth/Scale plan limits remain distinct; this gate does not merge or change them.

New workflows depend on the ADUF relay for connected-app actions, so ADUF can block those actions after the paid entitlement ends. A workflow or credential created outside this relay in an older setup may continue running independently inside the owner's n8n; ADUF cannot reliably stop that external execution without the owner's n8n API connection and a separate lifecycle/deactivation policy.

## Relay behavior

- Each signed relay token is bound to one ADUF user and an allow-list of tools; the user ID is taken from the token, not the request body.
- Composio calls run for that token owner and resolve connected accounts only among that owner's connections.
- `ADUF_AI_TEXT` uses the owner's configured model key and existing usage billing.
- Rotating `N8N_RELAY_SECRET` revokes issued relay tokens.
- The `composio-direct` generator path embeds a Composio API credential and must never be used for a customer-owned n8n instance. It is not the current deployment strategy.

## App-hosted n8n follow-up

An app-hosted option is not deployed yet. Before enabling it, implement and verify a separately isolated tenant runtime, persistent state and encryption-key handling, explicit start/stop lifecycle tied to verified payment, and cleanup on downgrade. Until that exists, all customers must connect their own n8n instance; no n8n, MedusaJS, or browser runtime is started by this code.

## Configuration

The current relay path uses `APP_URL`, `COMPOSIO_API_KEY`, `COMPOSIO_WEBHOOK_SECRET`, and `N8N_RELAY_SECRET`. Keep secret values in the server's secret store, not in workflow JSON or chat. Apply `032_n8n_composio.sql` where that migration is not already present. Do not configure a cron for n8n credential refresh; the legacy route is intentionally inert.

Example workflow: `docs/examples/gmail-to-slack-summary.workflow.json`. Replace the example URL and placeholder token only in a controlled test; ADUF fills them when it builds a workflow.
