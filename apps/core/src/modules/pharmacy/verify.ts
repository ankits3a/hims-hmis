import { and, eq } from "drizzle-orm";
import { appendEvent } from "../../kernel/events/append";
import { pharmacyDispenseLines, pharmacyDispenses } from "../../kernel/db/schema";
import { withTx } from "../../kernel/db/client";
import { advanceOrderItem } from "../../kernel/orders/advance";
import { placeOrder } from "../../kernel/orders/place";
import { transition } from "../../kernel/workflow/instances";
import { equivalentMedicines, isEquivalentMedicine, medicinesByIds, ndpsClassByMedicine } from "../formulary";
import { availableQtyByItem, findStoreByCode, listItems, releaseReservation } from "../materials";
import { getEncounter, getPrescription, runRxChecks } from "../opd";
import { OPD_PHARMACY_STORE_CODE, PHARMACY_SUBSTITUTION_ENABLED, REFUSED_FLAGS, SCHEDULED_FLAGS, istDateOf } from "./config";
import { assertStewardApprovals, prescriberUserOf } from "./antimicrobial";
import { assertControlledLinesAllowed, controlOf } from "./controlled";
import { dispenseCancelled, dispenseLineDeclined, dispenseVerified, lineResolved, substitutionRecorded } from "./events";
import { PharmacyError } from "./errors";
import { voidWaitingQrs } from "./upi-qr-store";
import { currentRegistration, requireRegisteredPharmacist } from "./pharmacists";
import { quickDeskOn } from "./settings";
import { authorisedKeysFor } from "./authorisation-reads";
import { gstCategoryMap } from "./bill";
import { lastKnownQuote, quoteItem } from "./quote";
import type { Quote } from "./quote";
import type { GstCategoryMap } from "./bill";
import { authorisationKey, refusalKey, refusalsOf, refusalsOn } from "./refusals";
import type { Refusals } from "./refusals";
import { getDispense, getDispenseRow, linesOf } from "./queue";
import { searchShelfAt } from "./retail";
import { getSaleItem } from "./sale-items";
import { refusePendingItem } from "./item-approval";
import { shelfByMedicine, shelfItemsByMedicine } from "./shelf";
import { recordDemand } from "./short-book";
import type { Actor } from "@hmis/contracts";
import type { Db, Tx } from "../../kernel/db/client";
import type { OrderKindDecl } from "../../kernel/orders/kinds";
import type { RxLine } from "../opd";
import type { DispenseRow, DispenseView } from "./queue";
import type { RxCheckOutcome } from "../opd";
import type { RetailShelfEntry } from "./retail";

export type Alternative = { medicineId: string; brandName: string; strengthLabel: string | null; form: string; itemId: string; itemCode: string; available: number };

/**
 * D6 — the generic equivalents of a line's medicine that this counter can actually sell: same salt
 * set, strength, form and route; a drug item bridged to an ACTIVE sale item; stock at the store.
 * The same equality `verifyDispense` enforces, so what the screen offers is what verify accepts.
 */
export async function alternativesFor(db: Db, dispenseId: string, lineIdx: number): Promise<Alternative[]> {
  const d = await getDispenseRow(db, dispenseId);
  const line = (await linesOf(db, dispenseId)).find((l) => l.lineIdx === lineIdx);
  if (line === undefined) throw new PharmacyError("unknown_line", `line ${String(lineIdx)} not found`);
  if (line.dispensedMedicineId === null || (line.rxLine as RxLine).noSubstitution || !PHARMACY_SUBSTITUTION_ENABLED) return [];
  /**
   * THE SHELF IS THE UNIVERSE. This used to read every medicine in the catalogue and resolve every
   * one of their compositions, then loop the result in JS. At the national catalogue's 103,383 rows
   * that read does not merely cost a heap — it THROWS `08P01` on the wire, because drizzle emits
   * one bind parameter per id and the protocol counts them in an Int16 (`kernel/db/any-of.ts`).
   * What the counter can offer was never more than what it stocks, so that is what it asks about.
   */
  const shelf = await shelfByMedicine(db);
  const candidates = await equivalentMedicines(db, line.dispensedMedicineId, { among: [...shelf.keys()] });
  // R-3 — what this counter may not dispense, it may not offer either (close review, §8.5 pass 1).
  const offered = candidates.filter((m) => m.scheduleFlag === null || !(REFUSED_FLAGS as readonly string[]).includes(m.scheduleFlag));
  if (offered.length === 0) return [];
  // Every candidate came FROM the shelf, so its entry is present by construction.
  const entries = offered.map((m) => ({ m, e: shelf.get(m.id) as NonNullable<ReturnType<typeof shelf.get>> }));
  /**
   * What the substitution dropdown PROMISES must be what the pick can deliver: a generic offered as
   * "50 available" whose fifty are expired sends the pharmacist down a path that ends in
   * `short_stock` after the substitution is already recorded. One definition, and it is now asked
   * once for the whole list rather than once per candidate.
   */
  const available = d.storeResourceId === null
    ? new Map<string, number>()
    : await availableQtyByItem(db, d.storeResourceId, entries.map((x) => x.e.item.id));
  return entries.map(({ m, e }) => ({
    medicineId: m.id, brandName: m.brandName, strengthLabel: m.strengthLabel, form: m.form,
    itemId: e.item.id, itemCode: e.item.code, available: available.get(e.item.id) ?? 0,
  }));
}

/**
 * ═══ PD-7 C3 — THE EQUIVALENTS, EACH ALREADY PUT TO THIS PATIENT'S CHECK ═══
 *
 * Every alternative is run through `runRxChecks` for THIS patient with the line swapped to it, and
 * judged by `refusalsOf` — the function `verifyDispense` refuses with — so "blocked" on the sheet is
 * exactly what the check will refuse, named by book. `not_checked` is a line the books could see
 * only in part (PD-D13: never drawn as clear).
 *
 * MEASURED: an equivalent has the same salt set by construction, so its verdict is almost always the
 * original line's. The run is still per alternative because the allergy book also matches brand
 * names, and because that sameness is `isEquivalentMedicine`'s to keep, not this function's to
 * assume. The price difference the phase doc asked for is NOT here: the bill's price is billing's
 * `min(batch MRP, ceiling, contract)`, decided at the bill, and this desk does no price arithmetic
 * (DEFERRED to C7, which can ask billing's preview).
 */
