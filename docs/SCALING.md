# Keeping ADUF fast when many people use it

This is the plan for many users at once without the app slowing down or falling over. Each item says what is already in the code and what to switch on as traffic grows. Nothing here has been load-tested yet; see "Measuring" for how to get real numbers.

## Where time goes in one reply
1. Verify the sign-in token (cached 45 s, shared across servers through Redis).
2. Fetch survey, connected apps, goals/schedule and the facts sheet **in parallel**, each with a timeout (2.5-3 s) so a slow source is left out instead of stalling the reply.
3. One model call (Anthropic prompt caching on the large system prompt), occasionally more when the agent runs a tool.
4. Save the messages and bill the reply (one charge per reply, in credits).

The server adds a `Server-Timing` header and a `[perf]` log line per reply (stages: `context`, `model`, `total`), so the slowest stage is visible in logs and the browser network tab.

## What protects the app under load
| Risk | Already in place | Add when needed |
|---|---|---|
| One user floods the model | Per-user credits (a hard cap); per-request check before the model call; per-user request rate limit (`rate-limit.ts`, shared through Redis when configured) | Tighten the limits in `LIMITS` once real usage is known |
| Many replies at once | Stateless server; Azure Container Apps ingress load-balances across replicas | Set `MIN_REPLICAS`, `MAX_REPLICAS` and `HTTP_CONCURRENCY` in GitHub Actions variables; defaults are 2, 10 and 50 |
| Slow database | Supabase client uses its HTTP API; indexes cover user/session columns (migration 025) | Use Supabase's documented pooler for direct Postgres clients only; add a read replica for admin analytics |
| Provider outage or rate limit | Harness retries (3 attempts) and tolerant JSON parsing | A second provider key as fallback; a global concurrency gate per provider (semaphore, e.g. 20) |
| Big uploads | Parallel upload and extraction in the browser; files stored once, read by id | Direct-to-storage uploads with signed URLs so files never pass through the app server |
| Long jobs (video, big files) | Run inside the request | Move to a queue (Upstash QStash) and notify when ready |
| Static files and the landing page | Served by Vercel's CDN | Nothing |
| Admin dashboards | Cached | Materialised views refreshed every few minutes |

## Shared state must live outside the server
Redis (Upstash) holds the shared caches and rate limits so any replica can answer any request. Watch the Upstash command quota: cache reads count as commands, so keep entries coarse (one key per user per minute, not per field).

## Measuring (do this before and after each change)
- Read the `Server-Timing` header on `/api/chat` and compare `context` against `model`.
- Replay a realistic mix with k6 or autocannon against a staging copy: 50 users, one message every 20 s, 10 minutes. Targets to aim for: p95 reply start under 8 s for a normal question, error rate under 1%, no replica over 70% CPU.
- Raise the replica count or the provider concurrency gate only when a measurement shows that stage is the bottleneck.

## Order of work
1. Pooler URL for the database. 2. Two replicas with an HTTP scale rule. 3. Direct-to-storage uploads. 4. Queue for long jobs. 5. Streaming the reply so text appears while the model is still writing.

## Servers, Redis and load protection (v17)

- **Load balancing**: the app has no balancer of its own. Azure Container Apps external ingress is the load balancer and spreads requests across replicas. The deploy workflow enforces external ingress on port 8080 and sets `--min-replicas` (repo variable `MIN_REPLICAS`, default 2), `--max-replicas` (`MAX_REPLICAS`, default 10) and an HTTP concurrency scale rule (`HTTP_CONCURRENCY`, default 50 requests per replica). Increase the replica ceiling only after load-testing and confirming the provider, database and Redis quotas can sustain it. Vercel scales serverless functions automatically.
- **Per-server cap**: `src/lib/server/load-gate.ts` limits simultaneous AI replies per server (`MAX_INFLIGHT_AI`, default 40). Over the cap, `/api/chat` answers 503 + Retry-After instead of exhausting memory. `/api/health` reports `load.inflightAi`.
- **Redis**: set `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN` (Vercel KV names `KV_REST_API_URL/TOKEN` also work), or `REDIS_URL`. REST wins. `/api/health` shows `redis: "rest" | "tcp" | "none"`. Configure shared Redis for multi-replica production so rate limits and caches don't fragment by replica; `none` means the app falls back to per-server memory.
- **URL / email**: `APP_URL`, `NEXT_PUBLIC_SITE_URL` or `SITE_URL` are all read; `RESEND_FROM_EMAIL` sets the sender (needs a real `RESEND_API_KEY`).
