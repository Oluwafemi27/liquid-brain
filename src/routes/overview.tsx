import { createFileRoute, Link } from "@tanstack/react-router";
import {
  Activity,
  ArrowRight,
  Bot,
  CheckCircle2,
  Clock3,
  Database,
  HeartPulse,
  Plug,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Workflow,
  Zap,
} from "lucide-react";
import { formatDistanceToNow } from "date-fns";
import { useCallback, useState, type FormEvent } from "react";
import { ActionCard } from "@/components/aduf/action-card";
import { AppShell } from "@/components/aduf/app-shell";
import { GlassCard } from "@/components/aduf/liquid";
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

type TaskResult = {
  synthesis?: string;
  results?: Array<{ title: string; status: "success" | "failed"; output: string }>;
  error?: string;
};

function relativeTime(iso: string | null | undefined): string {
  if (!iso) return "No successful run yet";
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? "Last run time unavailable"
    : formatDistanceToNow(date, { addSuffix: true });
}

export const Route = createFileRoute("/overview")({
  head: () => ({
    meta: [
      { title: "Overview — ADUF AI" },
      {
        name: "description",
        content: "A compact, live command center for your AI team, business sources and work.",
      },
    ],
  }),
  component: OverviewPage,
});

function Metric({
  icon: Icon,
  label,
  value,
  detail,
  tone,
  to,
}: {
  icon: typeof Activity;
  label: string;
  value: string;
  detail: string;
  tone: string;
  to: "/memory" | "/analytics" | "/connectors" | "/automations";
}) {
  return (
    <Link to={to} className="block min-w-0">
      <GlassCard hover className="h-full min-h-24 p-3.5 sm:p-4">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="truncate text-[10px] font-medium uppercase tracking-[0.13em] text-muted-foreground">
              {label}
            </p>
            <p className="mt-1 font-display text-2xl font-semibold tabular-nums">{value}</p>
            <p className="mt-0.5 truncate text-[10px] text-muted-foreground">{detail}</p>
          </div>
          <span className={cn("grid h-8 w-8 shrink-0 place-items-center rounded-xl", tone)}>
            <Icon className="h-4 w-4" aria-hidden />
          </span>
        </div>
      </GlassCard>
    </Link>
  );
}