/** `about` is what the line says; `key` is the hit's identity, which a PD-9 authorisation names. */
export type AlternativeBlock = { book: "allergy" | "interaction" | "duplicate" | "drug_disease"; about: string; key: string };

/** A line's refusals as the sheet and the line say them: which book, about what. */
function blocksOf(r: Refusals): AlternativeBlock[] {
  return [
    ...r.allergy.map((x) => ({ book: "allergy" as const, about: x.substance, key: refusalKey("allergy", x) })),
    ...r.interaction.map((x) => ({ book: "interaction" as const, about: x.note, key: refusalKey("interaction", x) })),
    ...r.duplicate.map((x) => ({ book: "duplicate" as const, about: x.moiety, key: refusalKey("duplicate", x) })),
    ...r.drugDisease.map((x) => ({ book: "drug_disease" as const, about: x.icd10Title, key: refusalKey("drug_disease", x) })),
  ];
}
export type CheckedAlternative = Alternative & {
  check: { verdict: "clear" | "not_checked" | "blocked"; blocks: AlternativeBlock[] };
  /** What the bill will ask for it: its first-to-expire sellable batch, priced as the bill prices (`quote.ts`). */
  quote: Quote | null;
};

export async function checkedAlternativesFor(db: Db, actor: Actor, dispenseId: string, lineIdx: number, now: Date): Promise<CheckedAlternative[]> {
  const alternatives = await alternativesFor(db, dispenseId, lineIdx);
  if (alternatives.length === 0) return [];
  const d = await getDispenseRow(db, dispenseId);
  const rx = await getPrescription(db, actor, d.prescriptionId);
  if (rx === null) {
    throw new PharmacyError("permission_denied", "this ticket is a sealed record — its checks are read by a pharmacist who may read it", { reason: "patient_restricted" });
  }
  const open = (await linesOf(db, dispenseId)).filter((l) => l.status === "open");
  const target = open.findIndex((l) => l.lineIdx === lineIdx);
  const medicines = await medicinesByIds(db, [
    ...open.map((l) => l.dispensedMedicineId), ...alternatives.map((a) => a.medicineId),
  ].filter((x): x is string => x !== null));
  const authorised = await authorisedKeysFor(db, dispenseId);
  const gst = await gstCategoryMap(db);
  const out: CheckedAlternative[] = [];
  for (const alt of alternatives) {
    const checkLines: RxLine[] = open.map((l) => {
      const rxLine = l.rxLine as RxLine;
      const id = l.lineIdx === lineIdx ? alt.medicineId : l.dispensedMedicineId;
      return id === null ? rxLine : { ...rxLine, medicineId: id, drug: medicines.get(id)?.brandName ?? rxLine.drug };
    });
    const outcome = await runRxChecks(db, d.patientId, checkLines, now, { excludeEncounterId: d.encounterId });
    const blocks = blocksOf(refusalsOn(refusalsOf(outcome, (i) => open[i]!.lineIdx, rx, new Set(), authorised), lineIdx));
    const partly = outcome.unreviewedLineIndexes.includes(target) || outcome.unresolvedLineIndexes.includes(target);
    const quote = d.storeResourceId === null ? null : await quoteItem(db, gst, d.storeResourceId, alt.itemId, now);
    out.push({ ...alt, check: { verdict: blocks.length > 0 ? "blocked" : partly ? "not_checked" : "clear", blocks }, quote });
  }
  return out;
}

/**
 * ═══ C3b — THE TICKET'S OWN LINES, PUT TO THE SAME CHECK AT THE CLAIM ═══
 *
 * Found walking C3: an allergy recorded after the issue sat silent on its line until the last tick
 * fired verify — after the strips were in hand. This asks `refusalsOf` about the lines as they
 * stand, so the line can say "the check will stop this" before anyone walks to the shelf. Only a
 * CLAIMED ticket is asked: after verify the check has spoken, and a declined line is not handed
 * over. A line nobody placed is `unplaced` — its reading is judged at the check (PD-5b), not here.
 */
export type LinePrecheck = { lineIdx: number; verdict: "clear" | "not_checked" | "blocked" | "unplaced"; blocks: AlternativeBlock[] };

type DispenseLineRow = Awaited<ReturnType<typeof linesOf>>[number];

/**
 * The ticket's open lines as they stand — or with ONE line given a different medicine (the one the
 * pharmacist is about to hand over: a substitute, a reading) — put to `refusalsOf`, authorisations
 * included. The pre-check reads it; PD-9's request reads it to confirm the refusal it names is real.
 */
export async function ticketRefusals(
  db: Db, actor: Actor, dispenseId: string, now: Date, instead: { lineIdx: number; medicineId: string } | null = null,
): Promise<{ d: DispenseRow; doctorId: string | null; open: DispenseLineRow[]; outcome: RxCheckOutcome; refused: Refusals }> {
  const d = await getDispenseRow(db, dispenseId);
  const rx = await getPrescription(db, actor, d.prescriptionId);
  if (rx === null) {
    throw new PharmacyError("permission_denied", "this ticket is a sealed record — its checks are read by a pharmacist who may read it", { reason: "patient_restricted" });
  }
  const open = (await linesOf(db, dispenseId)).filter((l) => l.status === "open");
  const medicineOf = (l: DispenseLineRow): string | null => (instead !== null && l.lineIdx === instead.lineIdx ? instead.medicineId : l.dispensedMedicineId);
  const medicines = await medicinesByIds(db, open.map(medicineOf).filter((x): x is string => x !== null));
  const checkLines: RxLine[] = open.map((l) => {
    const rxLine = l.rxLine as RxLine;
    const id = medicineOf(l);
    return id === null ? rxLine : { ...rxLine, medicineId: id, drug: medicines.get(id)?.brandName ?? rxLine.drug };
  });
  const outcome = await runRxChecks(db, d.patientId, checkLines, now, { excludeEncounterId: d.encounterId });
  /* Spec #1055 — a line added at the counter is read here, so a hard duplicate against it is said before the check. */
  const readHere = new Set(open.filter((l) => l.addedReason !== null).map((l) => l.lineIdx));
  const refused = refusalsOf(outcome, (i) => open[i]!.lineIdx, rx, readHere, await authorisedKeysFor(db, dispenseId));
  return { d, doctorId: rx.doctorId, open, outcome, refused };
}

