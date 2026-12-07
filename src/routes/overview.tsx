import { createFileRoute, Link } from "@tanstack/react-router";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Bot,
  CheckCircle2,
  Clock3,
  Database,
  HeartPulse,
  Layers3,
  Plug,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Workflow,
  Zap,
} from "lucide-react";
import { formatDistanceToNow } from "date-fns";
import { useCallback, useState } from "react";
import { ActionCard } from "@/components/aduf/action-card";
import { AppShell } from "@/components/aduf/app-shell";
import { GlassCard, ProgressRing } from "@/components/aduf/liquid";
import { Button } from "@/components/ui/button";
import { useLiveRefresh } from "@/hooks/use-live-refresh";
import { authHeaders } from "@/lib/auth-headers";
import type { ActionRecord } from "@/lib/aduf-types";
import { fetchOverviewFn } from "@/lib/server-fns";
import type { OverviewSummary } from "@/lib/server/overview";
import { cn } from "@/lib/utils";
import { useAuth } from "@/store/auth-store";

type ApiHealth = {
  ok: boolean;
  database: string;
  redis: string;
  cache: string;
  time: string;
};

function relativeTime(iso: string | null | undefined): string {
  if (!iso) return "No successful run recorded";
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? "Last run time unavailable"
    : formatDistanceToNow(date, { addSuffix: true });
}

function MetricCard({
  icon: Icon,
  label,
  value,
  detail,
  tone = "cyan",
  to,
}: {
  icon: typeof Activity;
  label: string;
  value: string;
  detail: string;
  tone?: "cyan" | "violet" | "green" | "amber";
  to: "/goals" | "/automations" | "/connectors" | "/analytics" | "/memory" | "/notifications";
}) {
  const toneClass = {
    cyan: "border-cyan-400/25 bg-cyan-400/[0.05] text-cyan-200",
    violet: "border-violet-400/25 bg-violet-400/[0.05] text-violet-200",
    green: "border-emerald-400/25 bg-emerald-400/[0.05] text-emerald-200",
    amber: "border-amber-400/25 bg-amber-400/[0.05] text-amber-200",
  }[tone];

  return (
    <Link to={to} className="block min-w-0">
      <GlassCard hover className={cn("h-full min-h-36 p-4 sm:p-5", toneClass)}>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[11px] font-medium uppercase tracking-[0.14em] text-muted-foreground">
              {label}
            </p>
            <p className="mt-2 truncate font-display text-3xl font-semibold tabular-nums text-foreground">
              {value}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">{detail}</p>
          </div>
          <Icon className="h-5 w-5 shrink-0" aria-hidden />
        </div>
      </GlassCard>
    </Link>
  );
}

export const Route = createFileRoute("/overview")({
  head: () => ({
    meta: [
      { title: "Overview — ADUF AI" },
      {
        name: "description",
        content:
          "A live overview of your AI agents, business sources, workflows, approvals and memory.",
      },
    ],
  }),
  component: OverviewPage,
});

