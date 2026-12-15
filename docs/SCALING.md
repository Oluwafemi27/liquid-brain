# Keeping ADUF fast when many people use it

This plan covers the app's current protections and what to adjust as traffic grows. Nothing here has been load-tested against a live Azure subscription; use the measurement steps below before changing limits.

## Where time goes in one reply

1. Verify the sign-in token (cached 45 s, shared across servers through Redis).
2. Fetch survey, connected apps, goals/schedule, and the facts sheet in parallel, each with a timeout (2.5–3 s) so a slow source is left out instead of stalling the reply.
3. Make one model call (Anthropic prompt caching on the large system prompt), occasionally more when the agent runs a tool.
4. Save the messages and bill the reply (one charge per reply, in credits).

The server adds a `Server-Timing` header and a `[perf]` log line per reply (stages: `context`, `model`, `total`), so the slowest stage is visible in logs and the browser network tab.

## What protects the app under load

| Risk | Already in place | Add when needed |
|---|---|---|
| One user floods the model | Per-user credits; per-request check before the model call; per-user request rate limit (`rate-limit.ts`, shared through Redis when configured) | Tighten the limits in `LIMITS` once real usage is known |
| Many replies at once | Stateless server; Azure Functions Flex Consumption scales HTTP work on demand from zero | Set the Function App maximum-instance count and tune per-instance concurrency after load testing |
| Slow database | Supabase client uses its HTTP API; indexes cover user/session columns (migration 025) | Use Supabase's documented pooler for direct Postgres clients only; add a read replica for admin analytics |
| Provider outage or rate limit | Harness retries (3 attempts) and tolerant JSON parsing | A second provider key as fallback; a global concurrency gate per provider (semaphore, e.g. 20) |
| Big uploads | Parallel upload and extraction in the browser; files stored once, read by id | Direct-to-storage uploads with signed URLs so files never pass through the app server |
| Long jobs (video, big files) | Run inside the request | Move to a queue (Upstash QStash) and notify when ready |
| Static files and the landing page | Served by Vercel's CDN or from the Azure Function App package | Nothing |
| Admin dashboards | Cached | Materialised views refreshed every few minutes |

## Shared state must live outside the server

Redis (Upstash) holds shared caches and rate limits so any on-demand Function instance can answer any request. Watch the Upstash command quota: cache reads count as commands, so keep entries coarse (one key per user per minute, not per field). Without Redis, limits and caches are local to an instance and may reset when Azure recycles it.

## Azure Functions cost and cold starts

The Flex Consumption app uses **zero always-ready instances**; it can scale to zero when idle. The first request after inactivity can be slower. The Function App still needs a Storage account, and execution, monitoring/logging, networking, or other Azure services can incur charges. A maximum instance limit reduces surprise scale-out but can also limit capacity. Check Cost Management rather than treating the Functions free grant as guaranteed on an Azure for Students subscription.

## Measuring (do this before and after each change)

- Read the `Server-Timing` header on `/api/chat` and compare `context` against `model`.
- Replay a realistic mix with k6 or autocannon against a staging copy: 50 users, one message every 20 s, 10 minutes. Targets: p95 reply start under 8 s for a normal question, error rate under 1%, no Function instance over 70% CPU.
- Raise the Function App maximum instance count or per-instance concurrency only when a measurement shows that stage is the bottleneck, and check the resulting spend.

## Order of work

1. Pooler URL for the database. 2. Direct-to-storage uploads. 3. Queue for long jobs. 4. Tune the Functions scale cap/concurrency. 5. Stream replies so text appears while the model is still writing.

## Servers, Redis, and load protection

- **Scale**: set a low but usable maximum instance count in Azure Function App → **Scale and concurrency**. Leave HTTP always-ready instances at `0` for scale-to-zero.
- **Per-instance AI cap**: `src/lib/server/load-gate.ts` limits simultaneous AI replies per server (`MAX_INFLIGHT_AI`, default 40). Over the cap, `/api/chat` answers 503 + Retry-After instead of exhausting memory. `/api/health` reports `load.inflightAi`.
- **Redis**: set `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN` (Vercel KV names `KV_REST_API_URL/TOKEN` also work), or `REDIS_URL`. REST wins. `/api/health` shows `redis: "rest" | "tcp" | "none"`. Configure shared Redis for multi-instance production so rate limits and caches don't fragment; `none` means the app falls back to per-instance memory.
- **URL/email**: `APP_URL`, `NEXT_PUBLIC_SITE_URL`, or `SITE_URL` are all read; `RESEND_FROM_EMAIL` sets the sender (needs a real `RESEND_API_KEY`).