export async function precheckTicket(db: Db, actor: Actor, dispenseId: string, now: Date): Promise<{ lines: LinePrecheck[] }> {
  const row = await getDispenseRow(db, dispenseId);
  if (row.status !== "claimed") return { lines: [] };
  const { open, outcome, refused } = await ticketRefusals(db, actor, dispenseId, now);
  if (open.length === 0) return { lines: [] };
  return {
    lines: open.map((l, i): LinePrecheck => {
      if (l.dispensedMedicineId === null) return { lineIdx: l.lineIdx, verdict: "unplaced", blocks: [] };
      const blocks = blocksOf(refusalsOn(refused, l.lineIdx));
      const partly = outcome.unreviewedLineIndexes.includes(i) || outcome.unresolvedLineIndexes.includes(i);
      return { lineIdx: l.lineIdx, verdict: blocks.length > 0 ? "blocked" : partly ? "not_checked" : "clear", blocks };
    }),
  };
}

/**
 * PD-5b — what a line the catalogue could not place may be read as: this ticket's own shelf,
 * searched by name, code or a scanned pack, Schedule X never offered (R-3, `searchShelfAt`). Only
 * for such a line — a line the doctor named, or the catalogue placed from the words, has a medicine
 * already, and anything else in its place is a substitution (`alternativesFor`, with consent).
 */
export async function placementsFor(db: Db, dispenseId: string, lineIdx: number, q: string, now: Date): Promise<RetailShelfEntry[]> {
  const d = await getDispenseRow(db, dispenseId);
  const line = (await linesOf(db, dispenseId)).find((l) => l.lineIdx === lineIdx);
  if (line === undefined) throw new PharmacyError("unknown_line", `line ${String(lineIdx)} not found`);
  if (line.status !== "open" || line.dispensedMedicineId !== null || d.storeResourceId === null) return [];
  /*
    #1047 — a placement names a MEDICINE and the verify then takes that medicine's own item, so a second
    item on the same medicine is not a second choice here: one row per medicine, the first the search
    lists (its own item, when the brand matched).
  */
  const seen = new Set<string>();
  return (await searchShelfAt(db, d.storeResourceId, q, now)).filter((e) => !seen.has(e.medicineId) && seen.add(e.medicineId) !== undefined);
}

/** 0093 — a brand swap the prescriber must agree to: either side of it Schedule H or H1. */
export function swapNeedsPrescriber(fromFlag: string | null, toFlag: string | null): boolean {
  return [fromFlag, toFlag].some((f) => f !== null && (SCHEDULED_FLAGS as readonly string[]).includes(f));
}

export type VerifyLineInput = {
  lineIdx: number;
  qtyBase: number;
  /**
   * D6 — a generic substitution: a different formulary medicine, same salts, strength and route.
   * PD-5b — on a line the catalogue could not place, the medicine the pharmacist reads it as.
   */
  dispensedMedicineId?: string;
  patientConsent?: boolean;
};

export type VerifyInput = { lines: VerifyLineInput[] };

/**
 * PLAN 16c T3 — VERIFY: every open line is settled, the checks re-run on what will actually be
 * handed over, and the `medication` order is placed (D1 as executed; the order needs a service per
 * line, and a service is known only once resolution, substitution and decline are done).
 *
 * ═══ D9 — THE RE-CHECK IS ON THE DISPENSED MEDICINE, NOT THE PRESCRIBED TEXT ═══
 *
 * `runRxChecks` takes `RxLine[]` and resolves id-first, so the lines it sees here carry the
 * DISPENSED medicine id. An allergy or a severe interaction that the prescriber did not override
 * at issue time blocks the verify by code; one the prescriber did override is shown and passes —
 * the counter re-runs the doctor's decision, it does not re-make it. PD-5b added the other two
 * books issue gates — a hard duplicate and a severe drug×disease hit — for the cases where the
 * decision could not have been made at issue (see the block below the interaction refusal).
 *
 * ═══ D6 — GENERIC SUBSTITUTION IS A SET EQUALITY, NOT A JUDGEMENT ═══
 *
 * Same salt-id set, same strength label, same form, same route class, `noSubstitution` false,
 * consent captured. Anything else is `substitution_not_allowed` and the pharmacist declines the
 * line instead — a different moiety is a new prescription (doc 16 §3.1a), which is the doctor's.
 *
 * ═══ PD-5b — A LINE NOBODY PLACED IS RESOLVED, NOT SUBSTITUTED ═══
 *
 * A line whose words the catalogue could not match (no `dispensedMedicineId` after the claim) has no
 * medicine to substitute FOR. Naming one is reading the doctor's words, which is the pharmacist's
 * act: no equivalence to prove and no consent to capture, and `noSubstitution` does not forbid it —
 * "only what I wrote" is what a resolution tries to honour. It is NOT a lighter gate: the medicine
 * chosen is judged below exactly as a prescribed one is (stocked, sellable, Schedule X refused) and
 * the books re-run on it (D9), so an allergy the prescriber never saw stops it here. The line records
 * `resolved` and `dispense.line_resolved` names who read it. Whether a line is "unplaced" is decided
 * by the claim's own resolution — never by the shape of this body.
 */
