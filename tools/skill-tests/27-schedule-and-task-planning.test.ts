import assert from "node:assert/strict";
import {
  isValidScheduleDate,
  isValidScheduleTimeRange,
  localScheduleTimeToUtc,
  nextDateForWeekday,
  reminderStageFor,
  weekdayForDate,
} from "@/lib/schedule-policy";
import { planExecutionLayers } from "@/lib/server/task-plan";
import { summarizeGrowthFunnel } from "@/skills/skill-growth-operator/analysis";

const now = new Date("2026-12-07T10:00:00Z");
assert.equal(nextDateForWeekday("Mon", now), "2026-12-07");
assert.equal(nextDateForWeekday("Wed", now), "2026-12-09");
assert.equal(weekdayForDate("2026-12-13"), "Sun");
assert.equal(isValidScheduleDate("2026-12-07"), true);
assert.equal(isValidScheduleDate("2026-02-30"), false);
assert.equal(isValidScheduleTimeRange("09:00", "10:00"), true);
assert.equal(isValidScheduleTimeRange("10:00", "10:00"), false);

assert.equal(reminderStageFor(24 * 60), null);
assert.equal(reminderStageFor(23 * 60), "24h");
assert.equal(reminderStageFor(6 * 60), "6h");
assert.equal(reminderStageFor(5 * 60), "6h");
assert.equal(reminderStageFor(60), "1h");
assert.equal(reminderStageFor(0), "1h");
assert.equal(reminderStageFor(-1), null);

assert.equal(
  localScheduleTimeToUtc("2026-12-07", "09:00", "Africa/Lagos").toISOString(),
  "2026-12-07T08:00:00.000Z",
);
assert.equal(
  localScheduleTimeToUtc("2026-01-15", "09:00", "America/New_York").toISOString(),
  "2026-01-15T14:00:00.000Z",
);

const layers = planExecutionLayers([
  { id: "research", dependsOn: [] },
  { id: "draft", dependsOn: ["research"] },
  { id: "review", dependsOn: ["draft"] },
  { id: "parallel", dependsOn: [] },
]);
assert.deepEqual(
  layers.map((layer) => layer.map((step) => step.id)),
  [["research", "parallel"], ["draft"], ["review"]],
);
assert.throws(
  () =>
    planExecutionLayers([
      { id: "a", dependsOn: ["b"] },
      { id: "b", dependsOn: ["a"] },
    ]),
  /dependency cycle/,
);
assert.throws(
  () => planExecutionLayers([{ id: "a", dependsOn: ["missing"] }]),
  /invalid dependency/,
);

const snapshot = summarizeGrowthFunnel([
  {
    kind: "lead",
    amount: null,
    currency: "USD",
    channel: "Search",
    stage: null,
    probability: null,
  },
  { kind: "sale", amount: 125, currency: "usd", channel: "Search", stage: null, probability: null },
  {
    kind: "deal",
    amount: 500,
    currency: "USD",
    channel: null,
    stage: "Negotiation",
    probability: 50,
  },
]);
assert.equal(snapshot.totals.leads, 1);
assert.equal(snapshot.totals.sales, 1);
assert.equal(snapshot.totals.revenueByCurrency.USD, 125);
assert.equal(snapshot.totals.pipelineByCurrency.USD, 250);
assert.equal(snapshot.dealStages.Negotiation, 1);
assert.match(snapshot.attributionNote, /not a measured conversion rate/);

console.log("ok  schedule policies, dependency execution layers, and growth snapshot");
console.log("done");
