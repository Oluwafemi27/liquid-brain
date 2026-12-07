import { _resetRateLimits, checkRateLimit, getRateLimitCounters } from "@/lib/server/rate-limit";
import { _setKv, createMemoryKv } from "@/lib/server/kv";

const ok = (condition: unknown, message: string) => {
  if (!condition) {
    console.error("FAIL", message);
    process.exit(1);
  }
  console.log("ok  ", message);
};

async function main() {
  _resetRateLimits();
  _setKv(createMemoryKv());
  const now = Date.now();

  checkRateLimit("overview-test", { limit: 1, windowMs: 60_000 }, now);
  checkRateLimit("overview-test", { limit: 1, windowMs: 60_000 }, now);
  await new Promise((resolve) => setTimeout(resolve, 10));

  const metrics = await getRateLimitCounters(now);
  ok(metrics.backend === "memory", "overview reports the configured counter backend");
  ok(metrics.requests === 2, "overview counts allowed and blocked rate-limit checks");
  ok(metrics.blocked === 1, "overview counts rejected checks separately");

  _resetRateLimits();
  _setKv(null);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
