import { z } from "zod";
import type { SkillModule } from "../types";
import { getSupabaseAdmin } from "@/lib/server/supabase";
import { summarizeGrowthFunnel } from "./analysis";

const MAX_ROWS = 10_000;

export const growthOperatorSkill: SkillModule = {
  id: "skill-growth-operator",
  title: "Growth Operator",
  description:
    "Builds a privacy-conscious lead, sales and weighted-pipeline snapshot from the owner's imported records.",
  stack: ["Supabase business data"],
  requiresEnv: [],
  implemented: true,
  prompt:
    "Ground growth advice in the owner’s imported leads, sales, deals and channel totals. " +
    "Never call a channel effective based only on lead volume; avoid treating channel totals as attributed conversion. " +
    "Use the weighted deal pipeline as a planning estimate, not guaranteed revenue, and state when there is too little data.",
  tools: [
    {
      name: "growth_operator_funnel_snapshot",
      description:
        "Read imported leads, sales and deals; summarize counts and sales revenue by channel, weighted deal pipeline by currency, and deal stages. Does not read names, emails or company details.",
      input: z.object({}),
      risk: "read",
      run: async (_input, ctx) => {
        if (!ctx.userId) throw new Error("Sign in to inspect business data.");
        const db = getSupabaseAdmin();
        if (!db) throw new Error("No business data backend is configured.");
        const { data, error } = await db
          .from("business_records")
          .select("kind, amount, currency, channel, stage, probability")
          .eq("user_id", ctx.userId)
          .in("kind", ["lead", "sale", "deal"])
          .limit(MAX_ROWS);
        if (error) throw new Error(`Couldn't read business records: ${error.message}`);
        const snapshot = summarizeGrowthFunnel(
          (data ?? []).map((row) => ({
            kind: row["kind"] as "lead" | "sale" | "deal",
            amount: row["amount"] == null ? null : Number(row["amount"]),
            currency: String(row["currency"] ?? ""),
            channel: row["channel"] == null ? null : String(row["channel"]),
            stage: row["stage"] == null ? null : String(row["stage"]),
            probability: row["probability"] == null ? null : Number(row["probability"]),
          })),
        );
        return { ...snapshot, truncated: (data?.length ?? 0) >= MAX_ROWS };
      },
    },
  ],
};