function OverviewPage() {
  const { user, accessToken } = useAuth();
  const [summary, setSummary] = useState<OverviewSummary | null>(null);
  const [apiHealth, setApiHealth] = useState<ApiHealth | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [syncingCognee, setSyncingCognee] = useState(false);
  const [cogneeSyncError, setCogneeSyncError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const [nextSummary, healthResponse] = await Promise.all([
        fetchOverviewFn({ data: { accessToken } }),
        fetch("/api/health"),
      ]);
      if (!healthResponse.ok) throw new Error(`Health check returned ${healthResponse.status}.`);
      const nextHealth = (await healthResponse.json()) as ApiHealth;
      setSummary(nextSummary);
      setApiHealth(nextHealth);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The overview could not be loaded.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [accessToken]);

  useLiveRefresh(refresh, 60_000, Boolean(user && accessToken));

  const updateApproval = (updated: ActionRecord) => {
    setSummary((current) => {
      if (!current) return current;
      const remainsPending = updated.status === "proposed" && updated.risk !== "internal";
      const wasVisible = current.pendingApprovals.some((action) => action.id === updated.id);
      return {
        ...current,
        pendingApprovals: remainsPending
          ? current.pendingApprovals.map((action) => (action.id === updated.id ? updated : action))
          : current.pendingApprovals.filter((action) => action.id !== updated.id),
        pendingApprovalsCount: remainsPending
          ? current.pendingApprovalsCount
          : Math.max(0, current.pendingApprovalsCount - Number(wasVisible)),
      };
    });
  };

  const syncCognee = async () => {
    setSyncingCognee(true);
    setCogneeSyncError(null);
    try {
      const response = await fetch("/api/skills/cognee-sync", {
        method: "POST",
        headers: authHeaders(),
      });
      const result = (await response.json()) as { sent?: number; error?: string };
      if (!response.ok) throw new Error(result.error ?? `Cognee sync returned ${response.status}.`);
      await refresh();
    } catch (cause) {
      setCogneeSyncError(
        cause instanceof Error ? cause.message : "Cognee couldn't sync business memory.",
      );
    } finally {
      setSyncingCognee(false);
    }
  };

  const systemOnline = Boolean(apiHealth?.ok && apiHealth.database === "configured");
  const run = summary?.health.lastSuccessfulAgentRun;
  const sources = summary?.sources;

  return (
    <AppShell>
      <div className="mx-auto max-w-[1180px] px-4 py-5 sm:px-6 lg:py-8">
        <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-[10px] uppercase tracking-[0.2em] text-muted-foreground">
              Your business brain
            </p>
            <h1 className="mt-1 font-display text-3xl font-semibold tracking-tight sm:text-4xl">
              Overview
            </h1>
            <p className="mt-2 text-sm text-muted-foreground">
              The live pulse of your agents, data and automations.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Link to="/">
              <Button variant="outline" size="sm">
                <Sparkles /> Ask ADUF
              </Button>
            </Link>
            <Button
              variant="ghost"
              size="icon"
              aria-label="Refresh overview"
              title="Refresh overview"
              disabled={refreshing}
              onClick={() => void refresh()}
            >
              <RefreshCw className={cn("h-4 w-4", refreshing && "animate-spin")} />
            </Button>
          </div>
        </header>

        {error && !summary ? (
          <GlassCard hover={false} className="mb-6 border-amber-400/30">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p role="alert" className="text-sm text-amber-100">
                {error}
              </p>
              <Button size="sm" variant="outline" onClick={() => void refresh()}>
                Try again
              </Button>
            </div>
          </GlassCard>
        ) : null}
        {error && summary ? (
          <p role="status" className="mb-4 text-xs text-amber-200">
            Refresh failed. Showing the last loaded data: {error}
          </p>
        ) : null}

        {summary ? (
          <>
            <GlassCard
              hover={false}
              className="mb-6 border-cyan-300/20 bg-gradient-to-br from-cyan-400/[0.08] via-card to-violet-500/[0.08] p-5 sm:p-6"
            >
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-4">
                  <div
                    className={cn(
                      "grid h-12 w-12 place-items-center rounded-2xl border",
                      systemOnline
                        ? "border-emerald-300/30 bg-emerald-400/10 text-emerald-300"
                        : "border-amber-300/30 bg-amber-400/10 text-amber-200",
                    )}
                  >
                    <HeartPulse className="h-6 w-6" />
                  </div>
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="font-display text-lg font-semibold">System health</h2>
                      <span
                        className={cn(
                          "rounded-full px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider",
                          systemOnline
                            ? "bg-emerald-400/15 text-emerald-300"
                            : "bg-amber-400/15 text-amber-200",
                        )}
                      >
                        {systemOnline ? "Operational" : "Needs attention"}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-muted-foreground">
                      API {apiHealth?.ok ? "responding" : "unavailable"} · Database{" "}
                      {apiHealth?.database === "configured" ? "connected" : "not configured"} ·{" "}
                      {summary.health.cache === "redis"
                        ? "Redis counters configured"
                        : "in-memory counters"}
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap gap-x-6 gap-y-2 text-xs">
                  <div>
                    <p className="text-muted-foreground">Rate-limit checks · this minute</p>
                    <p className="mt-1 font-medium tabular-nums">
                      {summary.health.rateLimits.requests.toLocaleString()} requests
                      <span className="text-muted-foreground">
                        {" "}
                        · {summary.health.rateLimits.blocked.toLocaleString()} blocked
                      </span>
                    </p>
                  </div>
                  <div>
                    <p className="text-muted-foreground">Last successful agent run</p>
                    <p className="mt-1 font-medium">
                      {run
                        ? `${run.label} · ${relativeTime(run.createdAt)}`
                        : "No successful run recorded"}
                    </p>
                  </div>
                </div>
              </div>
            </GlassCard>

            <section
              aria-label="Workspace metrics"
              className="mb-6 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4"
            >
              <MetricCard
                icon={Bot}
                label="Agents active"
                value={summary.agents.implemented.toLocaleString()}
                detail={`${summary.agents.skillToolCalls7d.toLocaleString()} skill-tool calls · 7 days`}
                tone="violet"
                to="/memory"
              />
              <MetricCard
                icon={Zap}
                label="Executions"
                value={summary.executions.actions24h.toLocaleString()}
                detail={`${summary.executions.actions7d.toLocaleString()} actions · 7 days`}
                tone="cyan"
                to="/analytics"
              />
              <MetricCard
                icon={Plug}
                label="Sources connected"
                value={summary.sources.connected.toLocaleString()}
                detail={`${summary.sources.configured} configured · ${summary.sources.health.live} live · ${summary.sources.health.delayed} delayed · ${summary.sources.health.broken} broken`}
                tone={summary.sources.health.broken ? "amber" : "green"}
                to="/connectors"
              />
              <MetricCard
                icon={Workflow}
                label="Workflows"
                value={(
                  summary.workflows.active +
                  summary.workflows.drafts +
                  summary.workflows.errors
                ).toLocaleString()}
                detail={`${summary.workflows.active} active · ${summary.workflows.drafts} drafts · ${summary.workflows.errors} errors`}
                tone="violet"
                to="/automations"
              />
            </section>

            <div className="mb-6 grid gap-3 lg:grid-cols-[0.8fr_1.2fr]">
              <GlassCard
                hover={false}
                className="flex min-h-48 items-center justify-center gap-6 p-5"
              >
                <ProgressRing
                  value={summary.executions.successRate7d ?? 0}
                  label={
                    summary.executions.successRate7d === null
                      ? "—"
                      : `${summary.executions.successRate7d}%`
                  }
                  sublabel="successful actions"
                  size={118}
                  color="rgb(74 222 128)"
                />
                <div className="min-w-0">
                  <p className="text-[11px] uppercase tracking-[0.15em] text-muted-foreground">
                    Success rate · 7 days
                  </p>
                  <p className="mt-2 text-sm font-medium">
                    {summary.executions.successRate7d === null
                      ? "No executed actions yet"
                      : "Measured from completed and failed actions"}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {summary.executions.actions7d.toLocaleString()} action executions ·{" "}
                    {summary.executions.tokens7d.toLocaleString()} tokens used
                  </p>
                </div>
              </GlassCard>

              <GlassCard hover={false} className="p-5">
                <div className="mb-4 flex items-center justify-between gap-3">
                  <div>
                    <h2 className="font-display text-base font-semibold">Execution activity</h2>
                    <p className="mt-1 text-xs text-muted-foreground">
                      From the action executor and token ledger
                    </p>
                  </div>
                  <Clock3 className="h-5 w-5 text-cyan-200" aria-hidden />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="rounded-2xl border border-white/10 bg-white/[0.035] p-4">
                    <p className="text-xs text-muted-foreground">Last 24 hours</p>
                    <p className="mt-1 font-display text-2xl font-semibold tabular-nums">
                      {summary.executions.actions24h.toLocaleString()}
                    </p>
                    <p className="text-[11px] text-muted-foreground">
                      actions · {summary.executions.tokens24h.toLocaleString()} tokens
                    </p>
                  </div>
                  <div className="rounded-2xl border border-white/10 bg-white/[0.035] p-4">
                    <p className="text-xs text-muted-foreground">Last 7 days</p>
                    <p className="mt-1 font-display text-2xl font-semibold tabular-nums">
                      {summary.executions.actions7d.toLocaleString()}
                    </p>
                    <p className="text-[11px] text-muted-foreground">
                      actions · {summary.executions.tokens7d.toLocaleString()} tokens
                    </p>
                  </div>
                </div>
              </GlassCard>
            </div>

            <div className="mb-6 grid gap-3 lg:grid-cols-2">
              <GlassCard hover={false} className="p-5">
                <div className="mb-4 flex items-start justify-between gap-3">
                  <div>
                    <h2 className="font-display text-base font-semibold">Connected sources</h2>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Connection health and most recent sync state
                    </p>
                  </div>
                  <Link to="/connectors" aria-label="Manage connected sources">
                    <ArrowRight className="h-4 w-4 text-muted-foreground" />
                  </Link>
                </div>
                {sources?.items.length ? (
                  <ul className="space-y-2">
                    {sources.items.slice(0, 5).map((source) => (
                      <li
                        key={source.id}
                        className="flex items-center justify-between gap-3 rounded-xl bg-white/[0.035] px-3 py-2.5"
                      >
                        <div className="min-w-0">
                          <span className="block truncate text-sm" title={source.detail}>
                            {source.name}
                          </span>
                          <span className="block truncate text-[10px] text-muted-foreground">
                            {source.detail}
                            {source.checkedAt ? ` · checked ${relativeTime(source.checkedAt)}` : ""}
                          </span>
                        </div>
                        <span
                          className={cn(
                            "shrink-0 rounded-full px-2 py-1 text-[10px] capitalize",
                            source.state === "live"
                              ? "bg-emerald-400/10 text-emerald-300"
                              : source.state === "delayed"
                                ? "bg-amber-400/10 text-amber-200"
                                : "bg-rose-400/10 text-rose-300",
                          )}
                        >
                          {source.state}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <div className="rounded-xl border border-dashed border-white/15 p-4 text-sm text-muted-foreground">
                    No sources connected yet. Connect a data source to give ADUF live business
                    context.
                  </div>
                )}
                {sources && sources.items.length > 5 ? (
                  <p className="mt-2 text-xs text-muted-foreground">
                    +{sources.items.length - 5} more connected
                  </p>
                ) : null}
              </GlassCard>

              <GlassCard hover={false} className="p-5">
                <div className="mb-4 flex items-start justify-between gap-3">
                  <div>
                    <h2 className="font-display text-base font-semibold">Business memory</h2>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Indexed workspace records and Cognee setup
                    </p>
                  </div>
                  <Database className="h-5 w-5 text-violet-200" aria-hidden />
                </div>
                <div className="grid grid-cols-3 gap-2">
                  {[
                    ["Business records", summary.memory.businessRecords],
                    ["Imported memories", summary.memory.importedMemories],
                    ["Documents", summary.memory.documents],
                  ].map(([label, count]) => (
                    <div key={label} className="rounded-xl bg-white/[0.035] p-3">
                      <p className="font-display text-xl font-semibold tabular-nums">{count}</p>
                      <p className="mt-1 text-[10px] leading-snug text-muted-foreground">{label}</p>
                    </div>
                  ))}
                </div>
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 px-3 py-2.5">
                  <span className="flex items-center gap-2 text-xs">
                    <span
                      className={cn(
                        "h-2 w-2 rounded-full",
                        summary.memory.cogneeConfigured ? "bg-emerald-400" : "bg-amber-300",
                      )}
                    />
                    Cognee {summary.memory.cogneeConfigured ? "configured" : "not configured"}
                  </span>
                  <Link
                    to="/memory"
                    className="flex items-center gap-1 text-xs text-cyan-200 hover:text-cyan-100"
                  >
                    Open memory <ArrowRight className="h-3 w-3" />
                  </Link>
                </div>
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                  <p
                    className={cn(
                      "text-[11px]",
                      summary.memory.cogneeLastSync?.status === "error"
                        ? "text-rose-200"
                        : "text-muted-foreground",
                    )}
                  >
                    {summary.memory.cogneeLastSync
                      ? `${summary.memory.cogneeLastSync.detail} · ${relativeTime(summary.memory.cogneeLastSync.createdAt)}`
                      : "No Cognee sync has been recorded yet."}
                  </p>
                  {summary.memory.cogneeConfigured ? (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={syncingCognee || Boolean(user?.demo)}
                      onClick={() => void syncCognee()}
                    >
                      <RefreshCw className={cn(syncingCognee && "animate-spin")} />
                      {syncingCognee ? "Syncing" : "Sync now"}
                    </Button>
                  ) : null}
                </div>
                {cogneeSyncError ? (
                  <p role="alert" className="mt-2 text-xs text-rose-200">
                    {cogneeSyncError}
                  </p>
                ) : null}
                {!summary.memory.cogneeConfigured ? (
                  <p className="mt-2 text-[10px] text-muted-foreground">
                    Configure COGNEE_BASE_URL and COGNEE_API_KEY in the server environment to enable
                    graph sync.
                  </p>
                ) : null}
                <p className="mt-2 text-[10px] leading-relaxed text-muted-foreground">
                  Cognee node totals aren’t exposed by the current integration; these are
                  source-record counts, not graph-node estimates.
                </p>
              </GlassCard>
            </div>

            <GlassCard hover={false} className="mb-6 p-5">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="grid h-10 w-10 place-items-center rounded-xl bg-violet-400/10 text-violet-200">
                    <ShieldCheck className="h-5 w-5" />
                  </div>
                  <div>
                    <h2 className="font-display text-base font-semibold">Pending approvals</h2>
                    <p className="mt-1 text-xs text-muted-foreground">
                      External, financial and messaging actions wait for your review.
                    </p>
                  </div>
                </div>
                <span className="rounded-full bg-violet-400/10 px-3 py-1 text-xs text-violet-200">
                  {summary.pendingApprovalsCount} waiting
                </span>
              </div>
              {summary.pendingApprovalsCount ? (
                <div className="grid gap-3 xl:grid-cols-2">
                  {summary.pendingApprovals.map((action) => (
                    <ActionCard key={action.id} action={action} onUpdate={updateApproval} />
                  ))}
                </div>
              ) : (
                <div className="flex items-center gap-2 rounded-xl border border-emerald-400/15 bg-emerald-400/[0.04] p-4 text-sm text-muted-foreground">
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-300" />
                  No external actions are waiting for approval.
                </div>
              )}
            </GlassCard>

            <div className="grid gap-3 sm:grid-cols-3">
              <Link to="/automations" className="block">
                <GlassCard hover className="flex min-h-28 items-center gap-3 p-4">
                  <Layers3 className="h-5 w-5 shrink-0 text-violet-200" />
                  <div className="min-w-0">
                    <p className="text-sm font-medium">Automation grid</p>
                    <p className="mt-1 text-xs text-muted-foreground">Manage your live workflows</p>
                  </div>
                  <ArrowRight className="ml-auto h-4 w-4 shrink-0 text-muted-foreground" />
                </GlassCard>
              </Link>
              <Link to="/connectors" className="block">
                <GlassCard hover className="flex min-h-28 items-center gap-3 p-4">
                  <Activity className="h-5 w-5 shrink-0 text-cyan-200" />
                  <div className="min-w-0">
                    <p className="text-sm font-medium">Source health</p>
                    <p className="mt-1 text-xs text-muted-foreground">Reconnect or sync a source</p>
                  </div>
                  <ArrowRight className="ml-auto h-4 w-4 shrink-0 text-muted-foreground" />
                </GlassCard>
              </Link>
              <Link to="/analytics" className="block">
                <GlassCard hover className="flex min-h-28 items-center gap-3 p-4">
                  <Zap className="h-5 w-5 shrink-0 text-emerald-200" />
                  <div className="min-w-0">
                    <p className="text-sm font-medium">Business analytics</p>
                    <p className="mt-1 text-xs text-muted-foreground">Explore sales and activity</p>
                  </div>
                  <ArrowRight className="ml-auto h-4 w-4 shrink-0 text-muted-foreground" />
                </GlassCard>
              </Link>
            </div>
            <footer className="mt-5 flex flex-wrap items-center justify-between gap-2 text-[10px] text-muted-foreground">
              <span className="flex items-center gap-1.5">
                {summary.workflows.errors || summary.sources.health.broken ? (
                  <AlertTriangle className="h-3.5 w-3.5 text-amber-300" />
                ) : (
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-300" />
                )}
                Live counts from your workspace
              </span>
              <span>
                Updated {relativeTime(summary.generatedAt)}
                {apiHealth?.time ? ` · API checked ${relativeTime(apiHealth.time)}` : ""}
              </span>
            </footer>
          </>
        ) : loading ? (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-label="Loading overview">
            {Array.from({ length: 8 }, (_, index) => (
              <GlassCard
                key={index}
                hover={false}
                className="h-36 animate-pulse bg-white/[0.025]"
              />
            ))}
          </div>
        ) : null}
      </div>
    </AppShell>
  );
}
