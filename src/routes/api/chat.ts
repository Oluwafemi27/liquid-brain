import { aiGate, serverBusy } from "@/lib/server/load-gate";
import { LIMITS, checkRateLimit, sharedRetryAfter, tooManyRequests } from "@/lib/server/rate-limit";
import {
  buildAttachmentContext,
  loadAttachments,
  loadImageMedia,
  toChatAttachment,
} from "@/lib/server/attachments";
import {
  EntitlementError,
  HitLimitError,
  QuotaExceededError,
  assertTokensAvailable,
  withBilling,
} from "@/lib/server/billing";
import { DEMO_BLOCKED_MESSAGE } from "@/lib/server/demo";
import { enforceHitLimit } from "@/lib/server/usage";
import { proposeAction } from "@/lib/server/actions";
import { buildFactsSheet } from "@/lib/server/verdict";
import { connectedAppsContext } from "@/lib/server/composio-sync";
import { workspaceContext } from "@/lib/server/workspace-context";
import type { SourceRef } from "@/lib/aduf-types";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { NoModelConfiguredError, callAgent } from "@/lib/server/agent";
import { HarnessExhaustedError, runWithHarness } from "@/lib/server/agent-harness";
import { createDocument } from "@/lib/server/documents";
import { resolveDefaultModelKey } from "@/lib/server/model-keys";
import { pickVisionKey } from "@/lib/server/vision";
import { getSupabaseAdmin } from "@/lib/server/supabase";
import { getSurvey, surveyToContext, verifyAccessToken } from "@/lib/server/survey";
import { sendDueScheduleReminders } from "@/lib/server/schedule";
import type {
  AdufAnalysis,
  AgentTraceStep,
  ChatAttachment,
  ChatMessage,
  ProposedAction,
} from "@/lib/aduf-types";
import type { MediaPart } from "@/lib/server/model-providers";

const chatMessageShape = z.object({
  id: z.string(),
  role: z.enum(["user", "aduf"]),
  text: z.string().max(60_000),
  question: z.any().optional(),
  answeredValues: z.array(z.string().max(500)).max(50).optional(),
  trace: z.any().optional(),
  /** Files shown on an earlier message, so later questions can still use them. */
  attachments: z
    .array(z.object({ id: z.string().max(100) }))
    .max(20)
    .optional(),
});

const attachmentShape = z.object({
  id: z.string(),
  filename: z.string(),
  format: z.string(),
  mimeType: z.string(),
  sizeBytes: z.number(),
  previewText: z.string().nullable().optional(),
});

const bodySchema = z.object({
  message: z.string().max(12000),
  history: z.array(chatMessageShape).max(500).optional(),
  sessionId: z.string().min(1).max(200).optional(),
  accessToken: z.string().min(1).nullable().optional(),
  /** A file the user attached via the paperclip menu — already uploaded to
   *  storage client-side (see /api/documents/upload) before this request is
   *  sent, so this is just its metadata + extracted preview text. */
  attachment: attachmentShape.optional(),
  /** Files attached with the + menu (documents, images, audio, video): ids of rows already read by
   *  /api/attachments/*. The server loads the extracted text itself; the browser never resends it. */
  attachments: z
    .array(z.object({ id: z.string().uuid() }))
    .max(8)
    .optional(),
});

function json(data: unknown, status = 200, timing?: string) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json",
      ...(timing ? { "server-timing": timing } : {}),
    },
  });
}

async function logMessage(
  userId: string | undefined,
  sessionId: string,
  role: "user" | "aduf",
  text: string,
  extra: {
    question?: unknown;
    answeredValues?: string[];
    trace?: AgentTraceStep[];
    attachments?: ChatAttachment[] | undefined;
    analysis?: AdufAnalysis | null;
    proposedAction?: ProposedAction | null;
    sources?: SourceRef[] | null;
  } = {},
) {
  const db = getSupabaseAdmin();
  // No verified user, no row — there is no "shared" chat history to fall
  // back to anymore, and writing without an owner would be exactly the bug
  // this was fixed to prevent.
  if (!db || !userId) return;
  const { error } = await db.from("chat_messages").insert({
    user_id: userId,
    session_id: sessionId,
    role,
    text,
    question: extra.question ?? null,
    answered_values: extra.answeredValues ?? null,
    trace: extra.trace ?? null,
    attachments: extra.attachments ?? null,
    analysis: extra.analysis ?? null,
    proposed_action: extra.proposedAction ?? null,
    sources: extra.sources ?? null,
  });
  if (error) console.error("[api/chat] failed to persist message", error);
}

