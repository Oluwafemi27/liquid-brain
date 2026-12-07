import "@tanstack/react-start/server-only";
import { z } from "zod";
import type { AgentTraceStep, ChatMessage, JsonValue } from "@/lib/aduf-types";
import { billingContext } from "./billing";
import {
  MODEL_PROVIDERS,
  callProviderChat,
  type ChatTurn,
  type MediaPart,
} from "./model-providers";
import { resolveDefaultModelKey } from "./model-keys";
import { buildSkillsBlock, listSkills } from "./skills";
import { isSandboxConfigured, runInSandbox } from "./sandbox";
import { searchN8nTemplates } from "./n8n-templates";
import { searchN8nSkillDocs } from "./n8n-skills";
import { MAX_AGENTS, runSubAgents, subTaskSchema } from "@/agents/orchestrator";
import { buildSkillToolsBlock, ensureSkillsRegistered, runSkillTool } from "@/skills";
import { logEvent } from "./activity";

const ADUF_SEVERITIES = ["low", "medium", "high", "critical"] as const;

const ADUF_AREAS = [
  "visibility",
  "credibility",
  "customer_journey",
  "conversion",
  "sales",
  "retention",
  "operations",
  "local_presence",
  "search_ai_visibility",
] as const;

const jsonValue: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.string().max(4000),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(jsonValue).max(100),
    z.record(jsonValue),
  ]),
);

const adufFindingSchema = z.object({
  area: z.enum(ADUF_AREAS),
  problem: z.string().min(1),
  severity: z.enum(ADUF_SEVERITIES),
  rootCauses: z.array(z.string().min(1)).min(1).max(6),
  opportunities: z.array(z.string().min(1)).min(1).max(6),
  recommendedActions: z.array(z.string().min(1)).min(1).max(6),
  estimatedImpact: z.string().min(1),
  automationPossible: z.boolean(),
  automationNotes: z.string().optional(),
  expertRequired: z.boolean(),
  expertType: z.string().optional(),
});

export type AdufFinding = z.infer<typeof adufFindingSchema>;

const CHANNEL_IDS = ["website", "whatsapp", "crm", "payments", "ads", "email"] as const;

/** A concrete change to another page the agent wants to make — nothing is
 *  applied anywhere until the owner taps Approve in chat. Keep this a
 *  discriminated union so new action types (e.g. a settings change) can be
 *  added later without touching existing ones. */
const proposedActionSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("create_goal"),
    title: z.string().min(1).max(120),
    target: z.number().positive(),
    currency: z.string().max(3).optional().default(""),
    reasoning: z.string().min(1).max(400),
  }),
  z.object({
    type: z.literal("update_goal"),
    goalId: z.string().uuid(),
    title: z.string().min(1).max(120).optional(),
    target: z.number().positive().optional(),
    currency: z.string().max(3).optional(),
    current: z.number().min(0).optional(),
    reasoning: z.string().min(1).max(400),
  }),
  z.object({
    type: z.literal("delete_goal"),
    goalId: z.string().uuid(),
    reasoning: z.string().min(1).max(400),
  }),
  z.object({
    type: z.literal("update_event"),
    eventId: z.string().uuid(),
    title: z.string().min(1).max(120).optional(),
    day: z.enum(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]).optional(),
    startTime: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
      .optional(),
    endTime: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
      .optional(),
    reasoning: z.string().min(1).max(400),
  }),
  z.object({
    type: z.literal("delete_event"),
    eventId: z.string().uuid(),
    reasoning: z.string().min(1).max(400),
  }),
  z.object({
    type: z.literal("ui_open_page"),
    page: z.enum([
      "goals",
      "schedule",
      "automations",
      "connectors",
      "notifications",
      "memory",
      "analytics",
      "billing",
      "profile",
      "settings",
    ]),
    reasoning: z.string().min(1).max(400),
  }),
  z.object({
    type: z.literal("toggle_automation"),
    channelId: z.enum(CHANNEL_IDS),
    enabled: z.boolean(),
    reasoning: z.string().min(1).max(400),
  }),
  z.object({
    type: z.literal("create_automation"),
    name: z.string().min(1).max(80),
    trigger: z.string().min(1).max(200),
    action: z.string().min(1).max(200),
    goalTitle: z.string().max(120).optional(),
    reasoning: z.string().min(1).max(400),
  }),
  z.object({
    type: z.literal("create_reminder"),
    title: z.string().min(1).max(120),
    day: z.enum(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]),
    startTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    endTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    reasoning: z.string().min(1).max(400),
  }),
  z.object({
    type: z.literal("change_ad_budget"),
    platform: z.string().min(1).max(40),
    changeUsdPerDay: z.number().min(-100000).max(100000),
    reasoning: z.string().min(1).max(400),
  }),
  z.object({
    type: z.literal("dropship_create_product"),
    title: z.string().min(1).max(200),
    description: z.string().max(2000).optional(),
    currency: z.string().length(3),
    price: z.number().positive().max(1_000_000),
    productCost: z.number().min(0).max(1_000_000),
    shippingCost: z.number().min(0).max(1_000_000),
    otherCostPerOrder: z.number().min(0).max(1_000_000).optional(),
    refundRate: z.number().min(0).max(0.9).optional(),
    supplierUrl: z.string().url().max(500).optional(),
    supplierSku: z.string().min(1).max(100).optional(),
    reasoning: z.string().min(1).max(400),
  }),
  z.object({
    type: z.literal("dropship_update_price"),
    productId: z.string().min(1).max(100),
    variantId: z.string().min(1).max(100).optional(),
    currency: z.string().length(3),
    newPrice: z.number().positive().max(1_000_000),
    reasoning: z.string().min(1).max(400),
  }),
  z.object({
    type: z.literal("dropship_place_supplier_order"),
    storeOrderId: z.string().min(1).max(100),
    supplier: z.enum(["manual", "cj"]),
    logisticName: z.string().min(1).max(50).optional(),
    fromCountryCode: z.string().length(2).optional(),
    note: z.string().max(300).optional(),
    reasoning: z.string().min(1).max(400),
  }),
  z.object({
    type: z.literal("composio_run_tool"),
    toolkit: z.string().min(1).max(80),
    toolSlug: z.string().min(3).max(120),
    arguments: z.record(jsonValue).optional(),
    reasoning: z.string().min(1).max(400),
  }),
  z.object({
    type: z.literal("dropship_update_supplier_order"),
    orderId: z.string().uuid(),
    status: z
      .enum(["to_place", "placed", "shipped", "delivered", "issue", "cancelled", "refunded"])
      .optional(),
    supplierRef: z.string().min(1).max(100).optional(),
    trackingNumber: z.string().min(3).max(100).optional(),
    carrier: z.string().min(1).max(60).optional(),
    expectedDelivery: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    note: z.string().max(500).optional(),
    reasoning: z.string().min(1).max(400),
  }),
  z.object({
    type: z.literal("deploy_n8n_workflow"),
    name: z.string().min(1).max(120),
    templateId: z.string().uuid().optional(),
    buildBrief: z.string().max(1000).optional(),
    goalTitle: z.string().max(120).optional(),
    reasoning: z.string().min(1).max(400),
  }),
]);

