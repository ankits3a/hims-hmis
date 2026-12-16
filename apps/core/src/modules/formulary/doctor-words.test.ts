import { letterChanges, lookAlikeBlocks, parseDoctorWords, phrasePattern } from "./doctor-words";

/**
 * #1213 — the pure parts of the doctor-words rules: no database. The catalogue behaviour is pinned by the
 * acceptance suite (`acceptance/doctor-words-1213.test.ts`).
 */
describe("doctor words — the pure rules", () => {
  it("reads form words, one-letter phrases and the rest", () => {
    expect(parseDoctorWords("syp calpol")).toMatchObject({ tokens: ["calpol"], phrases: [], form: expect.stringContaining("syrup") });
    expect(parseDoctorWords("pan d")).toMatchObject({ tokens: ["pan"], phrases: ["pan d"], form: null });
    expect(parseDoctorWords("b complex")).toMatchObject({ tokens: ["complex"], phrases: ["b complex"] });
    // A search that is only a form word is searched as typed.
    expect(parseDoctorWords("tab")).toMatchObject({ tokens: ["tab"], form: null });
    // "t" is a form word, not a one-letter phrase.
    expect(parseDoctorWords("t pcm")).toMatchObject({ tokens: ["pcm"], phrases: [], form: "tablet" });
  });

  it("matches a phrase with a space or a hyphen between its words", () => {
    expect(phrasePattern("pan d")).toEqual({ likes: ["%pan d%", "%pan-d%"], regex: "\\mpan[[:space:]-]+d\\M" });
  });

  it("counts letter changes", () => {
    expect(letterChanges("cetrizine", "cetirizine")).toBe(1);
    expect(letterChanges("metfromin", "metformin")).toBe(2);
    expect(letterChanges("hydroxizine", "hydralazine")).toBe(3);
  });

  it("decision 0110: a look-alike blocks only when the typed word is near the partner too", () => {
    // hydroxizine: reach 2 (11 letters); its partner hydralazine is 3 away — within reach + 1, so blocked.
    expect(lookAlikeBlocks("hydroxizine", 2, ["hydralazine"])).toBe(true);
    // metfromin: metformin's partner metronidazole is far — corrected.
    expect(lookAlikeBlocks("metfromin", 2, ["metronidazole"])).toBe(false);
    // cetrizine: cetirizine's partner sertraline is far — corrected.
    expect(lookAlikeBlocks("cetrizine", 2, ["sertraline"])).toBe(false);
    // No partner at all: nothing blocks.
    expect(lookAlikeBlocks("paracetmol", 2, [])).toBe(false);
  });
});
