import { createHmac } from "node:crypto";
import { isStopWord, mobileOfWaId, verifyMetaSignature } from "./inbound";

/** MEDICAL CAMPS #1156 (spec D3) — the parts of the STOP webhook that need no database. */
describe("WhatsApp inbound STOP", () => {
  it("reads only a whole-message stop word, in English, Hinglish and Hindi", () => {
    for (const w of ["STOP", " stop ", "Stop.", "band karo", "बंद", "बंद करो।"]) expect(isStopWord(w)).toBe(true);
    for (const w of ["stop sending reports please", "don't stop", "ok", ""]) expect(isStopWord(w)).toBe(false);
  });

  it("maps a WhatsApp id to the 10-digit mobile the patient was registered on", () => {
    expect(mobileOfWaId("919876511111")).toBe("9876511111");
    expect(mobileOfWaId("9876511111")).toBe("9876511111");
    expect(mobileOfWaId("447700900123")).toBeNull();
  });

  it("accepts Meta's signature over the raw body and refuses anything else", () => {
    const body = Buffer.from(JSON.stringify({ entry: [] }));
    const good = `sha256=${createHmac("sha256", "s3cret").update(body).digest("hex")}`;
    expect(verifyMetaSignature(body, good, "s3cret")).toBe(true);
    expect(verifyMetaSignature(body, good, "other")).toBe(false);
    expect(verifyMetaSignature(Buffer.from("{}"), good, "s3cret")).toBe(false);
    expect(verifyMetaSignature(body, undefined, "s3cret")).toBe(false);
    expect(verifyMetaSignature(body, good, "")).toBe(false);
  });
});
