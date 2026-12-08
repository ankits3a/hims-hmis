import type { Grid } from "../lib/sheet-read";
import type { XlsxSheet } from "../lib/xlsx";
import type { WireBulkLine, WireBulkMatch } from "@hmis/contracts";

/**
 * #1164 (decision 0106 Q5) — ANY SHEET: WHICH COLUMN IS WHICH, PLACED BY THE AGENT, ASKED ONLY WHEN IT CANNOT TELL.
 *
 * Deterministic, in the browser, no model: a sheet's headings are matched against the words stores write ("Particulars",
 * "UOM", "Bal.", "Closing stock", "मात्रा"…); a column whose heading says nothing is placed by its VALUES (long text is
 * the item, unit words are the unit, whole numbers the quantity, amounts the rate, dates the expiry). Serial numbers,
 * totals and amounts are known and skipped. What is left — a column with data that could be two things, or nothing we
 * keep — is asked about, and nothing else is.
 */
export const BULK_FIELDS = ["name", "unit", "qty", "rate", "code", "category", "batchNo", "expiry"] as const;
export type BulkField = (typeof BULK_FIELDS)[number];
export type ColumnMap = {
  /** The row holding the headings, or -1 when the sheet starts with data. */
  headerRow: number;
  fields: Partial<Record<BulkField, number>>;
  /** Columns with data the agent could not place: the person is asked about exactly these. */
  ask: number[];
  /** Columns known and left out (serial, amount, total, empty). */
  skipped: number[];
};
export type BulkSheetLine = {
  name: string; unit: string | null; qty: number | null; ratePaise: number | null;
  code: string | null; category: string | null; batchNo: string | null; expiry: string | null;
};

const norm = (s: string): string => s.toLowerCase().replace(/[^a-z0-9ऀ-ॿ]+/g, " ").trim();

const HEADS: Readonly<Record<BulkField | "skip", readonly string[]>> = {
  name: ["item", "items", "item name", "item names", "item description", "name", "name of item", "name of the item", "particulars", "particular",
    "description", "desc", "product", "product name", "material", "material name", "article", "articles", "details", "goods", "commodity",
    "सामान", "नाम", "वस्तु", "विवरण", "सामग्री", "सामान का नाम"],
  unit: ["unit", "units", "uom", "u o m", "unit of measure", "measure", "pack", "packing", "इकाई"],
  qty: ["qty", "qnty", "qty in hand", "quantity", "bal", "balance", "closing", "closing stock", "closing balance", "closing qty", "stock",
    "in stock", "on hand", "stock in hand", "count", "physical", "physical stock", "opening", "opening stock", "opening qty", "मात्रा", "संख्या", "शेष", "स्टॉक"],
  rate: ["rate", "price", "unit price", "unit rate", "cost", "unit cost", "purchase rate", "rate rs", "rate inr", "दर", "मूल्य"],
  code: ["code", "item code", "sku", "part no", "part number", "कोड"],
  category: ["category", "group", "cat", "item group", "head", "category code", "श्रेणी"],
  batchNo: ["batch", "batch no", "batch number", "lot", "lot no"],
  expiry: ["expiry", "exp", "exp date", "expiry date", "expires", "best before", "use before"],
  skip: ["s no", "sno", "sl", "sl no", "slno", "sr", "sr no", "srno", "serial", "serial no", "no", "s n", "amount", "amt", "total", "value",
    "total value", "total amount", "gst", "tax", "hsn", "hsn code", "remarks", "remark", "sign", "signature", "date", "क्रम", "क्रमांक", "राशि", "कुल"],
};

/** The field a heading names, `skip` for one known and left out, or null when the words say nothing. */
export function headField(heading: string): BulkField | "skip" | null {
  const n = norm(heading);
  if (n === "") return null;
  const all = [...BULK_FIELDS, "skip"] as const;
  // Whole headings first ("Item code" is a code, not an item), then a heading that starts with one ("Qty in store").
  return all.find((f) => HEADS[f].includes(n))
    ?? all.find((f) => HEADS[f].some((p) => p.length > 2 && n.startsWith(`${p} `)))
    ?? null;
}