export async function verifyDispense(
  db: Db,
  actor: Actor,
  decls: readonly OrderKindDecl[],
  dispenseId: string,
  input: VerifyInput,
  now: Date,
): Promise<DispenseView> {
  const d = await getDispenseRow(db, dispenseId);
  if (d.status !== "claimed") throw new PharmacyError("dispense_not_in_state", `dispense ${d.id} is ${d.status}, not claimed`, { status: d.status });
  const rx = await getPrescription(db, actor, d.prescriptionId);
  if (rx === null) throw new PharmacyError("unknown_prescription", `prescription ${d.prescriptionId} not found`);
  if (rx.status !== "active") throw new PharmacyError("prescription_superseded", `prescription ${rx.id} v${String(rx.version)} is ${rx.status}`);
  const encounter = await getEncounter(db, d.encounterId);
  if (encounter === null) throw new PharmacyError("not_found", `encounter ${d.encounterId} not found`);
  if (d.storeResourceId === null) throw new PharmacyError("store_missing", "the claim named no store");

  const lines = await linesOf(db, dispenseId);
  const byIdx = new Map(input.lines.map((l) => [l.lineIdx, l]));
  /**
   * The medicines THIS dispense names — the lines' own, plus any substitute the edit asks for. The
   * only reads of this map are `.get(dispensedMedicineId)` and `.get(wanted)`, so the set is
   * provably complete, and it is bounded by the prescription rather than by the catalogue.
   */
  const medicines = await medicinesByIds(db, [
    ...lines.map((l) => l.dispensedMedicineId),
    ...input.lines.map((l) => l.dispensedMedicineId ?? null),
  ].filter((x): x is string => x !== null));
  const drugItems = await listItems(db, { class: "drug", active: true });
  const itemByMedicine = new Map(drugItems.filter((i) => i.formularyMedicineId !== null).map((i) => [i.formularyMedicineId as string, i]));
  const shelf = await shelfItemsByMedicine(db);
  // PHARMACY P6 — the NDPS class of every medicine this dispense may name, beside its schedule flag.
  const ndps = await ndpsClassByMedicine(db, [...medicines.keys()]);

  type Settled = {
    line: (typeof lines)[number]; qtyBase: number; dispensedMedicineId: string; itemId: string; serviceId: string;
    substitution: { from: string; to: string } | null; resolvedHere: boolean; scheduleFlag: string | null; ndpsClass: string | null;
  };
  const settled: Settled[] = [];
  let substitutions = 0;
  /* PD-9 — what the prescriber has agreed to on this ticket: the four books' refusals and (0093) H/H1 brand swaps. */
  const authorised = await authorisedKeysFor(db, d.id);
  for (const line of lines) {
    if (line.status !== "open") continue;
    const edit = byIdx.get(line.lineIdx);
    const rxLine = line.rxLine as RxLine;
    const qtyBase = edit?.qtyBase ?? line.qtyBase;
    if (qtyBase === null || !Number.isSafeInteger(qtyBase) || qtyBase <= 0) {
      throw new PharmacyError("qty_required", `line ${String(line.lineIdx + 1)} (${rxLine.drug}) has no quantity`, { lineIdx: line.lineIdx });
    }
    let dispensedMedicineId = line.dispensedMedicineId;
    let substitution: { from: string; to: string } | null = null;
    let resolvedHere = false;
    const wanted = edit?.dispensedMedicineId;
    if (wanted !== undefined && dispensedMedicineId === null) {
      if (!medicines.has(wanted)) throw new PharmacyError("unresolved_medicine", `unknown medicine on line ${String(line.lineIdx + 1)}`, { lineIdx: line.lineIdx });
      dispensedMedicineId = wanted;
      resolvedHere = true;
    } else if (wanted !== undefined && dispensedMedicineId !== null && wanted !== dispensedMedicineId) {
      if (!PHARMACY_SUBSTITUTION_ENABLED) throw new PharmacyError("substitution_not_allowed", "substitution is switched off", { lineIdx: line.lineIdx });
      if (rxLine.noSubstitution) throw new PharmacyError("substitution_not_allowed", `line ${String(line.lineIdx + 1)} is marked no-substitution by the prescriber`, { lineIdx: line.lineIdx });
      const from = medicines.get(dispensedMedicineId);
      const to = medicines.get(wanted);
      if (from === undefined || to === undefined) throw new PharmacyError("unresolved_medicine", `unknown medicine on line ${String(line.lineIdx + 1)}`, { lineIdx: line.lineIdx });
      /**
       * THE SAME PREDICATE THE DROPDOWN OFFERS FROM. This was a hand-written JS conjunction and
       * `alternativesFor` was another, and nothing asserted that the two agreed — so a counter
       * could be offered a substitution this gate then refused. One definition, asked twice.
       */
      if (!await isEquivalentMedicine(db, from.id, to.id)) {
        throw new PharmacyError(
          "substitution_not_allowed",
          `${to.brandName} is not a generic equivalent of ${from.brandName} (same salts, strength, form and route) — a different medicine is a new prescription`,
          { lineIdx: line.lineIdx, from: from.id, to: to.id },
        );
      }
      if (edit?.patientConsent !== true) throw new PharmacyError("consent_required", `line ${String(line.lineIdx + 1)}: the patient's consent to the substitute must be captured`, { lineIdx: line.lineIdx });
      substitution = { from: from.id, to: to.id };
      dispensedMedicineId = to.id;
      substitutions += 1;
    }
    if (dispensedMedicineId === null) {
      throw new PharmacyError("unresolved_medicine", `line ${String(line.lineIdx + 1)} (${rxLine.drug}) resolves to no formulary medicine — resolve it or decline it`, { lineIdx: line.lineIdx });
    }
    /*
      #1047 — WHICH ITEM, when two sale items name this medicine: the one already on the line (a paper Rx
      carries the item the pharmacist chose; a claim, the medicine's own) while it is still a sale item OF
      this medicine — a substitution names another medicine, so it never matches — else the medicine's own
      item (`shelf.ts`: the most stock, then the first code). Only when nothing on the shelf names it does
      the plain item map answer, and then the sale-item check below refuses it exactly as before.
    */
    const onShelf = shelf.get(dispensedMedicineId) ?? [];
    const item = (onShelf.find((e) => e.item.id === line.itemId) ?? onShelf[0])?.item ?? itemByMedicine.get(dispensedMedicineId);
    const sale = item === undefined ? undefined : await getSaleItem(db, item.id);
    if (item === undefined || sale === undefined || !sale.active) {
      throw new PharmacyError("unknown_sale_item", `line ${String(line.lineIdx + 1)} (${rxLine.drug}) is not a stocked sale item — substitute or decline it`, { lineIdx: line.lineIdx });
    }
    // #1069 — the line's item is what is dispensed: a new item waiting for approval is not, until approved.
    refusePendingItem(item, `line ${String(line.lineIdx + 1)} (${rxLine.drug}): dispensing it`, { lineIdx: line.lineIdx });
    const med = medicines.get(dispensedMedicineId);
    const scheduleFlag = med?.scheduleFlag ?? null;
    const ndpsClass = ndps.get(dispensedMedicineId) ?? null;
    /**
     * R-3, AT THE SECOND GATE TOO (close review, 16c §8.5 pass 1). `claimDispense` judges the medicine the
     * PRESCRIPTION named, and this function is allowed to change it: a substitution swaps in a different
     * medicine, and the equality it must satisfy (salts, strength, form, route) says nothing about schedule.
     * The law is asked at every gate that can name a medicine.
     *
     * PHARMACY P6 — "asked" now means the licence: a Schedule X or narcotic line is refused, naming the
     * licence, unless it is current (`assertControlledLinesAllowed`, per line, here). A
     * Schedule X line is never substituted in or out (D&C Rules r.65(11A)), and a controlled medicine is
     * dispensed only from an item kept in the narcotic cabinet.
     */
    const control = controlOf(scheduleFlag, ndpsClass);
    // The licence first (the refusal R-3 always gave), then what the law adds once it is held.
    if (control.controlled) {
      await assertControlledLinesAllowed(db, [{ lineIdx: line.lineIdx, drug: med?.brandName ?? rxLine.drug, scheduleFlag, ndpsClass }], now);
    }
    if (substitution !== null && (control.scheduleX || medicines.get(substitution.from)?.scheduleFlag === "X")) {
      throw new PharmacyError(
        "substitution_not_allowed",
        `line ${String(line.lineIdx + 1)} is Schedule X — it is dispensed as prescribed, never substituted (D&C Rules r.65(11A))`,
        { lineIdx: line.lineIdx },
      );
    }
    /*
      ═══ 0093 / SPEC #1046 D7 — A SCHEDULE H/H1 BRAND SWAP WAITS FOR THE PRESCRIBER ═══

      The owner ruled (2026-11-13) that the doctor must agree before the pharmacist swaps a Schedule H/H1 brand
      for another of the same salt, strength, form and route. The patient's consent stays necessary; it is no
      longer sufficient. The swap is a `substitution` authorisation addressed to the prescriber (`authorisations.ts`,
      the desk card `pharmacy.authorisations`), `about` = the substitute; until it is AUTHORISED this line is
      refused. A declined request leaves the line on the brand written. OTC lines keep the patient's consent alone.
      Quick desk mode (0022) does not stand this down — it is not one of its three checks.
    */
    if (substitution !== null && swapNeedsPrescriber(medicines.get(substitution.from)?.scheduleFlag ?? null, scheduleFlag)
      && !authorised.has(authorisationKey(line.lineIdx, "substitution", substitution.to))) {
      const fromName = medicines.get(substitution.from)?.brandName ?? rxLine.drug;
      const toName = med?.brandName ?? substitution.to;
      throw new PharmacyError(
        "substitution_needs_prescriber",
        rx.doctorId === null
          ? `line ${String(line.lineIdx + 1)}: ${fromName} is Schedule H/H1 and this paper's doctor is not on the system to agree to ${toName} — dispense ${fromName} as written, or have the doctor change the prescription`
          : `line ${String(line.lineIdx + 1)}: swapping ${fromName} for ${toName} (Schedule H/H1) needs the prescribing doctor's agreement — ask the doctor, or give ${fromName} as written`,
        { lineIdx: line.lineIdx, from: substitution.from, to: substitution.to, prescriberOnRecord: rx.doctorId !== null },
      );
    }
    if (control.controlled && item.storageClass !== "narcotic") {
      throw new PharmacyError(
        "controlled_item_not_in_cabinet",
        `line ${String(line.lineIdx + 1)}: ${med?.brandName ?? rxLine.drug} is a controlled drug but its stock item ${item.code} is stored as ${item.storageClass} — set its storage class to narcotic and keep its stock in the cabinet`,
        { lineIdx: line.lineIdx, itemId: item.id },
      );
    }
    settled.push({ line, qtyBase, dispensedMedicineId, itemId: item.id, serviceId: sale.serviceId, substitution, resolvedHere, scheduleFlag, ndpsClass });
  }
  if (settled.length === 0) throw new PharmacyError("nothing_to_dispense", "every line is declined — cancel the dispense instead");

  // ── D9: the re-check, on what will be handed over ──
  const checkLines: RxLine[] = settled.map((s) => ({ ...(s.line.rxLine as RxLine), medicineId: s.dispensedMedicineId, drug: medicines.get(s.dispensedMedicineId)?.brandName ?? (s.line.rxLine as RxLine).drug }));
  const outcome = await runRxChecks(db, d.patientId, checkLines, now, { excludeEncounterId: d.encounterId });
  const origIdx = (checkIdx: number): number => settled[checkIdx]!.line.lineIdx;
  /**
   * The four books' refusals, in `refusalsOf`'s one definition (PD-7 C3 asks the same function
   * before a substitute is chosen). A reading here (PD-5b) is the only way a NEW hard duplicate can
   * reach this check, and a reading's moieties or a diagnosis coded after the issue are the ways a
   * severe drug×disease hit can arrive unruled-on — see `refusals.ts` (E35–E37).
   */
  /* Spec #1055 — a medicine added at the counter is the counter's reading too: a hard duplicate against it is refused. */
  const readHere = new Set(settled.filter((s) => s.resolvedHere || s.line.addedReason !== null).map((s) => s.line.lineIdx));
  /* PD-9 — a refusal the prescriber has authorised from the counter is not a refusal. */
  assertNoRefusals(refusalsOf(outcome, origIdx, rx, readHere, authorised));
  /*
    STAGE D5 — a restricted antimicrobial (WHO AWaRe Reserve, a carbapenem, or the hospital's own) needs the
    antimicrobial steward's GRANTED approval bound to this dispense and moiety set, by a steward who is not the
    prescriber. Asked of what will actually be handed over, after the prescriber's own books.
  */
  await assertStewardApprovals(db, { id: d.id, patientId: d.patientId }, await prescriberUserOf(db, rx.doctorId), settled.map((s) => {
    const medicine = medicines.get(s.dispensedMedicineId);
    return { lineIdx: s.line.lineIdx, drug: medicine?.brandName ?? (s.line.rxLine as RxLine).drug, medicine };
  }));
  // A controlled line is handed over by a registered pharmacist against a confirmed identity too (P6).
  const scheduled = settled.some((s) => (s.scheduleFlag !== null && (SCHEDULED_FLAGS as readonly string[]).includes(s.scheduleFlag)) || controlOf(s.scheduleFlag, s.ndpsClass).controlled);
  const declinedCount = lines.filter((l) => l.status === "declined").length;

  await withTx(db, async (tx) => {
    const placed = await placeOrder(tx, actor, decls, {
      kind: "medication", patientId: d.patientId, encounterNo: encounter.visitNo, serviceDate: istDateOf(now),
      /* 2026-09-30 — an OUTSIDE doctor's paper prescription names no hospital doctor: the dispensing
         pharmacist is the ordering clinician of record, the outside prescriber stays on the prescription row. */
      orderingClinicianId: rx.doctorId ?? actor.id, priority: "routine", placedAt: now,
      /* PD-2 — the number the ticket was queued with; a ticket queued before PD-2 has none and is numbered here. */
      ...(d.dispenseNo === null ? {} : { preallocatedOrderNo: d.dispenseNo }),
      items: settled.map((s) => ({ serviceId: s.serviceId })),
    });
    /*
      P2 — THE PHARMACY ACT'S QUALIFICATION, after the permission. `placeOrder` has just asserted
      the permission to place the order (a login that may not is refused there, as before); this
      asks whether the person holds a current state council registration. A refusal rolls the
      order back with everything else in this transaction.
    */
    // Owner ruling 2026-10-02 — quick desk mode (`settings.ts`): the number is recorded when there is one, never demanded.
    const registration = (await quickDeskOn(tx))
      ? (actor.type === "user" ? await currentRegistration(tx, actor.id, istDateOf(now)) : null)
      : await requireRegisteredPharmacist(tx, actor, now);
    for (const [i, s] of settled.entries()) {
      await tx.update(pharmacyDispenseLines).set({
        qtyBase: s.qtyBase, dispensedMedicineId: s.dispensedMedicineId, itemId: s.itemId, orderItemId: placed.itemIds[i]!,
        scheduleFlag: s.scheduleFlag, ndpsClass: s.ndpsClass,
        ...(s.substitution === null ? {} : { substitutionType: "generic", consentBy: actor.id, consentAt: now }),
        ...(s.resolvedHere ? { substitutionType: "resolved" } : {}),
      }).where(eq(pharmacyDispenseLines.id, s.line.id));
      if (s.resolvedHere) {
        await appendEvent(tx, lineResolved.make({
          occurredAt: now, actor, patientId: d.patientId, encounterId: d.encounterId, correlationId: d.id,
          payload: { dispenseId: d.id, lineIdx: s.line.lineIdx, patientId: d.patientId, doctorId: rx.doctorId, dispensedMedicineId: s.dispensedMedicineId, resolvedBy: actor.id },
        }));
      }
      if (s.substitution !== null) {
        await appendEvent(tx, substitutionRecorded.make({
          occurredAt: now, actor, patientId: d.patientId, encounterId: d.encounterId, correlationId: d.id,
          payload: { dispenseId: d.id, lineIdx: s.line.lineIdx, patientId: d.patientId, doctorId: rx.doctorId, orderedMedicineId: s.substitution.from, dispensedMedicineId: s.substitution.to, consentBy: actor.id },
        }));
      }
    }
    const won = await tx.update(pharmacyDispenses)
      .set({ status: "verified", verifiedBy: actor.id, verifiedAt: now, orderId: placed.orderId, dispenseNo: placed.orderNo, scheduled })
      .where(and(eq(pharmacyDispenses.id, d.id), eq(pharmacyDispenses.status, "claimed")))
      .returning({ id: pharmacyDispenses.id });
    if (won.length === 0) throw new PharmacyError("dispense_not_in_state", `dispense ${d.id} moved while verifying`);
    if (d.workflowInstanceId !== null) await transition(tx, d.workflowInstanceId, "verified", actor);
    await appendEvent(tx, dispenseVerified.make({
      occurredAt: now, actor, patientId: d.patientId, encounterId: d.encounterId, correlationId: d.id,
      payload: {
        dispenseId: d.id, dispenseNo: placed.orderNo, orderId: placed.orderId, patientId: d.patientId, encounterId: d.encounterId,
        lineCount: settled.length, declinedCount, scheduled,
        allergyHits: outcome.allergyMatches.length, interactionHits: outcome.interactions.length, substitutions,
        // P3: "0 hits" is only as good as what the checks could see.
        partlyCheckedLineIdxs: outcome.unreviewedLineIndexes.map(origIdx),
        pharmacistRegNo: registration?.registrationNo ?? null,
      },
    }));
  });
  return getDispense(db, actor, d.id, now);
}

