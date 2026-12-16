import { openAiKeyFromFile } from "./openai-speech";

/**
 * ═══ ONE IMAGE IN, ONE JSON ANSWER OUT — THE KERNEL'S VISION READER (#1164, decision 0106) ═══
 *
 * The lab slip reader (`modules/lab/slip-reader.ts`, decision 0082) is the first caller that sends a photograph to a
 * model, and it is lab-private. Stores reads register pages and supplier bills with the SAME provider and terms
 * (decision 0106 Q3), and a module may not import another's insides, so the transport lives here, small and
 * prompt-free: the caller brings its own prompt, JSON schema and checks. Nothing here knows what a page means.
 *
 * THE TERMS, unchanged from 0082:
 *   · ONE provider, chosen at boot: a readable Gemini key file means Gemini (the paid tier); otherwise a readable
 *     OpenRouter key file means OpenRouter, ONLY with `data_collection: "deny"`; otherwise `null` and reading is off.
 *     No switching vendors at run time: an outage is a failed read, never a quiet retry at another company.
 *   · never an Anthropic model or host, never a `-latest` alias (refused here as well as at boot).
 * The configuration is the lab slip's own (`cfg.labSlip`): one key, one model, one set of terms for every photo read.
 */
export type VisionProvider = "gemini" | "openrouter";
export type VisionReadInput = {
  image: Buffer;
  mimeType: string;
  /** The system instruction: what to transcribe and how. */
  prompt: string;
  /** The answer's JSON Schema; the caller judges the reply with its own zod mirror. */
  schema: Record<string, unknown>;
  schemaName: string;
  /** The user turn's text beside the image. */
  text: string;
  /** The answer's ceiling, thinking included: the caller's cost estimate rests on it. */
  maxOutputTokens: number;
};
/** `text` is the model's JSON as a string. Token counts are the provider's own, or null when it sent none. */
export type VisionReadResult = { text: string; tokensIn: number | null; tokensOut: number | null };
export type VisionReader = {
  provider: VisionProvider;
  model: string;
  read(input: VisionReadInput): Promise<VisionReadResult>;
};
export type VisionReaderConfig = {
  geminiKeyFile: string | null; openrouterKeyFile: string | null; geminiModel: string; openrouterModel: string;
};

export class VisionReadError extends Error {
  constructor(readonly reason: "provider_failed" | "timeout" | "no_key", message: string) {
    super(message);
    this.name = "VisionReadError";
  }
}

const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta/models";
const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";
/** A page of a register is a long answer; past this the call is abandoned and the page reads as failed. */
export const VISION_ABORT_MS = 90_000;

export function assertVisionModelAllowed(provider: VisionProvider, model: string): void {
  if (/-latest$/i.test(model)) throw new Error(`vision model must be a pinned version, never a -latest alias: ${model}`);
  if (provider === "openrouter" && /^anthropic\//i.test(model)) throw new Error(`vision model may not be an anthropic/ model: ${model}`);
}

const count = (x: unknown): number | null => (typeof x === "number" && Number.isInteger(x) && x >= 0 ? x : null);

async function post(fetchImpl: typeof fetch, url: string, headers: Record<string, string>, body: unknown): Promise<unknown> {
  // Decision 0082's outer fence: whatever the configuration says, a photo never goes to an Anthropic host.
  if (/anthropic/i.test(new URL(url).host)) throw new VisionReadError("provider_failed", "refusing an Anthropic host");
  const controller = new AbortController();
  const timer = setTimeout(() => { controller.abort(); }, VISION_ABORT_MS);
  try {
    const res = await fetchImpl(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body), signal: controller.signal });
    if (!res.ok) throw new VisionReadError("provider_failed", `provider answered ${String(res.status)}`);
    return await res.json();
  } catch (e) {
    if (e instanceof VisionReadError) throw e;
    throw new VisionReadError(e instanceof Error && e.name === "AbortError" ? "timeout" : "provider_failed", e instanceof Error ? e.message : String(e));
  } finally {
    clearTimeout(timer);
  }
}