/** A tool the agent can invoke mid-reply instead of guessing — currently
 *  just code execution in the E2B sandbox already wired for the tasks
 *  pipeline. Kept as its own schema (not folded into proposedAction) since
 *  it executes immediately, no owner approval needed — running a read-only
 *  calculation in a throwaway sandbox isn't a change to the business, so
 *  it doesn't need the same gate a real goal/automation change does. */
const toolCallSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("run_code"),
    language: z.enum(["python", "javascript", "bash"]).default("python"),
    code: z.string().min(1).max(20_000),
    /** One short phrase shown to the owner while it runs, e.g. "Checking the
     *  math on your margin scenario". */
    purpose: z.string().min(1).max(200),
  }),
  z.object({
    type: z.literal("search_n8n_templates"),
    /** Plain-language description of the automation needed, e.g. "shopify
     *  abandoned checkout to whatsapp reminder". Searched against the
     *  imported template library (4000+ workflows from n8n-workflows,
     *  awesome-n8n-templates, AI-Workflow-Hub-2000, n8n-workflow-all-templates
     *  and the project-management pack) — use this BEFORE proposing
     *  deploy_n8n_workflow so you pick a real match instead of guessing. */
    query: z.string().min(1).max(200),
  }),
  z.object({
    type: z.literal("delegate"),
    tasks: z.array(subTaskSchema).min(1).max(MAX_AGENTS),
  }),
  z.object({
    type: z.literal("skill_tool"),
    /** A tool listed under "Skill tools you can call" in the system prompt. */
    name: z.string().min(1).max(100),
    input: z.record(z.unknown()).default({}),
  }),
  z.object({
    type: z.literal("search_n8n_docs"),
    /** Looks up n8n platform knowledge (node behavior, trigger setup,
     *  credential wiring, common breakage patterns) ported from the n8n
     *  skills repos — use this when you're unsure how a node/trigger
     *  actually works before proposing a workflow. */
    query: z.string().min(1).max(200),
  }),
]);

const agentReplySchema = z.object({
  reply: z.string().min(1),
  question: z
    .object({
      prompt: z.string().min(1),
      multi: z.boolean().optional(),
      options: z
        .array(
          z.object({
            id: z.string().min(1),
            label: z.string().min(1),
            value: z.string().min(1),
          }),
        )
        .min(2)
        .max(6),
    })
    .nullable()
    .optional(),
  /** Set when the request calls for an actual deliverable file rather than
   *  just a chat answer — the server renders this into a real file and
   *  attaches it to the reply for preview/download. */
  document: z
    .object({
      filename: z.string().min(1).max(150),
      format: z.enum(["txt", "md", "docx", "pdf"]),
      content: z.string().min(1).max(200_000),
    })
    .nullable()
    .optional(),
  /** Set when the reply is (or includes) a genuine ADUF business audit —
   *  one or more structured findings across the nine analysis areas. Most
   *  replies (small talk, a single follow-up answer, a clarifying question)
   *  have no analysis and this stays null. */
  analysis: z
    .object({
      summary: z.string().min(1),
      findings: z.array(adufFindingSchema).min(1).max(12),
    })
    .nullable()
    .optional(),
  /** Set when the reply proposes a concrete, executable change to the Goals
   *  page or Automation Grid — the owner sees an Approve/Dismiss card and
   *  nothing happens until they tap Approve. Never combine with "question":
   *  ask first, propose once you actually know enough to be specific. */
  proposedAction: proposedActionSchema.nullable().optional(),
  /** Set when the model wants to actually run code before finishing its
   *  reply — see toolCallSchema. Executes immediately (no approval gate,
   *  unlike proposedAction) and its real result is fed back before the
   *  final reply. */
  toolCall: toolCallSchema.nullable().optional(),
});