/**
 * The four books' refusals, thrown in `verifyDispense`'s order and words — one definition, asked by the verify and
 * (spec #1055) by a medicine added by hand to the ticket (`add-line.ts`).
 */
export function assertNoRefusals(refused: Refusals): void {
  if (refused.allergy.length > 0) {
    throw new PharmacyError(
      "allergy_block",
      `the patient is recorded allergic to ${refused.allergy.map((m) => m.substance).join(", ")} and the prescriber did not override it — back to the doctor`,
      { hits: refused.allergy },
    );
  }
  if (refused.interaction.length > 0) {
    throw new PharmacyError(
      "interaction_block",
      `a severe interaction the prescriber did not override: ${refused.interaction.map((h) => h.note).join("; ")} — back to the doctor`,
      { hits: refused.interaction.map(({ lineIdx, saltPair, note }) => ({ lineIdx, saltPair, note })) },
    );
  }
  if (refused.duplicate.length > 0) {
    throw new PharmacyError(
      "duplicate_block",
      `${[...new Set(refused.duplicate.map((h) => h.moiety))].join(", ")} is already on this prescription — the doctor's words cannot be read as a second one; choose another or decline the line`,
      { hits: refused.duplicate },
    );
  }
  if (refused.drugDisease.length > 0) {
    throw new PharmacyError(
      "drug_disease_block",
      `${refused.drugDisease.map((h) => `${h.moiety} with ${h.icd10Title}`).join("; ")}: contraindicated by a diagnosis this patient carries, and no prescriber has ruled on it — back to the doctor, or decline the line`,
      { hits: refused.drugDisease },
    );
  }
}

