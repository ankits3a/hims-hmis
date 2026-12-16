/**
 * #1164 (decision 0106 Q5) — ANY SHEET: WHICH COLUMN IS WHICH, PLACED BY RULES, ASKED ONLY WHEN THEY CANNOT TELL.
 *
 * Shared by every caller that turns a store's spreadsheet into lines — the bulk-add screen today, the GRN's "fill from
 * the supplier's sheet" next — on the web (the sheet is read in the browser) and on the server (`stores/doc-reader.ts`
 * `sheetGridToDocLines`). Pure: no model, no network, no zod.
 *
 * A sheet's headings are matched against the words stores and suppliers write ("Particulars", "UOM", "Bal.", "Closing
 * stock", "GST %", "मात्रा"…); a column whose heading says nothing is placed by its VALUES (long text is the item, unit
 * words the unit, whole numbers the quantity, amounts the rate, dates the expiry). Serial numbers, totals and amounts are
 * known and skipped. What is left — a column with data that could be two things, or nothing we keep — is asked about.
 */
export const STORES_SHEET_FIELDS = ["name", "unit", "qty", "rate", "gst", "code", "category", "batchNo", "expiry"] as const;
export type StoresSheetField = (typeof STORES_SHEET_FIELDS)[number];
export type StoresSheetGrid = string[][];
export type StoresSheetMap = {
  /** The row holding the headings, or -1 when the sheet starts with data. */
  headerRow: number;
  fields: Partial<Record<StoresSheetField, number>>;
  /** Columns with data that could not be placed: the person is asked about exactly these. */
  ask: number[];
  /** Columns known and left out (serial, amount, total, empty). */
  skipped: number[];
};
export type StoresSheetLine = {
  name: string; unit: string | null; qty: number | null; ratePaise: number | null; gstRateBps: number | null;
  code: string | null; category: string | null; batchNo: string | null; expiry: string | null;
};

const norm = (s: string): string => s.toLowerCase().replace(/[^a-z0-9ऀ-ॿ]+/g, " ").trim();

const HEADS: Readonly<Record<StoresSheetField | "skip", readonly string[]>> = {
  name: ["item", "items", "item name", "item names", "item description", "name", "name of item", "name of the item", "particulars", "particular",
    "description", "desc", "product", "product name", "material", "material name", "article", "articles", "details", "goods", "commodity",
    "description of goods", "सामान", "नाम", "वस्तु", "विवरण", "सामग्री", "सामान का नाम"],
  unit: ["unit", "units", "uom", "u o m", "unit of measure", "measure", "pack", "packing", "इकाई"],
  qty: ["qty", "qnty", "qty in hand", "quantity", "bal", "balance", "closing", "closing stock", "closing balance", "closing qty", "stock",
    "in stock", "on hand", "stock in hand", "count", "physical", "physical stock", "opening", "opening stock", "opening qty", "billed qty",
    "supplied qty", "मात्रा", "संख्या", "शेष", "स्टॉक"],
  rate: ["rate", "price", "unit price", "unit rate", "cost", "unit cost", "purchase rate", "rate rs", "rate inr", "दर", "मूल्य"],
  gst: ["gst", "gst %", "gst rate", "gst percent", "igst", "igst %", "tax %", "tax rate", "जीएसटी"],
  code: ["code", "item code", "sku", "part no", "part number", "कोड"],
  category: ["category", "group", "cat", "item group", "head", "category code", "श्रेणी"],
  batchNo: ["batch", "batch no", "batch number", "lot", "lot no"],
  expiry: ["expiry", "exp", "exp date", "expiry date", "expires", "best before", "use before"],
  skip: ["s no", "sno", "sl", "sl no", "slno", "sr", "sr no", "srno", "serial", "serial no", "no", "s n", "amount", "amt", "total", "value",
    "total value", "total amount", "taxable value", "tax", "tax amount", "gst amount", "cgst", "sgst", "hsn", "hsn code", "hsn sac", "remarks", "remark",
    "sign", "signature", "date", "क्रम", "क्रमांक", "राशि", "कुल"],
};