/** Renders the agent's requested document and returns it as a chat
 *  attachment. Retried by the harness like any other agent step — a
 *  transient storage hiccup shouldn't lose a deliverable the model already
 *  wrote. Returns null (never throws) so a document failure degrades to
 *  "reply without the file" instead of losing the whole chat turn. */
async function attachDocumentIfRequested(
  userId: string | undefined,
  sessionId: string,
  document:
    { filename: string; format: "txt" | "md" | "docx" | "pdf"; content: string } | null | undefined,
): Promise<ChatAttachment[] | undefined> {
  if (!document || !userId) return undefined;
  try {
    const { result } = await runWithHarness(
      "chat-document-create",
      () => createDocument({ userId, sessionId, ...document }),
      { maxAttempts: 3 },
    );
    return [
      {
        id: result.id,
        filename: result.filename,
        format: result.format,
        mimeType: result.mimeType,
        sizeBytes: result.sizeBytes,
        previewText: result.previewText,
      },
    ];
  } catch (error) {
    console.error("[api/chat] failed to create requested document", error);
    return undefined;
  }
}

export const Route = createFileRoute("/api/chat")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const release = aiGate.enter();
        if (!release) return serverBusy();
        const done: Array<() => void> = [release];
        try {
          return await handleChat(request, (fn) => done.push(fn));
        } finally {
          for (const fn of done) fn();
        }
      },
    },
  },
});

function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([
    p.catch(() => fallback),
    new Promise<T>((r) => setTimeout(() => r(fallback), ms)),
  ]);
}

type Facts = Awaited<ReturnType<typeof buildFactsSheet>> | null;
const factsCache = new Map<string, { at: number; value: Facts }>();
async function cachedFacts(userId: string): Promise<Facts> {
  const hit = factsCache.get(userId);
  if (hit && Date.now() - hit.at < 45_000) return hit.value;
  const value = await withTimeout<Facts>(
    buildFactsSheet(userId).catch((e) => {
      console.error("[api/chat] facts sheet failed", e);
      return null;
    }),
    4000,
    null,
  );
  if (value) {
    if (factsCache.size > 500) factsCache.clear();
    factsCache.set(userId, { at: Date.now(), value });
  }
  return value;
}