/**
 * A line the counter cannot fill: declined with a reason, its order item cancelled if one was placed.
 *
 * ═══ SPEC #1046 D2 — DROP A LINE AT THE BILL ═══
 *
 * Also in `picked` (owner 2026-11-13): the patient at the till says "not this one". The line — the
 * prescription's line with every batch the pick split it into — is declined, its reservations go back to the
 * shelf and its order item is cancelled; the bill preview re-totals without it. Declining the LAST live line
 * cancels the ticket exactly as `cancelDispense` does. Once `billed`, the return path is the only one.
 * The dispense row is locked first (a no-op compare-and-set on `picked`), so a bill being taken at the same
 * moment either lands first (this is refused) or sees the line gone (`billDispense` re-reads its lines).
 *
 * ═══ SPEC #1064 — THE REASON LIST, AND WHAT "NOT IN STOCK" RECORDS ═══
 *
 * The desk's sheet offers a short list (`DECLINE_REASON_CODES`) beside the words; the code is optional, so a
 * caller that sends only words declines as before, and the words are never read as a code. `not_in_stock` is the
 * one that records lost demand (`short-book.ts` `recordDemand`, source `desk_decline`, the line's quantity) and
 * raises the short book, in the decline's own transaction; a ticket cancelled by declining its last line records
 * it too. The code is kept on the line (`declined_reason_code`) and in `dispense.line_declined`.
 */
