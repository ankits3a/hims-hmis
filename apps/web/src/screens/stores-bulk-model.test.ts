import { headField, linesFromGrid, mapColumns, stateOf, templateSheet, tickedByDefault } from "./stores-bulk-model";

describe("stores bulk: the column map (#1164)", () => {
  it("reads whole headings before prefixes: an item code is a code, not the item", () => {
    expect(headField("Item code")).toBe("code");
    expect(headField("Item Name")).toBe("name");
    expect(headField("Qty in store")).toBe("qty");
    expect(headField("Rate (Rs.)")).toBe("rate");
    expect(headField("Sl. No.")).toBe("skip");
    expect(headField("Amount")).toBe("skip");
    expect(headField("GST %")).toBe("gst");
    expect(headField("Tax %")).toBe("gst");
    expect(headField("Tax")).toBe("skip");
    expect(headField("सामान का नाम")).toBe("name");
    expect(headField("मात्रा")).toBe("qty");
    expect(headField("Loc")).toBeNull();
  });

  it("places every column of the template it offers, and asks nothing", () => {
    const tpl = templateSheet();
    const grid = [tpl.header.map(String), ...tpl.rows.map((r) => r.map((c) => (c === null ? "" : String(c))))];
    const m = mapColumns(grid);
    expect(m.ask).toEqual([]);
    expect(m.fields).toEqual({ name: 0, unit: 1, qty: 2, rate: 3, gst: 4, category: 5, code: 6, batchNo: 7, expiry: 8 });
    expect(linesFromGrid(grid, m)[1]).toMatchObject({ name: "Examination gloves (box of 100)", qty: 36, ratePaise: 21_000, gstRateBps: 1_200, category: "PCC", batchNo: "GL2411", expiry: "11/2027" });
  });

  it("finds the headings below a title line, and leaves out totals and empty names", () => {
    const grid = [["GENERAL STORE — CLOSING STOCK 31.03.2026"], ["Sr No", "Description", "Unit", "Closing Stock", "Value"], ["1", "Phenyl 5 L can", "can", "1,200", "4080"], ["", "", "", "", ""], ["", "Total", "", "1200", "4080"]];
    const m = mapColumns(grid);
    expect(m.headerRow).toBe(1);
    expect(m.fields).toMatchObject({ name: 1, unit: 2, qty: 3 });
    expect(m.ask).toEqual([]);
    expect(linesFromGrid(grid, m)).toEqual([expect.objectContaining({ name: "Phenyl 5 L can", qty: 1200 })]);
  });

  it("starts a line unticked only when it could not be read or repeats another", () => {
    expect(tickedByDefault(stateOf({ match: { kind: "unreadable" }, sameAs: null, legible: "unreadable" }))).toBe(false);
    expect(tickedByDefault(stateOf({ match: { kind: "unreadable" }, sameAs: null, legible: "clear" }))).toBe(false);
    const n = { kind: "new" as const, suggest: { code: "X", name: "X", class: "consumable", category: "GEN", trackMode: "shelf" as const, unit: "piece" } };
    expect(stateOf({ match: n, sameAs: "l1", legible: "clear" })).toBe("repeat");
    expect(tickedByDefault(stateOf({ match: n, sameAs: null, legible: "clear" }))).toBe(true);
  });
});