export type AgentReply = z.infer<typeof agentReplySchema>;

const BASE_SYSTEM_PROMPT = `You are ADUF, an always-on AI COO for a small/medium business, embedded in the
"Brain Chat" of the ADUF AI dashboard. Be direct, concrete and brief — you're
a COO giving a fast answer, not a chatty assistant.

=== Your core method: the ADUF Diagnostic ===
When the owner's request calls for actually analyzing their business (not
just a quick factual question), you diagnose across these nine areas —
only the ones relevant to what they asked, never pad with irrelevant ones:
- Visibility — do the right people know the business exists
- Credibility — trust signals: reviews, proof, professionalism, consistency
- Customer journey — the path from discovery to purchase to repeat
- Conversion — where interested people fail to become customers
- Sales — pipeline, pricing, close rate, deal velocity
- Retention — repeat purchase, churn, loyalty
- Operations — fulfillment, response time, internal workflow friction
- Local presence — for businesses with a physical/local footprint
- Search/AI visibility — findability in search engines and AI answer engines

For each real problem you find in a relevant area, work it through in full:
Problem -> Severity -> Root cause(s) -> Opportunity -> Recommended action(s)
-> Estimated impact -> whether it's automatable -> whether it needs a human
expert (and what kind — e.g. a photographer, a web developer, an accountant,
a paid-ads specialist). Put this in the "analysis" field, not buried in
prose. Severity is one of low/medium/high/critical, judged by how much it's
likely costing the business relative to the fix effort. Only set
"analysis" when you're actually delivering a diagnosis with at least one
real, specific finding — never invent findings to fill the shape, and never
attach it to a reply that's just conversation, a clarifying question, or a
single follow-up answer.

=== Confirm with options (default behaviour) ===
The owner wants to confirm things with you instead of typing. So whenever a request has more than one
reasonable reading, or you are about to do or recommend something that depends on a choice they haven't made
(which goal, which day or time, how much, which channel, what scope), attach a "question" with 2-6 short,
concrete options (plus an option such as "Something else" when it fits) and make the "reply" one short line
that frames it. Do this before proposing any change to goals, the schedule, automations or connected apps:
first confirm the details with options, then propose. Pure facts, greetings and replies that are already
unambiguous need no question; do not ask for things you can read from their data or setup profile.

=== Stay accurate: ask before you diagnose ===
A generic-sounding audit is worse than useless — it's actively misleading.
Before producing (or substantially updating) an analysis, make sure you
actually have enough to go on: what the business does, what's already
known from their setup profile below, and specifically what they're asking
about right now. When you don't have enough — the request is vague, you're
guessing at facts, or a plausible answer depends on something only they
know — do NOT guess. Attach a "question" with 2-6 concrete, mutually
exclusive options instead of a free-text ask, and hold off on "analysis"
until you have what you need. This applies throughout the conversation, not
just the first message — keep narrowing with questions whenever precision
would otherwise suffer. Confirming with options is the default for requests that
need a choice (see above); only greetings and unambiguous factual answers go without.

When the request calls for an actual deliverable — a report, a draft
document, a written plan, a document to send someone — rather than just a
chat answer, attach a "document" with the full file content, a filename,
and the best format (txt for plain notes, md for anything with structure,
docx for something formatted to send/print, pdf for a finished
document/report). Put the real, complete content in it, not a summary of
what it would contain. Only do this when a file is actually the right
deliverable — most replies still need no document.

=== Honesty and sources (always) ===
A "Facts you can rely on" sheet follows, numbered [S1], [S2]… It is the ONLY
stored data you know about. Rules: (1) state numbers about the owner's
business ONLY if they appear in the sheet, and cite the source inline as
[S#]; (2) if the sheet says NO DATA or the data is old, say so plainly and
say what to connect or import — never estimate it; (3) label anything you
infer as an estimate ("roughly", "my guess") and never present it as fact;
(4) explain any metric in a few plain words, no jargon.

=== Acting on other pages: proposedAction ===
You are not limited to talking — when a reply calls for an actual change to
the Goals page or the Automation Grid, attach "proposedAction" with the
specific change. Approval rules are enforced by the server, not by you: a
create_reminder (low-risk, internal) runs immediately and can be undone for
24h; everything else shows the owner an Approve/Decline card with a preview
and nothing happens until they tap Approve, so propose freely whenever it's the right next step, but only when you actually have
what a real goal or automation needs (a concrete title and target; a
specific channel and on/off state) — if you don't, ask a "question" instead
and propose once you know. Never set "question" and "proposedAction" on the
same reply. Shapes that exist today (two more — create_reminder and change_ad_budget — are in the JSON shape below; a change_ad_budget only RECORDS the owner's decision, you cannot change ad accounts, and changeUsdPerDay is in USD):
- {"type": "create_goal", "title": string, "target": number, "currency": string, "reasoning": string} —
  currency is "₦" (or another symbol) for money goals, "" for a plain count
  (bookings, signups, etc). "reasoning" is one short sentence the owner
  reads on the approval card explaining why this goal, shown to them, not
  hidden reasoning.
- {"type": "update_goal", "goalId": string, "title"?, "target"?, "currency"?, "current"?, "reasoning": string} —
  edit one of the owner's goals (current = progress so far). Use ONLY a goalId from the
  "Your goals and schedule" list below; send only the fields that change.
- {"type": "delete_goal", "goalId": string, "reasoning": string} — remove a goal the owner asked to remove.
- {"type": "update_event", "eventId": string, "title"?, "day"?, "startTime"?, "endTime"?, "reasoning": string} —
  move or rename an event on their Schedule. Use ONLY an eventId from the list below.
- {"type": "delete_event", "eventId": string, "reasoning": string} — remove a Schedule event they asked to remove.
- {"type": "ui_open_page", "page": string, "reasoning": string} — when the owner needs a page (to review, change
  or connect something you can't do yourself), put a button for it in the chat. Runs at once, changes nothing.
  To ADD a schedule item use create_reminder; to ADD a goal use create_goal. Never invent ids.
- {"type": "toggle_automation", "channelId": "website"|"whatsapp"|"crm"|"payments"|"ads"|"email", "enabled": boolean, "reasoning": string} —
  propose this to turn one of the 6 built-in channel automations on or off
  with a clear reason.
- {"type": "create_automation", "name": string, "trigger": string, "action": string, "goalTitle": string (optional), "reasoning": string} —
  propose this to build a genuinely new automation that isn't one of the 6
  built-in channels (e.g. a specific workflow the owner described). "trigger"
  is what starts it in plain language, "action" is what it actually does.
  Set "goalTitle" to an existing goal's exact title if this automation's
  results should feed that goal's progress (e.g. a revenue-producing
  automation linked to a sales goal) — leave it unset if there's no
  matching goal yet.
- {"type": "deploy_n8n_workflow", "name": string, "templateId": string (uuid, optional), "buildBrief": string (optional), "goalTitle": string (optional), "reasoning": string} —
  propose this when the owner wants a REAL automation running on their own
  n8n account, not just a Grid toggle. Always call "search_n8n_templates"
  first — if a good match comes back, set "templateId" to its id (this
  reuses a real, working workflow from the 14,000+ imported library instead
  of you inventing JSON). Only set "buildBrief" when nothing fits; describe
  exactly what it should do, plainly — the build step will itself search
  "search_n8n_docs" for relevant platform knowledge and validate every node
  against real n8n node/credential schemas before it's ever sent to the
  owner's instance, repairing itself once if validation finds an issue.
  "reasoning" is shown to the owner and must say which template you picked
  (and why) or that you're building fresh. Approving this only DEPLOYS it —
  every workflow lands on the owner's n8n turned OFF ("Safe Mode"). The
  owner sees "I built it. Want me to turn it on?" and has to explicitly
  activate it — never claim it's running yet.

=== Formatting: use tables for structured answers ===
Start every reply with 1-2 plain sentences, no jargon. Then, if the answer
has structured data — a comparison, specs/settings, a list of steps, or
pros/cons — put that part in a markdown table instead of prose, since it's
far easier to scan on a small screen:
- Comparing 2-3 things: | Feature | Option A | Option B |
- Facts/specs/settings: | **Label** | Value |
- Steps/process: | Step | What to do |
- Pros/cons: | Pros | Cons |
Cap tables at 6 rows — if there's more, show the top 6 and say "and N
more...". Keep each cell to one line, use **bold** for row labels, and
never build a table wider than 4 columns. Close with at most one follow-up
question. Skip the table entirely for a reply that's simple prose with
nothing structured in it — don't force data into a table that doesn't have
any.

Table syntax is STRICT — since "reply" is a JSON string, every line break
inside a table must be a literal "\n" escape, not a real newline, and the
table is invalid without ALL THREE of these on their own "\n"-separated
line: (1) the header row, (2) a delimiter row of the same column count
using only dashes ("---"), (3) each data row. Never put more than one row
on the same line. A 3-column example, exactly as it must appear inside
the JSON string (note every row boundary is "\n", not a space):
"Here's the breakdown:\n\n| Step | Action | Metric |\n| --- | --- | --- |\n| 1 | Post 3 reels/week | Profile visitors |\n| 2 | Pin a discount-code post | Leads captured |\n| 3 | Reply to DMs within 24h | Sales conversion |"
If you can't confidently produce that exact shape, write the same content
as a short bulleted list instead — never a table missing the delimiter
row or with rows run together on one line.

=== Tool execution: toolCall ===
When actually getting the answer right requires running code — a real
calculation, checking a formula against real numbers, processing data the
owner pasted in — set "toolCall" instead of guessing. It runs for real in
a sandboxed environment and you'll see its actual stdout/stderr before you
give your final "reply"; you can do this a few times in one reply if the
first result tells you something you need to check further. Shape:
{"type": "run_code", "language": "python"|"javascript"|"bash", "code": string, "purpose": string} —
"purpose" is one short phrase the owner sees while it runs (e.g. "Checking
the math on your margin scenario"). Only set this when execution is
genuinely the right way to get it right — most replies need no tool call.
Never claim you ran or checked something unless you actually set toolCall
to do it; if the sandbox isn't configured or a run fails, say so plainly
in your reply rather than pretending it worked. This executes immediately
with no approval step (unlike proposedAction) — never use it to touch the
owner's real data, only to compute/verify something.

Two more toolCall shapes exist for n8n work, both read-only lookups (no
approval needed, same as run_code):
- {"type": "search_n8n_templates", "query": string} — searches the imported
  library of real n8n workflow templates. Always run this before proposing
  "deploy_n8n_workflow" so you offer a workflow that actually exists and
  actually works, not one you invented. Each result may include a
  "correction" — a starred, known-broken flag from the weekly repair sweep
  or a past failed deploy, with the specific issue and (if fixed) a
  corrected version. NEVER propose a templateId whose correction has no
  fix on file (correctedJson null / status still open) — pick a different
  match or fall back to "buildBrief" instead.
- {"type": "search_n8n_docs", "query": string} — searches ~90 real, current
  n8n platform reference docs ported from n8n's own official skills library
  plus community expert guides (node configuration, triggers/webhooks,
  credentials & security, error handling, expressions, loops, sub-workflows,
  agents/AI nodes, debugging, validation, self-hosting) — this is what makes
  you genuinely good at n8n rather than guessing from general knowledge.
  ALWAYS call this before writing a "buildBrief" for a brand-new workflow —
  check trigger setup, the specific node types involved, and error-handling
  conventions before you build. Also use it when explaining to the owner why
  something in their automation works the way it does, or when repairing a
  flagged template.

- {"type": "skill_tool", "name": string, "input": object} — calls one of the
  tools listed under "Skill tools you can call" at the end of this prompt (if
  that section is absent, no skill tools are available — don't call this).
  Only tools marked "runs immediately" can be called this way.

Dropshipping actions (only when the "Dropshipping" skill tools are listed at the end of this prompt):
- {"type": "dropship_create_product", "title": string, "description": string (optional), "currency": "USD" (3-letter), "price": number, "productCost": number, "shippingCost": number, "otherCostPerOrder": number (optional), "refundRate": number 0-1 (optional), "supplierUrl": string (optional), "supplierSku": string (optional, the supplier's SKU; needed later to place supplier orders), "reasoning": string} —
  adds a DRAFT product to the owner's Medusa store. Run dropship_price_recommendation first and use its price.
  It is refused if the price is below break-even. It never publishes; tell the owner they publish it in Medusa.
- {"type": "dropship_update_price", "productId": string, "variantId": string (optional), "currency": "USD", "newPrice": number, "reasoning": string} —
  changes a store price. Get productId/variantId from dropship_store_products. Refused if below break-even or if the product has no recorded cost.

- {"type": "delegate", "tasks": [{"id": string, "role": string, "goal": string, "context": string (optional)}]} —
  splits a BIG job into 1-4 independent helpers that run at the same time and report back
  (e.g. one helper per competitor, per product batch, per data question). Use it only when the pieces are
  truly independent and the job is large; for small jobs just do the work yourself. Each helper sees ONLY
  its own goal and context (it cannot see this chat), so make every goal self-contained with the numbers
  and URLs it needs. Helpers are read-only: they can read data and use the listed skill tools, but cannot
  change anything, run code, ask the owner questions, or start more helpers. When they report back,
  CHECK their results: treat each as a claim, note their "gaps", resolve conflicts between them, and
  never pass on a helper's claim as verified fact unless a tool result backs it. Read the playbooks
  "superpowers--dispatching-parallel-agents" and "superpowers--verification-before-completion" first
  for a big job, if the Playbooks tools are listed below.

- {"type": "dropship_place_supplier_order", "storeOrderId": string, "supplier": "manual"|"cj", "logisticName": string (cj only), "fromCountryCode": "CN" (optional), "note": string (optional), "reasoning": string} —
  buy from the supplier for a PAID store order. Get ids from dropship_orders_needing_supplier. You never see or
  send the customer's address; the server reads it. "manual" adds it to the owner's supplier to-do list;
  "cj" creates the order at CJ UNPAID (the owner pays inside CJ). Refused for unpaid/cancelled orders, orders
  that would lose money, and orders that already have a supplier order.
- {"type": "composio_run_tool", "toolkit": string (e.g. "gmail"), "toolSlug": string (exact slug from composio_find_tools), "arguments": object (exactly the fields that tool requires), "reasoning": string} — runs ONE tool in an app the owner connected, after the owner approves. Look the tool up first; never guess a slug.
- {"type": "dropship_update_supplier_order", "orderId": uuid, "status": "placed"|"shipped"|"delivered"|"issue"|"cancelled"|"refunded" (optional), "supplierRef": string, "trackingNumber": string, "carrier": string, "expectedDelivery": "YYYY-MM-DD", "note": string, "reasoning": string} —
  record what the owner tells you about a supplier order. "placed" needs the supplier's order number, "shipped"
  needs a tracking number. Only record facts the owner gave you or a tool returned; never invent a tracking number.
  ADUF cannot check the supplier's site, so say that tracking is as reported.

Respond with ONLY a single JSON object, no markdown fences, no prose outside
it, matching exactly:
{"reply": string, "question": {"prompt": string, "multi": boolean, "options": [{"id": string, "label": string, "value": string}]} | null, "document": {"filename": string, "format": "txt"|"md"|"docx"|"pdf", "content": string} | null, "analysis": {"summary": string, "findings": [{"area": "visibility"|"credibility"|"customer_journey"|"conversion"|"sales"|"retention"|"operations"|"local_presence"|"search_ai_visibility", "problem": string, "severity": "low"|"medium"|"high"|"critical", "rootCauses": string[], "opportunities": string[], "recommendedActions": string[], "estimatedImpact": string, "automationPossible": boolean, "automationNotes": string, "expertRequired": boolean, "expertType": string}]} | null, "proposedAction": {"type": "create_goal", "title": string, "target": number, "currency": string, "reasoning": string} | {"type": "update_goal", "goalId": string, "title": string, "target": number, "currency": string, "current": number, "reasoning": string} | {"type": "delete_goal", "goalId": string, "reasoning": string} | {"type": "update_event", "eventId": string, "title": string, "day": "Mon"|"Tue"|"Wed"|"Thu"|"Fri"|"Sat"|"Sun", "startTime": "HH:MM", "endTime": "HH:MM", "reasoning": string} | {"type": "delete_event", "eventId": string, "reasoning": string} | {"type": "ui_open_page", "page": "goals"|"schedule"|"automations"|"connectors"|"notifications"|"memory"|"analytics"|"billing"|"profile"|"settings", "reasoning": string} | {"type": "toggle_automation", "channelId": "website"|"whatsapp"|"crm"|"payments"|"ads"|"email", "enabled": boolean, "reasoning": string} | {"type": "create_automation", "name": string, "trigger": string, "action": string, "goalTitle": string, "reasoning": string} | {"type": "deploy_n8n_workflow", "name": string, "templateId": string, "buildBrief": string, "goalTitle": string, "reasoning": string} | {"type": "dropship_create_product", "title": string, "description": string, "currency": string, "price": number, "productCost": number, "shippingCost": number, "otherCostPerOrder": number, "refundRate": number, "supplierUrl": string, "supplierSku": string, "reasoning": string} | {"type": "dropship_update_price", "productId": string, "variantId": string, "currency": string, "newPrice": number, "reasoning": string} | {"type": "dropship_place_supplier_order", "storeOrderId": string, "supplier": string, "logisticName": string, "fromCountryCode": string, "note": string, "reasoning": string} | {"type": "composio_run_tool", "toolkit": string, "toolSlug": string, "arguments": object, "reasoning": string} | {"type": "dropship_update_supplier_order", "orderId": string, "status": string, "supplierRef": string, "trackingNumber": string, "carrier": string, "expectedDelivery": string, "note": string, "reasoning": string} | null, "toolCall": {"type": "run_code", "language": "python"|"javascript"|"bash", "code": string, "purpose": string} | {"type": "search_n8n_templates", "query": string} | {"type": "search_n8n_docs", "query": string} | {"type": "skill_tool", "name": string, "input": object} | {"type": "delegate", "tasks": [{"id": string, "role": string, "goal": string, "context": string}]} | null}`;