export const DECLINE_REASON_CODES = ["not_in_stock", "patient_declined", "cost", "other"] as const;
export type DeclineReasonCode = (typeof DECLINE_REASON_CODES)[number];

export async function declineLine(
  db: Db,
  actor: Actor,
  decls: readonly OrderKindDecl[],
  dispenseId: string,
  lineIdx: number,
  reason: string,
  now: Date,
  opts: { reasonCode?: DeclineReasonCode } = {},
): Promise<DispenseView> {
  const d = await getDispenseRow(db, dispenseId);
  if (d.status !== "claimed" && d.status !== "verified" && d.status !== "picked") {
    throw new PharmacyError("dispense_not_in_state", d.status === "billed" || d.status === "handed_over"
      ? `dispense ${d.id} is ${d.status} — after the bill a medicine comes back as a return`
      : `dispense ${d.id} is ${d.status}`, { status: d.status });
  }
  const lines = await linesOf(db, dispenseId);
  const asked = lines.find((l) => l.lineIdx === lineIdx);
  if (asked === undefined) throw new PharmacyError("unknown_line", `line ${String(lineIdx)} not found`);
  /* A further batch the pick split off is the same prescription line: dropping it drops the line. */
  const line = asked.splitFromLineIdx === null ? asked : (lines.find((l) => l.lineIdx === asked.splitFromLineIdx) ?? asked);
  if (line.status !== "open") throw new PharmacyError("line_not_open", `line ${String(line.lineIdx + 1)} is already ${line.status}`);
  const trimmed = reason.trim();
  if (trimmed === "") throw new PharmacyError("qty_required", "a declined line needs a reason");
  const code = opts.reasonCode ?? null;
  if (code !== null && !(DECLINE_REASON_CODES as readonly string[]).includes(code)) {
    throw new PharmacyError("qty_required", `"${String(code)}" is not a decline reason (${DECLINE_REASON_CODES.join(", ")})`);
  }
  const parts = [line, ...lines.filter((l) => l.splitFromLineIdx === line.lineIdx && l.status === "open")];
  /* Spec #1064 — what the patient asked for and did not get: the line's quantity (every batch of it), its item or its words. */
  const storeId = code !== "not_in_stock" ? null : d.storeResourceId ?? (await findStoreByCode(db, OPD_PHARMACY_STORE_CODE))?.id ?? null;
  if (code === "not_in_stock" && storeId === null) throw new PharmacyError("store_missing", "the claim named no store");
  const written = (line.rxLine as RxLine).drug.trim().replace(/\s+/g, " ").slice(0, 120);
  const lost = async (tx: Tx): Promise<void> => {
    if (storeId === null || (line.itemId === null && written.length < 2)) return;
    await recordDemand(tx, actor, {
      source: "desk_decline", storeResourceId: storeId, itemId: line.itemId, medicineId: line.dispensedMedicineId ?? line.orderedMedicineId,
      typedName: line.itemId === null ? written : null, qtyBase: Math.max(1, parts.reduce((n, p) => n + (p.qtyBase ?? 0), 0)), dispenseId: d.id,
    }, now);
  };
  if (d.status === "picked" && lines.every((l) => l.status !== "open" || parts.includes(l))) {
    if (storeId === null) return cancelDispense(db, actor, decls, d.id, trimmed, now);
    return withTx(db, async (tx) => {
      // The savepoint cast `bill.ts` uses: the cancel and the demand commit together.
      const view = await cancelDispense(tx as unknown as Db, actor, decls, d.id, trimmed, now);
      await lost(tx);
      return view;
    });
  }
  await withTx(db, async (tx) => {
    if (d.status === "picked") {
      const held = await tx.update(pharmacyDispenses).set({ status: "picked" })
        .where(and(eq(pharmacyDispenses.id, d.id), eq(pharmacyDispenses.status, "picked")))
        .returning({ id: pharmacyDispenses.id });
      if (held.length === 0) throw new PharmacyError("dispense_not_in_state", `dispense ${d.id} moved while declining a line`);
      // Spec #1073 — a line dropped from the bill voids a UPI QR drawn for the old amount.
      await voidWaitingQrs(tx, actor, { dispenseId: d.id }, "bill_changed", now);
    }
    for (const part of parts) {
      await tx.update(pharmacyDispenseLines)
        .set({ status: "declined", declinedReason: trimmed, declinedReasonCode: code, declinedBy: actor.id, declinedAt: now })
        .where(eq(pharmacyDispenseLines.id, part.id));
      if (part.orderItemId !== null) await advanceOrderItem(tx, actor, decls, part.orderItemId, "cancelled", { reason: trimmed, at: now });
      if (part.reservationId !== null) await releaseReservation(tx, actor, part.reservationId);
    }
    await appendEvent(tx, dispenseLineDeclined.make({
      occurredAt: now, actor, patientId: d.patientId, encounterId: d.encounterId, correlationId: d.id,
      payload: { dispenseId: d.id, lineIdx: line.lineIdx, patientId: d.patientId, reason: trimmed, ...(code === null ? {} : { reasonCode: code }) },
    }));
    await lost(tx);
  });
  return getDispense(db, actor, d.id, now);
}

