import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../config";
import { DEFAULT_PRICES, priceFor } from "../../copilot/spend";
import { geminiDecisionsClient } from "../gemini-decisions";
import { chooserFor } from "../openai-decisions";
import { InferenceUnavailable } from "../types";
import type { ChoiceClient, ChooseInput } from "../types";

/**
 * spec #1169 (docs/specs/1169-gemini-chooser-first.md) — Gemini's Decisions API as the FIRST chooser
 * for triage and the copilot, OpenAI second, TypeSafe's Jev always last (owner, 2026-12-08).
 * Hand-rolled recorders, no `jest.fn`, no network.
 */
const base = { DATABASE_URL: "postgres://u:p@host:5433/db", SECRET_KEY: "ab".repeat(32) };

const INPUT: ChooseInput = {
  state: { complaint: "kaan bahta hai" },
  questions: { department: { instructions: "Which department?", options: { ENT: "ear, nose, throat", MED: null } } },
};

const GEMINI = { baseUrl: "https://g.example/v1beta/", apiKey: "g-test", model: "gemini-decision-1", timeoutMs: 1000 };

type Sent = { url: string; init: RequestInit };
function replying(status: number, body: unknown): { fetchImpl: typeof fetch; sent: Sent[] } {
  const sent: Sent[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    sent.push({ url, init });
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  }) as unknown as typeof fetch;
  return { fetchImpl, sent };
}

const sureAnswer = { answers: { department: { type: "choice", choice: "ENT", confidence: 0.97, probabilities: { ENT: 0.97, MED: 0.03 } } } };

async function reason(p: Promise<unknown> | undefined): Promise<string | null> {
  try { await p; return null; } catch (e) { return e instanceof InferenceUnavailable ? e.reason : `other: ${String(e)}`; }
}

/** A scripted chooser that records who was asked, in order. */
function scripted(name: string, asked: string[], confidence: number | "fail"): ChoiceClient {
  return {
    choose: async () => {
      asked.push(name);
      if (confidence === "fail") throw new InferenceUnavailable("provider_failed");
      return { model: name, answers: { department: { choice: "ENT", confidence, probabilities: { ENT: confidence } } } };
    },
  };
}

function openaiKeyFile(): string {
  const dir = mkdtempSync(join(tmpdir(), "spec1169-"));
  const file = join(dir, "key.txt");
  writeFileSync(file, "sk-test-0123456789abcdefghij\n"); // openAiKeyFromFile wants 20+ key characters
  return file;
}