function OverviewPage() {
  const { user, accessToken } = useAuth();
  const [summary, setSummary] = useState<OverviewSummary | null>(null);
  const [apiHealth, setApiHealth] = useState<ApiHealth | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [goal, setGoal] = useState("");
  const [runningTask, setRunningTask] = useState(false);
  const [taskResult, setTaskResult] = useState<TaskResult | null>(null);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const [nextSummary, healthResponse] = await Promise.all([
        fetchOverviewFn({ data: { accessToken } }),
        fetch("/api/health"),
      ]);
      if (!healthResponse.ok) throw new Error(`Health check returned ${healthResponse.status}.`);
      setSummary(nextSummary);
      setApiHealth((await healthResponse.json()) as ApiHealth);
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
      const pending = updated.status === "proposed" && updated.risk !== "internal";
      const visible = current.pendingApprovals.some((action) => action.id === updated.id);
      return {
        ...current,
        pendingApprovals: pending
          ? current.pendingApprovals.map((action) => (action.id === updated.id ? updated : action))
          : current.pendingApprovals.filter((action) => action.id !== updated.id),
        pendingApprovalsCount: pending
          ? current.pendingApprovalsCount
          : Math.max(0, current.pendingApprovalsCount - Number(visible)),
      };
    });
  };

  const runAssignment = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (goal.trim().length < 3 || runningTask) return;
    setRunningTask(true);
    setTaskResult(null);
    try {
      const response = await fetch("/api/tasks/run", {
        method: "POST",
        headers: { "content-type": "application/json", ...authHeaders() },
        body: JSON.stringify({ goal: goal.trim(), mode: "run" }),
      });
      const result = (await response.json()) as TaskResult;
      if (!response.ok) throw new Error(result.error ?? `Assignment failed (${response.status}).`);
      setTaskResult(result);
    } catch (cause) {
      setTaskResult({
        error: cause instanceof Error ? cause.message : "ADUF couldn't execute that assignment.",
      });
    } finally {
      setRunningTask(false);
    }
  };

  const systemOnline = Boolean(apiHealth?.ok && apiHealth.database === "configured");
  const run = summary?.health.lastSuccessfulAgentRun;

  return (
    <AppShell>
      <div className="mx-auto max-w-[1320px] px-4 py-4 sm:px-6 sm:py-5">
        <header className="mb-4 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[10px] uppercase tracking-[0.2em] text-cyan-200/75">
              Your business brain
            </p>
            <h1 className="mt-0.5 font-display text-2xl font-semibold tracking-tight sm:text-3xl">
              Overview
            </h1>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Link to="/">
              <Button variant="outline" size="sm" className="rounded-full">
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
          <GlassCard hover={false} className="mb-3 border-amber-400/30 p-4">
            <div className="flex items-center justify-between gap-3">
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
          <p role="status" className="mb-2 text-xs text-amber-200">
            Refresh failed: {error}
          </p>
        ) : null}

        {summary ? (
          <>
            <GlassCard
              hover={false}
              className="mb-3 border-white/10 bg-gradient-to-r from-cyan-400/[0.09] via-card to-violet-500/[0.08] p-3.5 sm:p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
                <div className="flex min-w-0 items-center gap-3">
                  <span
                    className={cn(
                      "grid h-10 w-10 shrink-0 place-items-center rounded-2xl",
                      systemOnline
                        ? "bg-emerald-400/10 text-emerald-300"
                        : "bg-amber-400/10 text-amber-200",
                    )}
                  >
                    <HeartPulse className="h-5 w-5" />
                  </span>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-sm font-semibold">System health</h2>
                      <span
                        className={cn(
                          "rounded-full px-2 py-0.5 text-[9px] font-semibold uppercase tracking-wider",
                          systemOnline
                            ? "bg-emerald-400/15 text-emerald-300"
                            : "bg-amber-400/15 text-amber-200",
                        )}
                      >
                        {systemOnline ? "Operational" : "Needs attention"}
                      </span>
                    </div>
                    <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                      API {apiHealth?.ok ? "online" : "offline"} · Database{" "}
                      {apiHealth?.database === "configured" ? "connected" : "unavailable"} ·{" "}
                      {summary.health.cache} cache
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap gap-x-5 gap-y-1 text-[11px]">
                  <span className="text-muted-foreground">
                    <span className="text-foreground">
                      {summary.health.rateLimits.requests.toLocaleString()}
                    </span>{" "}
                    requests/min
                  </span>
                  <span className="text-muted-foreground">
                    Last agent run:{" "}
                    <span className="text-foreground">
                      {run ? relativeTime(run.createdAt) : "not yet"}
                    </span>
                  </span>
                </div>
              </div>
            </GlassCard>

            <section
              aria-label="Workspace metrics"
              className="mb-3 grid grid-cols-2 gap-2.5 lg:grid-cols-4"
            >
              <Metric
                icon={Bot}
                label="AI skills"
                value={summary.agents.implemented.toLocaleString()}
                detail={`${summary.agents.skillToolCalls7d.toLocaleString()} tool calls · 7d`}
                tone="bg-violet-400/10 text-violet-200"
                to="/memory"
              />
              <Metric
                icon={Zap}
                label="Actions"
                value={summary.executions.actions24h.toLocaleString()}
                detail={`${summary.executions.actions7d.toLocaleString()} · last 7 days`}
                tone="bg-cyan-400/10 text-cyan-200"
                to="/analytics"
              />
              <Metric
                icon={Plug}
                label="Connected sources"
                value={summary.sources.connected.toLocaleString()}
                detail={`${summary.sources.health.live} live · ${summary.sources.health.broken} need attention`}
                tone={
                  summary.sources.health.broken
                    ? "bg-amber-400/10 text-amber-200"
                    : "bg-emerald-400/10 text-emerald-200"
                }
                to="/connectors"
              />
              <Metric
                icon={Workflow}
                label="Workflows"
                value={summary.workflows.active.toLocaleString()}
                detail={`${summary.workflows.drafts} drafts · ${summary.workflows.errors} errors`}
                tone="bg-indigo-400/10 text-indigo-200"
                to="/automations"
              />
            </section>

            <div className="grid items-start gap-3 xl:grid-cols-[1.05fr_0.95fr]">
              <GlassCard hover={false} className="p-4 sm:p-5">
                <div className="mb-3 flex items-center justify-between gap-3">
                  <div>
                    <h2 className="flex items-center gap-2 text-sm font-semibold">
                      <Bot className="h-4 w-4 text-cyan-200" /> Assign work to ADUF
                    </h2>
                    <p className="mt-1 text-[11px] text-muted-foreground">
                      ADUF plans the work, runs independent steps, then reports back.
                    </p>
                  </div>
                  <Link to="/goals" className="text-[11px] text-cyan-200 hover:text-cyan-100">
                    Goals <ArrowRight className="ml-1 inline h-3 w-3" />
                  </Link>
                </div>
                <form onSubmit={(event) => void runAssignment(event)} className="flex gap-2">
                  <input
                    value={goal}
                    onChange={(event) => setGoal(event.target.value)}
                    placeholder="What should ADUF get done?"
                    aria-label="Assignment for ADUF"
                    className="min-w-0 flex-1 rounded-full border border-white/10 bg-black/20 px-4 py-2.5 text-xs outline-none placeholder:text-muted-foreground focus:border-cyan-300/40 focus:ring-2 focus:ring-cyan-300/10"
                  />
                  <Button
                    type="submit"
                    size="sm"
                    disabled={runningTask || goal.trim().length < 3 || !accessToken}
                    className="shrink-0 rounded-full"
                  >
                    {runningTask ? <RefreshCw className="animate-spin" /> : <Sparkles />}
                    {runningTask ? "Working" : "Run"}
                  </Button>
                </form>
                {taskResult ? (
                  taskResult.error ? (
                    <p
                      role="alert"
                      className="mt-3 rounded-xl bg-rose-400/10 p-3 text-xs text-rose-200"
                    >
                      {taskResult.error}
                    </p>
                  ) : (
                    <div className="mt-3 rounded-xl border border-white/10 bg-white/[0.025] p-3">
                      {taskResult.synthesis ? (
                        <p className="whitespace-pre-wrap text-xs leading-relaxed">
                          {taskResult.synthesis}
                        </p>
                      ) : null}
                      {taskResult.results?.length ? (
                        <ul className="mt-3 space-y-1.5 border-t border-white/10 pt-2">
                          {taskResult.results.map((step) => (
                            <li key={step.title} className="flex items-start gap-2 text-[10px]">
                              <span
                                className={
                                  step.status === "success" ? "text-emerald-300" : "text-rose-300"
                                }
                              >
                                {step.status === "success" ? "✓" : "!"}
                              </span>
                              <span className="min-w-0">
                                <span className="font-medium">{step.title}</span>
                                <span className="block whitespace-pre-wrap text-muted-foreground">
                                  {step.output}
                                </span>
                              </span>
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </div>
                  )
                ) : null}
                <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[10px] text-muted-foreground">
                  <span>
                    Success rate · 7d:{" "}
                    {summary.executions.successRate7d === null
                      ? "—"
                      : `${summary.executions.successRate7d}%`}
                  </span>
                  <span>{summary.executions.tokens7d.toLocaleString()} tokens used</span>
                  <Link to="/analytics" className="text-cyan-200 hover:text-cyan-100">
                    Activity <ArrowRight className="ml-1 inline h-3 w-3" />
                  </Link>
                </div>
              </GlassCard>

              <GlassCard hover={false} className="p-4 sm:p-5">
                <div className="mb-3 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="h-4 w-4 text-violet-200" />
                    <h2 className="text-sm font-semibold">Approvals</h2>
                  </div>
                  <span className="rounded-full bg-violet-400/10 px-2.5 py-1 text-[10px] text-violet-200">
                    {summary.pendingApprovalsCount} waiting
                  </span>
                </div>
                {summary.pendingApprovals.length ? (
                  <div className="space-y-2">
                    {summary.pendingApprovals.slice(0, 2).map((action) => (
                      <ActionCard key={action.id} action={action} onUpdate={updateApproval} />
                    ))}
                    {summary.pendingApprovalsCount > 2 ? (
                      <p className="text-center text-[10px] text-muted-foreground">
                        +{summary.pendingApprovalsCount - 2} more approval(s)
                      </p>
                    ) : null}
                  </div>
                ) : (
                  <div className="flex min-h-20 items-center gap-2 rounded-xl border border-emerald-400/15 bg-emerald-400/[0.04] px-3 text-xs text-muted-foreground">
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-300" />
                    No external actions need your review.
                  </div>
                )}
              </GlassCard>
            </div>

            <div className="mt-3 grid gap-2.5 md:grid-cols-[1.2fr_0.8fr]">
              <GlassCard hover={false} className="p-3.5">
                <div className="flex items-center justify-between gap-3">
                  <h2 className="flex items-center gap-2 text-xs font-semibold">
                    <Activity className="h-4 w-4 text-cyan-200" /> Sources
                  </h2>
                  <Link to="/connectors" className="text-[10px] text-cyan-200 hover:text-cyan-100">
                    Manage <ArrowRight className="ml-1 inline h-3 w-3" />
                  </Link>
                </div>
                {summary.sources.items.length ? (
                  <ul className="mt-2 grid gap-1.5 sm:grid-cols-2">
                    {summary.sources.items.slice(0, 4).map((source) => (
                      <li
                        key={source.id}
                        className="flex min-w-0 items-center justify-between gap-2 rounded-lg bg-white/[0.035] px-2.5 py-2"
                      >
                        <span className="truncate text-[11px]" title={source.detail}>
                          {source.name}
                        </span>
                        <span
                          className={cn(
                            "shrink-0 rounded-full px-2 py-0.5 text-[9px] capitalize",
                            source.state === "live"
                              ? "bg-emerald-400/10 text-emerald-300"
                              : "bg-amber-400/10 text-amber-200",
                          )}
                        >
                          {source.state}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-2 rounded-lg border border-dashed border-white/15 p-3 text-[11px] text-muted-foreground">
                    No sources connected yet.
                  </p>
                )}
              </GlassCard>

              <GlassCard hover={false} className="flex items-center justify-between gap-3 p-3.5">
                <div>
                  <h2 className="flex items-center gap-2 text-xs font-semibold">
                    <Database className="h-4 w-4 text-violet-200" /> Business memory
                  </h2>
                  <p className="mt-1 text-[10px] text-muted-foreground">
                    {summary.memory.businessRecords} records · {summary.memory.importedMemories}{" "}
                    memories · {summary.memory.documents} docs
                  </p>
                  <p className="mt-1 text-[10px] text-muted-foreground">
                    Cognee {summary.memory.cogneeConfigured ? "ready" : "not configured"}
                  </p>
                </div>
                <Link to="/memory" aria-label="Open business memory">
                  <ArrowRight className="h-4 w-4 text-muted-foreground" />
                </Link>
              </GlassCard>
            </div>

            <footer className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[10px] text-muted-foreground">
              <span className="flex items-center gap-1.5">
                <Clock3 className="h-3 w-3" />
                Updated {relativeTime(summary.generatedAt)}
                {apiHealth?.time ? ` · API ${relativeTime(apiHealth.time)}` : ""}
              </span>
              <span>
                {summary.workflows.errors || summary.sources.health.broken
                  ? "Some items need attention"
                  : "All key systems are healthy"}
              </span>
            </footer>
          </>
        ) : loading ? (
          <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4" aria-label="Loading overview">
            {Array.from({ length: 8 }, (_, index) => (
              <GlassCard key={index} hover={false} className="h-24 animate-pulse bg-white/[0.025]">
                <span className="sr-only">Loading</span>
              </GlassCard>
            ))}
          </div>
        ) : null}
      </div>
    </AppShell>
  );
}