/** Cancel before hand-over: order items cancelled, reservations released, the instance closed. Never after money or stock moved (T4 owns those). */
export async function cancelDispense(
  db: Db,
  actor: Actor,
  decls: readonly OrderKindDecl[],
  dispenseId: string,
  reason: string,
  now: Date,
): Promise<DispenseView> {
  const d = await getDispenseRow(db, dispenseId);
  if (!["queued", "claimed", "verified", "picked"].includes(d.status)) {
    throw new PharmacyError("dispense_not_in_state", `dispense ${d.id} is ${d.status} and cannot be cancelled here`, { status: d.status });
  }
  const trimmed = reason.trim();
  if (trimmed === "") throw new PharmacyError("qty_required", "a cancelled dispense needs a reason");
  const lines = await linesOf(db, dispenseId);
  let released = 0;
  await withTx(db, async (tx) => {
    /**
     * ═══ THE CAS COMES FIRST, AND THAT ORDERING IS THE GUARD (16c close review, pass 2) ═══
     *
     * This conditional UPDATE used to sit AFTER the per-line loop, and the sweep in `expiry.ts`
     * documented itself as relying on it: "the counter got there first — that is the conditional
     * UPDATE inside `cancelDispense` doing its job". It was not doing its job, because nothing
     * reached it. A pharmacist cancelling the same abandoned dispense the sweep had just SELECTed
     * made `advanceOrderItem` — the first statement in the loop — lose its own CAS and raise
     * `OrderError("stale_state")`, and `releaseReservation` would have raised
     * `MaterialsError("already_received")` a line later. Neither is a `PharmacyError`, so the
     * sweep's catch rethrew, the tick aborted, and every remaining expired pick in that batch went
     * unswept until the next minute.
     *
     * Taking the dispense row's lock FIRST makes the documented behaviour the real one: a second
     * canceller blocks here, finds the status moved, and gets `dispense_not_in_state` — one error,
     * from the module that owns the decision, before any child row has been touched. The loop then
     * runs only for the winner. Atomicity is unchanged: this is a re-ordering INSIDE one
     * transaction, so every effect still commits or rolls back together.
     */
    const won = await tx.update(pharmacyDispenses)
      .set({ status: "cancelled", cancelledBy: actor.id, cancelledAt: now, cancelReason: trimmed })
      .where(and(eq(pharmacyDispenses.id, d.id), eq(pharmacyDispenses.status, d.status)))
      .returning({ id: pharmacyDispenses.id });
    if (won.length === 0) throw new PharmacyError("dispense_not_in_state", `dispense ${d.id} moved while cancelling`);
    // Spec #1073 — a cancelled ticket takes no UPI: a QR still waiting on it is voided (the shift lists it).
    await voidWaitingQrs(tx, actor, { dispenseId: d.id }, "ticket_cancelled", now);
    for (const line of lines) {
      if (line.status !== "open") continue;
      if (line.orderItemId !== null) await advanceOrderItem(tx, actor, decls, line.orderItemId, "cancelled", { reason: trimmed, at: now });
      if (line.reservationId !== null) { await releaseReservation(tx, actor, line.reservationId); released += 1; }
    }
    if (d.workflowInstanceId !== null) await transition(tx, d.workflowInstanceId, "cancelled", actor);
    await appendEvent(tx, dispenseCancelled.make({
      occurredAt: now, actor, patientId: d.patientId, encounterId: d.encounterId, correlationId: d.id,
      payload: { dispenseId: d.id, patientId: d.patientId, fromStatus: d.status, reason: trimmed, reservationsReleased: released },
    }));
  });
  return getDispense(db, actor, d.id, now);
}




/**
 * The line AS WRITTEN, quoted: from this store's shelf when it holds any, else from the item's most
 * recent batch (`lastKnown`), else null — a medicine this hospital has never received has no price.
 * It is what the co-pilot's "saves ₹x a strip" is measured against.
 */
export async function writtenQuoteFor(db: Db, dispenseId: string, lineIdx: number, now: Date, gst?: GstCategoryMap): Promise<Quote | null> {
  const d = await getDispenseRow(db, dispenseId);
  const line = (await linesOf(db, dispenseId)).find((l) => l.lineIdx === lineIdx);
  if (line === undefined || line.dispensedMedicineId === null) return null;
  const itemId = line.itemId ?? (await shelfByMedicine(db)).get(line.dispensedMedicineId)?.item.id ?? null;
  if (itemId === null) return null;
  const categories = gst ?? await gstCategoryMap(db);
  const onShelf = d.storeResourceId === null ? null : await quoteItem(db, categories, d.storeResourceId, itemId, now);
  return onShelf ?? lastKnownQuote(db, categories, itemId, now);
}
