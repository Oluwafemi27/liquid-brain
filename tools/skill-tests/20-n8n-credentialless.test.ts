import {
  chooseN8nMethod,
  credentialedNodeTypes,
  extractComposioTrigger,
  generateCredentiallessWorkflow,
  toExpressionLiteral,
} from "@/lib/n8n-credentialless";
import { signRelayToken, verifyRelayToken } from "@/lib/server/n8n-relay";
import { isCurrentPaidN8nEntitlement } from "@/lib/server/billing";
import { DEFAULT_LIMITS } from "@/lib/billing-types";

const ok = (c: unknown, m: string) => {
  if (!c) {
    console.error("FAIL", m);
    process.exit(1);
  }
  console.log("ok  ", m);
};

process.env["N8N_RELAY_SECRET"] = "test-secret";

ok(
  chooseN8nMethod({ N8N_HOSTED: "true" }) === "composio-node",
  "customer-owned n8n remains relay-only even if the legacy hosted flag is set",
);
ok(
  chooseN8nMethod({ N8N_HOSTED: "false" }) === "composio-node",
  "non-hosted uses Composio-as-node (Method 2)",
);
ok(chooseN8nMethod({}) === "composio-node", "unset defaults to Method 2");

ok(toExpressionLiteral("={{ $json.a }}") === "$json.a", "a whole expression stays an expression");
ok(
  toExpressionLiteral("Hi {{ $json.n }}!") === "`Hi ${$json.n}!`",
  "embedded expressions become a template",
);
ok(toExpressionLiteral('plain "q"') === '"plain \\"q\\""', "plain strings are escaped");

const wf = generateCredentiallessWorkflow(
  "user-1",
  { gmail: "ca_g", slack: "ca_s" },
  [
    {
      name: "Summarise",
      tool: "ADUF_AI_TEXT",
      params: { instruction: "Summarise", text: "={{ $json.body.data.messageText }}" },
    },
    {
      name: "Send to Slack",
      tool: "SLACK_SENDS_A_MESSAGE_TO_A_SLACK_CHANNEL",
      toolkit: "slack",
      params: { channel: "general", text: "={{ $json.data.text }}" },
    },
  ],
  {
    name: "Email to Slack",
    trigger: { kind: "composio", toolkit: "gmail", slug: "GMAIL_NEW_GMAIL_MESSAGE" },
    appUrl: "https://aduf.example/",
    relayToken: "TOKEN",
    webhookPath: "aduf-test",
  },
);
type TestNode = {
  type?: string;
  parameters?: Record<string, unknown>;
  credentials?: Record<string, unknown>;
};
const nodes = wf["nodes"] as TestNode[];
ok(
  nodes.length === 3 && nodes[0].type === "n8n-nodes-base.webhook",
  "webhook trigger plus one node per action",
);
ok(
  nodes.slice(1).every((n) => n.type === "n8n-nodes-base.httpRequest"),
  "actions are HTTP Request nodes only",
);
ok(credentialedNodeTypes(wf).length === 0, "relay workflow has no credentials at all");
ok(nodes[1]?.parameters?.["url"] === "https://aduf.example/api/n8n-relay", "calls the ADUF relay");
ok(
  !JSON.stringify(wf).includes("COMPOSIO_API_KEY") && !/x-api-key/i.test(JSON.stringify(wf)),
  "no Composio API key in the workflow",
);
ok(
  extractComposioTrigger(wf)?.slug === "GMAIL_NEW_GMAIL_MESSAGE",
  "trigger request is readable from the webhook node",
);
ok(Object.keys(wf["connections"] as object).length === 2, "nodes are chained in order");

const now = Date.now();
const paidSubscription = {
  planId: "growth",
  status: "active" as const,
  source: "paystack" as const,
  currentPeriodEnd: new Date(now + 86_400_000).toISOString(),
};
const paidPlan = { id: "growth", limits: { ...DEFAULT_LIMITS, n8n: true } };
const paidPayment = {
  kind: "subscription",
  status: "success",
  planId: "growth",
  amountMinor: 5000,
  currency: "NGN",
};
ok(
  isCurrentPaidN8nEntitlement(paidSubscription, paidPlan, paidPayment, now),
  "Growth with a current positive Paystack payment is eligible",
);
ok(
  isCurrentPaidN8nEntitlement(
    { ...paidSubscription, planId: "scale" },
    { ...paidPlan, id: "scale" },
    { ...paidPayment, planId: "scale" },
    now,
  ),
  "Scale with a current positive Paystack payment is eligible",
);
ok(
  !isCurrentPaidN8nEntitlement(
    { ...paidSubscription, source: "trial", status: "trialing" },
    paidPlan,
    paidPayment,
    now,
  ),
  "trial access cannot start n8n",
);
ok(
  !isCurrentPaidN8nEntitlement(
    { ...paidSubscription, status: "past_due" },
    paidPlan,
    paidPayment,
    now,
  ),
  "past-due subscriptions cannot run n8n",
);
ok(
  !isCurrentPaidN8nEntitlement(
    { ...paidSubscription, currentPeriodEnd: new Date(now - 1).toISOString() },
    paidPlan,
    paidPayment,
    now,
  ),
  "expired subscriptions cannot run n8n",
);
ok(
  !isCurrentPaidN8nEntitlement(paidSubscription, paidPlan, { ...paidPayment, amountMinor: 0 }, now),
  "zero-value discounted checkouts do not count as paid",
);
ok(
  !isCurrentPaidN8nEntitlement(paidSubscription, paidPlan, { ...paidPayment, kind: "topup" }, now),
  "a token top-up does not count as a subscription payment",
);
ok(
  !isCurrentPaidN8nEntitlement(
    paidSubscription,
    { ...paidPlan, id: "starter" },
    { ...paidPayment, planId: "starter" },
    now,
  ),
  "non-Pro plans cannot start n8n even if misconfigured with the flag",
);

const direct = generateCredentiallessWorkflow(
  "user-1",
  "ca_s",
  [{ name: "Slack", tool: "SLACK_SENDS_A_MESSAGE_TO_A_SLACK_CHANNEL", params: { text: "hi" } }],
  { gateway: "composio-direct", appUrl: "https://aduf.example", relayToken: "TOKEN" },
);
const dn = (direct["nodes"] as TestNode[])[1]!;
const directUrl = dn.parameters?.["url"];
ok(
  typeof directUrl === "string" &&
    directUrl.startsWith("https://backend.composio.dev/api/v3/tools/execute/SLACK_"),
  "direct gateway calls Composio",
);
ok(
  Object.keys(dn.credentials ?? {}).join() === "httpHeaderAuth",
  "direct gateway uses only the one Header Auth credential",
);
ok(JSON.stringify(dn.parameters?.["jsonBody"]).includes("ca_s"), "connectedAccountId is injected");

const tok = signRelayToken("user-1", ["GMAIL_SEND_EMAIL"]);
ok(verifyRelayToken(tok)?.u === "user-1", "a signed token verifies");
ok(verifyRelayToken(tok.slice(0, -2) + "xx") === null, "a tampered token is rejected");
ok(verifyRelayToken("garbage") === null, "garbage is rejected");
ok(!verifyRelayToken(tok)!.t.includes("SLACK_SEND"), "a token only allows its listed tools");
