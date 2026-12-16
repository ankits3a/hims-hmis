import { eq, inArray } from "drizzle-orm";
import { itemCategories, items, vendors } from "../../kernel/db/schema";
import { withTx } from "../../kernel/db/client";
import { acceptSupplierBill, billDraftFromGrn, cancelSupplierBill, createSupplierBill, getSupplierBill, matchSupplierBill } from "../materials";
import { draftedBillOf } from "./bill-read";
import { openHoldKinds } from "./holds";
import { billDraftFromSes } from "./service-entries";
import { proposeCredit, signedTaxTable } from "./tax-on-bill";
import type { Actor, WireGstCreditRule, WirePayBookDraft, WirePayBooked } from "@hmis/contracts";
import type { BillLineInput } from "../materials";
import type { Db } from "../../kernel/db/client";

/**
 * STORES S6a (#1116, flow step 2) — "Book bill" from the desk: the accounts officer types only what is on the paper (the
 * supplier's number and date; a line's quantity or rate when the paper differs). Everything else is the prefill from the
 * GRN (materials `billDraftFromGrn`) or the SES (`billDraftFromSes`). The bill is entered, matched, and booked when it
 * matches; a difference stays "Difference" for the materials head (materials `acceptBillDifference`, unchanged).
 *
 * S6b (#1116, decision 4): per Stores or service line HMIS proposes the GST credit mark (the signed table's, else "Not
 * available") and reverse charge; the officer confirms or changes them and types the IRN when the paper carries one.
 */
async function proposals(db: Db, vendorId: string, itemIds: readonly string[], ses: boolean): Promise<{
  marks: Map<string, { storesLine: boolean; gstCredit: WirePayBookDraft["lines"][number]["gstCredit"]; reverseCharge: boolean }>; einvoiceApplicable: boolean; tdsChecked: boolean;
}> {
  const [v] = await db.select({ gstin: vendors.gstin, einvoice: vendors.einvoiceApplicable }).from(vendors).where(eq(vendors.id, vendorId));
  const rows = itemIds.length === 0 ? [] : await db.select({ id: items.id, klass: items.class, trackMode: items.trackMode, catCode: itemCategories.code, catParent: itemCategories.parentId })
    .from(items).leftJoin(itemCategories, eq(itemCategories.id, items.categoryId)).where(inArray(items.id, [...itemIds]));
  const parents = [...new Set(rows.map((r) => r.catParent).filter((x): x is string => x !== null))];
  const tops = new Map(parents.length === 0 ? [] : (await db.select({ id: itemCategories.id, code: itemCategories.code }).from(itemCategories).where(inArray(itemCategories.id, parents))).map((c) => [c.id, c.code] as const));
  const table = await signedTaxTable(db, "gst_credit");
  const marks = new Map(rows.map((r) => {
    const storesLine = ses || (r.trackMode !== null && r.klass !== "drug");
    const p = storesLine ? proposeCredit(table?.rules as WireGstCreditRule[] | null, { catCode: r.catCode, topCode: r.catParent === null ? r.catCode : tops.get(r.catParent) ?? r.catCode }, (v?.gstin ?? null) !== null) : null;
    return [r.id, { storesLine, gstCredit: p?.credit ?? null, reverseCharge: p?.reverseCharge ?? false }] as const;
  }));
  return { marks, einvoiceApplicable: v?.einvoice === true, tdsChecked: (await signedTaxTable(db, "tds")) !== null };
}

type DeskDraft = {
  vendorId: string; vendorName: string; poNo: string | null; vendorBillNo: string; billDate: string; interState: boolean; expectedTotalPaise: number;
  lines: { itemId: string; itemName: string; uom: string; qtyPacks: number; ratePaise: number; gstRateBps: number; taxablePaise?: number }[];
  /** #1166: the draft bill made from the delivery's photo; booking replaces it with the officer's own bill. */
  billId?: string;
} & ({ grnNo: string } | { sesNo: string });

/**
 * The prefill: materials' from the GRN (or the SES's) — or, #1166 (decision 0110), when the delivery's bill was drafted
 * from its photo at post, that draft's own number, date, lines and rates.
 */
async function deskDraft(db: Db, actor: Actor, kind: "grn" | "ses", id: string): Promise<DeskDraft> {
  const drafted = kind === "grn" ? await draftedBillOf(db, id) : null;
  if (drafted === null) return kind === "grn" ? billDraftFromGrn(db, actor, id) : billDraftFromSes(db, actor, id);
  const b = await getSupplierBill(db, actor, drafted);
  return {
    billId: b.id, vendorId: b.vendorId, vendorName: b.vendorName, poNo: b.poNo, vendorBillNo: b.vendorBillNo, billDate: b.billDate, interState: b.interState,
    expectedTotalPaise: b.expectedTotalPaise, grnNo: b.lines[0]?.grnNo ?? "",
    lines: b.lines.map((l) => ({ itemId: l.itemId, itemName: l.itemName, uom: l.uom, qtyPacks: l.qtyPacks, ratePaise: l.ratePaise, gstRateBps: l.gstRateBps })),
  };
}

