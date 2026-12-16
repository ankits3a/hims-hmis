import type { WireBillRead, WireBulkBox, WireDocLine } from "@hmis/contracts";

/**
 * #1166 (decision 0110) — "FILL FROM THE BILL" ON RECEIVE GOODS, the pure half: how a reading of the supplier's bill
 * fills the delivery's lines. Item, billed quantity, rate, batch and expiry come from the bill; THE COUNT NEVER DOES
 * (owner, 2026-12-11): `counted` is left exactly as the storekeeper typed it. A line the reader matched to an item joins
 * (or becomes) that item's line; a line it could not tie to an item waits as a "loose" line until a person picks the
 * item or removes it.
 */

/** Green: matched; gold: check the item (a near spelling, an unsure read) or pick it (no item yet); red: could not read. */
export type BillTone = "ok" | "check" | "pick" | "bad";
export type BillRef = { lineId: string; tone: BillTone; text: string; row: number; sourceId: string; box: WireBulkBox | null };

/** The fields of a delivery line the bill fills (the screen's `Line` carries these). */
export type BillFilled = {
  itemId: string; billed: number | null; bill: BillRef | null; rate: string; batch: string; expiry: string; counted: string;
};
/** A billed line the reader tied to an item (matched, or a near spelling). */
export type ItemBillLine = WireDocLine & { match: Extract<WireDocLine["match"], { kind: "matched" } | { kind: "likely" }> };
export type LooseLine = { ref: BillRef; qty: number | null; unit: string | null; ratePaise: number | null; batchNo: string | null; expiry: string | null };

export function toneOf(l: Pick<WireDocLine, "match" | "confidence">): BillTone {
  if (l.match.kind === "unreadable") return "bad";
  if (l.match.kind === "new") return "pick";
  if (l.match.kind === "likely" || l.confidence !== "high") return "check";
  return "ok";
}

export const refOf = (l: WireDocLine): BillRef => ({
  lineId: l.id, tone: toneOf(l), text: l.name ?? "", row: l.row, sourceId: l.sourceId, box: l.box,
});

/** "03/2028", "3-28", "03.2028" → the form's "MM-YYYY"; anything else as written. */
export function expiryLabel(raw: string | null): string {
  if (raw === null) return "";
  const m = raw.trim().match(/^(\d{1,2})[-/. ](\d{2}|\d{4})$/);
  if (m === null) return raw.trim();
  const y = m[2]!.length === 2 ? `20${m[2]!}` : m[2]!;
  return `${m[1]!.padStart(2, "0")}-${y}`;
}

const rupees = (paise: number): string => (paise / 100).toFixed(2);

/**
 * The delivery's lines after a reading: every earlier bill fact is cleared first (a reading read again replaces the
 * last), then each billed line fills its item's line — made with `make` when the form has none. Repeats of one item add
 * up. `counted` is never touched.
 */
export function fillFromBill<L extends BillFilled>(
  lines: readonly L[], read: Pick<WireBillRead, "lines">, make: (l: ItemBillLine) => L,
): { lines: L[]; loose: LooseLine[] } {
  const out: L[] = lines.map((l) => (l.bill === null && l.billed === null ? l : { ...l, billed: null, bill: null }));
  const loose: LooseLine[] = [];
  for (const b of read.lines) {
    if (b.match.kind !== "matched" && b.match.kind !== "likely") {
      loose.push({ ref: refOf(b), qty: b.qty, unit: b.unit, ratePaise: b.ratePaise, batchNo: b.batchNo, expiry: b.expiry });
      continue;
    }
    const itemId = b.match.itemId;
    const at = out.findIndex((l) => l.itemId === itemId);
    if (at < 0) {
      out.push(withBill(make(b as ItemBillLine), b));
      continue;
    }
    const cur = out[at]!;
    out[at] = cur.bill === null ? withBill(cur, b) : { ...cur, billed: (cur.billed ?? 0) + (b.qty ?? 0) };
  }
  return { lines: out, loose };
}

function withBill<L extends BillFilled>(l: L, b: WireDocLine): L {
  return {
    ...l, billed: b.qty, bill: refOf(b),
    rate: b.ratePaise === null ? l.rate : rupees(b.ratePaise),
    batch: b.batchNo ?? l.batch,
    expiry: b.expiry === null ? l.expiry : expiryLabel(b.expiry),
  };
}

/** "Same as bill" / "All match the bill": counted = billed, only on lines the bill named a quantity for. */
export function sameAsBill<L extends BillFilled>(l: L): L {
  return l.billed === null ? l : { ...l, counted: String(l.billed) };
}
