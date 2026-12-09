import { InferenceUnavailable } from "./types";
import type { ChoiceAnswer, ChoiceClient, ChooseInput, ChooseResult } from "./types";

/**
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * A THIRD `choose()` PROVIDER — GOOGLE'S GEMINI DECISIONS API (`POST /v1beta/decisions`)
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 *
 * Owner, 2026-12-08 (decision 0108, spec #1169): *"Go ahead with your recommendations and keep using
 * the current gemini key in production. Jev will always be a fallback once all others fail."* Measured
 * beside Jev and OpenAI on the same 209 questions (`docs/superpowers/plans/2026-12-08-chooser-
 * evaluation-gemini.md`): the most answers at the 0.6 line, the fewest confident mistakes after
 * OpenAI, no answer changed between passes, p90 221 ms. So it is FIRST in the default triage and
 * copilot orders, behind the same `ChoiceClient`; nothing above this file knows who answered.
 *
 * What is sent, and it is the whole of it: the pinned model, `input` (the caller's de-identified
 * state, one `name: value` line each, as `openai-decisions.ts` sends it) and the questions, keyed by
 * name, each with its options as `criteria` (option key → one line of meaning). The key travels in
 * `x-goog-api-key`. No user id, no metadata. Plain `fetch`, for `typesafe.ts`'s reasons.
 *
 * Its key is `GEMINI_DECISIONS_API_KEY`, NOT the lab-slip reader's `HMIS_GEMINI_KEY_FILE`: the slip
 * reader sends identified images under decision 0082's own terms, and setting a chooser key must
 * never switch that on.
 *
 * The endpoint is a beta with one model, so it is never the only chooser and the model id is config.
 */
export type GeminiDecisionsConfig = {
  baseUrl: string;
  /** Null ⇒ no client: the chain skips Gemini and asks the next chooser. */
  apiKey: string | null;
  model: string;
  timeoutMs: number;
};

type WireAnswer = { type?: unknown; choice?: unknown; confidence?: unknown; probabilities?: unknown };
type WireBody = { answers?: unknown; prompt_feedback?: { block_reason?: unknown } | null };

const isProbability = (x: unknown): x is number => typeof x === "number" && x >= 0 && x <= 1;

/** `name: value` per line — the instructions say "`complaint` is what …", so the name must travel. */
function inputOf(state: Record<string, string>): string {
  return Object.entries(state).map(([name, value]) => `${name}: ${value}`).join("\n");
}

/**
 * An option's meaning as one line, flattened exactly as `openai-decisions.ts` flattens it, so both
 * providers read the same words. `null` (a department nobody has described) becomes "".
 */
function descriptionOf(meaning: unknown): string {
  if (meaning === null || meaning === undefined) return "";
  if (typeof meaning === "string") return meaning;
  if (typeof meaning !== "object") return String(meaning as number | boolean);
  return Object.entries(meaning as Record<string, unknown>)
    .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.map(String).join(" | ") : String(v)}`)
    .join("; ");
}

export function geminiDecisionsClient(config: GeminiDecisionsConfig, fetchImpl: typeof fetch = fetch): ChoiceClient | null {
  const key = config.apiKey;
  if (key === null || key === "") return null;

  return {
    async choose(input: ChooseInput): Promise<ChooseResult> {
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
          headers: { "Content-Type": "application/json", "x-goog-api-key": key },
          signal: controller.signal,
          body: JSON.stringify({ model: config.model, input: inputOf(input.state), questions }),
        });
        // Every non-2xx is the same event to the caller: this chooser did not answer; ask the next.
        if (!res.ok) throw new InferenceUnavailable("provider_failed");
        wire = (await res.json()) as WireBody;
      } catch (e) {
        if (e instanceof InferenceUnavailable) throw e;
        throw new InferenceUnavailable(e instanceof Error && e.name === "AbortError" ? "timeout" : "provider_failed");
      } finally {
        clearTimeout(timer);
      }

      // A blocked prompt comes back 200 with empty `answers` and a reason: "did not answer".
      const block = wire.prompt_feedback?.block_reason;
      if (typeof block === "string" && block !== "") throw new InferenceUnavailable("provider_failed");
      if (wire.answers === null || typeof wire.answers !== "object") throw new InferenceUnavailable("provider_failed");
      const got = wire.answers as Record<string, WireAnswer>;

      const answers: Record<string, ChoiceAnswer> = {};
      for (const [name, q] of Object.entries(input.questions)) {
        const a = Object.hasOwn(got, name) ? got[name] : undefined;
        /*
          THE CLOSED MENU, ENFORCED WHERE THE BYTES ARRIVE — `typesafe.ts`'s wall, the same height.
          A choice or a probability key we did not offer is "did not answer", never a new option.
        */
        if (a === undefined || a.type !== "choice" || typeof a.choice !== "string" || !Object.hasOwn(q.options, a.choice)) {
          throw new InferenceUnavailable("provider_failed");
        }
        if (!isProbability(a.confidence) || a.probabilities === null || typeof a.probabilities !== "object" || Array.isArray(a.probabilities)) {
          throw new InferenceUnavailable("provider_failed");
        }
        const probabilities: Record<string, number> = {};
        for (const [value, p] of Object.entries(a.probabilities as Record<string, unknown>)) {
          if (!Object.hasOwn(q.options, value) || !isProbability(p)) throw new InferenceUnavailable("provider_failed");
          probabilities[value] = p;
        }
        answers[name] = { choice: a.choice, confidence: a.confidence, probabilities };
      }
      // The reply names no model, so the pinned one we asked for is the one a log records.
      return { answers, model: config.model };
    },
  };
}
