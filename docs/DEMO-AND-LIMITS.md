# Demo mode and usage limits

## "Continue as demo"
- Every click creates its **own** private Supabase user (`demo+<random>@aduf.me`, `app_metadata.demo = true`).
  Nothing is shared between visitors, so one demo never sees another's chats, files or settings.
- All demo users are on the **Demo** plan and answer with the default model key of the account set in
  Admin → Plans → Demo mode (default `oluseyioke39@gmail.com`). The key stays on the server.
- Blocked in demo: connectors (incl. Telegram), supplier orders, billing, model-key and n8n management, uploads of documents/attachments, transcription.
- **24-hour clean-up, three layers:** expired demo tokens are rejected; every demo start purges expired demos;
  the hourly `purge-files` / daily cron workflows call `purge_expired_demo_users`, which deletes the auth user
  (cascading) and workspace tables without a foreign key. These external schedules remain reliable when Azure
  Functions workers scale to zero or restart.
- Abuse controls (admin-editable): demos per address per hour, global daily credit cap, max live sessions (`DEMO_MAX_LIVE`, 300).

## Hit limits
Per plan: `hitsPerHour`, `hitsPerDay` (0 = no cap) in Admin → Plans. Counters live in the shared store (Redis when set).
When a cap is full, chat answers with a structured `limit` and the app shows a banner with the reset time.
Notices appear at 80% and 100% of credits and hit caps, and 2 hours before a demo ends (max 3 at once).
Usage panel (Settings → Plan) shows credits, replies this hour/today, term and sessions.

## Operator checklist
- Keep the key owner's default Gemini key valid.
- Supabase Auth email provider must stay enabled (the demo uses `generateLink`).
- Optional: add Cloudflare Turnstile in front of `/api/demo` if bots appear.

## Your own model key, n8n and Telegram (every real account)
Anyone signed in with a real account (not a demo) can add their **own** model key, connect their **own** n8n and
their **own** Telegram bot in Settings → Connections. Each account has its own bot, pairing code, chats and
customer-reply settings; the webhook address carries the account id (`/api/connectors/telegram/webhook?w=<id>`) and
is checked with that account's own secret. One bot token can only belong to one account. The bot connected before
this change stays with the person who connected it.

## If a page won't load
Open `/api/health`. If it answers, the server is up: `build` shows which deploy is live and `config` says, yes/no,
whether `SUPABASE_URL`, `TOKEN_ENCRYPTION_KEY`, `APP_URL` etc. are set and well formed. A badly typed address no longer
crashes pages (security headers and the browser sign-in fall back safely).