/** The field a heading names, `skip` for one known and left out, or null when the words say nothing. */
export function storesSheetHeadField(heading: string): StoresSheetField | "skip" | null {
  const n = norm(heading.replace(/%/g, " %"));
  const bare = norm(heading);
  if (bare === "") return null;
  // "Tax %" is a rate; "Tax" alone is an amount column.
  if (heading.includes("%") && /^(tax|gst|igst)( rate)?$/.test(bare)) return "gst";
  const all = [...STORES_SHEET_FIELDS, "skip"] as const;
  // Whole headings first ("Item code" is a code, not an item), then a heading that starts with one ("Qty in store").
  return all.find((f) => HEADS[f].includes(n) || HEADS[f].includes(bare))
    ?? all.find((f) => HEADS[f].some((p) => p.length > 2 && bare.startsWith(`${p} `)))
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
function headerRowOf(grid: StoresSheetGrid): number {
  for (let r = 0; r < Math.min(10, grid.length); r++) {
    const named = (grid[r] ?? []).filter((h) => { const f = storesSheetHeadField(h); return f !== null && f !== "skip"; }).length;
    if (named >= 2) return r;
  }
  const first = grid[0] ?? [];
  if (first.length === 0) return -1;
  const numericBelow = (i: number): boolean => grid.slice(1, 30).some((row) => isNum(cell(row, i)));
  const looksLikeHeadings = first.every((h) => !isNum(h.trim())) && first.some((_, i) => numericBelow(i) || storesSheetHeadField(first[i]!) !== null);
  return looksLikeHeadings ? 0 : -1;
}

export function storesSheetMap(grid: StoresSheetGrid): StoresSheetMap {
  const headerRow = headerRowOf(grid);
  const heads = headerRow < 0 ? [] : grid[headerRow] ?? [];
  const data = grid.slice(headerRow + 1);
  const width = Math.max(heads.length, ...data.slice(0, 60).map((r) => r.length), 0);
  const fields: Partial<Record<StoresSheetField, number>> = {};
  const skipped: number[] = [];
  const open: number[] = [];
  for (let i = 0; i < width; i++) {
    const f = storesSheetHeadField(heads[i] ?? "");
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
  const placeBy = (field: StoresSheetField, kind: Kind, pick?: (cols: number[]) => number | null): void => {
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
/** "₹ 1,450.00" → 145000 paise; null for anything that is not a plain amount. */
export function storesPaiseOf(v: string | null): number | null {
  if (v === null) return null;
  const s = v.replace(/,|\s/g, "").replace(/^(rs\.?|inr|₹)/i, "").replace(/\/-$/, "");
  return /^\d{1,8}(\.\d{1,2})?$/.test(s) ? Math.round(Number(s) * 100) : null;
}
/** "12", "12%", "12.0 %", "6+6" (CGST + SGST) → basis points, 0–28 %; null otherwise. */
export function storesGstBpsOf(v: string | null): number | null {
  if (v === null) return null;
  const s = v.replace(/\s|%/g, "");
  const parts = s.split("+");
  if (parts.length > 2 || parts.some((p) => !/^\d{1,2}(\.\d{1,2})?$/.test(p))) return null;
  const bps = Math.round(parts.reduce((n, p) => n + Number(p), 0) * 100);
  return bps <= 2_800 ? bps : null;
}

/** The sheet's rows as lines, by the map. A row with no item name is left out, and so is a totals row. */
export function storesSheetLines(grid: StoresSheetGrid, m: StoresSheetMap): StoresSheetLine[] {
  const at = (row: readonly string[], f: StoresSheetField): string => (m.fields[f] === undefined ? "" : cell(row, m.fields[f]));
  const opt = (s: string): string | null => (s === "" ? null : s);
  if (m.fields.name === undefined) return [];
  return grid.slice(m.headerRow + 1).flatMap((row): StoresSheetLine[] => {
    const name = at(row, "name").replace(/\s+/g, " ");
    if (name === "" || TOTAL_ROW.test(name)) return [];
    return [{
      name: name.slice(0, 160), unit: opt(at(row, "unit").slice(0, 20)), qty: wholeOf(at(row, "qty")), ratePaise: storesPaiseOf(opt(at(row, "rate"))),
      gstRateBps: storesGstBpsOf(opt(at(row, "gst"))), code: opt(at(row, "code").slice(0, 40)), category: opt(at(row, "category").slice(0, 20)),
      batchNo: opt(at(row, "batchNo").slice(0, 40)), expiry: opt(at(row, "expiry").slice(0, 20)),
    }];
  });
}

/** Heading → field, as sent to the server with the lines (it shows them back; it never interprets them). */
export function storesSheetColumnNames(grid: StoresSheetGrid, m: StoresSheetMap): Record<string, string> {
  const heads = m.headerRow < 0 ? [] : grid[m.headerRow] ?? [];
  const out: Record<string, string> = {};
  for (const f of STORES_SHEET_FIELDS) if (m.fields[f] !== undefined) out[f] = (heads[m.fields[f]] ?? "").slice(0, 80) || `#${String(m.fields[f] + 1)}`;
  return out;
}
