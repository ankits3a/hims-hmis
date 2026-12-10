import type { StoresTrackMode, WireStoresCategory, WireStoresItem } from "@hmis/contracts";

/**
 * #1154 (R8) — SETUP'S ARITHMETIC, pure: the tabs, the Items chips, what a row's "usual" reads, and Usual stock's table
 * (which rows changed, which are not yet whole). NOTHING here is a rule: the server judges every save (a usual stock is
 * `0 ≤ min ≤ reorder < max`, `invalid_stock_level`; a Stores item's group and how it is kept, `track_mode_required`).
 * The checks below only say, before Save, what the server would refuse.
 */

/** The `?tab=` keys stay the R1 ones, so Today's setup card and Stock's links still land (`?tab=par`, `?tab=shelves`). */
export const SETUP_TABS = ["items", "categories", "stores", "shelves", "par", "requests"] as const;
export type SetupTab = (typeof SETUP_TABS)[number];
export const isSetupTab = (v: string | undefined): v is SetupTab => v !== undefined && (SETUP_TABS as readonly string[]).includes(v);

export const ITEM_CHIPS = ["all", "noUsual", "dupes", "shelf", "expensed", "durable"] as const;
export type ItemChip = (typeof ITEM_CHIPS)[number];
/** The two chips that mean "look at me" — gold while their count is above zero. */
export const GOLD_CHIPS: ReadonlySet<ItemChip> = new Set(["noUsual", "dupes"]);

/** The three ways an item is kept, in the board's order; `tagged` (medical equipment, unit by unit) only shows when it applies. */
export const KEPT: readonly StoresTrackMode[] = ["shelf", "expensed", "durable"];

export type Levels = { minBase: number; reorderBase: number; maxBase: number };
/** `null`: the stock read was refused or failed, so whether an item has usual stock is not known. */
export type UsualMap = ReadonlyMap<string, Levels> | null;

const fold = (s: string): string => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/\s+/g, " ").trim();

/** Name, code or any other name, by substring (the old Items tab's rule; "peeli" finds the yellow bag). */
export function itemMatches(i: Pick<WireStoresItem, "name" | "code" | "searchAliases">, query: string): boolean {
  const q = fold(query);
  if (q === "") return true;
  return fold(i.name).includes(q) || i.code.toLowerCase().includes(q) || i.searchAliases.some((a) => fold(a).includes(q));
}

/** Kept as counted stock: the only items the board marks as owing a usual stock ("—"); the rest read "·" (not asked). */
export const owesUsual = (i: Pick<WireStoresItem, "trackMode">): boolean => i.trackMode === "shelf";

export function inItemChip(chip: ItemChip, i: WireStoresItem, usual: UsualMap, dupes: ReadonlySet<string>): boolean {
  switch (chip) {
    case "all": return true;
    case "noUsual": return usual !== null && owesUsual(i) && !usual.has(i.id);
    case "dupes": return dupes.has(i.id);
    case "shelf": return i.trackMode === "shelf";
    case "expensed": return i.trackMode === "expensed";
    case "durable": return i.trackMode === "durable" || i.trackMode === "tagged";
  }
}

/** The row's USUAL cell: "150–400" (order when below – fill up to, as Stock reads it), "—" not set, "·" not asked of it. */
export function usualCell(i: Pick<WireStoresItem, "id" | "trackMode">, usual: UsualMap): string {
  if (!owesUsual(i)) return "·";
  if (usual === null) return "";
  const u = usual.get(i.id);
  return u === undefined ? "—" : `${String(u.reorderBase)}–${String(u.maxBase)}`;
}

/** "phenyl can; floor cleaner" ⇄ ["phenyl can", "floor cleaner"]. */
export const aliasesText = (a: readonly string[]): string => a.join("; ");
export function parseAliases(s: string): string[] {
  return [...new Set(s.split(/[;\n]/).map((x) => x.trim().replace(/\s+/g, " ")).filter((x) => x !== ""))];
}

/**
 * A type (`class`) for a new item when nobody chose one: what the matcher suggested, else read off how it is kept and its
 * group (the bulk reader's own rule, `doc-reader.ts` `suggestFor`). Shown and changeable in the drawer; the server judges.
 */
export function classFor(trackMode: StoresTrackMode, groupCode: string | null): string {
  if (trackMode === "tagged" || trackMode === "durable") return groupCode === "LIN" ? "linen" : "asset";
  if (groupCode === "STN") return "stationery";
  if (groupCode === "GAS") return "gas";
  return "consumable";
}

/** A group's own code, or its parent's, is medical equipment's: those items are tagged unit by unit (S4, decision 1). */
export function isEquipmentGroup(cats: readonly WireStoresCategory[], categoryId: string): boolean {
  const c = cats.find((x) => x.id === categoryId);
  if (c === undefined) return false;
  if (c.code === "MEQ") return true;
  return c.parentId !== null && cats.find((x) => x.id === c.parentId)?.code === "MEQ";
}

/** Groups as a tree: each top-level group (by name), then its children (by name). Orphans go last. */
export function groupTree(cats: readonly WireStoresCategory[]): { cat: WireStoresCategory; child: boolean }[] {
  const byName = (a: WireStoresCategory, b: WireStoresCategory): number => a.name.localeCompare(b.name);
  const tops = cats.filter((c) => c.parentId === null).sort(byName);
  const out: { cat: WireStoresCategory; child: boolean }[] = [];
  const seen = new Set<string>();
  for (const top of tops) {
    out.push({ cat: top, child: false });
    seen.add(top.id);
    for (const c of cats.filter((x) => x.parentId === top.id).sort(byName)) { out.push({ cat: c, child: true }); seen.add(c.id); }
  }
  for (const c of cats.filter((x) => !seen.has(x.id)).sort(byName)) out.push({ cat: c, child: true });
  return out;
}

/* ═══ Usual stock: one table per shelf ═══ */

export type UsualLine = { itemId: string; code: string; name: string; unit: string; was: Levels | null; min: string; reorder: string; max: string };
export type UsualState = "same" | "changed" | "bad";

const whole = (s: string): number | null => (/^\d+$/.test(s.trim()) ? Number(s.trim()) : null);

/** The three numbers as the server would take them, or null while one is missing or they are out of order. */
export function levelsOf(l: Pick<UsualLine, "min" | "reorder" | "max">): Levels | null {
  const minBase = whole(l.min);
  const reorderBase = whole(l.reorder);
  const maxBase = whole(l.max);
  if (minBase === null || reorderBase === null || maxBase === null) return null;
  if (minBase > reorderBase || reorderBase >= maxBase) return null;
  return { minBase, reorderBase, maxBase };
}

export function lineState(l: UsualLine): UsualState {
  const now = levelsOf(l);
  if (now === null) return "bad";
  if (l.was !== null && now.minBase === l.was.minBase && now.reorderBase === l.was.reorderBase && now.maxBase === l.was.maxBase) return "same";
  return "changed";
}

export const lineFrom = (i: { itemId: string; code: string; name: string; unit: string }, was: Levels | null): UsualLine => ({
  ...i, was, min: was === null ? "" : String(was.minBase), reorder: was === null ? "" : String(was.reorderBase), max: was === null ? "" : String(was.maxBase),
});

/** A shelf's code from its department and floor ("MED4B" + "F4" → "MED4B-F4"), the seed's own shape. A suggestion. */
export function shelfCode(deptCode: string | null | undefined, floorCode: string | null | undefined): string {
  return [deptCode, floorCode].filter((x): x is string => typeof x === "string" && x !== "").join("-").toUpperCase().slice(0, 40);
}
