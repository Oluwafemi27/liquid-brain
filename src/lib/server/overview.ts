import "@tanstack/react-start/server-only";
import { countImplementedSkillModules, ensureSkillsRegistered } from "@/skills";
import { cogneeConfigured } from "@/skills/services/cognee";
import type { ActionRecord, ConnectionHealth } from "@/lib/aduf-types";
import { getSupabaseAdmin, DEFAULT_WORKSPACE_ID } from "./supabase";
import { checkConnections } from "./connection-health";
import { getConnectorStatuses } from "./connectors";
import { getRateLimitCounters } from "./rate-limit";
import { listPendingActions } from "./actions";

const DAY = 24 * 60 * 60 * 1000;

export interface OverviewSummary {
  generatedAt: string;
  health: {
    cache: "redis" | "memory";
    rateLimits: {
      backend: "redis" | "memory";
      requests: number;
      blocked: number;
      windowStartedAt: string;
    };
    lastSuccessfulAgentRun: { label: string; createdAt: string } | null;
  };
  agents: { implemented: number; skillToolCalls7d: number };
  executions: {
    actions24h: number;
    actions7d: number;
    tokens24h: number;
    tokens7d: number;
    successRate7d: number | null;
  };
  sources: {
    connected: number;
    configured: number;
    health: { live: number; delayed: number; broken: number };
    items: Array<{
      id: string;
      name: string;
      state: ConnectionHealth["state"];
      detail: string;
      checkedAt: string | null;
      lastOkAt: string | null;
    }>;
  };
  workflows: {
    active: number;
    drafts: number;
    errors: number;
    automations: number;
    n8nDeployments: number;
  };
  pendingApprovals: ActionRecord[];
  pendingApprovalsCount: number;
  memory: {
    businessRecords: number;
    importedMemories: number;
    documents: number;
    cogneeConfigured: boolean;
    cogneeLastSync: {
      status: "ok" | "error" | "info" | "warn";
      detail: string;
      createdAt: string;
    } | null;
  };
}

function assertQuery(name: string, error: { message: string } | null): void {
  if (!error) return;
  console.error(`[overview] ${name} query failed`, error.message);
  throw new Error(`Couldn't load ${name} for the overview.`);
}

