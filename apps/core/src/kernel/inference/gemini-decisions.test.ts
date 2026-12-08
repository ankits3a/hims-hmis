import { geminiDecisionsClient } from "./gemini-decisions";
import { InferenceUnavailable } from "./types";
import type { ChooseInput } from "./types";

/**
 * THE GEMINI DECISIONS CLIENT — the parts spec #1169's acceptance tests do not pin: how an option's
 * meaning is flattened, two questions in one request, and the remaining shapes of an unusable reply.
 * Same property as `typesafe.test.ts`: nothing the provider sends back can become a choice we did
 * not offer. Hand-rolled recorders, no `jest.fn`.
 */
const CONFIG = { baseUrl: "https://g.example/v1beta", apiKey: "g-test", model: "gemini-decision-1", timeoutMs: 1000 };

const INPUT: ChooseInput = {
  state: { question: "<<P1>> ka bill kitna hai", names: "<<P1>>" },
  questions: {
    tool: { instructions: "Which tool?", options: { bill_total: { what: "a patient's bill", examples: ["bill kitna", "kitna dena hai"] }, none: "anything else" } },
    subject: { instructions: "Which patient?", options: { "<<P1>>": null } },
  },
};

function replying(status: number, body: unknown): { fetchImpl: typeof fetch; bodies: unknown[] } {
  const bodies: unknown[] = [];
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  }) as unknown as typeof fetch;
  return { fetchImpl, bodies };
}

const good = {
  answers: {
    tool: { type: "choice", choice: "bill_total", confidence: 0.91, probabilities: { bill_total: 0.91, none: 0.09 } },
    subject: { type: "choice", choice: "<<P1>>", confidence: 0.99, probabilities: { "<<P1>>": 0.99 } },
  },
  usage: { total_input_tokens: 120, total_output_tokens: 0 },
};

async function reason(p: Promise<unknown> | undefined): Promise<string | null> {
  try { await p; return null; } catch (e) { return e instanceof InferenceUnavailable ? e.reason : `other: ${String(e)}`; }
}

describe("geminiDecisionsClient", () => {
  it("is null without a key, so the chain skips it", () => {
    expect(geminiDecisionsClient({ ...CONFIG, apiKey: null })).toBeNull();
    expect(geminiDecisionsClient({ ...CONFIG, apiKey: "" })).toBeNull();
  });

  it("asks both questions in one request, each state line by name, an object meaning flattened to one line", async () => {
    const r = replying(200, good);
    const out = await geminiDecisionsClient(CONFIG, r.fetchImpl)!.choose(INPUT);
    expect(r.bodies).toEqual([{
      model: "gemini-decision-1",
      input: "question: <<P1>> ka bill kitna hai\nnames: <<P1>>",
      questions: {
        tool: { type: "choice", instructions: "Which tool?", criteria: { bill_total: "what: a patient's bill; examples: bill kitna | kitna dena hai", none: "anything else" } },
        subject: { type: "choice", instructions: "Which patient?", criteria: { "<<P1>>": "" } },
      },
    }]);
    expect(out.answers.tool).toEqual({ choice: "bill_total", confidence: 0.91, probabilities: { bill_total: 0.91, none: 0.09 } });
    expect(out.answers.subject?.choice).toBe("<<P1>>");
    expect(out.model).toBe("gemini-decision-1");
  });

  it.each([
    ["one question missing from the answers", { answers: { tool: good.answers.tool } }],
    ["a non-choice answer", { answers: { ...good.answers, tool: { ...good.answers.tool, type: "noul" } } }],
    ["confidence above 1", { answers: { ...good.answers, tool: { ...good.answers.tool, confidence: 1.2 } } }],
    ["probabilities as a list", { answers: { ...good.answers, tool: { ...good.answers.tool, probabilities: [{ value: "none", probability: 1 }] } } }],
    ["a negative probability", { answers: { ...good.answers, tool: { ...good.answers.tool, probabilities: { none: -0.1 } } } }],
    ["a prototype key as the answer", { answers: { ...good.answers, tool: { ...good.answers.tool, choice: "constructor" } } }],
    ["no answers object", { usage: {} }],
    ["a body that is not an object", "nope"],
  ])("refuses %s as 'did not answer'", async (_label, body) => {
    expect(await reason(geminiDecisionsClient(CONFIG, replying(200, body).fetchImpl)?.choose(INPUT))).toBe("provider_failed");
  });

  it("a network error is provider_failed, not a crash", async () => {
    const broken = (async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch;
    expect(await reason(geminiDecisionsClient(CONFIG, broken)?.choose(INPUT))).toBe("provider_failed");
  });
});
