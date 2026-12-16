import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { VisionReadError, assertVisionModelAllowed, visionCostMicroInr, visionReaderFromConfig } from "./vision";

/**
 * #1164 — the kernel's vision transport keeps decision 0082's terms for every photo read: one provider chosen at boot,
 * OpenRouter only with data collection denied, never an Anthropic model or host, never a `-latest` alias, and the
 * provider's own token counts (a 2.5 model's thinking included) for the meter.
 */
describe("kernel vision reader (#1164, decision 0082 terms)", () => {
  const dir = mkdtempSync(join(tmpdir(), "vision-"));
  const key = join(dir, "key");
  writeFileSync(key, "test_key_not_a_real_key_0000\n");
  const input = { image: Buffer.from([0xff, 0xd8, 0xff]), mimeType: "image/jpeg", prompt: "P", schema: { type: "object" }, schemaName: "s", text: "T", maxOutputTokens: 100 };
  type Sent = { url: string; body: Record<string, unknown> };
  const fake = (reply: unknown, status = 200): { fetch: typeof fetch; sent: Sent[] } => {
    const sent: Sent[] = [];
    const f = (async (url: string, init: RequestInit) => {
      sent.push({ url, body: JSON.parse(String(init.body)) as Record<string, unknown> });
      return new Response(JSON.stringify(reply), { status });
    }) as unknown as typeof fetch;
    return { fetch: f, sent };
  };

  it("is off with no readable key file", () => {
    expect(visionReaderFromConfig({ geminiKeyFile: null, openrouterKeyFile: join(dir, "missing"), geminiModel: "gemini-2.5-flash", openrouterModel: "google/gemini-2.5-flash" })).toBeNull();
  });

  it("Gemini: sends the image inline with the schema, and counts thinking as output", async () => {
    const f = fake({ candidates: [{ content: { parts: [{ text: '{"a":1}' }] } }], usageMetadata: { promptTokenCount: 1500, candidatesTokenCount: 300, thoughtsTokenCount: 200 } });
    const r = visionReaderFromConfig({ geminiKeyFile: key, openrouterKeyFile: key, geminiModel: "gemini-2.5-flash", openrouterModel: "google/gemini-2.5-flash" }, f.fetch)!;
    expect(r.provider).toBe("gemini");
    const out = await r.read(input);
    expect(out).toEqual({ text: '{"a":1}', tokensIn: 1500, tokensOut: 500 });
    expect(f.sent[0]!.url).toMatch(/^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/models\/gemini-2\.5-flash:generateContent$/);
    const body = f.sent[0]!.body as { contents: { parts: { inlineData?: { mimeType: string } }[] }[]; generationConfig: Record<string, unknown> };
    expect(body.contents[0]!.parts[0]!.inlineData!.mimeType).toBe("image/jpeg");
    expect(body.generationConfig).toMatchObject({ temperature: 0, maxOutputTokens: 100, responseJsonSchema: { type: "object" } });
  });

  it("OpenRouter: only endpoints that neither keep nor train on the request", async () => {
    const f = fake({ choices: [{ message: { content: "{}" } }], usage: { prompt_tokens: 10, completion_tokens: 5 } });
    const r = visionReaderFromConfig({ geminiKeyFile: null, openrouterKeyFile: key, geminiModel: "gemini-2.5-flash", openrouterModel: "google/gemini-2.5-flash" }, f.fetch)!;
    expect(r.provider).toBe("openrouter");
    expect(await r.read(input)).toEqual({ text: "{}", tokensIn: 10, tokensOut: 5 });
    expect(f.sent[0]!.body.provider).toEqual({ data_collection: "deny", require_parameters: true });
  });

  it("refuses an Anthropic model and a -latest alias; a provider error is a VisionReadError", async () => {
    expect(() => assertVisionModelAllowed("openrouter", "anthropic/claude-x")).toThrow(/anthropic/);
    expect(() => assertVisionModelAllowed("gemini", "gemini-flash-latest")).toThrow(/-latest/);
    const f = fake({ error: "down" }, 503);
    const r = visionReaderFromConfig({ geminiKeyFile: key, openrouterKeyFile: null, geminiModel: "gemini-2.5-flash", openrouterModel: "google/gemini-2.5-flash" }, f.fetch)!;
    await expect(r.read(input)).rejects.toBeInstanceOf(VisionReadError);
  });

  it("prices a read on the meter, an unknown model as the dearest", () => {
    expect(visionCostMicroInr("gemini-2.5-flash", 1000, 1000)).toBe(Math.ceil(1000 * 26.4 + 1000 * 220));
    expect(visionCostMicroInr("some-new-model", 1000, 1000)).toBe(Math.ceil(1000 * 110 + 1000 * 880));
  });
});
