export interface FunnelRecord {
  kind: "sale" | "lead" | "deal";
  amount: number | null;
  currency: string;
  channel: string | null;
  stage: string | null;
  probability: number | null;
}

export function summarizeGrowthFunnel(rows: FunnelRecord[]) {
  const channels = new Map<
    string,
    { leads: number; sales: number; revenueByCurrency: Record<string, number> }
  >();
  const pipelineByCurrency: Record<string, number> = {};
  const stages: Record<string, number> = {};
  const totals = {
    leads: 0,
    sales: 0,
    deals: 0,
    revenueByCurrency: {} as Record<string, number>,
    pipelineByCurrency,
  };

  for (const row of rows) {
    const channel = row.channel?.trim() || "Unspecified";
    const channelTotals = channels.get(channel) ?? {
      leads: 0,
      sales: 0,
      revenueByCurrency: {},
    };
    const currency = row.currency.trim().toUpperCase() || "UNKNOWN";
    if (row.kind === "lead") {
      totals.leads++;
      channelTotals.leads++;
    } else if (row.kind === "sale") {
      totals.sales++;
      channelTotals.sales++;
      if (row.amount !== null && Number.isFinite(row.amount)) {
        totals.revenueByCurrency[currency] = (totals.revenueByCurrency[currency] ?? 0) + row.amount;
        channelTotals.revenueByCurrency[currency] =
          (channelTotals.revenueByCurrency[currency] ?? 0) + row.amount;
      }
    } else {
      totals.deals++;
      const stage = row.stage?.trim() || "Unspecified";
      stages[stage] = (stages[stage] ?? 0) + 1;
      if (row.amount !== null && Number.isFinite(row.amount)) {
        const probability = Math.max(0, Math.min(100, row.probability ?? 0)) / 100;
        totals.pipelineByCurrency[currency] =
          (totals.pipelineByCurrency[currency] ?? 0) + row.amount * probability;
      }
    }
    channels.set(channel, channelTotals);
  }

  return {
    recordCount: rows.length,
    totals,
    channels: [...channels.entries()]
      .map(([channel, values]) => ({ channel, ...values }))
      .sort((a, b) => b.leads + b.sales - (a.leads + a.sales)),
    dealStages: stages,
    attributionNote:
      "Leads and sales are grouped by their recorded channel, not linked to the same people; this is not a measured conversion rate.",
  };
}