export async function bookDraft(db: Db, actor: Actor, kind: "grn" | "ses", id: string): Promise<WirePayBookDraft> {
  const d = await deskDraft(db, actor, kind, id);
  const p = await proposals(db, d.vendorId, d.lines.map((l) => l.itemId), kind === "ses");
  const no = "grnNo" in d ? d.grnNo : d.sesNo;
  return {
    kind, id, no, vendorId: d.vendorId, vendorName: d.vendorName, poNo: d.poNo, vendorBillNo: d.vendorBillNo, billDate: d.billDate,
    lines: d.lines.map((l) => ({
      itemId: l.itemId, itemName: l.itemName, uom: l.uom, qtyPacks: l.qtyPacks, ratePaise: l.ratePaise, gstRateBps: l.gstRateBps,
      ...(p.marks.get(l.itemId) ?? { storesLine: false, gstCredit: null, reverseCharge: false }),
    })),
    expectedTotalPaise: d.expectedTotalPaise, einvoiceApplicable: p.einvoiceApplicable, tdsChecked: p.tdsChecked,
  };
}

export async function bookFromDesk(
  db: Db, actor: Actor,
  input: {
    kind: "grn" | "ses"; id: string; vendorBillNo: string; billDate: string; irn?: string | null;
    lines?: { itemId: string; qtyPacks: number; ratePaise: number; gstCredit?: BillLineInput["gstCredit"]; reverseCharge?: boolean | null }[];
  },
  now: Date = new Date(),
): Promise<WirePayBooked> {
  const draft = await deskDraft(db, actor, input.kind, input.id);
  const p = await proposals(db, draft.vendorId, draft.lines.map((l) => l.itemId), input.kind === "ses");
  const typed = new Map((input.lines ?? []).map((l) => [l.itemId, l] as const));
  const lines: BillLineInput[] = draft.lines.map((l) => {
    const t = typed.get(l.itemId);
    const m = p.marks.get(l.itemId);
    const marks = m?.storesLine === true
      ? { gstCredit: t?.gstCredit ?? m.gstCredit, ...((t?.reverseCharge ?? m.reverseCharge) ? { reverseCharge: true } : {}) }
      : {};
    const qtyPacks = t?.qtyPacks ?? l.qtyPacks;
    const ratePaise = t?.ratePaise ?? l.ratePaise;
    // #1053 — the draft's exact value (an invoice typed with GST in the rate) stands while the line is as drafted.
    const drafted = "taxablePaise" in l ? l.taxablePaise : undefined;
    const exact = drafted !== undefined && qtyPacks === l.qtyPacks && ratePaise === l.ratePaise ? { taxablePaise: drafted } : {};
    return {
      ...(input.kind === "grn" ? { grnId: input.id } : { sesId: input.id }), itemId: l.itemId, uom: l.uom,
      qtyPacks, ratePaise, gstRateBps: l.gstRateBps, ...exact, ...marks,
    };
  });
  const header = {
    vendorBillNo: input.vendorBillNo, billDate: input.billDate, interState: draft.interState, lines,
    ...(input.irn === undefined || input.irn === null ? {} : { irn: input.irn }),
  };
  // #1166 (decision 0110): the photo's draft was made in the poster's name. The bill the officer books is THEIR bill
  // (its booker is who booked it: the hold-release rule "never the booker", ruling 0101 Q6): the draft is cancelled and
  // the confirmed bill entered by the officer, in one transaction (materials' acts nest as savepoints), so a refused
  // entry leaves the draft as it was.
  const photoDraft = draft.billId;
  const b = photoDraft === undefined
    ? await createSupplierBill(db, actor, { vendorId: draft.vendorId, ...header }, { now })
    : await withTx(db, async (tx) => {
      await cancelSupplierBill(tx as unknown as Db, actor, photoDraft, `replaced by the bill booked from it at ${"grnNo" in draft ? draft.grnNo : ""}`, now);
      return createSupplierBill(tx as unknown as Db, actor, { vendorId: draft.vendorId, ...header }, { now });
    });
  const m = await matchSupplierBill(db, actor, b.id, now);
  const done = m.status === "matched" ? await acceptSupplierBill(db, actor, b.id, now) : m;
  const kinds = await openHoldKinds(db, done.id, now);
  const status = kinds.length > 0 ? "on_hold" : done.status === "held_for_match" ? "difference" : done.status === "draft" ? "booked" : done.status === "matched" ? "matched" : "accepted";
  return { billId: done.id, billNo: done.billNo, status, totalPaise: done.totalPaise, holds: kinds };
}