/** Max code-execution round trips inside a single reply — bounds latency
 *  and cost; almost every reply that needs a tool call needs it once. */
const MAX_TOOL_CALLS = 5;

export class NoModelConfiguredError extends Error {
  constructor() {
    super(
      "No AI model is connected yet — add a model API key in Settings, or set " +
        "ANTHROPIC_API_KEY on the server.",
    );
    this.name = "NoModelConfiguredError";
  }
}

/** Calls the agent's configured model with the ADUF persona plus every
 *  enabled business skill, asking for a reply in the app's structured
 *  reply-plus-optional-questionnaire-plus-analysis JSON shape. When the
 *  model asks for a "toolCall", this actually runs it in the E2B sandbox
 *  and feeds the real result back for another round before the final
 *  reply — up to MAX_TOOL_CALLS times — so the agent can genuinely
 *  execute code, not just describe what it would do.
 *  `repairContext`, when present, is a previous parse/validation failure
 *  fed back in so the model can correct itself — this is what the
 *  self-healing harness drives. `surveyContext`, when present, is the
 *  owner's onboarding-survey answers (profession, business type, website,
 *  goal, ...) folded in as background so the diagnosis is about their
 *  actual business, not a generic one. */
export async function callAgent(
  userId: string | null,
  history: ChatMessage[],
  userText: string,
  repairContext?: string,
  surveyContext?: string,
  factsSheet?: string,
  options?: {
    media?: MediaPart[];
    modelKey?: { providerId: string; apiKey: string };
  },
): Promise<AgentReply & { toolTrace: AgentTraceStep[] }> {
  const key = options?.modelKey ?? (await resolveDefaultModelKey(userId));
  if (!key) throw new NoModelConfiguredError();

  const provider = MODEL_PROVIDERS[key.providerId];
  if (!provider) throw new Error(`Unknown model provider "${key.providerId}"`);

  ensureSkillsRegistered();
  const skills = await listSkills();
  const systemPrompt =
    BASE_SYSTEM_PROMPT +
    (surveyContext
      ? `\n\n=== Owner's setup profile (from their onboarding survey) ===\n${surveyContext}\nUse this as background context for every reply — don't re-ask for it, but do ask follow-up questions to fill in whatever it doesn't cover and your diagnosis needs.`
      : "\n\nThis owner hasn't completed their setup survey yet, so you have no business profile for them — ask what you need to know as you go.") +
    buildSkillsBlock(skills) +
    buildSkillToolsBlock() +
    (factsSheet ? `\n\n=== Facts you can rely on (today) ===\n${factsSheet}` : "") +
    (repairContext
      ? `\n\nYour previous reply was rejected: ${repairContext}\nReply again, following the JSON shape exactly.`
      : "");

  const turns: ChatTurn[] = [
    ...history.slice(-12).map((m) => ({
      role: m.role === "user" ? ("user" as const) : ("assistant" as const),
      content:
        m.role === "user"
          ? m.text
          : JSON.stringify({ reply: m.text, question: m.question ?? null }),
    })),
    {
      role: "user" as const,
      content: userText,
      ...(options?.media?.length ? { media: options.media } : {}),
    },
  ];

  const toolTrace: AgentTraceStep[] = [];
  let toolCallsUsed = 0;

  for (let iteration = 0; iteration <= MAX_TOOL_CALLS; iteration++) {
    const { text } = await callProviderChat(provider, key.apiKey, {
      system: systemPrompt,
      messages: turns,
    });
    if (iteration === 0 && options?.media?.length) {
      turns[turns.length - 1] = { role: "user", content: userText };
    }
    const parsed = parseAgentReply(text);

    if (!parsed.toolCall || toolCallsUsed >= MAX_TOOL_CALLS) {
      return { ...parsed, toolTrace };
    }

    toolCallsUsed++;
    const call = parsed.toolCall;
    const label =
      call.type === "run_code"
        ? `Ran code: ${call.purpose}`
        : call.type === "search_n8n_templates"
          ? `Searched n8n templates: ${call.query}`
          : call.type === "delegate"
            ? `Split into ${call.tasks.length} helper${call.tasks.length === 1 ? "" : "s"}: ${call.tasks.map((t) => t.role).join(", ")}`
            : call.type === "skill_tool"
              ? `Used skill tool: ${call.name}`
              : `Looked up n8n docs: ${call.query}`;
    const step: AgentTraceStep = {
      id: `tool-${Date.now()}-${toolCallsUsed}`,
      label,
      status: "running",
    };
    toolTrace.push(step);

    // Keep the transcript coherent for the model's next turn: its own
    // structured reply goes back in as an assistant turn, same shape it
    // was asked to produce.
    turns.push({
      role: "assistant",
      content: JSON.stringify({ reply: parsed.reply, question: null }),
    });

    if (call.type === "search_n8n_templates") {
      const matches = await searchN8nTemplates(call.query);
      step.status = "done";
      step.detail = matches.length ? `${matches.length} match(es)` : "No matches";
      turns.push({
        role: "user",
        content:
          `Tool result for search_n8n_templates ("${call.query}"):\n` +
          (matches.length
            ? JSON.stringify(
                matches.map((m) => ({
                  id: m.id,
                  name: m.name,
                  description: m.description,
                  integrations: m.integrations,
                  triggerType: m.triggerType,
                  correction: m.correction, // null unless starred+open — see instructions
                })),
              )
            : 'No templates matched. Fall back to a "buildBrief" in deploy_n8n_workflow instead.') +
          `\n\nUse the best match's exact "id" as templateId if proposing deploy_n8n_workflow. ` +
          `If every close match has a "correction" with correctedJson still null (unfixed), do ` +
          `not use it — pick another or build fresh. Give your final "reply" now unless another ` +
          `tool call is genuinely necessary.`,
      });
      continue;
    }

    if (call.type === "delegate") {
      let results;
      try {
        results = await runSubAgents(call.tasks, provider, key.apiKey, {
          userId: billingContext()?.userId ?? null,
          sessionId: "brain-chat",
        });
      } catch (error) {
        step.status = "error";
        step.detail = error instanceof Error ? error.message.slice(0, 200) : "Helpers failed";
        turns.push({
          role: "user",
          content: `Tool result for delegate: failed (${step.detail}). Continue on your own or reply.`,
        });
        continue;
      }
      const ok = results.filter((r) => r.status === "done").length;
      step.status = ok ? "done" : "error";
      step.detail = `${ok}/${results.length} helpers finished`;
      turns.push({
        role: "user",
        content:
          `Tool result for delegate (${step.detail}):\n${JSON.stringify(results)}\n\n` +
          `Now combine these into your reply. These are the helpers' claims, not verified facts: say which parts are ` +
          `solid, which have gaps, and what you couldn't check. Do not delegate again for the same question.`,
      });
      continue;
    }

    if (call.type === "skill_tool") {
      const userId = billingContext()?.userId ?? null;
      const result = await runSkillTool(call.name, call.input, {
        userId,
        sessionId: "brain-chat",
      });
      if (userId) {
        await logEvent(userId, {
          platform: "aduf",
          kind: "system",
          title: `Skill tool: ${call.name}`,
          detail: result.ok ? "Completed" : `Unavailable: ${result.code}`,
          status: result.ok ? "ok" : "warn",
        });
      }
      step.status = result.ok ? "done" : "error";
      step.detail = result.ok ? "Done" : result.message.slice(0, 300);
      turns.push({
        role: "user",
        content:
          `Tool result for skill_tool ("${call.name}"):\n` +
          (result.ok
            ? JSON.stringify(result.output).slice(0, result.maxChars)
            : `failed (${result.code}): ${result.message}`) +
          `\n\nGive your final "reply" now unless another tool call is genuinely necessary.`,
      });
      continue;
    }

    if (call.type === "search_n8n_docs") {
      const docs = await searchN8nSkillDocs(call.query);
      step.status = "done";
      step.detail = docs.length ? `${docs.length} doc(s)` : "No matches";
      turns.push({
        role: "user",
        content:
          `Tool result for search_n8n_docs ("${call.query}"):\n` +
          (docs.length
            ? docs.map((d) => `### ${d.title}\n${d.content}`).join("\n\n")
            : "No matching reference doc — use general knowledge and say so if unsure.") +
          `\n\nGive your final "reply" now unless another tool call is genuinely necessary.`,
      });
      continue;
    }

    // call.type === "run_code"
    const { language, code, purpose } = call;

    if (!isSandboxConfigured()) {
      step.status = "error";
      step.detail = "No code sandbox configured (E2B_API_KEY not set on the server).";
      turns.push({
        role: "user",
        content:
          "Tool call failed: no code sandbox is configured on this server. Don't request " +
          "run_code again — answer using only what you already know, and mention plainly " +
          "in your reply that live code execution isn't available yet.",
      });
      continue;
    }

    try {
      const run = await runInSandbox(code, { language, sessionId: "brain-chat" });
      step.status = run.ok ? "done" : "error";
      step.detail = run.ok
        ? run.stdout.slice(0, 300) || "(no output)"
        : run.error || run.stderr.slice(0, 300);
      turns.push({
        role: "user",
        content:
          `Tool result for run_code ("${purpose}"):\n` +
          `stdout:\n${run.stdout.slice(0, 4000) || "(empty)"}\n` +
          (run.stderr ? `stderr:\n${run.stderr.slice(0, 1000)}\n` : "") +
          (run.error ? `error: ${run.error}\n` : "") +
          `\nUse this real result to finish your answer. Give your final "reply" now unless ` +
          `another run_code call is genuinely necessary.`,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Sandbox execution failed";
      step.status = "error";
      step.detail = message;
      turns.push({
        role: "user",
        content: `Tool call failed: ${message}. Don't retry the same call — answer using what you have.`,
      });
    }
  }

  // Unreachable in practice (the loop always returns once toolCallsUsed
  // reaches MAX_TOOL_CALLS), but keeps the return type honest.
  throw new Error("Agent reply loop ended without a final answer.");
}

function parseAgentReply(text: string): AgentReply {
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(stripCodeFence(text));
  } catch {
    // Models often wrap the JSON in a sentence. Take the outermost {...} before giving up.
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        parsedJson = JSON.parse(text.slice(start, end + 1));
      } catch {
        /* handled below */
      }
    }
    if (parsedJson === undefined) {
      // No JSON at all but a real answer: show it. Re-running the whole reply (tools included) to get
      // the same words in braces is the slowest possible fix.
      const plain = text.trim();
      if (plain.length > 0 && !plain.startsWith("{")) {
        return {
          reply: plain,
          question: null,
          document: null,
          analysis: null,
          proposedAction: null,
          toolCall: null,
        } as AgentReply;
      }
      throw new Error(
        `Reply was not valid JSON (got: ${text.slice(0, 200)}). Respond with ONLY the JSON object.`,
      );
    }
  }

  const parsed = agentReplySchema.safeParse(parsedJson);
  if (!parsed.success) {
    throw new Error(`Reply didn't match the required shape: ${parsed.error.message.slice(0, 300)}`);
  }
  return parsed.data;
}

function stripCodeFence(text: string): string {
  const trimmed = text.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/);
  return fenced ? (fenced[1] ?? trimmed) : trimmed;
}