export async function getOverviewSummary(userId: string): Promise<OverviewSummary> {
  const db = getSupabaseAdmin();
  if (!db) throw new Error("The overview needs a configured database.");

  const now = Date.now();
  const since24h = new Date(now - DAY).toISOString();
  const since7d = new Date(now - 7 * DAY).toISOString();

  ensureSkillsRegistered();
  const implementedSkillCount = countImplementedSkillModules();

  const [
    rateLimits,
    runsRes,
    actionsRes,
    tokenRes,
    skillCallsRes,
    recordsRes,
    memoriesRes,
    documentsRes,
    automationsRes,
    deploymentsRes,
    cogneeSyncRes,
    connectorStatuses,
    connections,
  ] = await Promise.all([
    getRateLimitCounters(),
    db
      .from("agent_runs")
      .select("label, created_at")
      .eq("workspace_id", DEFAULT_WORKSPACE_ID)
      .eq("status", "success")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
    db
      .from("agent_actions")
      .select("status, decided_at")
      .eq("user_id", userId)
      .gte("decided_at", since7d)
      .limit(10_000),
    db
      .from("token_ledger")
      .select("delta, created_at")
      .eq("user_id", userId)
      .eq("kind", "usage")
      .gte("created_at", since7d)
      .limit(10_000),
    db
      .from("platform_events")
      .select("id", { count: "exact", head: true })
      .eq("user_id", userId)
      .eq("platform", "aduf")
      .eq("kind", "system")
      .like("title", "Skill tool: %")
      .gte("created_at", since7d),
    db.from("business_records").select("id", { count: "exact", head: true }).eq("user_id", userId),
    db.from("imported_memories").select("id", { count: "exact", head: true }).eq("user_id", userId),
    db.from("agent_documents").select("id", { count: "exact", head: true }).eq("user_id", userId),
    db.from("automations").select("id, enabled").eq("user_id", userId),
    db.from("n8n_deployments").select("id, status").eq("user_id", userId),
    db
      .from("platform_events")
      .select("status, detail, created_at")
      .eq("user_id", userId)
      .eq("platform", "cognee")
      .eq("kind", "sync")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
    getConnectorStatuses(userId),
    checkConnections(userId),
  ]);

  assertQuery("agent run", runsRes.error);
  assertQuery("action execution", actionsRes.error);
  assertQuery("token usage", tokenRes.error);
  assertQuery("skill tool activity", skillCallsRes.error);
  assertQuery("business memory", recordsRes.error);
  assertQuery("imported memories", memoriesRes.error);
  assertQuery("documents", documentsRes.error);
  assertQuery("automations", automationsRes.error);
  assertQuery("n8n deployments", deploymentsRes.error);
  assertQuery("Cognee sync", cogneeSyncRes.error);
  const pendingActions = await listPendingActions(userId, { excludeInternal: true });
  const pendingCountRes = await db
    .from("agent_actions")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId)
    .eq("status", "proposed")
    .neq("risk", "internal");
  assertQuery("pending approval count", pendingCountRes.error);
  const actions = actionsRes.data ?? [];
  const executed = actions.filter((action) =>
    ["approved", "auto_executed", "failed"].includes(action["status"] as string),
  );
  const succeeded = executed.filter((action) =>
    ["approved", "auto_executed"].includes(action["status"] as string),
  ).length;
  const tokenRows = tokenRes.data ?? [];
  const tokensSince = (since: string) =>
    tokenRows.reduce((sum, row) => {
      const delta = Number(row["delta"]);
      return (row["created_at"] as string) >= since && delta < 0 ? sum - delta : sum;
    }, 0);
  const automationRows = automationsRes.data ?? [];
  const deploymentRows = deploymentsRes.data ?? [];
  const connected = Object.values(connectorStatuses).filter((source) => source.connected);

  const healthCounts = { live: 0, delayed: 0, broken: 0 };
  for (const health of connections) {
    if (health.state === "live" || health.state === "delayed" || health.state === "broken")
      healthCounts[health.state]++;
  }
  const healthById = new Map(connections.map((health) => [health.id, health]));

  return {
    generatedAt: new Date(now).toISOString(),
    health: {
      cache: rateLimits.backend,
      rateLimits: {
        ...rateLimits,
        windowStartedAt: new Date(rateLimits.windowStartedAt).toISOString(),
      },
      lastSuccessfulAgentRun: runsRes.data
        ? {
            label: runsRes.data["label"] as string,
            createdAt: runsRes.data["created_at"] as string,
          }
        : null,
    },
    agents: {
      implemented: implementedSkillCount,
      skillToolCalls7d: skillCallsRes.count ?? 0,
    },
    executions: {
      actions24h: actions
        .filter((action) => (action["decided_at"] as string) >= since24h)
        .filter((action) =>
          ["approved", "auto_executed", "failed"].includes(action["status"] as string),
        ).length,
      actions7d: executed.length,
      tokens24h: tokensSince(since24h),
      tokens7d: tokensSince(since7d),
      successRate7d: executed.length ? Math.round((succeeded / executed.length) * 100) : null,
    },
    sources: {
      connected: connected.length,
      configured: Object.values(connectorStatuses).filter((source) => source.configured).length,
      health: healthCounts,
      items: connected.map((source) => ({
        id: source.id,
        name: healthById.get(source.id)?.name ?? source.id,
        state: healthById.get(source.id)?.state ?? "off",
        detail: healthById.get(source.id)?.message ?? "Health check hasn't run yet.",
        checkedAt: healthById.get(source.id)?.checkedAt ?? null,
        lastOkAt: healthById.get(source.id)?.lastOkAt ?? null,
      })),
    },
    workflows: {
      active:
        automationRows.filter((automation) => automation["enabled"] === true).length +
        deploymentRows.filter((deployment) => deployment["status"] === "active").length,
      drafts:
        automationRows.filter((automation) => automation["enabled"] !== true).length +
        deploymentRows.filter((deployment) =>
          ["draft", "inactive"].includes(deployment["status"] as string),
        ).length,
      errors: deploymentRows.filter((deployment) => deployment["status"] === "error").length,
      automations: automationRows.length,
      n8nDeployments: deploymentRows.filter((deployment) => deployment["status"] !== "archived")
        .length,
    },
    pendingApprovals: pendingActions.slice(0, 5),
    pendingApprovalsCount: pendingCountRes.count ?? 0,
    memory: {
      businessRecords: recordsRes.count ?? 0,
      importedMemories: memoriesRes.count ?? 0,
      documents: documentsRes.count ?? 0,
      cogneeConfigured: cogneeConfigured(),
      cogneeLastSync: cogneeSyncRes.data
        ? {
            status: cogneeSyncRes.data["status"] as "ok" | "error" | "info" | "warn",
            detail: cogneeSyncRes.data["detail"] as string,
            createdAt: cogneeSyncRes.data["created_at"] as string,
          }
        : null,
    },
  };
}
