import "@tanstack/react-start/server-only";
import { resolveDefaultModelKey, resolveModelKey } from "./model-keys";
import {
  MODEL_PROVIDERS,
  VISION_PROVIDERS,
  callProviderChat,
  providerAvailable,
  supportsVision,
  type MediaPart,
} from "./model-providers";
import { getSupabaseAdmin } from "./supabase";

// Lets ADUF look at pictures, scanned PDFs and video frames. It uses the owner's default AI model if
// that model can see images, otherwise any other connected vision-capable model (Claude, ChatGPT,
// Gemini, Grok, Azure). If none is connected it says so instead of guessing.

export class NoVisionModelError extends Error {
  constructor() {
    super(
      "Reading images needs a vision-capable AI key (Claude, ChatGPT, Gemini or Grok). Add one in Settings, then try again.",
    );
    this.name = "NoVisionModelError";
  }
}

export async function pickVisionKey(
  userId: string,
  defaultKey?: Awaited<ReturnType<typeof resolveDefaultModelKey>>,
): Promise<{ providerId: string; apiKey: string } | null> {
  const def = defaultKey === undefined ? await resolveDefaultModelKey(userId) : defaultKey;
  const defaultProvider = def ? MODEL_PROVIDERS[def.providerId] : undefined;
  if (
    def &&
    defaultProvider &&
    supportsVision(def.providerId) &&
    providerAvailable(defaultProvider)
  )
    return def;
  const db = getSupabaseAdmin();
  if (!db) return null;
  const { data } = await db
    .from("user_model_keys")
    .select("provider_id")
    .eq("workspace_id", userId)
    .eq("is_active", true);
  const connected = new Set((data ?? []).map((row) => row.provider_id as string));
  const providerId = VISION_PROVIDERS.find(
    (id) => id !== def?.providerId && connected.has(id) && providerAvailable(MODEL_PROVIDERS[id]!),
  );
  if (!providerId) return null;
  const apiKey = await resolveModelKey(userId, providerId);
  return apiKey ? { providerId, apiKey } : null;
}

export const DESCRIBE_INSTRUCTION =
  "Describe this image for someone who cannot see it, in detail but without padding. " +
  "1) Transcribe ALL visible text exactly (signs, labels, receipts, screenshots, tables, handwriting), keeping numbers, currencies and dates exact. " +
  "2) If it is a chart, table, invoice, receipt, product photo, screenshot or document, say which and give the key figures. " +
  "3) Describe the main objects, people (no guessing who they are), layout and anything unusual. " +
  "Plain text, no preamble.";

/** Asks a vision model about one or more images (or a PDF). Throws NoVisionModelError when no key can see. */
export async function analyzeMedia(
  userId: string,
  media: MediaPart[],
  instruction: string,
  system = "You read images and documents accurately and never invent text that is not there.",
): Promise<string> {
  const key = await pickVisionKey(userId);
  if (!key) throw new NoVisionModelError();
  const provider = MODEL_PROVIDERS[key.providerId];
  if (!provider) throw new NoVisionModelError();
  const { text } = await callProviderChat(provider, key.apiKey, {
    system,
    messages: [{ role: "user", content: instruction, media }],
  });
  return text.trim();
}
