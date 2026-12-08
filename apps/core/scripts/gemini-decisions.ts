import { InferenceUnavailable } from "../src/kernel/inference/types";
import type { ChoiceAnswer, ChoiceClient, ChooseInput, ChooseResult } from "../src/kernel/inference/types";

/**
 * EVALUATION ONLY — Google's Gemini Decisions API (`POST /v1beta/decisions`, model `gemini-decision-1`)
 * behind the product's `ChoiceClient`, so `eval-choosers.ts` can ask it the same questions it asks
 * TypeSafe's Jev and OpenAI's Decisions API (owner, 2026-12-08: "see if Gemini Decision API is better
 * than typesafe's Jev").
 *
 * It lives under `scripts/`, not `kernel/inference/`, on purpose: nothing in the product can reach
 * it. If the measurement says it should be a chooser, moving it into `kernel/inference/` with tests,
 * a config entry and a place in `chooserFor` is its own change.
 *
 * What is sent mirrors `openai-decisions.ts`: the pinned model, `input` (the caller's de-identified
 * state, one `name: value` line each) and the questions. Gemini keys questions by id in an object and
 * takes `criteria` as option id → description string. The answer arrives keyed by question id with
 * `probabilities` as an object. The closed menu is enforced here exactly as in the two product
 * clients: an answer outside the offered keys, or a blocked prompt (`answers` empty with
 * `prompt_feedback.block_reason`), is "did not answer".
 *
 * Docs read 2026-12-08: https://aistudio.google.com/docs/decisions-api and
 * https://aistudio.google.com/api-reference/decisions (Beta).
 */
export type GeminiDecisionsConfig = {
  baseUrl: string;
  model: string;
  timeoutMs: number;
};

type WireAnswer = { type?: unknown; choice?: unknown; confidence?: unknown; probabilities?: unknown };
type WireBody = { answers?: unknown; prompt_feedback?: { block_reason?: unknown } | null };

const isProbability = (x: unknown): x is number => typeof x === "number" && x >= 0 && x <= 1;

function inputOf(state: Record<string, string>): string {
  return Object.entries(state).map(([name, value]) => `${name}: ${value}`).join("\n");
}

/** Same flattening as `openai-decisions.ts`, so both see the same words. `null` → "" (no description). */
function descriptionOf(meaning: unknown): string {
  if (meaning === null || meaning === undefined) return "";
  if (typeof meaning === "string") return meaning;
  if (typeof meaning !== "object") return String(meaning as number | boolean);
  return Object.entries(meaning as Record<string, unknown>)
    .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.map(String).join(" | ") : String(v)}`)
    .join("; ");
}

/** The last failure's detail (HTTP status, block reason), for the evaluation's error column only. */
export const lastGeminiFailure: { detail: string | null } = { detail: null };

export function geminiDecisionsClient(
  config: GeminiDecisionsConfig,
  apiKey: string | null,
  fetchImpl: typeof fetch = fetch,
): ChoiceClient | null {
  if (apiKey === null || apiKey === "") return null;
  return {
    async choose(input: ChooseInput): Promise<ChooseResult> {
      lastGeminiFailure.detail = null;
      const questions: Record<string, { type: "choice"; instructions: string; criteria: Record<string, string> }> = {};
      for (const [name, q] of Object.entries(input.questions)) {
        questions[name] = {
          type: "choice",
          instructions: q.instructions,
          criteria: Object.fromEntries(Object.entries(q.options).map(([value, meaning]) => [value, descriptionOf(meaning)])),
        };
      }
      const controller = new AbortController();
      const timer = setTimeout(() => { controller.abort(); }, config.timeoutMs);
      let wire: WireBody;
      try {
        const res = await fetchImpl(`${config.baseUrl.replace(/\/$/, "")}/decisions`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
          signal: controller.signal,
          body: JSON.stringify({ model: config.model, input: inputOf(input.state), questions }),
        });
        if (!res.ok) {
          let msg = "";
          try { msg = ((await res.json()) as { error?: { message?: string } }).error?.message ?? ""; } catch { /* not json */ }
          lastGeminiFailure.detail = `http_${String(res.status)}${msg === "" ? "" : `: ${msg.slice(0, 200)}`}`;
          throw new InferenceUnavailable("provider_failed");
        }
        wire = (await res.json()) as WireBody;
      } catch (e) {
        if (e instanceof InferenceUnavailable) throw e;
        const timeout = e instanceof Error && e.name === "AbortError";
        lastGeminiFailure.detail = timeout ? "timeout" : `fetch: ${e instanceof Error ? e.message : String(e)}`;
        throw new InferenceUnavailable(timeout ? "timeout" : "provider_failed");
      } finally {
        clearTimeout(timer);
      }

      const block = wire.prompt_feedback?.block_reason;
      if (typeof block === "string" && block !== "") {
        lastGeminiFailure.detail = `blocked: ${block}`;
        throw new InferenceUnavailable("provider_failed");
      }
      if (wire.answers === null || typeof wire.answers !== "object") {
        lastGeminiFailure.detail = "no answers object";
        throw new InferenceUnavailable("provider_failed");
      }
      const got = wire.answers as Record<string, WireAnswer>;
      const answers: Record<string, ChoiceAnswer> = {};
      for (const [name, q] of Object.entries(input.questions)) {
        const a = got[name];
        if (a === undefined || a.type !== "choice" || typeof a.choice !== "string" || !Object.hasOwn(q.options, a.choice)) {
          lastGeminiFailure.detail = `bad answer for ${name}`;
          throw new InferenceUnavailable("provider_failed");
        }
        if (!isProbability(a.confidence) || a.probabilities === null || typeof a.probabilities !== "object") {
          lastGeminiFailure.detail = `bad confidence/probabilities for ${name}`;
          throw new InferenceUnavailable("provider_failed");
        }
        const probabilities: Record<string, number> = {};
        for (const [value, p] of Object.entries(a.probabilities as Record<string, unknown>)) {
          if (!Object.hasOwn(q.options, value) || !isProbability(p)) {
            lastGeminiFailure.detail = `off-menu probability key for ${name}`;
            throw new InferenceUnavailable("provider_failed");
          }
          probabilities[value] = p;
        }
        answers[name] = { choice: a.choice, confidence: a.confidence, probabilities };
      }
      return { answers, model: config.model };
    },
  };
}