function gemini(keyFile: string, model: string, fetchImpl: typeof fetch): VisionReader {
  return {
    provider: "gemini",
    model,
    async read(input) {
      const key = openAiKeyFromFile(keyFile);
      if (key === null) throw new VisionReadError("no_key", "the Gemini key file is not readable");
      const raw = await post(fetchImpl, `${GEMINI_BASE}/${encodeURIComponent(model)}:generateContent`, { "x-goog-api-key": key }, {
        systemInstruction: { parts: [{ text: input.prompt }] },
        contents: [{ role: "user", parts: [{ inlineData: { mimeType: input.mimeType, data: input.image.toString("base64") } }, { text: input.text }] }],
        generationConfig: { temperature: 0, maxOutputTokens: input.maxOutputTokens, responseMimeType: "application/json", responseJsonSchema: input.schema },
      }) as {
        candidates?: { content?: { parts?: { text?: unknown }[] } }[];
        usageMetadata?: { promptTokenCount?: unknown; candidatesTokenCount?: unknown; thoughtsTokenCount?: unknown };
      };
      const text = (raw.candidates?.[0]?.content?.parts ?? []).map((p) => (typeof p.text === "string" ? p.text : "")).join("");
      const out = count(raw.usageMetadata?.candidatesTokenCount);
      // A 2.5 model's thinking is billed as output but counted apart: both go on the meter.
      const thought = count(raw.usageMetadata?.thoughtsTokenCount) ?? 0;
      return { text, tokensIn: count(raw.usageMetadata?.promptTokenCount), tokensOut: out === null ? null : out + thought };
    },
  };
}

function openRouter(keyFile: string, model: string, fetchImpl: typeof fetch): VisionReader {
  return {
    provider: "openrouter",
    model,
    async read(input) {
      const key = openAiKeyFromFile(keyFile);
      if (key === null) throw new VisionReadError("no_key", "the OpenRouter key file is not readable");
      const raw = await post(fetchImpl, OPENROUTER_URL, { Authorization: `Bearer ${key}` }, {
        model, stream: false, temperature: 0, max_tokens: input.maxOutputTokens,
        messages: [
          { role: "system", content: input.prompt },
          { role: "user", content: [{ type: "image_url", image_url: { url: `data:${input.mimeType};base64,${input.image.toString("base64")}` } }, { type: "text", text: input.text }] },
        ],
        response_format: { type: "json_schema", json_schema: { name: input.schemaName, strict: true, schema: input.schema } },
        // Only endpoints that neither keep nor train on the request (decision 0082).
        provider: { data_collection: "deny", require_parameters: true },
      }) as { choices?: { message?: { content?: unknown } }[]; usage?: { prompt_tokens?: unknown; completion_tokens?: unknown } };
      const content = raw.choices?.[0]?.message?.content;
      return { text: typeof content === "string" ? content : "", tokensIn: count(raw.usage?.prompt_tokens), tokensOut: count(raw.usage?.completion_tokens) };
    },
  };
}

/** The configured reader, or `null` when neither key file is readable — reading is then off. */
export function visionReaderFromConfig(cfg: VisionReaderConfig, fetchImpl: typeof fetch = fetch): VisionReader | null {
  if (cfg.geminiKeyFile !== null && openAiKeyFromFile(cfg.geminiKeyFile) !== null) {
    assertVisionModelAllowed("gemini", cfg.geminiModel);
    return gemini(cfg.geminiKeyFile, cfg.geminiModel, fetchImpl);
  }
  if (cfg.openrouterKeyFile !== null && openAiKeyFromFile(cfg.openrouterKeyFile) !== null) {
    assertVisionModelAllowed("openrouter", cfg.openrouterModel);
    return openRouter(cfg.openrouterKeyFile, cfg.openrouterModel, fetchImpl);
  }
  return null;
}

/**
 * Rupees per million tokens, ESTIMATES at ₹88 to the dollar (the copilot meter's rate, `copilot/spend.ts`), the lab
 * slip's table. An unknown model is charged as the dearest here, so the cap trips early rather than late.
 */
const VISION_PRICES_INR: Readonly<Record<string, { in: number; out: number }>> = {
  "gemini-2.5-flash": { in: 26.4, out: 220 },
  "google/gemini-2.5-flash": { in: 26.4, out: 220 },
  "gemini-2.5-pro": { in: 110, out: 880 },
  "google/gemini-2.5-pro": { in: 110, out: 880 },
};
const DEAREST = { in: 110, out: 880 };

/** What a read cost, in micro-rupees, rounded up so a call is never free. */
export function visionCostMicroInr(model: string | null, tokensIn: number | null, tokensOut: number | null): number {
  const p = (model === null ? undefined : VISION_PRICES_INR[model]) ?? DEAREST;
  return Math.ceil((tokensIn ?? 0) * p.in + (tokensOut ?? 0) * p.out);
}