const UNIT_WORDS = new Set([
  "pcs", "pc", "piece", "pieces", "nos", "no", "each", "ea", "box", "boxes", "pkt", "pkts", "packet", "packets", "pack", "kg", "kgs", "g", "gm",
  "gms", "gram", "l", "lt", "ltr", "ltrs", "litre", "liter", "ml", "m", "mtr", "meter", "metre", "roll", "rolls", "ream", "reams", "pair",
  "pairs", "set", "sets", "bottle", "bottles", "btl", "can", "cans", "bag", "bags", "dozen", "doz", "tube", "tubes", "strip", "strips",
  "bundle", "bundles", "carton", "ctn", "jar", "tin", "pouch", "sheet", "coil", "unit", "units",
]);
const isInt = (v: string): boolean => /^\d{1,8}$/.test(v.replace(/,/g, ""));
const isNum = (v: string): boolean => /^\d{1,8}(\.\d+)?$/.test(v.replace(/,|^₹|^rs\.?\s*/gi, ""));
const isDate = (v: string): boolean => /^\d{1,2}[-/.]\d{1,2}([-/.]\d{2,4})?$/.test(v) || /^\d{4}-\d{2}(-\d{2})?$/.test(v) || /^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[-/ ']?\d{2,4}$/i.test(v);
const isUnit = (v: string): boolean => UNIT_WORDS.has(v.toLowerCase().replace(/\.$/, ""));
const isText = (v: string): boolean => (v.match(/[a-zऀ-ॿ]/gi) ?? []).length >= 3;

type Kind = "empty" | "serial" | "unit" | "int" | "decimal" | "date" | "text" | "other";
function kindOf(values: readonly string[]): { kind: Kind; avgLen: number } {
  const v = values.filter((x) => x !== "");
  if (v.length === 0) return { kind: "empty", avgLen: 0 };
  const share = (f: (x: string) => boolean): number => v.filter(f).length / v.length;
  const avgLen = v.reduce((n, x) => n + x.length, 0) / v.length;
  if (share(isInt) === 1 && v.length >= 3 && v.every((x, i) => Number(x) === Number(v[0]) + i)) return { kind: "serial", avgLen };
  if (share(isUnit) >= 0.6) return { kind: "unit", avgLen };
  if (share(isInt) >= 0.8) return { kind: "int", avgLen };
  if (share(isNum) >= 0.8) return { kind: "decimal", avgLen };
  if (share(isDate) >= 0.6) return { kind: "date", avgLen };
  if (share(isText) >= 0.6) return { kind: "text", avgLen };
  return { kind: "other", avgLen };
}

const cell = (row: readonly string[] | undefined, i: number): string => (row?.[i] ?? "").trim();

/** The row of headings: the first of the top ten in which two headings name fields; else row 0 if it reads as headings. */
function headerRowOf(grid: Grid): number {
  for (let r = 0; r < Math.min(10, grid.length); r++) {
    const named = (grid[r] ?? []).filter((h) => { const f = headField(h); return f !== null && f !== "skip"; }).length;
    if (named >= 2) return r;
  }
  const first = grid[0] ?? [];
  if (first.length === 0) return -1;
  const numericBelow = (i: number): boolean => grid.slice(1, 30).some((row) => isNum(cell(row, i)));
  const looksLikeHeadings = first.every((h) => !isNum(h.trim())) && first.some((_, i) => numericBelow(i) || headField(first[i]!) !== null);
  return looksLikeHeadings ? 0 : -1;
}

export function mapColumns(grid: Grid): ColumnMap {
  const headerRow = headerRowOf(grid);
  const heads = headerRow < 0 ? [] : grid[headerRow] ?? [];
  const data = grid.slice(headerRow + 1);
  const width = Math.max(heads.length, ...data.slice(0, 60).map((r) => r.length), 0);
  const fields: Partial<Record<BulkField, number>> = {};
  const skipped: number[] = [];
  const open: number[] = [];
  for (let i = 0; i < width; i++) {
    const f = headField(heads[i] ?? "");
    if (f === "skip") skipped.push(i);
    else if (f !== null && fields[f] === undefined) fields[f] = i;
    else open.push(i);
  }
  // What the headings did not place, the values may: each kind to its field, when exactly one column fits it.
  const kinds = new Map(open.map((i) => [i, kindOf(data.slice(0, 60).map((r) => cell(r, i)))] as const));
  const left: number[] = [];
  for (const i of open) {
    const k = kinds.get(i)!.kind;
    if (k === "empty" || k === "serial") skipped.push(i);
    else left.push(i);
  }
  const placeBy = (field: BulkField, kind: Kind, pick?: (cols: number[]) => number | null): void => {
    if (fields[field] !== undefined) return;
    const cols = left.filter((i) => kinds.get(i)!.kind === kind);
    const chosen = cols.length === 1 ? cols[0]! : pick === undefined ? null : pick(cols);
    if (chosen === null || chosen === undefined) return;
    fields[field] = chosen;
    left.splice(left.indexOf(chosen), 1);
  };
  // Two text columns: the item is the one written out at length (half as long again as the next), else it is asked.
  placeBy("name", "text", (cols) => {
    const byLen = [...cols].sort((a, b) => kinds.get(b)!.avgLen - kinds.get(a)!.avgLen);
    return byLen.length >= 2 && kinds.get(byLen[0]!)!.avgLen >= 1.5 * kinds.get(byLen[1]!)!.avgLen ? byLen[0]! : null;
  });
  placeBy("unit", "unit");
  placeBy("qty", "int");
  if (fields.qty !== undefined) placeBy("rate", "decimal");
  placeBy("expiry", "date");
  return { headerRow, fields, ask: left.sort((a, b) => a - b), skipped: skipped.sort((a, b) => a - b) };
}

const TOTAL_ROW = /^(total|grand total|sub ?total|कुल)$/i;
const wholeOf = (v: string): number | null => (isInt(v) ? Number(v.replace(/,/g, "")) : /^\d{1,8}\.0+$/.test(v) ? Number(v.split(".")[0]) : null);
const paiseOf = (v: string): number | null => {
  const s = v.replace(/,|\s/g, "").replace(/^(rs\.?|inr|₹)/i, "");
  return /^\d{1,8}(\.\d{1,2})?$/.test(s) ? Math.round(Number(s) * 100) : null;
};

/** The sheet's rows as lines, by the map. A row with no item name is left out, and so is a totals row. */
export function linesFromGrid(grid: Grid, m: ColumnMap): BulkSheetLine[] {
  const at = (row: readonly string[], f: BulkField): string => (m.fields[f] === undefined ? "" : cell(row, m.fields[f]));
  const opt = (s: string): string | null => (s === "" ? null : s);
  if (m.fields.name === undefined) return [];
  return grid.slice(m.headerRow + 1).flatMap((row): BulkSheetLine[] => {
    const name = at(row, "name").replace(/\s+/g, " ");
    if (name === "" || TOTAL_ROW.test(name)) return [];
    return [{
      name: name.slice(0, 160), unit: opt(at(row, "unit").slice(0, 20)), qty: wholeOf(at(row, "qty")), ratePaise: paiseOf(at(row, "rate")),
      code: opt(at(row, "code").slice(0, 40)), category: opt(at(row, "category").slice(0, 20)), batchNo: opt(at(row, "batchNo").slice(0, 40)),
      expiry: opt(at(row, "expiry").slice(0, 20)),
    }];
  });
}

/** Heading → field, as sent to the server with the lines (it shows them back; it never interprets them). */
export function columnNames(grid: Grid, m: ColumnMap): Record<string, string> {
  const heads = m.headerRow < 0 ? [] : grid[m.headerRow] ?? [];
  const out: Record<string, string> = {};
  for (const f of BULK_FIELDS) if (m.fields[f] !== undefined) out[f] = (heads[m.fields[f]] ?? "").slice(0, 80) || `#${String(m.fields[f] + 1)}`;
  return out;
}

/** The template a store can fill in: the headings the agent reads best, and three example rows. */
export function templateSheet(): XlsxSheet {
  return {
    name: "Items",
    header: ["Item name", "Unit", "Quantity", "Rate (Rs)", "Category code", "Code (optional)", "Batch", "Expiry"],
    rows: [
      ["Phenyl 5 L can", "can", 12, 340, "HSK", null, null, null],
      ["Examination gloves (box of 100)", "box", 36, 210, "PCC", null, "GL2411", "11/2027"],
      ["A4 paper ream", "ream", 40, 260, "STN", null, null, null],
    ],
  };
}

/* ═══ the review table's words for a line ═══ */

export type LineState = "matched" | "likely" | "new" | "repeat" | "unreadable";
export function stateOf(l: Pick<WireBulkLine, "match" | "sameAs" | "legible">, match: WireBulkMatch = l.match): LineState {
  if (match.kind === "unreadable") return "unreadable";
  if (l.sameAs !== null) return "repeat";
  if (match.kind === "likely") return "likely";
  if (match.kind === "new") return "new";
  return l.legible === "unsure" ? "likely" : "matched";
}
/** Ticked unless the agent could not read it or it repeats an earlier line. */
export const tickedByDefault = (s: LineState): boolean => s !== "unreadable" && s !== "repeat";
/** The chip a line counts under: Matched, New or unsure, Could not read. */
export const chipOf = (s: LineState): "matched" | "unsure" | "unreadable" => (s === "matched" ? "matched" : s === "unreadable" ? "unreadable" : "unsure");