async function handleChat(
  request: Request,
  onDone: (release: () => void) => void,
): Promise<Response> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return json({ error: "Invalid JSON body" }, 400);
  }

  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) {
    return json({ error: "Invalid request", details: parsed.error.flatten() }, 400);
  }
  const {
    message,
    history = [],
    sessionId = "default",
    accessToken,
    attachment,
    attachments,
  } = parsed.data;

  // Server-side backstop for the sign-in gate — the chat UI already
  // refuses to call this endpoint while signed out, but that's only a
  // client convenience. If a backend is configured (so identity can
  // actually be checked), a request without a valid session is
  // rejected here too, regardless of what the client claims.
  if (!message.trim() && !attachment && !attachments?.length) {
    return json({ error: "Message or attachment required" }, 400);
  }

  const isBackendConfigured = Boolean(getSupabaseAdmin());
  const authedUser = isBackendConfigured ? await verifyAccessToken(accessToken) : null;
  if (isBackendConfigured && !authedUser) {
    return json({ error: "sign_in_required" }, 401);
  }
  const userId = authedUser?.id;

  // One person can't flood the model: a few chats at a time, and a steady pace per minute.
  if (userId) {
    const gate = checkRateLimit(`chat:${userId}`, LIMITS.chat);
    if (!gate.ok)
      return tooManyRequests(
        gate.retryAfter,
        "Easy there — ADUF is still working on your last messages. Try again in a few seconds.",
      );
    onDone(gate.release);

    // The plan's per-hour / per-day cap on AI replies. Checked before any expensive work, and the
    // answer is a normal in-chat message plus the details the screen needs to show a proper notice.
    try {
      await enforceHitLimit(userId);
    } catch (e) {
      if (e instanceof HitLimitError)
        return json({
          reply: e.message,
          question: null,
          trace: [],
          limit: { scope: e.scope, limit: e.limit, resetsAt: e.resetsAt },
        });
      throw e;
    }
  }

  // What the model actually reads: the text of every attached file (read once, on upload),
  // plus files shared earlier in this chat so follow-up questions still work, ahead of what
  // the person typed. The *persisted* + *displayed* user message stays exactly what they typed.
  const ids = (attachments ?? []).map((a) => a.id);
  const loaded = authedUser ? await loadAttachments(authedUser.id, ids).catch(() => []) : [];
  const earlierIds = authedUser
    ? [...new Set(history.slice(-12).flatMap((h) => (h.attachments ?? []).map((a) => a.id)))]
        .filter((id) => !ids.includes(id))
        .slice(-4)
    : [];
  const earlier = authedUser
    ? await loadAttachments(authedUser.id, earlierIds).catch(() => [])
    : [];
  const composeForAgent = (): string => {
    const parts: string[] = [];
    if (attachment)
      parts.push(
        `[Attached file: ${attachment.filename}]\n${attachment.previewText ?? "(no extractable text)"}`,
      );
    if (earlier.length)
      parts.push(`[Files shared earlier in this chat]\n${buildAttachmentContext(earlier, 40_000)}`);
    if (loaded.length) parts.push(buildAttachmentContext(loaded));
    parts.push(
      message.trim() ||
        "(The person attached files without a message. Briefly say what each file contains, then ask what they want done with it.)",
    );
    return parts.join("\n\n");
  };

  // Fire-and-forget persistence — never block or fail the reply on this.
  void logMessage(userId, sessionId, "user", message, {
    attachments: loaded.length
      ? loaded.map((l) => toChatAttachment(l.row))
      : attachment
        ? [{ ...attachment, previewText: attachment.previewText ?? null }]
        : undefined,
  });

  const modelKey = await resolveDefaultModelKey(userId ?? null);
  if (!modelKey) {
    const error = new NoModelConfiguredError();
    void logMessage(userId, sessionId, "aduf", error.message);
    return json({ reply: error.message, question: null, trace: [] });
  }

  // These three are independent, so they are fetched at the same time, and none may hold the reply up
  // for long: a slow connector or database simply means that piece is left out of this answer.
  const t0 = Date.now();
  const imageRows = [...loaded, ...earlier].filter((item) => item.row.kind === "image").slice(0, 4);
  const [surveyBase, appsContext, workspaceCtx, facts, media, visionKey] = authedUser
    ? await Promise.all([
        withTimeout(getSurvey(authedUser.id), 3000, null).then((s) =>
          s ? surveyToContext(s) : undefined,
        ),
        withTimeout(connectedAppsContext(authedUser.id), 2500, undefined),
        withTimeout(workspaceContext(authedUser.id), 2500, undefined),
        // What ADUF actually knows right now, numbered so the answer can cite it. Kept 45 s per person.
        cachedFacts(authedUser.id),
        Promise.all(imageRows.map((item) => loadImageMedia(authedUser.id, item.row))).then(
          (items) => items.filter((item): item is MediaPart => item !== null),
        ),
        imageRows.length ? pickVisionKey(authedUser.id, modelKey) : Promise.resolve(null),
      ])
    : [undefined, undefined, undefined, null, [], null];
  const surveyContext =
    [surveyBase, appsContext, workspaceCtx].filter(Boolean).join("\n\n") || undefined;
  const missingImageContent = imageRows.some((item) => !item.text);
  if (missingImageContent && media.length === 0) {
    const reply = "I couldn't load the image for this message. Please attach it again and retry.";
    void logMessage(userId, sessionId, "aduf", reply);
    return json({ reply, question: null, trace: [] });
  }
  if (media.length > 0 && !visionKey && missingImageContent) {
    const reply =
      "I can see the image is attached, but inspecting images needs a vision-capable AI key. Connect one in Settings, then try again.";
    void logMessage(userId, sessionId, "aduf", reply);
    return json({ reply, question: null, trace: [] });
  }
  const chatModelKey = media.length > 0 && visionKey ? visionKey : modelKey;

  try {
    const run = () =>
      runWithHarness(
        "brain-chat-reply",
        async (repairContext) =>
          callAgent(
            userId ?? null,
            history as ChatMessage[],
            composeForAgent(),
            repairContext,
            surveyContext,
            facts?.text,
            { media: visionKey ? media : [], modelKey: chatModelKey },
          ),
        { maxAttempts: 3 },
      );
    const tContext = Date.now() - t0;
    if (authedUser) await assertTokensAvailable(authedUser.id);
    const tModelStart = Date.now();
    const { result, trace } = authedUser
      ? await withBilling({ userId: authedUser.id, feature: "chat", hitCounted: true }, run)
      : await run();
    // Resolve [S#] citations to real sources; strip the markers from what the owner reads.
    const cited = new Set([...result.reply.matchAll(/\[S(\d+)\]/g)].map((m) => `S${m[1]}`));
    const sources = (facts?.sources ?? [])
      .filter((s) => cited.has(s.id))
      .map(({ id: _id, ...ref }) => ref);
    const dataGaps = (facts?.sources ?? [])
      .filter((s) => s.state !== "fresh")
      .map((s) => `${s.label}: ${s.state === "missing" ? "no data" : "out of date"}`);
    const cleanReply = result.reply.replace(/\s*\[S\d+\]/g, "");
    result.reply = cleanReply;
    if (authedUser) {
      try {
        const reminders = await sendDueScheduleReminders(authedUser.id, new Date(), {
          conversationEnd: true,
        });
        if (reminders.length) {
          result.reply +=
            "\n\nA quick schedule reminder: " +
            reminders
              .map(
                (reminder) =>
                  `${reminder.title} is at ${reminder.startTime} on ${reminder.eventDate}`,
              )
              .join("; ") +
            ".";
        }
      } catch (error) {
        console.error("[api/chat] schedule reminder delivery failed", error);
      }
    }

    // Record the proposal on the server. Low-risk internal ones run now; the rest wait for a tap.
    let proposedAction: ProposedAction | null = result.proposedAction ?? null;
    let actionRecord = null;
    if (proposedAction && authedUser) {
      try {
        const {
          type,
          reasoning,
          actionId: _a,
          ...params
        } = proposedAction as unknown as Record<string, unknown>;
        actionRecord = await proposeAction(authedUser.id, {
          type: String(type),
          params,
          reasoning: String(reasoning ?? ""),
        });
        proposedAction = { ...proposedAction, actionId: actionRecord.id };
      } catch (e) {
        console.error("[api/chat] couldn't record proposed action", e);
        proposedAction = null; // never show an Approve card the server can't back
      }
    }
    // The outer harness's trace covers whole-reply retries; the
    // agent's own toolTrace covers any code it actually ran while
    // producing this one reply — merge both so the chat UI's trace
    // panel shows the full picture.
    const fullTrace = [...trace, ...result.toolTrace];
    const attachments = await attachDocumentIfRequested(userId, sessionId, result.document);
    void logMessage(userId, sessionId, "aduf", result.reply, {
      question: result.question ?? null,
      trace: fullTrace,
      attachments,
      analysis: result.analysis ?? null,
      proposedAction,
      sources,
    });
    const tModel = Date.now() - tModelStart;
    const timing = `context;dur=${tContext}, model;dur=${tModel}, total;dur=${Date.now() - t0}`;
    console.info(`[perf] chat ${timing}`);
    return json(
      {
        reply: result.reply,
        question: result.question ?? null,
        trace: fullTrace,
        attachments,
        analysis: result.analysis ?? null,
        proposedAction,
        actionRecord,
        sources,
        dataGaps,
      },
      200,
      timing,
    );
  } catch (error) {
    if (error instanceof QuotaExceededError || error instanceof EntitlementError) {
      // Demo visitors can't upgrade or top up, so point them at signing in instead.
      const text =
        authedUser?.demo && !(error instanceof HitLimitError)
          ? error instanceof EntitlementError
            ? DEMO_BLOCKED_MESSAGE
            : "The demo credits are used up. Sign in with Google to keep going with your own."
          : error.message;
      void logMessage(userId, sessionId, "aduf", text);
      return json({
        reply: text,
        question: null,
        trace: [],
        paywall: true,
        ...(error instanceof HitLimitError
          ? { limit: { scope: error.scope, limit: error.limit, resetsAt: error.resetsAt } }
          : { limit: { scope: "credits" as const, limit: 0, resetsAt: null } }),
      });
    }
    if (error instanceof NoModelConfiguredError) {
      void logMessage(userId, sessionId, "aduf", error.message);
      return json({ reply: error.message, question: null, trace: [] });
    }
    const trace = error instanceof HarnessExhaustedError ? error.trace : [];
    console.error("[api/chat] agent failed after retries", error);
    const reply =
      "I tried a few times but couldn't put together a good answer to that — mind rephrasing, " +
      "or asking something more specific?";
    void logMessage(userId, sessionId, "aduf", reply, { trace });
    // 200, not 500: the harness already exhausted its retries, and the
    // chat UI should show a graceful in-conversation message, not a
    // network-error toast, for a failure this far downstream.
    return json({ reply, question: null, trace });
  }
}