describe("spec #1169 — Gemini first, OpenAI second, Jev last", () => {
  describe("spec #1169 D1 — default orders ask Gemini, then OpenAI, then Jev", () => {
    const cfg = loadConfig({
      ...base,
      GEMINI_DECISIONS_API_KEY: "g", TRIAGE_TYPESAFE_API_KEY: "t", COPILOT_TYPESAFE_API_KEY: "t", HMIS_OPENAI_KEY_FILE: openaiKeyFile(),
    });

    it("both jobs default to gemini, openai, typesafe", () => {
      expect(cfg.triageChooserOrder).toEqual(["gemini", "openai", "typesafe"]);
      expect(cfg.copilotChooserOrder).toEqual(["gemini", "openai", "typesafe"]);
    });

    it("a sure Gemini answers alone; an unsure Gemini hands to OpenAI; Jev only when both fail or are unsure", async () => {
      const run = async (script: Record<string, number | "fail">): Promise<string[]> => {
        const asked: string[] = [];
        const chooser = chooserFor({
          order: cfg.copilotChooserOrder, typesafe: cfg.copilotChoice, decisions: cfg.decisions, gemini: cfg.geminiDecisions,
          openaiKeyFile: cfg.openaiKeyFile, minConfidence: 0.6,
          wrap: (provider) => scripted(provider, asked, script[provider] ?? "fail"),
        });
        await chooser!.choose(INPUT);
        return asked;
      };
      expect(await run({ gemini: 0.9, openai: 0.9, typesafe: 0.9 })).toEqual(["gemini"]);
      expect(await run({ gemini: 0.3, openai: 0.9, typesafe: 0.9 })).toEqual(["gemini", "openai"]);
      expect(await run({ gemini: "fail", openai: 0.2, typesafe: 0.9 })).toEqual(["gemini", "openai", "typesafe"]);
    });
  });

  describe("spec #1169 D2 — Jev is always moved to the end of an order", () => {
    it("typesafe listed before another chooser runs last", () => {
      expect(loadConfig({ ...base, TRIAGE_CHOOSER_ORDER: "typesafe,gemini" }).triageChooserOrder).toEqual(["gemini", "typesafe"]);
      expect(loadConfig({ ...base, COPILOT_CHOOSER_ORDER: "typesafe,openai,gemini" }).copilotChooserOrder).toEqual(["openai", "gemini", "typesafe"]);
      expect(loadConfig({ ...base, ALIAS_CHOOSER_ORDER: "typesafe" }).aliases.chooserOrder).toEqual(["typesafe"]);
    });
  });

  describe("spec #1169 D3 — an unusable Gemini reply is 'did not answer' and the next chooser is asked", () => {
    it("off-menu choice, blocked prompt, error status and timeout are all refused", async () => {
      const offMenu = replying(200, { answers: { department: { type: "choice", choice: "ORTHO", confidence: 0.99, probabilities: { ORTHO: 0.99 } } } });
      expect(await reason(geminiDecisionsClient(GEMINI, offMenu.fetchImpl)?.choose(INPUT))).toBe("provider_failed");
      const offMenuP = replying(200, { answers: { department: { type: "choice", choice: "ENT", confidence: 0.9, probabilities: { ENT: 0.9, ORTHO: 0.1 } } } });
      expect(await reason(geminiDecisionsClient(GEMINI, offMenuP.fetchImpl)?.choose(INPUT))).toBe("provider_failed");
      const blocked = replying(200, { answers: {}, prompt_feedback: { block_reason: "safety" } });
      expect(await reason(geminiDecisionsClient(GEMINI, blocked.fetchImpl)?.choose(INPUT))).toBe("provider_failed");
      const down = replying(503, { error: { message: "unavailable" } });
      expect(await reason(geminiDecisionsClient(GEMINI, down.fetchImpl)?.choose(INPUT))).toBe("provider_failed");
      const hang = ((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => { const e = new Error("aborted"); e.name = "AbortError"; reject(e); });
      })) as unknown as typeof fetch;
      expect(await reason(geminiDecisionsClient({ ...GEMINI, timeoutMs: 20 }, hang)?.choose(INPUT))).toBe("timeout");
    });

    it("in a chain, a failed Gemini passes the question to the next chooser", async () => {
      const asked: string[] = [];
      const chooser = chooserFor({
        order: ["gemini", "openai"], typesafe: { baseUrl: "http://t", apiKey: null, model: "jev-1.13.0", timeoutMs: 1 },
        decisions: { baseUrl: "http://o", model: "gpt-6-luna", timeoutMs: 1 }, gemini: GEMINI, openaiKeyFile: openaiKeyFile(), minConfidence: 0.6,
        wrap: (provider) => scripted(provider, asked, provider === "gemini" ? "fail" : 0.9),
      });
      expect((await chooser!.choose(INPUT)).model).toBe("openai");
      expect(asked).toEqual(["gemini", "openai"]);
    });
  });

  describe("spec #1169 D4 — a Gemini request carries only the model, the de-identified input and the questions", () => {
    it("POSTs to /decisions with the key in x-goog-api-key and three body fields", async () => {
      const ok = replying(200, sureAnswer);
      const out = await geminiDecisionsClient(GEMINI, ok.fetchImpl)!.choose(INPUT);
      expect(out).toEqual({ model: "gemini-decision-1", answers: { department: { choice: "ENT", confidence: 0.97, probabilities: { ENT: 0.97, MED: 0.03 } } } });
      expect(ok.sent).toHaveLength(1);
      const { url, init } = ok.sent[0]!;
      expect(url).toBe("https://g.example/v1beta/decisions");
      expect(init.method).toBe("POST");
      expect(init.headers).toEqual({ "Content-Type": "application/json", "x-goog-api-key": "g-test" });
      expect(JSON.parse(String(init.body))).toEqual({
        model: "gemini-decision-1",
        input: "complaint: kaan bahta hai",
        questions: { department: { type: "choice", instructions: "Which department?", criteria: { ENT: "ear, nose, throat", MED: "" } } },
      });
    });
  });

  describe("spec #1169 D5 — no Gemini key: Gemini is skipped and OpenAI, then Jev, answer", () => {
    it("the keyless Gemini is never built", () => {
      const cfg = loadConfig({ ...base, COPILOT_TYPESAFE_API_KEY: "t", HMIS_OPENAI_KEY_FILE: openaiKeyFile() });
      expect(cfg.geminiDecisions.apiKey).toBeNull();
      expect(geminiDecisionsClient(cfg.geminiDecisions)).toBeNull();
      const built: string[] = [];
      chooserFor({
        order: cfg.copilotChooserOrder, typesafe: cfg.copilotChoice, decisions: cfg.decisions, gemini: cfg.geminiDecisions,
        openaiKeyFile: cfg.openaiKeyFile, minConfidence: 0.6, wrap: (provider, _model, client) => { built.push(provider); return client; },
      });
      expect(built).toEqual(["openai", "typesafe"]);
    });
  });

  describe("spec #1169 D6 — the chooser key does not turn on the lab-slip reader", () => {
    it("GEMINI_DECISIONS_API_KEY leaves labSlip.geminiKeyFile unset", () => {
      const cfg = loadConfig({ ...base, GEMINI_DECISIONS_API_KEY: "g" });
      expect(cfg.geminiDecisions.apiKey).toBe("g");
      expect(cfg.labSlip.geminiKeyFile).toBeNull();
    });
  });

  describe("spec #1169 D7 — the medicine-alias chooser keeps Jev alone by default", () => {
    it("with neither ALIAS_CHOOSER_ORDER nor TRIAGE_CHOOSER_ORDER set", () => {
      expect(loadConfig(base).aliases.chooserOrder).toEqual(["typesafe"]);
    });
  });

  describe("spec #1169 D8 — the copilot's spend meter prices Gemini", () => {
    it("at ₹8.8 per million input tokens, output free", () => {
      expect(priceFor(DEFAULT_PRICES, "gemini", "gemini-decision-1")).toEqual({ in: 8.8, out: 0 });
    });
  });
});
