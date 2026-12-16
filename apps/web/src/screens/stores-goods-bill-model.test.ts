import { expiryLabel, fillFromBill, sameAsBill, toneOf } from "./stores-goods-bill-model";
import type { BillFilled } from "./stores-goods-bill-model";
import type { WireDocLine } from "@hmis/contracts";

/** #1166 (decision 0110): the bill fills a delivery's lines — and never its count. */
type L = BillFilled & { key: string };
const item = (itemId: string) => ({ itemId, code: itemId.toUpperCase(), name: itemId, baseUom: "piece", trackMode: "shelf" as const });
const doc = (id: string, match: WireDocLine["match"], qty: number | null, over: Partial<WireDocLine> = {}): WireDocLine => ({
  id, sourceId: "s1", row: 1, name: id, unit: null, qty, ratePaise: 1250, gstRateBps: null, batchNo: null, expiry: null, code: null, category: null,
  box: null, legible: "clear", sameAs: null, match, confidence: match.kind === "matched" ? "high" : "check", ...over,
});
const line = (itemId: string, counted = ""): L => ({ key: itemId, itemId, billed: null, bill: null, rate: "10.00", batch: "", expiry: "", counted });

describe("fill from the bill", () => {
  it("fills billed, rate, batch and expiry on the item's line, adds a line for an item not on the order, and never touches the count", () => {
    const read = { lines: [
      doc("a", { kind: "matched", how: "name", ...item("bag") }, 500, { batchNo: "B1", expiry: "3/28" }),
      doc("b", { kind: "likely", how: "near", ...item("mop") }, 40),
      doc("c", { kind: "new", suggest: { code: "X", name: "x", class: "consumable", category: "GEN", trackMode: "shelf", unit: "piece" } }, 3),
      doc("d", { kind: "unreadable" }, null),
      doc("e", { kind: "matched", how: "name", ...item("bag") }, 20),
    ] };
    const out = fillFromBill([line("bag", "7"), line("san")], read, (b) => line(b.match.itemId));
    expect(out.lines.map((l) => [l.itemId, l.billed, l.counted, l.rate, l.batch, l.expiry, l.bill?.tone ?? null])).toEqual([
      ["bag", 520, "7", "12.50", "B1", "03-2028", "ok"], ["san", null, "", "10.00", "", "", null], ["mop", 40, "", "12.50", "", "", "check"],
    ]);
    expect(out.loose.map((l) => [l.ref.lineId, l.ref.tone])).toEqual([["c", "pick"], ["d", "bad"]]);
    // Read again: the earlier bill facts are replaced, the counts stay.
    const again = fillFromBill(out.lines, { lines: [] }, (b) => line(b.match.itemId));
    expect(again.lines.map((l) => [l.itemId, l.billed, l.counted])).toEqual([["bag", null, "7"], ["san", null, ""], ["mop", null, ""]]);
  });

  it("Same as bill sets the count only where the bill named a quantity", () => {
    expect(sameAsBill({ ...line("bag"), billed: 500 }).counted).toBe("500");
    expect(sameAsBill(line("san", "4")).counted).toBe("4");
  });

  it("tones and expiry labels", () => {
    expect(toneOf(doc("x", { kind: "matched", how: "name", ...item("a") }, 1, { confidence: "check" }))).toBe("check");
    expect([expiryLabel("03/2028"), expiryLabel("3-28"), expiryLabel("Mar 2028"), expiryLabel(null)]).toEqual(["03-2028", "03-2028", "Mar 2028", ""]);
  });
});
