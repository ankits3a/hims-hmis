import { and, asc, desc, eq, gte, inArray, lt } from "drizzle-orm";
import { newId } from "@hmis/contracts";
import { hasPermission } from "../../kernel/auth/permissions";
import { istDayWindow } from "../../kernel/approvals/cumulative";
import { withTx } from "../../kernel/db/client";
import { kitSheetOf, verifyKitSerial } from "../../kernel/ops/downtime-kit";
import { operatingModeAt } from "../../kernel/ops/mode";
import { usersHoldingRoleAtScope } from "../../kernel/workflow/roles";
import {
  opdPrescriptions, pharmacyRegH1, pharmacyRetailLicences, pharmacyRetailSaleLines, pharmacyRetailSales, pharmacyShelfLocations, users,
} from "../../kernel/db/schema";
import { recordPhiAccess } from "../../kernel/phi/audit";
import { appendEvent } from "../../kernel/events/append";
import { collectionsBlind, getInvoice, issueInvoice, loadUpiPayee, previewInvoice, withIdempotency } from "../billing";
import { medicinesByIds, ndpsClassByMedicine, resolveDrugTexts } from "../formulary";
import {
  MaterialsError, availableQty, availableQtyByItem, balances, fefoPick, findStoreByCode, getBatch, itemsByIds, postMovements,
  requireStore, resolveBarcode, returnedQtyByRef,
} from "../materials";
import { isCurrentDose, runRxChecks } from "../opd";
import { captureDocument, getPatient, getPatientSummaries, listAllergies, nearMatches, registerPatient, resolvePatientId } from "../patients";
import { assertFreeTakesNoMoney, assertIssuedDiscount, displayDraft, gstCategoryMap, invoiceInputsOf, mainRowsOf, pharmacyFreeAt, priceBatchLine, roundingRuleForTender, tenderPayables, winnerOf } from "./bill";
import type { TenderKind, TenderPayables } from "./bill";
import { assertDiscountCovered, pharmacyRoundingRule, quoteDiscount, requestDiscountApproval, saleDiscountPaise, saleDiscountReason } from "./discount";
import type { DiscountAsk, DiscountQuote } from "./discount";
import { assertNoColdChainHold } from "./cold-chain";
import { lastCorrectionOf } from "./bill-correction";
import { billRowsForInvoice, counterPacks } from "./bill-rows";
import type { BillRow } from "./bill-rows";
import {
  DOWNTIME_BACKFILL_DAYS, OPD_PHARMACY_STORE_CODE, REFUSED_FLAGS, REGISTER_FLAGS, RETAIL_PHARMACY_STORE_CODE, RETAIL_REF_TYPE,
  RETAIL_RETURN_REF_TYPE, SCHEDULED_FLAGS, isIsoDate, istDateOf,
} from "./config";
import { PharmacyError } from "./errors";
import { retailLicenceRecorded, retailSold } from "./events";
import { PHARMACY_IDEMPOTENT_ROUTES } from "./pharmacy-http";
import { lockWaitingQr, markUpiConfirmed, releaseUpiHold, voidWaitingQrs } from "./upi-qr-store";
import { parseGs1 } from "./gs1";
import { registrationAt, registrationNoOf, requireRegisteredPharmacist } from "./pharmacists";
import { resolveScan } from "./scan";
import { refusePendingItem } from "./item-approval";
import { shelfItemsByMedicine } from "./shelf";
import type { ShelfEntry } from "./shelf";
import type { Actor } from "@hmis/contracts";
import type { Db } from "../../kernel/db/client";
import type { DocumentStore } from "../../kernel/documents/store";
import type { KitSheet } from "../../kernel/ops/downtime-kit";
import type { MedicineWithSalts } from "../formulary";
import { registerDrugName } from "./drug-name";
import type { StoreRow } from "../materials";
import type { RxCheckOutcome, RxLine } from "../opd";
import type { RegisterPatientInput } from "../patients";

/**
 * ═══ PHARMACY P19 — WALK-IN RETAIL SALES ═══
 *
 * Phase doc `docs/superpowers/plans/2026-09-17-phase-pharmacy-p19-retail-sales.md`.
 *
 *   previewRetailSale (prices the cart, reports the gates, writes nothing)
 *   sellRetail        (one transaction: customer, prescription photo, stock, invoice, register)
 *
 * - **Not a dispense (R-1).** No visit and no prescriber in this hospital, so no order. The ledger,
 *   the price rule, billing and the H1 register are the counter's own.
 * - **The licence (R-2).** No sale without a current Form 20/21 licence for `PHARM-RETAIL`.
 * - **Every sale names a registered person (R-4).** Found by the counter or registered by it, under
 *   `patients.register` asserted here (the OPD walk-in precedent).
 * - **Schedule H and H1 (R-5).** Only on an outside prescription: prescriber's name, registration
 *   number and address, the date, and a photo. Sold by a registered pharmacist. Schedule X refused.
 * - **Clinical checks (R-7).** An allergy match or a severe interaction refuses the sale. No
 *   override here: no prescriber in this hospital decided anything.
 */
const SELL = "pharmacy.retail.sell";
const MANAGE = "pharmacy.retail.manage";
const DOWNTIME_ENTER = "pharmacy.downtime.enter";

export async function requirePermission(db: Db, actor: Actor, permission: string, what: string): Promise<string> {
  if (actor.type !== "user" || !(await hasPermission(db, actor.id, permission, "hospital"))) {
    throw new PharmacyError("permission_denied", `${what} needs ${permission}`);
  }
  return actor.id;
}

export async function retailStore(db: Db): Promise<StoreRow> {
  const store = await findStoreByCode(db, RETAIL_PHARMACY_STORE_CODE);
  if (store === undefined) {
    throw new PharmacyError("retail_store_missing", `the ${RETAIL_PHARMACY_STORE_CODE} store does not exist — seed:pharmacy creates it on deploy`);
  }
  return store;
}

// ═══════════════════════════════════ THE LICENCE (R-2) ═══════════════════════════════════

export type RetailLicenceView = {
  id: string;
  form20No: string;
  form21No: string;
  validFrom: string;
  validTo: string;
  pharmacistInCharge: string;
  note: string | null;
  recordedBy: string;
  recordedAt: string;
};

export type RetailLicenceState = {
  storeCode: string;
  storePresent: boolean;
  /** `current` is the only state in which the counter sells. */
  state: "no_store" | "missing" | "not_yet_valid" | "lapsed" | "current";
  licence: RetailLicenceView | null;
  /** Days from today to the last valid day; null without a licence. */
  daysLeft: number | null;
};

type LicenceRow = typeof pharmacyRetailLicences.$inferSelect;

function licenceView(r: LicenceRow): RetailLicenceView {
  return {
    id: r.id, form20No: r.form20No, form21No: r.form21No, validFrom: r.validFrom, validTo: r.validTo,
    pharmacistInCharge: r.pharmacistInCharge, note: r.note, recordedBy: r.recordedBy, recordedAt: r.recordedAt.toISOString(),
  };
}

async function latestLicence(db: Db, storeId: string): Promise<LicenceRow | undefined> {
  const [row] = await db.select().from(pharmacyRetailLicences)
    .where(eq(pharmacyRetailLicences.storeResourceId, storeId))
    .orderBy(desc(pharmacyRetailLicences.recordedAt), desc(pharmacyRetailLicences.id))
    .limit(1);
  return row;
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** The licence as the counter and the census read it. Never refuses. */
export async function retailLicenceState(db: Db, now: Date): Promise<RetailLicenceState> {
  const store = await findStoreByCode(db, RETAIL_PHARMACY_STORE_CODE);
  if (store === undefined) return { storeCode: RETAIL_PHARMACY_STORE_CODE, storePresent: false, state: "no_store", licence: null, daysLeft: null };
  const row = await latestLicence(db, store.id);
  if (row === undefined) return { storeCode: RETAIL_PHARMACY_STORE_CODE, storePresent: true, state: "missing", licence: null, daysLeft: null };
  const today = istDateOf(now);
  const state = today < row.validFrom ? "not_yet_valid" : today > row.validTo ? "lapsed" : "current";
  return { storeCode: RETAIL_PHARMACY_STORE_CODE, storePresent: true, state, licence: licenceView(row), daysLeft: daysBetween(today, row.validTo) };
}

/**
 * Spec #1046 D5 — the drug licence numbers a pharmacy bill prints in its header (Drugs and Cosmetics Rules: a
 * sale bill names the licence it sells under): the register's CURRENT Form 20 and Form 21, or null when none is
 * current (the bill then prints "—"). Desk and walk-in bills read the same register.
 */
export async function licenceOnBill(db: Db, now: Date): Promise<{ form20No: string; form21No: string } | null> {
  const state = await retailLicenceState(db, now);
  return state.state !== "current" || state.licence === null ? null : { form20No: state.licence.form20No, form21No: state.licence.form21No };
}

export async function listRetailLicences(db: Db, actor: Actor): Promise<RetailLicenceView[]> {
  await requirePermission(db, actor, MANAGE, "reading the retail licence");
  const store = await retailStore(db);
  const rows = await db.select().from(pharmacyRetailLicences)
    .where(eq(pharmacyRetailLicences.storeResourceId, store.id))
    .orderBy(desc(pharmacyRetailLicences.recordedAt), desc(pharmacyRetailLicences.id))
    .limit(100);
  return rows.map(licenceView);
}

export type RecordLicenceInput = {
  form20No: string; form21No: string; validFrom: string; validTo: string; pharmacistInCharge: string; note?: string;
};

/** A new licence row. A renewal or a correction is another row; the latest one is the licence. */
export async function recordRetailLicence(db: Db, actor: Actor, input: RecordLicenceInput, now: Date): Promise<RetailLicenceView> {
  const userId = await requirePermission(db, actor, MANAGE, "recording the retail licence");
  const store = await retailStore(db);
  const form20No = input.form20No.trim();
  const form21No = input.form21No.trim();
  const pharmacistInCharge = input.pharmacistInCharge.trim();
  if (form20No === "" || form21No === "" || pharmacistInCharge === "") {
    throw new PharmacyError("invalid_retail_licence", "the Form 20 and Form 21 numbers and the pharmacist in charge are all required");
  }
  if (!isIsoDate(input.validFrom) || !isIsoDate(input.validTo) || input.validTo < input.validFrom) {
    throw new PharmacyError("invalid_retail_licence", "the licence needs a valid-from and a valid-to date, the second not before the first");
  }
  const note = input.note?.trim() ?? "";
  const id = newId();
  await withTx(db, async (tx) => {
    await tx.insert(pharmacyRetailLicences).values({
      id, storeResourceId: store.id, form20No, form21No, validFrom: input.validFrom, validTo: input.validTo,
      pharmacistInCharge, note: note === "" ? null : note, recordedBy: userId, recordedAt: now,
    });
    await appendEvent(tx, retailLicenceRecorded.make({
      occurredAt: now, actor,
      payload: { licenceId: id, storeResourceId: store.id, form20No, form21No, validFrom: input.validFrom, validTo: input.validTo },
    }));
  });
  const row = await latestLicence(db, store.id);
  return licenceView(row!);
}

async function requireCurrentLicence(db: Db, store: StoreRow, now: Date): Promise<LicenceRow> {
  const row = await latestLicence(db, store.id);
  if (row === undefined) {
    throw new PharmacyError("retail_licence_missing", "no Form 20/21 retail licence is recorded — walk-in sales stay closed until it is (Drugs and Cosmetics Act §18(c))");
  }
  const today = istDateOf(now);
  if (today < row.validFrom || today > row.validTo) {
    throw new PharmacyError(
      "retail_licence_lapsed",
      `the retail licence is valid ${row.validFrom} to ${row.validTo}, and today is ${today} — record the renewed licence first`,
      { validFrom: row.validFrom, validTo: row.validTo, today },
    );
  }
  return row;
}

// ═══════════════════════════════════ THE SHELF ═══════════════════════════════════

export type RetailShelfEntry = {
  medicineId: string;
  brandName: string;
  strengthLabel: string | null;
  form: string;
  scheduleFlag: string | null;
  itemId: string;
  itemCode: string;
  itemName: string;
  baseUom: string;
  available: number;
  /** The batch a scanned GS1 code named, when it did. */
  scannedBatchId: string | null;
};

const SHELF_LIMIT = 20;
/** The most items of each group (named, salt) read for their stock before the best `SHELF_LIMIT` are kept. */
const SHELF_CANDIDATES = 200;

function refused(flag: string | null): boolean {
  return flag !== null && (REFUSED_FLAGS as readonly string[]).includes(flag);
}

/**
 * What the retail counter can sell, matched on a typed name or code, or on a scanned pack. Schedule
 * X is never offered (R-5). Bounded by the shelf, never by the national catalogue.
 */
export async function searchRetailShelf(db: Db, actor: Actor, q: string, now: Date): Promise<RetailShelfEntry[]> {
  await requirePermission(db, actor, SELL, "searching the retail shelf");
  return searchShelfAt(db, (await retailStore(db)).id, q, now);
}

/** P20 — the same search at either counter's store, for a paper dispense. */
export async function searchCounterShelf(db: Db, actor: Actor, storeCode: string, q: string, now: Date): Promise<RetailShelfEntry[]> {
  await requirePermission(db, actor, DOWNTIME_ENTER, "searching a counter's shelf");
  return searchShelfAt(db, (await counterStore(db, storeCode)).id, q, now);
}

async function counterStore(db: Db, storeCode: string): Promise<StoreRow> {
  const store = await findStoreByCode(db, storeCode);
  if (store === undefined || (store.code !== OPD_PHARMACY_STORE_CODE && store.code !== RETAIL_PHARMACY_STORE_CODE)) {
    throw new PharmacyError("store_missing", `${storeCode} is not a pharmacy counter's store`);
  }
  return store;
}

export type CounterBatch = { batchId: string; batchNo: string; expiryDate: string | null; onHand: number; available: number; recalled: boolean };

/**
 * P20 — every batch of an item a counter's store holds, expired ones included: a paper sheet names
 * the batch that left, and the screen offers what the books say was there.
 */
export async function counterBatches(db: Db, actor: Actor, storeCode: string, itemId: string): Promise<CounterBatch[]> {
  await requirePermission(db, actor, DOWNTIME_ENTER, "listing a counter's batches");
  const store = await counterStore(db, storeCode);
  const rows = (await balances(db, { resourceId: store.id, itemId })).filter((b) => b.qtyOnHand > 0);
  const out: CounterBatch[] = [];
  for (const r of rows) {
    const batch = await getBatch(db, r.batchId);
    if (batch === undefined) continue;
    out.push({
      batchId: r.batchId, batchNo: batch.batchNo, expiryDate: batch.expiryDate, onHand: r.qtyOnHand,
      available: r.qtyOnHand - r.qtyReserved - r.qtyFrozen, recalled: batch.recallStatus !== "none",
    });
  }
  return out.sort((a, b) => (a.expiryDate ?? "9999").localeCompare(b.expiryDate ?? "9999") || a.batchNo.localeCompare(b.batchNo));
}

/**
 * The one shelf search, at a store named by id — the retail counter's, a paper dispense's, or (PD-5b)
 * the store a claimed ticket is served from. Each caller asks its own permission; this asks none.
 */
export async function searchShelfAt(db: Db, storeId: string, q: string, now: Date): Promise<RetailShelfEntry[]> {
  const text = q.trim();
  if (text === "") return [];
  /*
    #1047 — EVERY ITEM, NOT ONE PER MEDICINE. A person is choosing here, so two brands on one formulary
    medicine are two rows, each with its own stock, ordered by this store's stock (below). One row per medicine
    hid the second item's whole stock (staging: 380 tablets behind a new item's 75). The row's `itemId`
    is what the cart and the paper Rx send back, and it is what they sell.
  */
  const shelf = [...(await shelfItemsByMedicine(db)).values()].flat();
  let scanned: { itemId: string; batchId: string | null } | null = null;
  const gs1 = parseGs1(text);
  for (const code of gs1 === null ? [text] : [gs1.gtin, gs1.gtin.replace(/^0/, ""), text]) {
    const hit = await resolveBarcode(db, code);
    if (hit !== undefined) { scanned = { itemId: hit.itemId, batchId: null }; break; }
  }
  const needle = text.toLowerCase();
  const named = shelf.filter((e) => scanned === null
    ? e.item.code.toLowerCase().includes(needle) || e.item.name.toLowerCase().includes(needle)
    : e.item.id === scanned.itemId).slice(0, SHELF_CANDIDATES);
  /*
    A SALT'S NAME FINDS THE PRODUCTS CARRYING IT, AFTER THE ITEMS NAMED SO. A pharmacist types
    "paracetamol" and the shelf holds Calpol and Crocin; a name-only search answered nothing (PD-5b's
    walk). It then ran only when no item NAME matched, so on staging (re-walk 2026-11-13) a generic item
    called "Pantoprazole 40 mg tablet" hid Pan 40 and its stock. The answer is the union, deduplicated:
    the items named so first, then every other item carrying the salt. The formulary's own exact
    resolver decides what counts as a salt (its name or a recorded alias) — no second matcher. A text
    that names exactly ONE product (the resolver's brand path, `medicineId` set) is that product, and is
    widened to its salt only when nothing on the shelf is called that.
  */
  const resolved = scanned === null ? (await resolveDrugTexts(db, [text])).get(text) ?? null : null;
  const salts = resolved !== null && (resolved.medicineId === null || named.length === 0) ? resolved.salts.map((x) => x.saltId) : [];
  const medicines = await medicinesByIds(db, [...new Set((salts.length > 0 ? shelf : named).map((e) => e.medicineId))]);
  const seen = new Set(named.map((e) => e.item.id));
  const wanted = new Set(salts);
  const bySalt = salts.length === 0 ? [] : shelf
    .filter((e) => !seen.has(e.item.id) && (medicines.get(e.medicineId)?.salts.some((ms) => wanted.has(ms.saltId)) ?? false))
    .slice(0, SHELF_CANDIDATES);
  const sellable = (entries: readonly ShelfEntry[]): { e: ShelfEntry; m: MedicineWithSalts }[] => entries
    .map((e) => ({ e, m: medicines.get(e.medicineId) }))
    .filter((x): x is { e: ShelfEntry; m: MedicineWithSalts } => x.m !== undefined && !refused(x.m.scheduleFlag));
  const byName = sellable(named);
  const bySaltOnly = sellable(bySalt);
  /*
    RE-WALK 2026-11-13 — BY THIS STORE'S STOCK. The rows came in the hospital-wide order
    (`shelfItemsByMedicine`), so "10 available" sat above "40 available" at a counter that sells only
    from its own store. Each group is ordered by what the store searched can sell, best first; a tie
    goes to the code that sorts first.
  */
  const available = await availableQtyByItem(db, storeId, [...byName, ...bySaltOnly].map((x) => x.e.item.id), now);
  const best = (a: { e: ShelfEntry }, b: { e: ShelfEntry }): number =>
    (available.get(b.e.item.id) ?? 0) - (available.get(a.e.item.id) ?? 0) || (a.e.item.code < b.e.item.code ? -1 : a.e.item.code > b.e.item.code ? 1 : 0);
  const offered = [...byName.sort(best), ...bySaltOnly.sort(best)].slice(0, SHELF_LIMIT);
  if (scanned !== null && gs1 !== null && gs1.batch !== null && offered.length > 0) {
    const scan = await resolveScan(db, storeId, 0, scanned.itemId, text);
    scanned.batchId = scan.batchId;
  }
  return offered.map(({ e, m }) => ({
    medicineId: m.id, brandName: m.brandName, strengthLabel: m.strengthLabel, form: m.form, scheduleFlag: m.scheduleFlag,
    itemId: e.item.id, itemCode: e.item.code, itemName: e.item.name, baseUom: e.item.baseUom,
    available: available.get(e.item.id) ?? 0, scannedBatchId: scanned?.batchId ?? null,
  }));
}

// ═══════════════════════════════════ THE CART ═══════════════════════════════════

export type RetailLineInput = {
  medicineId: string;
  /**
   * #1047 — the item the person chose from the search, when the medicine has more than one on the
   * shelf. It must be an active sale item OF this medicine; absent, the medicine's own item (`shelf.ts`).
   */
  itemId?: string;
  /** In the item's base unit (tablets, ml). */
  qtyBase: number;
  /** A later batch than FEFO offers, named. */
  batchId?: string;
  /** The code read off the pack in hand (P13): it must be this line's item. */
  scan?: string;
};

type PlannedLine = {
  lineIdx: number;
  medicine: MedicineWithSalts;
  itemId: string;
  batchId: string;
  qtyBase: number;
  fefoOverride: boolean;
  scheduleFlag: string | null;
};

function isScheduled(flag: string | null): boolean {
  return flag !== null && (SCHEDULED_FLAGS as readonly string[]).includes(flag);
}

/**
 * Spec #1073 D5 — a cart its UPI QR holds: the quantities the hold reserved count as THIS sale's own (they are released
 * inside the sale's transaction, just before the stock moves), and each line keeps the FEFO judgement made when it was held.
 */
export type RetailHeld = { qtyByBatch: ReadonlyMap<string, number>; fefoOverrideByLine: ReadonlyMap<number, boolean> };

async function planLines(db: Db, storeId: string, lines: readonly RetailLineInput[], now: Date, held?: RetailHeld): Promise<PlannedLine[]> {
  if (lines.length === 0) throw new PharmacyError("nothing_to_dispense", "the cart is empty");
  if (lines.length > 50) throw new PharmacyError("qty_required", "a walk-in sale carries at most 50 lines");
  const shelf = await shelfItemsByMedicine(db);
  const medicines = await medicinesByIds(db, lines.map((l) => l.medicineId));
  // PHARMACY P6 — a narcotic or psychotropic drug (NDPS) is never sold here either: it leaves the cabinet only at the OPD counter.
  const ndps = await ndpsClassByMedicine(db, lines.map((l) => l.medicineId));
  const plan: PlannedLine[] = [];
  for (const [lineIdx, line] of lines.entries()) {
    const n = String(lineIdx + 1);
    if (!Number.isSafeInteger(line.qtyBase) || line.qtyBase <= 0) {
      throw new PharmacyError("qty_required", `line ${n}: a quantity is a whole number above zero`, { lineIdx });
    }
    const medicine = medicines.get(line.medicineId);
    if (medicine === undefined) throw new PharmacyError("unresolved_medicine", `line ${n}: unknown medicine`, { lineIdx });
    const onShelf = shelf.get(medicine.id) ?? [];
    const entry = line.itemId === undefined ? onShelf[0] : onShelf.find((e) => e.item.id === line.itemId);
    if (entry === undefined) {
      throw new PharmacyError(
        "unknown_sale_item",
        line.itemId === undefined || onShelf.length === 0
          ? `line ${n}: ${medicine.brandName} is not a stocked sale item`
          : `line ${n}: the item chosen is not a stocked sale item of ${medicine.brandName}`,
        { lineIdx },
      );
    }
    // #1069 — a new item waiting for approval is not sold here, nor entered from a paper sheet.
    refusePendingItem(entry.item, `line ${n}: selling it`, { lineIdx });
    const scheduleFlag = medicine.scheduleFlag;
    if (refused(scheduleFlag)) {
      throw new PharmacyError(
        "schedule_x_not_dispensed_here",
        `line ${n}: ${medicine.brandName} is Schedule ${String(scheduleFlag)} — never sold at the walk-in counter or entered from a paper sheet; it leaves the controlled-drug cabinet only at the OPD counter, under the Form 20F licence and two keys`,
        { lineIdx, scheduleFlag },
      );
    }
    const ndpsClass = ndps.get(medicine.id) ?? null;
    if (ndpsClass !== null) {
      throw new PharmacyError(
        "ndps_not_dispensed_here",
        `line ${n}: ${medicine.brandName} is a ${ndpsClass} drug under the NDPS Act — it leaves the controlled-drug cabinet only at the OPD counter, against this hospital's prescription, under two keys`,
        { lineIdx, ndpsClass },
      );
    }
    const itemId = entry.item.id;
    const scan = line.scan !== undefined && line.scan.trim() !== "" ? await resolveScan(db, storeId, lineIdx, itemId, line.scan) : undefined;
    if (scan?.batchId != null && line.batchId !== undefined && line.batchId !== scan.batchId) {
      throw new PharmacyError("scan_batch_mismatch", `line ${n}: the scanned pack is batch ${scan.batchNo ?? ""}, not the batch named`, { lineIdx });
    }
    const named = scan?.batchId ?? line.batchId;
    const offered = await fefoPick(db, storeId, itemId, line.qtyBase, now);
    if (named !== undefined) {
      const batch = await getBatch(db, named);
      if (batch !== undefined && batch.expiryDate !== null && batch.expiryDate < istDateOf(now)) {
        throw new PharmacyError("batch_expired", `line ${n}: batch ${batch.batchNo} expired on ${batch.expiryDate} — it cannot be sold`, { lineIdx, batchId: named, expiryDate: batch.expiryDate });
      }
      const rows = await balances(db, { resourceId: storeId, batchId: named });
      const available = rows.reduce((s, b) => s + b.qtyOnHand - b.qtyReserved - b.qtyFrozen, 0) + (held?.qtyByBatch.get(named) ?? 0);
      if (batch === undefined || batch.itemId !== itemId || batch.recallStatus !== "none" || available < line.qtyBase) {
        throw new PharmacyError("fefo_override_unavailable", `line ${n}: batch ${named} cannot cover ${String(line.qtyBase)} at the retail store`, { lineIdx, available });
      }
      plan.push({ lineIdx, medicine, itemId, batchId: named, qtyBase: line.qtyBase, fefoOverride: held?.fefoOverrideByLine.get(lineIdx) ?? offered[0]?.batchId !== named, scheduleFlag });
      continue;
    }
    const first = offered[0];
    if (first === undefined || first.qty < line.qtyBase) {
      const available = await availableQty(db, storeId, itemId, now);
      throw new PharmacyError(
        "short_stock",
        `line ${n}: the earliest batch holds ${String(first?.qty ?? 0)} of ${String(line.qtyBase)} (${String(available)} across batches) — sell less, or split the line across batches`,
        { lineIdx, offered, available },
      );
    }
    plan.push({ lineIdx, medicine, itemId, batchId: first.batchId, qtyBase: line.qtyBase, fefoOverride: false, scheduleFlag });
  }
  return plan;
}

/** "Azee 500 tablet": what the register and the bill call a medicine — the strength once (`drug-name.ts`). */
function drugNameOf(m: MedicineWithSalts | undefined): string | undefined {
  return m === undefined ? undefined : registerDrugName(m, m.brandName);
}

function checkLinesOf(plan: readonly PlannedLine[]): RxLine[] {
  return plan.map((p) => ({
    drug: p.medicine.brandName, medicineId: p.medicine.id, dose: "", route: p.medicine.routeClass, frequency: "",
    durationDays: null, instructions: null, noSubstitution: false,
  }));
}

/** R-7 — the blocks, with no override at this counter. */
function refuseOnChecks(outcome: RxCheckOutcome): void {
  if (outcome.allergyMatches.length > 0) {
    throw new PharmacyError(
      "allergy_block",
      `the customer is recorded allergic to ${outcome.allergyMatches.map((m) => m.substance).join(", ")} — do not sell; refer them to their prescriber`,
      { hits: outcome.allergyMatches.map((m) => ({ lineIdx: m.lineIndex, substance: m.substance })) },
    );
  }
  const severe = outcome.interactions.filter((h) => h.severity === "severe");
  if (severe.length > 0) {
    throw new PharmacyError(
      "interaction_block",
      `a severe interaction: ${severe.map((h) => h.note).join("; ")} — do not sell; refer them to their prescriber`,
      { hits: severe.map((h) => ({ lineIdx: h.lineIndex, saltPair: h.saltPair, note: h.note })) },
    );
  }
}

export type RetailPreview = {
  /** Spec #1023 — the pharmacy fee switch makes this sale free: it takes no money. */
  free: boolean;
  licence: RetailLicenceState;
  prescriptionRequired: boolean;
  lines: {
    lineIdx: number; medicineId: string; brandName: string; strengthLabel: string | null; form: string; scheduleFlag: string | null;
    itemId: string; batchId: string; batchNo: string; expiryDate: string | null; qtyBase: number; fefoOverride: boolean;
    /**
     * UX-AUDIT 2026-09-28 — the line's money, as billing's own preview priced it: the counter showed
     * only "To pay", and a customer asks what each strip costs. One row per drug (a pack residue is
     * folded in, never re-priced — `displayDraft`); MRP is tax inclusive, so `taxPaise` sits INSIDE
     * `amountPaise`. Read-only: the sale re-prices from scratch and this changes nothing it does.
     */
    price: { unitPaise: number; grossPaise: number; discountPaise: number; taxPaise: number; gstRateBps: number; amountPaise: number };
  }[];
  /** `netPayablePaise` is rounded for the tender asked (cash when unsaid) — OWNER RULING 2026-09-30. */
  totals: { grossPaise: number; discountPaise: number; taxPaise: number; roundingPaise: number; netPayablePaise: number };
  /** OWNER RULING 2026-09-30 — the payable under each tender rule, so the counter switches cash ↔ UPI without asking again. */
  byTender: TenderPayables;
  /** The discount being asked, priced, and who must approve it; null without one. */
  discount: DiscountQuote | null;
  /** Spec #1073 — a UPI QR can be drawn for this cart: the hospital has a UPI id set (0103) and the sale is not free (0083). */
  upiQr: boolean;
  /** Null when no customer was named yet: nothing to check against. */
  checks: {
    allergies: { lineIdx: number; substance: string }[];
    interactions: { lineIdx: number; severity: string; note: string }[];
    duplicates: number;
    partlyCheckedLineIdxs: number[];
  } | null;
};

/** The cart, priced and judged. Writes nothing and refuses only what the cart itself makes impossible. */
export async function previewRetailSale(
  db: Db, actor: Actor, input: { patientId?: string; lines: RetailLineInput[]; tender?: TenderKind; discount?: DiscountAsk }, now: Date,
): Promise<RetailPreview> {
  await requirePermission(db, actor, SELL, "pricing a walk-in sale");
  return previewAt(db, await retailStore(db), input, now, now);
}

/**
 * OWNER RULING 2026-09-30 — ask for a discount above 10% on a walk-in cart. `draftId` is the cart's own id,
 * held by the counter and sent again with the sale (the sale takes it as its id, so one approval sells once).
 * An approval of money binds a patient, so the customer is named first.
 */
export async function askRetailDiscount(
  db: Db, actor: Actor, input: { draftId: string; patientId?: string; lines: RetailLineInput[]; discount: DiscountAsk }, now: Date,
): Promise<{ approvalId: string; tier: DiscountQuote["tier"]; amountPaise: number }> {
  await requirePermission(db, actor, SELL, "asking for a walk-in discount");
  const preview = await previewAt(db, await retailStore(db), { ...input, discount: input.discount }, now, now);
  const patientId = input.patientId === undefined ? null : await resolvePatientId(db, input.patientId);
  return requestDiscountApproval(db, actor, { draftId: input.draftId, patientId, ask: input.discount, quote: preview.discount! });
}

/** P20 — a paper dispense, priced and judged as of the time on the sheet. Writes nothing. */
export async function previewPaperDispense(
  db: Db, actor: Actor, input: { storeCode: string; occurredAt: Date; patientId?: string; lines: RetailLineInput[] }, now: Date,
): Promise<RetailPreview> {
  await requirePermission(db, actor, DOWNTIME_ENTER, "pricing a paper dispense");
  if (Number.isNaN(input.occurredAt.getTime()) || input.occurredAt > now) {
    throw new PharmacyError("invalid_dispense_time", "the time on the sheet must not be in the future");
  }
  return previewAt(db, await counterStore(db, input.storeCode), input, input.occurredAt, now);
}

async function previewAt(
  db: Db, store: StoreRow, input: { patientId?: string; lines: RetailLineInput[]; tender?: TenderKind; discount?: DiscountAsk }, at: Date, now: Date,
): Promise<RetailPreview> {
  const licence = await retailLicenceState(db, now);
  const plan = await planLines(db, store.id, input.lines, at);
  const gst = await gstCategoryMap(db);
  const free = await pharmacyFreeAt(db, at);
  const priced: Awaited<ReturnType<typeof priceBatchLine>>[] = [];
  for (const p of plan) priced.push(await priceBatchLine(db, gst, p, at, free));
  const patientId = input.patientId === undefined ? undefined : (await resolvePatientId(db, input.patientId)) ?? undefined;
  if (input.patientId !== undefined && patientId === undefined) throw new PharmacyError("not_found", `patient ${input.patientId} not found`);
  const draft = await previewInvoice(db, {
    ...(patientId === undefined ? {} : { patientId }), lines: priced.flatMap(invoiceInputsOf),
    roundingRule: roundingRuleForTender(input.tender ?? "cash"),
    ...(input.discount === undefined ? {} : { saleDiscount: { ...input.discount, reason: input.discount.reason.trim() === "" ? "preview" : input.discount.reason } }),
  }, now);
  let checks: RetailPreview["checks"] = null;
  if (patientId !== undefined) {
    const outcome = await runRxChecks(db, patientId, checkLinesOf(plan), at);
    checks = {
      allergies: outcome.allergyMatches.map((m) => ({ lineIdx: m.lineIndex, substance: m.substance })),
      interactions: outcome.interactions.map((h) => ({ lineIdx: h.lineIndex, severity: h.severity, note: h.note })),
      duplicates: outcome.duplicates.length,
      partlyCheckedLineIdxs: outcome.unreviewedLineIndexes,
    };
  }
  const batches = new Map<string, Awaited<ReturnType<typeof getBatch>>>();
  for (const p of plan) batches.set(p.batchId, await getBatch(db, p.batchId));
  const rows = displayDraft(draft, plan.map((p, i) => ({ ...priced[i]!, itemId: p.itemId })), await counterPacks(db, plan.map((p) => p.itemId))).lines;
  return {
    free,
    licence,
    prescriptionRequired: plan.some((p) => isScheduled(p.scheduleFlag)),
    lines: plan.map((p, i) => ({
      lineIdx: p.lineIdx, medicineId: p.medicine.id, brandName: p.medicine.brandName, strengthLabel: p.medicine.strengthLabel,
      form: p.medicine.form, scheduleFlag: p.scheduleFlag, itemId: p.itemId, batchId: p.batchId,
      batchNo: batches.get(p.batchId)?.batchNo ?? "", expiryDate: batches.get(p.batchId)?.expiryDate ?? null,
      qtyBase: p.qtyBase, fefoOverride: p.fefoOverride,
      price: priceOf(rows[i]),
    })),
    totals: {
      grossPaise: draft.totals.grossPaise, discountPaise: draft.totals.discountPaise,
      taxPaise: draft.totals.cgstPaise + draft.totals.sgstPaise, roundingPaise: draft.totals.roundingPaise, netPayablePaise: draft.totals.netPayablePaise,
    },
    byTender: tenderPayables(draft.totals.rawTotalPaise),
    discount: input.discount === undefined ? null : quoteDiscount(input.discount, draft.totals.grossPaise, saleDiscountPaise(draft.lines)),
    upiQr: !free && (await loadUpiPayee(db)) !== null,
    checks,
  };
}

function priceOf(row: ReturnType<typeof displayDraft>["lines"][number] | undefined): RetailPreview["lines"][number]["price"] {
  if (row === undefined) throw new PharmacyError("not_found", "a priced line is missing from billing's preview");
  return {
    unitPaise: row.unitPaise, grossPaise: row.grossPaise, discountPaise: row.discountPaise,
    taxPaise: row.gst.cgstPaise + row.gst.sgstPaise, gstRateBps: row.gst.exempt ? 0 : row.gst.rateBps, amountPaise: row.netPaise,
  };
}

// ═══════════════════════════════════ THE SALE ═══════════════════════════════════

export type RetailCustomerInput =
  | { existingId: string }
  | { register: Pick<RegisterPatientInput, "name" | "sex" | "ageYears" | "phone" | "addressLine">; acknowledgedDuplicates?: boolean };

export type RetailPrescriptionInput = {
  prescriberName: string;
  prescriberRegNo: string;
  prescriberAddress: string;
  rxDate: string;
  photo: { mimeType: string; bytes: Buffer };
};

export type RetailSaleInput = {
  customer: RetailCustomerInput;
  lines: RetailLineInput[];
  prescription?: RetailPrescriptionInput;
  tenders: { mode: "cash" | "upi" | "card"; amountPaise: number; refText?: string }[];
  panNumber?: string;
  form60?: boolean;
  changeGivenPaise?: number;
  /**
   * OWNER RULING 2026-09-30 — the sale discount; above 10% with the granted approval for THIS cart, whose
   * `draftId` (the cart's id, asked with) becomes the sale's id — so one approval sells one cart, once.
   */
  discount?: DiscountAsk & { approvalId?: string };
  draftId?: string;
};

function cleanPrescription(rx: RetailPrescriptionInput, at: Date): Omit<RetailPrescriptionInput, "photo"> {
  const out = {
    prescriberName: rx.prescriberName.trim(), prescriberRegNo: rx.prescriberRegNo.trim(),
    prescriberAddress: rx.prescriberAddress.trim(), rxDate: rx.rxDate.trim(),
  };
  if (out.prescriberName === "" || out.prescriberRegNo === "" || out.prescriberAddress === "") {
    throw new PharmacyError("invalid_prescription", "the prescription needs the prescriber's name, registration number and address, as written on it");
  }
  if (!isIsoDate(out.rxDate) || out.rxDate > istDateOf(at)) {
    throw new PharmacyError("invalid_prescription", "the prescription's date is a real date, not after the day the medicine left", { rxDate: out.rxDate });
  }
  return out;
}

/**
 * How one sale is recorded. A walk-in sale (P19) happens now, sold by whoever is at the counter,
 * under the retail licence, and a clinical check refuses it. A paper dispense (P20) already
 * happened: at the time written on the sheet, by the pharmacist who handed it over, and a check
 * can only be recorded, because the medicine is already with the patient.
 */
type SaleContext = {
  channel: "walk_in" | "downtime";
  store: StoreRow;
  licenceId: string | null;
  /** When the medicine left: the ledger's `occurred_at`, the register's date, the day expiry is judged on. */
  at: Date;
  sellerId: string;
  sheet: KitSheet | null;
  blockOnChecks: boolean;
  route: string;
  /** Spec #1073 — this sale is the cashier's "Received" on a walk-in UPI QR, and the cart it holds. */
  upiQr?: { id: string; upiRef: string; held: RetailHeld; payablePaise: number };
};

async function recordSale(
  db: Db, documents: DocumentStore, actor: Actor & { type: "user" }, input: RetailSaleInput, ctx: SaleContext,
  idempotencyKey: string | undefined, now: Date,
): Promise<string> {
  const { prescription: rxInput, ...hashable } = input;
  // The hash is of what the CLIENT sent. A paper dispense's sheet, time and pharmacist are fields of
  // its input; a walk-in sale's time is the server's clock, and hashing it would refuse every retry.
  const bodyForHash = {
    ...hashable,
    prescription: rxInput === undefined ? null : { ...rxInput, photo: rxInput.photo.bytes.toString("base64") },
  };
  return withIdempotency(db, { actorId: actor.id, route: ctx.route, key: idempotencyKey }, bodyForHash, async () => {
    const { store } = ctx;
    const who = input.customer;
    const registerInput = "register" in who ? who.register : null;
    let existingId: string | null = null;
    if ("register" in who) {
      // The registration permission, asserted HERE because a second route decorator would overwrite the first.
      if (!(await hasPermission(db, actor.id, "patients.register", "hospital"))) {
        throw new PharmacyError("registration_not_permitted", "this account may sell but not register a customer — find them by mobile or UHID");
      }
      if (who.acknowledgedDuplicates !== true) {
        const candidates = await nearMatches(db, actor, who.register);
        if (candidates.length > 0) {
          throw new PharmacyError("duplicate_suspected", `${String(candidates.length)} registered person(s) closely match — pick one, or confirm this is someone new`, { candidates });
        }
      }
    } else {
      existingId = await resolvePatientId(db, who.existingId);
      if (existingId === null) throw new PharmacyError("not_found", `patient ${who.existingId} not found`);
    }

    const plan = await planLines(db, store.id, input.lines, ctx.at, ctx.upiQr?.held);
    // STAGE D3 — a walk-in sale does not take a batch a fridge excursion holds. A paper dispense is a record
    // of medicine already handed over during an outage, so it is recorded, not refused (the P20 rule).
    if (ctx.channel === "walk_in") await assertNoColdChainHold(db, store.id, plan.map((p) => ({ lineIdx: p.lineIdx, batchId: p.batchId })));
    /*
      STAGE D5 — a restricted antimicrobial is REFUSED at the walk-in counter, not gated: the steward's approval is
      bound to this hospital's prescription on a dispense (the AMSP review of an indication our doctor wrote), and an
      outside paper prescription has neither — the same reasoning as Schedule X and NDPS above, which leave only at
      the OPD counter. A paper dispense (P20) is a record of medicine already handed over in an outage: recorded.
    */
    const restricted = ctx.channel === "walk_in" ? plan.find((p) => p.medicine.antimicrobialRestricted) : undefined;
    if (restricted !== undefined) {
      throw new PharmacyError(
        "restricted_antimicrobial_walk_in",
        `line ${String(restricted.lineIdx + 1)}: ${restricted.medicine.brandName} is a restricted antimicrobial — it is never sold at the walk-in counter on an outside prescription; it leaves only at the OPD counter against this hospital's prescription, once the antimicrobial steward has approved it`,
        { lineIdx: restricted.lineIdx },
      );
    }
    const scheduled = plan.some((p) => isScheduled(p.scheduleFlag));
    const rx = rxInput === undefined ? null : cleanPrescription(rxInput, ctx.at);
    let pharmacistRegNo: string | null = null;
    if (scheduled) {
      if (rx === null) {
        const first = plan.find((p) => isScheduled(p.scheduleFlag))!;
        throw new PharmacyError(
          "prescription_required",
          `line ${String(first.lineIdx + 1)}: ${first.medicine.brandName} is Schedule ${String(first.scheduleFlag)} — sold only on a prescription (Drugs and Cosmetics Rules r.65(9)); capture it, or remove the line`,
          { lineIdxs: plan.filter((p) => isScheduled(p.scheduleFlag)).map((p) => p.lineIdx) },
        );
      }
      if (!(await hasPermission(db, ctx.sellerId, "pharmacy.dispense.scheduled", "hospital"))) {
        throw new PharmacyError("scheduled_needs_pharmacist", "a Schedule H/H1 sale is made by a registered pharmacist (Pharmacy Act 1948 §42) — call one to the counter");
      }
      pharmacistRegNo = (await requireRegisteredPharmacist(db, { type: "user", id: ctx.sellerId }, ctx.at)).registrationNo;
    }
    let checkHits = { allergies: 0, severeInteractions: 0 };
    if (existingId !== null) {
      const outcome = await runRxChecks(db, existingId, checkLinesOf(plan), ctx.at);
      if (ctx.blockOnChecks) refuseOnChecks(outcome);
      checkHits = { allergies: outcome.allergyMatches.length, severeInteractions: outcome.interactions.filter((h) => h.severity === "severe").length };
    }

    if (ctx.sheet !== null) {
      const [taken] = await db.select({ id: pharmacyRetailSales.id }).from(pharmacyRetailSales)
        .where(and(eq(pharmacyRetailSales.downtimeKitId, ctx.sheet.kitId), eq(pharmacyRetailSales.downtimeSerial, ctx.sheet.serial)));
      if (taken !== undefined) {
        throw new PharmacyError("sheet_already_entered", `sheet ${String(ctx.sheet.serial)} of this kit is already entered`, { saleId: taken.id });
      }
    }

    const gst = await gstCategoryMap(db);
    const free = await pharmacyFreeAt(db, ctx.at);
    if (free) assertFreeTakesNoMoney(input);
    const priced: Awaited<ReturnType<typeof priceBatchLine>>[] = [];
    for (const p of plan) priced.push(await priceBatchLine(db, gst, p, ctx.at, free));
    const medicineNames = new Map(plan.map((p) => [p.lineIdx, drugNameOf(p.medicine)!]));
    const itemRows = await itemsByIds(db, plan.map((p) => p.itemId));

    const id = input.draftId ?? newId();
    const lines = priced.flatMap(invoiceInputsOf);
    let judged: { ask: DiscountAsk; quote: DiscountQuote } | null = null;
    if (input.discount !== undefined) {
      if (input.draftId !== undefined) {
        const [sold] = await db.select({ id: pharmacyRetailSales.id }).from(pharmacyRetailSales).where(eq(pharmacyRetailSales.id, input.draftId));
        if (sold !== undefined) throw new PharmacyError("discount_not_bound", "this cart has already been sold — its discount approval is spent");
      }
      const ask: DiscountAsk = { kind: input.discount.kind, value: input.discount.value, reason: input.discount.reason };
      const draft = await previewInvoice(db, { ...(existingId === null ? {} : { patientId: existingId }), lines, saleDiscount: ask, roundingRule: "exact" }, now);
      const quote = quoteDiscount(ask, draft.totals.grossPaise, saleDiscountPaise(draft.lines));
      await assertDiscountCovered(db, { draftId: id, patientId: existingId, ask, quote, approvalId: input.discount.approvalId });
      judged = { ask, quote };
    }
    try {
      await withTx(db, async (tx) => {
        let patientId: string;
        let registeredHere = false;
        if (existingId !== null) {
          patientId = existingId;
        } else {
          patientId = (await registerPatient(tx, actor, registerInput!)).patient.id;
          registeredHere = true;
        }
        let rxDocumentId: string | null = null;
        if (rxInput !== undefined && rx !== null) {
          rxDocumentId = (await captureDocument(tx, documents, actor, patientId, {
            kind: "outside_prescription", mimeType: rxInput.photo.mimeType, bytes: rxInput.photo.bytes,
            note: `${ctx.channel === "walk_in" ? "walk-in sale" : "paper dispense"}: ${rx.prescriberName} (${rx.prescriberRegNo}), ${rx.rxDate}`,
          }, now)).documentId;
        }
        const lineIds = plan.map(() => newId());
        /* Spec #1073 D5 — the QR still waits (its row is locked: the sweep's lapse waits on it), and the cart it held
           comes off hold here, in this transaction, so the stock moves to this sale and to nobody else. */
        if (ctx.upiQr !== undefined) {
          await lockWaitingQr(tx, ctx.upiQr.id, now);
          await releaseUpiHold(tx, actor, ctx.upiQr.id);
        }
        let moved: { ledgerEntryId: string }[];
        try {
          moved = await postMovements(tx, actor, plan.map((p, i) => ({
            resourceId: store.id, batchId: p.batchId, qtyDelta: -p.qtyBase, reason: "consume" as const,
            refType: RETAIL_REF_TYPE, refId: lineIds[i]!, patientId, occurredAt: ctx.at,
          })));
        } catch (e) {
          // Two lines of one batch, or a sale at the next counter: the ledger's lock said no.
          if (e instanceof MaterialsError && (e.code === "insufficient_stock" || e.code === "negative_stock")) {
            throw new PharmacyError("short_stock", "the shelf no longer holds this cart — preview it again", { cause: e.message });
          }
          throw e;
        }
        // The invoice is issued now, with a number from now: a sheet's serial is a reconciliation
        // key, never a tax invoice number (kernel/ops/downtime-kit.ts).
        const result = await issueInvoice(tx as unknown as Db, actor, {
          draftId: id, patientId, lines,
          // OWNER RULING 2026-09-30 (as amended) — any cash rounds to the nearest rupee; UPI/card alone to the paisa.
          roundingRule: pharmacyRoundingRule(input.tenders),
          ...(judged === null ? {} : { saleDiscount: judged.ask }),
          ...(free ? {} : { receipt: {
            tenders: input.tenders,
            ...(input.panNumber === undefined ? {} : { panNumber: input.panNumber }),
            ...(input.form60 === undefined ? {} : { form60: input.form60 }),
            ...(input.changeGivenPaise === undefined ? {} : { changeGivenPaise: input.changeGivenPaise }),
            ...(ctx.sheet === null ? {} : { note: `paper dispense, downtime sheet ${ctx.sheet.desk} #${String(ctx.sheet.serial)}` }),
          } }),
        }, now);
        const stored = await getInvoice(tx, result.invoiceId);
        if (stored === null) throw new PharmacyError("not_found", `invoice ${result.invoiceId} vanished inside its own transaction`);
        if (judged !== null) assertIssuedDiscount(stored.lines, judged.quote);
        const byNo = mainRowsOf([...stored.lines].sort((a, b) => a.lineNo - b.lineNo), priced);
        if (ctx.upiQr !== undefined) {
          // The QR asked for the cart as priced when it was shown; a price that moved since is a different bill.
          if (result.totals.netPayablePaise !== ctx.upiQr.payablePaise) {
            throw new PharmacyError("upi_qr_void", "the cart is priced differently now than when its QR was shown", { payableChanged: true, payablePaise: result.totals.netPayablePaise });
          }
          await markUpiConfirmed(tx, actor, ctx.upiQr.id, { invoiceId: result.invoiceId, upiRef: ctx.upiQr.upiRef }, now);
        }

        await tx.insert(pharmacyRetailSales).values({
          id, storeResourceId: store.id, channel: ctx.channel, licenceId: ctx.licenceId, patientId, registeredHere, scheduled,
          rxPrescriberName: rx?.prescriberName ?? null, rxPrescriberRegNo: rx?.prescriberRegNo ?? null,
          rxPrescriberAddress: rx?.prescriberAddress ?? null, rxDate: rx?.rxDate ?? null, rxDocumentId,
          invoiceId: result.invoiceId, pharmacistRegNo, soldBy: ctx.sellerId, soldAt: ctx.at, enteredBy: actor.id,
          downtimeKitId: ctx.sheet?.kitId ?? null, downtimeSerial: ctx.sheet?.serial ?? null, downtimeDesk: ctx.sheet?.desk ?? null,
        });
        const patient = (await getPatient(tx as unknown as Db, actor, patientId))?.patient;
        let h1Rows = 0;
        const eventLines = [];
        for (const [i, p] of plan.entries()) {
          const row = byNo[i];
          if (row === undefined) throw new PharmacyError("not_found", `invoice line ${String(i + 1)} missing`);
          const ledgerEntryId = moved[i]!.ledgerEntryId;
          await tx.insert(pharmacyRetailSaleLines).values({
            id: lineIds[i]!, saleId: id, lineIdx: p.lineIdx, medicineId: p.medicine.id, itemId: p.itemId, batchId: p.batchId,
            qtyBase: p.qtyBase, ledgerEntryId, invoiceLineId: row.id, unitPaise: row.unitPaise,
            priceWinner: winnerOf(row, { winner: priced[i]!.winner, batchUnitPaise: priced[i]!.input.batchUnitPaise ?? null }),
            scheduleFlag: p.scheduleFlag, fefoOverride: p.fefoOverride,
          });
          if (p.scheduleFlag !== null && (REGISTER_FLAGS as readonly string[]).includes(p.scheduleFlag) && rx !== null) {
            const batch = await getBatch(tx, p.batchId);
            await tx.insert(pharmacyRegH1).values({
              id: newId(), retailLineId: lineIds[i]!, dispensedAt: ctx.at, patientId,
              patientName: patient?.name ?? "", patientAddress: patient?.addressLine ?? null,
              prescriberName: rx.prescriberName, prescriberRegNo: rx.prescriberRegNo, prescriberAddress: rx.prescriberAddress,
              drugName: medicineNames.get(p.lineIdx)!, medicineId: p.medicine.id, batchNo: batch?.batchNo ?? p.batchId,
              qtyBase: p.qtyBase, unit: itemRows.get(p.itemId)?.baseUom ?? "unit", recordedBy: actor.id, pharmacistRegNo,
            });
            h1Rows += 1;
          }
          eventLines.push({
            lineIdx: p.lineIdx, medicineId: p.medicine.id, itemId: p.itemId, batchId: p.batchId, qtyBase: p.qtyBase,
            scheduleFlag: p.scheduleFlag, ledgerEntryId, fefoOverride: p.fefoOverride,
          });
        }
        await appendEvent(tx, retailSold.make({
          occurredAt: now, actor, patientId, correlationId: id,
          payload: {
            saleId: id, patientId, invoiceId: result.invoiceId, storeResourceId: store.id, licenceId: ctx.licenceId,
            registeredHere, scheduled, h1RegisterRows: h1Rows, lines: eventLines,
            netPaise: result.totals.netPayablePaise, pharmacistRegNo,
            channel: ctx.channel, soldAt: ctx.at.toISOString(), soldBy: ctx.sellerId,
            sheet: ctx.sheet === null ? null : { kitId: ctx.sheet.kitId, serial: ctx.sheet.serial, desk: ctx.sheet.desk },
            checkHits,
          },
        }));
      });
    } catch (e) {
      // Two desks entering one sheet at once: the partial unique index decides, and says so.
      if (ctx.sheet !== null && typeof e === "object" && e !== null && (e as { code?: unknown }).code === "23505"
        && String((e as { constraint?: unknown }).constraint ?? "").includes("sheet")) {
        throw new PharmacyError("sheet_already_entered", `sheet ${String(ctx.sheet.serial)} of this kit is already entered`);
      }
      throw e;
    }
    return id;
  }, now);
}

export async function sellRetail(
  db: Db, documents: DocumentStore, actor: Actor, input: RetailSaleInput, idempotencyKey: string | undefined, now: Date,
): Promise<RetailSaleView> {
  const userId = await requirePermission(db, actor, SELL, "a walk-in sale");
  const store = await retailStore(db);
  const licence = await requireCurrentLicence(db, store, now);
  // Spec #1073 — this cart sold another way: a UPI QR still waiting on it is voided and its hold put back first.
  const draftId = input.draftId;
  if (draftId !== undefined) await withTx(db, (tx) => voidWaitingQrs(tx, { type: "user", id: userId }, { draftId }, "sold_otherwise", now));
  const saleId = await recordSale(db, documents, { type: "user", id: userId }, input, {
    channel: "walk_in", store, licenceId: licence.id, at: now, sellerId: userId, sheet: null, blockOnChecks: true,
    route: PHARMACY_IDEMPOTENT_ROUTES.retailSale,
  }, idempotencyKey, now);
  return getRetailSale(db, actor, saleId);
}

/**
 * Spec #1073 — the walk-in sale a UPI QR was waiting for: the cart exactly as it was held (`upi-qr.ts` checks that),
 * sold under the same gates as `sellRetail`, with the held batches released and sold in one transaction.
 */
export async function sellRetailOnUpi(
  db: Db, documents: DocumentStore, actor: Actor, input: RetailSaleInput, upiQr: { id: string; upiRef: string; held: RetailHeld; payablePaise: number },
  idempotencyKey: string | undefined, now: Date,
): Promise<RetailSaleView> {
  const userId = await requirePermission(db, actor, SELL, "a walk-in sale");
  const store = await retailStore(db);
  const licence = await requireCurrentLicence(db, store, now);
  const saleId = await recordSale(db, documents, { type: "user", id: userId }, input, {
    channel: "walk_in", store, licenceId: licence.id, at: now, sellerId: userId, sheet: null, blockOnChecks: true,
    route: PHARMACY_IDEMPOTENT_ROUTES.retailUpiReceived, upiQr,
  }, idempotencyKey, now);
  return getRetailSale(db, actor, saleId);
}

/**
 * Spec #1073 D5 — the walk-in cart a UPI QR is about to hold, priced and judged as the sale will judge it, so the
 * patient is not asked to pay for a cart the counter would then refuse: the licence, the stock (FEFO), a fridge
 * hold, a restricted antimicrobial, the customer's allergies and severe interactions (when named), and the discount's
 * approval. Writes nothing. `tender` decides the rounding (a split is cash: 0019).
 */
export async function planRetailUpiHold(
  db: Db, actor: Actor, input: { draftId: string; patientId?: string; lines: RetailLineInput[]; tender: TenderKind; discount?: DiscountAsk & { approvalId?: string } }, now: Date,
): Promise<{ store: StoreRow; preview: RetailPreview; patientId: string | null }> {
  await requirePermission(db, actor, SELL, "a walk-in UPI QR");
  const store = await retailStore(db);
  await requireCurrentLicence(db, store, now);
  const preview = await previewAt(db, store, input, now, now);
  if (!preview.free) {
    await assertNoColdChainHold(db, store.id, preview.lines.map((l) => ({ lineIdx: l.lineIdx, batchId: l.batchId })));
    const medicines = await medicinesByIds(db, preview.lines.map((l) => l.medicineId));
    const restricted = preview.lines.find((l) => medicines.get(l.medicineId)?.antimicrobialRestricted === true);
    if (restricted !== undefined) {
      throw new PharmacyError("restricted_antimicrobial_walk_in", `line ${String(restricted.lineIdx + 1)}: ${restricted.brandName} is a restricted antimicrobial — never sold at the walk-in counter`, { lineIdx: restricted.lineIdx });
    }
  }
  const patientId = input.patientId === undefined ? null : await resolvePatientId(db, input.patientId);
  if (patientId !== null) {
    const plan = await planLines(db, store.id, input.lines, now);
    refuseOnChecks(await runRxChecks(db, patientId, checkLinesOf(plan), now));
  }
  if (input.discount !== undefined && preview.discount !== null) {
    await assertDiscountCovered(db, { draftId: input.draftId, patientId, ask: { kind: input.discount.kind, value: input.discount.value, reason: input.discount.reason }, quote: preview.discount, approvalId: input.discount.approvalId });
  }
  return { store, preview, patientId };
}

// ═══════════════════════════════════ PAPER DISPENSES (P20) ═══════════════════════════════════

export type PaperDispenseInput = RetailSaleInput & {
  /** The QR printed on the downtime kit's `receipt` sheet the dispense was written on. */
  sheetQr: string;
  /** Which counter's shelf the medicine left: `PHARM-OPD` or `PHARM-RETAIL`. */
  storeCode: string;
  /** The date and time written on the sheet. */
  occurredAt: Date;
  /** The pharmacy staff member who handed it over. */
  dispensedBy: string;
};

/**
 * ═══ PHARMACY P20 — A DISPENSE WRITTEN ON PAPER WHILE THE SCREENS WERE DARK ═══
 *
 * Phase doc `docs/superpowers/plans/2026-09-17-phase-pharmacy-p20-paper-dispenses.md`. The sheet is
 * the kit's numbered, signed `receipt` form; the rest of the record is what the pharmacist wrote on
 * it. Everything a walk-in sale checks is checked again, AS OF THE TIME ON THE SHEET, plus:
 *
 * - the sheet verifies, is a `receipt` form, sits in a range the kit reserved, and is entered once;
 * - the time is not in the future, not before the kit was printed, not older than
 *   DOWNTIME_BACKFILL_DAYS, and fell while the hospital was in `downtime` or `degraded` mode;
 * - every line names its batch, because the batch is a fact on the sheet and not a guess;
 * - the person who handed it over is pharmacy staff, and for a Schedule H/H1 line held a council
 *   registration on that day;
 * - a walk-in counter's sheet needs the retail licence on that day;
 * - a clinical check is recorded, never refused: the medicine is already with the patient.
 */
export async function enterPaperDispense(
  db: Db, documents: DocumentStore, secretKey: Buffer, actor: Actor, input: PaperDispenseInput,
  idempotencyKey: string | undefined, now: Date,
): Promise<RetailSaleView> {
  const userId = await requirePermission(db, actor, DOWNTIME_ENTER, "entering a paper dispense");
  const verified = verifyKitSerial(secretKey, input.sheetQr.trim());
  const sheet = verified === null || verified.formKind !== "receipt" ? null : await kitSheetOf(db, verified);
  if (sheet === null) {
    throw new PharmacyError("sheet_invalid", "this is not a receipt sheet from a downtime kit — scan the QR printed on the sheet the dispense was written on");
  }
  const at = input.occurredAt;
  if (Number.isNaN(at.getTime()) || at > now || at < sheet.kitGeneratedAt) {
    throw new PharmacyError("invalid_dispense_time", "the time on the sheet must be after the kit was printed and not in the future", {
      kitGeneratedAt: sheet.kitGeneratedAt.toISOString(),
    });
  }
  if (now.getTime() - at.getTime() > DOWNTIME_BACKFILL_DAYS * 86_400_000) {
    throw new PharmacyError("backfill_window_closed", `a paper dispense is entered within ${String(DOWNTIME_BACKFILL_DAYS)} days — raise an incident for an older sheet`);
  }
  const mode = await operatingModeAt(db, at);
  if (mode !== "downtime" && mode !== "degraded") {
    throw new PharmacyError("not_in_downtime", `the hospital was in ${mode} mode at that time — a paper entry is for an outage the duty manager declared`, { mode });
  }
  const store = await counterStore(db, input.storeCode);
  const licence = store.code === RETAIL_PHARMACY_STORE_CODE ? await requireCurrentLicence(db, store, at) : null;
  const missing = input.lines.findIndex((l) => l.batchId === undefined || l.batchId.trim() === "");
  if (missing >= 0) {
    throw new PharmacyError("batch_required", `line ${String(missing + 1)}: name the batch written on the sheet`, { lineIdx: missing });
  }
  if (!(await hasPermission(db, input.dispensedBy, "pharmacy.dispense.place", "hospital"))) {
    throw new PharmacyError("unknown_pharmacist", "the person named as handing it over is not pharmacy staff");
  }
  const saleId = await recordSale(db, documents, { type: "user", id: userId }, input, {
    channel: "downtime", store, licenceId: licence?.id ?? null, at, sellerId: input.dispensedBy, sheet, blockOnChecks: false,
    route: PHARMACY_IDEMPOTENT_ROUTES.paperDispense,
  }, idempotencyKey, now);
  return getRetailSale(db, actor, saleId);
}

export type SheetCheck = {
  valid: boolean;
  desk: string | null;
  serial: number | null;
  kitGeneratedAt: string | null;
  /** The sale this sheet was already entered as, if it was. */
  enteredSaleId: string | null;
};

/** P20 — what a scanned sheet is, before anything is typed against it. Never refuses a bad scan. */
export async function inspectSheet(db: Db, actor: Actor, secretKey: Buffer, qr: string): Promise<SheetCheck> {
  await requirePermission(db, actor, DOWNTIME_ENTER, "checking a downtime sheet");
  const verified = verifyKitSerial(secretKey, qr.trim());
  const sheet = verified === null || verified.formKind !== "receipt" ? null : await kitSheetOf(db, verified);
  if (sheet === null) return { valid: false, desk: null, serial: null, kitGeneratedAt: null, enteredSaleId: null };
  const [taken] = await db.select({ id: pharmacyRetailSales.id }).from(pharmacyRetailSales)
    .where(and(eq(pharmacyRetailSales.downtimeKitId, sheet.kitId), eq(pharmacyRetailSales.downtimeSerial, sheet.serial)));
  return { valid: true, desk: sheet.desk, serial: sheet.serial, kitGeneratedAt: sheet.kitGeneratedAt.toISOString(), enteredSaleId: taken?.id ?? null };
}

export type PharmacyStaffMember = { userId: string; fullName: string; username: string; registered: boolean };

/**
 * P20 — who may be named as handing a paper dispense over: every active login holding a pharmacy
 * role, and whether they hold a council registration today (a Schedule H/H1 line needs one on
 * the day on the sheet, which the entry checks).
 */
export async function pharmacyStaff(db: Db, actor: Actor, now: Date): Promise<PharmacyStaffMember[]> {
  await requirePermission(db, actor, DOWNTIME_ENTER, "listing pharmacy staff");
  const ids = new Set<string>();
  for (const role of ["pharmacy", "pharmacy_assistant"]) {
    for (const id of await withTx(db, (tx) => usersHoldingRoleAtScope(tx, role, "hospital"))) ids.add(id);
  }
  if (ids.size === 0) return [];
  const people = await db.select({ id: users.id, fullName: users.fullName, username: users.username, active: users.active })
    .from(users).where(inArray(users.id, [...ids]));
  const out: PharmacyStaffMember[] = [];
  for (const p of people.filter((x) => x.active)) {
    out.push({ userId: p.id, fullName: p.fullName, username: p.username, registered: (await registrationNoOf(db, p.id, now)) !== null });
  }
  return out.sort((a, b) => a.fullName.localeCompare(b.fullName));
}

/** P20 — the latest paper dispenses entered, newest entry first. No customer is named. */
export async function listPaperDispenses(db: Db, actor: Actor): Promise<RetailSaleRow[]> {
  await requirePermission(db, actor, DOWNTIME_ENTER, "listing paper dispenses");
  const sales = await db.select().from(pharmacyRetailSales)
    .where(eq(pharmacyRetailSales.channel, "downtime"))
    .orderBy(desc(pharmacyRetailSales.createdAt), desc(pharmacyRetailSales.id)).limit(100);
  return saleRows(db, sales);
}

// ═══════════════════════════════════ READS ═══════════════════════════════════

export type RetailSaleView = {
  id: string;
  channel: "walk_in" | "downtime";
  /** P20 — who typed a paper dispense in, and the sheet it was written on. */
  enteredBy: string;
  enteredAt: string;
  sheet: { kitId: string; serial: number; desk: string } | null;
  storeCode: string;
  soldAt: string;
  soldBy: string;
  /** For the bill: "Dispensed by …" (Rule 65(4) wants the pharmacist on the cash memo). */
  soldByName: string;
  patient: { id: string; uhid: string; name: string; phone: string | null; registeredHere: boolean };
  invoiceId: string;
  invoiceNo: string;
  netPaise: number;
  scheduled: boolean;
  prescription: { prescriberName: string; prescriberRegNo: string; prescriberAddress: string; rxDate: string; documentId: string | null } | null;
  pharmacistRegNo: string | null;
  /**
   * Spec #1046 D5 — the bill's header: the pharmacist who sold it and their council registration current at the
   * sale (null when none: the bill prints "—", quick desk 0022/0093), and the drug licence numbers it sold under.
   */
  pharmacist: { name: string; registrationNo: string | null };
  licence: { form20No: string; form21No: string } | null;
  lines: {
    lineIdx: number; medicineId: string; drugName: string; itemId: string; itemCode: string; itemName: string; batchId: string; batchNo: string;
    expiryDate: string | null; qtyBase: number; baseUom: string; unitPaise: number; scheduleFlag: string | null; fefoOverride: boolean;
    /** Spec #1046 D5 — the maker printed on the pack (`items.manufacturer`); null when the item has none. */
    manufacturer: string | null;
    /** P19b — what has come back of this line so far. */
    returnedQtyBase: number;
  }[];
  /** The bill as a person reads it: one row per drug, a pack residue folded in (loose-MRP ruling, `bill-rows.ts`). */
  billRows: BillRow[] | null;
  /**
   * OWNER RULINGS 2026-09-30 — the bill's money as the memo prints it: the MRP total, the sale discount and why,
   * the GST inside, the rounding (nearest rupee on cash, none on UPI/card) and what was collected. Read off the invoice.
   */
  money: { grossPaise: number; discountPaise: number; discountReason: string | null; taxPaise: number; roundingPaise: number; netPaise: number } | null;
  /** Spec #1070 — the remark a correction printed on the bill; null when none. */
  remark: string | null;
  /** Spec #1070 — when the bill was last corrected: a reprint says "Corrected copy" with this day. Null when never. */
  correctedAt: string | null;
};

/** One sale, with its customer: a PHI read, logged by the patient module. */
export async function getRetailSale(db: Db, actor: Actor, saleId: string): Promise<RetailSaleView> {
  await requirePermission(db, actor, SELL, "reading a walk-in sale");
  const [sale] = await db.select().from(pharmacyRetailSales).where(eq(pharmacyRetailSales.id, saleId));
  if (sale === undefined) throw new PharmacyError("unknown_retail_sale", `walk-in sale ${saleId} not found`);
  const lines = await db.select().from(pharmacyRetailSaleLines)
    .where(eq(pharmacyRetailSaleLines.saleId, saleId)).orderBy(asc(pharmacyRetailSaleLines.lineIdx));
  const visible = await getPatient(db, actor, sale.patientId);
  if (visible === null) throw new PharmacyError("unknown_retail_sale", `walk-in sale ${saleId} not found`);
  const invoice = await getInvoice(db, sale.invoiceId);
  const items = await itemsByIds(db, lines.map((l) => l.itemId));
  const medicines = await medicinesByIds(db, lines.map((l) => l.medicineId));
  const [seller] = await db.select({ fullName: users.fullName }).from(users).where(eq(users.id, sale.soldBy));
  const returned = await returnedQtyByRef(db, RETAIL_RETURN_REF_TYPE, lines.map((l) => l.id));
  const out: RetailSaleView["lines"] = [];
  for (const l of lines) {
    const batch = await getBatch(db, l.batchId);
    const item = items.get(l.itemId);
    out.push({
      lineIdx: l.lineIdx, medicineId: l.medicineId, drugName: drugNameOf(medicines.get(l.medicineId)) ?? item?.name ?? "",
      itemId: l.itemId, itemCode: item?.code ?? "", itemName: item?.name ?? "",
      batchId: l.batchId, batchNo: batch?.batchNo ?? "", expiryDate: batch?.expiryDate ?? null, qtyBase: l.qtyBase,
      baseUom: item?.baseUom ?? "unit", unitPaise: l.unitPaise, scheduleFlag: l.scheduleFlag, fefoOverride: l.fefoOverride,
      manufacturer: item?.manufacturer ?? null,
      returnedQtyBase: returned.get(l.id) ?? 0,
    });
  }
  const sellerReg = sale.pharmacistRegNo ?? (await registrationAt(db, sale.soldBy, sale.soldAt))?.registrationNo ?? null;
  return {
    id: sale.id, channel: sale.channel as RetailSaleView["channel"], enteredBy: sale.enteredBy ?? sale.soldBy,
    enteredAt: sale.createdAt.toISOString(),
    sheet: sale.downtimeKitId === null ? null : { kitId: sale.downtimeKitId, serial: sale.downtimeSerial ?? 0, desk: sale.downtimeDesk ?? "" },
    storeCode: (await requireStore(db, sale.storeResourceId)).code ?? "",
    soldAt: sale.soldAt.toISOString(), soldBy: sale.soldBy, soldByName: seller?.fullName ?? sale.soldBy,
    patient: {
      id: visible.patient.id, uhid: visible.patient.uhid, name: visible.patient.name, phone: visible.patient.phone,
      registeredHere: sale.registeredHere,
    },
    invoiceId: sale.invoiceId, invoiceNo: invoice?.invoice.invoiceNo ?? "", netPaise: invoice?.invoice.netPayablePaise ?? 0,
    scheduled: sale.scheduled,
    prescription: sale.rxPrescriberName === null ? null : {
      prescriberName: sale.rxPrescriberName, prescriberRegNo: sale.rxPrescriberRegNo ?? "",
      prescriberAddress: sale.rxPrescriberAddress ?? "", rxDate: sale.rxDate ?? "", documentId: sale.rxDocumentId,
    },
    pharmacistRegNo: sale.pharmacistRegNo,
    pharmacist: { name: seller?.fullName ?? sale.soldBy, registrationNo: sellerReg },
    licence: sale.channel === "walk_in" ? await licenceOnBill(db, sale.soldAt) : null,
    lines: out,
    billRows: await billRowsForInvoice(db, sale.invoiceId, lines),
    money: invoice === null ? null : {
      grossPaise: invoice.invoice.grossPaise, discountPaise: invoice.invoice.discountPaise, discountReason: saleDiscountReason(invoice.lines),
      taxPaise: invoice.invoice.cgstPaise + invoice.invoice.sgstPaise, roundingPaise: invoice.invoice.roundingPaise, netPaise: invoice.invoice.netPayablePaise,
    },
    remark: sale.billRemark,
    correctedAt: (await lastCorrectionOf(db, [sale.invoiceId])).get(sale.invoiceId)?.at.toISOString() ?? null,
  };
}

export type RetailSaleRow = {
  id: string; channel: "walk_in" | "downtime"; soldAt: string; soldBy: string; enteredAt: string;
  invoiceId: string; invoiceNo: string; netPaise: number;
  scheduled: boolean; lineCount: number; registeredHere: boolean;
  /**
   * UX-AUDIT 2026-09-28 — who bought it, so the till's list reads as the counter's day and not as a
   * column of bill numbers. Named through `getPatientSummaries`, the same display read the pharmacy
   * queue names its patients with: a RESTRICTED customer comes back with no name (alias or UHID
   * only), so the seal holds on this list exactly as it does on the queue. Opening the sale is still
   * the logged PHI read (`getRetailSale`).
   */
  customer: { uhid: string; name: string | null; alias: string | null } | null;
  /** P20 — the downtime sheet a paper dispense was written on. */
  sheet: { desk: string; serial: number } | null;
};

/**
 * OWNER RULINGS 0014 / 0017 — BLIND COUNT. Each row's amount, added up, is what the seller's drawer took, and float +
 * takings is what it should hold. So a caller who may not see her own "collected today" (an uncounted drawer and no
 * `billing.session.read`) gets the rows WITHOUT `netPaise`; bill, time, customer, line count and Rx flag stay. Billing's
 * `collectionsBlind` is the one rule, applied exactly as `counterSummaryFor` applies it.
 */
export type RetailSaleListRow = Omit<RetailSaleRow, "netPaise"> & { netPaise?: number };

/**
 * One IST day's walk-in sales, newest first, each with its customer's display name (UX-AUDIT
 * 2026-09-28: a restricted customer is not named). The sale itself is opened, and that read
 * logged, to see anything more.
 */
export async function listRetailSales(db: Db, actor: Actor, day: string): Promise<RetailSaleListRow[]> {
  await requirePermission(db, actor, SELL, "listing walk-in sales");
  if (!isIsoDate(day)) throw new PharmacyError("invalid_day", `"${day}" is not a date`);
  const { start, end } = istDayWindow(new Date(`${day}T12:00:00+05:30`));
  const sales = await db.select().from(pharmacyRetailSales)
    .where(and(eq(pharmacyRetailSales.channel, "walk_in"), gte(pharmacyRetailSales.soldAt, start), lt(pharmacyRetailSales.soldAt, end)))
    .orderBy(desc(pharmacyRetailSales.soldAt), desc(pharmacyRetailSales.id)).limit(500);
  const rows = await saleRows(db, sales, actor);
  if (!(await collectionsBlind(db, actor, actor, day))) return rows;
  return rows.map(({ netPaise: _hidden, ...row }) => { void _hidden; return row; });
}

async function saleRows(db: Db, sales: (typeof pharmacyRetailSales.$inferSelect)[], actor: Actor | null = null): Promise<RetailSaleRow[]> {
  const out: RetailSaleRow[] = [];
  const who = new Map((actor === null ? [] : await getPatientSummaries(db, actor, sales.map((s) => s.patientId))).map((p) => [p.requestedId, p] as const));
  for (const s of sales) {
    const person = who.get(s.patientId);
    const invoice = await getInvoice(db, s.invoiceId);
    out.push({
      id: s.id, channel: s.channel as RetailSaleRow["channel"], soldAt: s.soldAt.toISOString(), soldBy: s.soldBy,
      enteredAt: s.createdAt.toISOString(), invoiceId: s.invoiceId,
      invoiceNo: invoice?.invoice.invoiceNo ?? "", netPaise: invoice?.invoice.netPayablePaise ?? 0,
      scheduled: s.scheduled, lineCount: invoice?.lines.length ?? 0, registeredHere: s.registeredHere,
      customer: person === undefined ? null : { uhid: person.uhid, name: person.name, alias: person.alias },
      sheet: s.downtimeKitId === null ? null : { desk: s.downtimeDesk ?? "", serial: s.downtimeSerial ?? 0 },
    });
  }
  return out;
}


// ═══════════════════════════════════ #638 — the walk-in desk's lane and cart reads ═══════════════════════════════════

export type RetailBatchChoice = { batchId: string; batchNo: string; expiryDate: string | null; available: number };

/**
 * #638 (UX audit §5.9) — the batches of an item the retail store can SELL now, earliest expiry first (FEFO's own
 * order, so the first is what the desk would pick by itself), and the item's shelf there. Expired, recalled and empty
 * batches are left out: the sale refuses them anyway (`planLines`). The seller's own grant.
 */
export async function retailBatches(db: Db, actor: Actor, itemId: string, now: Date): Promise<{ location: string | null; batches: RetailBatchChoice[] }> {
  await requirePermission(db, actor, SELL, "choosing a batch at the walk-in counter");
  const store = await retailStore(db);
  const today = istDateOf(now);
  const out: RetailBatchChoice[] = [];
  for (const r of await balances(db, { resourceId: store.id, itemId })) {
    const available = r.qtyOnHand - r.qtyReserved - r.qtyFrozen;
    if (available <= 0) continue;
    const batch = await getBatch(db, r.batchId);
    if (batch === undefined || batch.recallStatus !== "none" || (batch.expiryDate !== null && batch.expiryDate < today)) continue;
    out.push({ batchId: r.batchId, batchNo: batch.batchNo, expiryDate: batch.expiryDate, available });
  }
  out.sort((a, b) => (a.expiryDate ?? "9999").localeCompare(b.expiryDate ?? "9999") || a.batchNo.localeCompare(b.batchNo));
  const shelf = (await db.select({ location: pharmacyShelfLocations.location }).from(pharmacyShelfLocations)
    .where(and(eq(pharmacyShelfLocations.storeResourceId, store.id), eq(pharmacyShelfLocations.itemId, itemId))))[0];
  return { location: shelf?.location ?? null, batches: out };
}

export type RetailPatientContext = {
  allergies: { substance: string; reaction: string | null; severity: string | null }[];
  /** Lines of this patient's active issued prescriptions whose course has not ended (`isCurrentDose`), newest first. */
  currentMedicines: { drug: string; dose: string; frequency: string; durationDays: number | null; issuedAt: string; assumedCurrent: boolean }[];
};

/**
 * #638 — what the walk-in lane shows of the customer in hand: ACTIVE allergies (an `entered_in_error` row is history,
 * never a warning) and what an issued prescription still has them taking. The patient read gate (`getPatient`: merged
 * chain, sealed record) and two PHI log rows; the seller's own grant. A missing or invisible patient answers `null`.
 */
export async function retailPatientContext(db: Db, actor: Actor, patientId: string, now: Date): Promise<RetailPatientContext> {
  await requirePermission(db, actor, SELL, "reading the customer's allergies and medicines");
  const found = await getPatient(db, actor, patientId);
  if (found === null) throw new PharmacyError("not_found", "no such customer");
  const id = found.patient.id;
  const sealed = found.patient.isConfidential;
  const reason = found.breakGlass?.reason ?? null;
  await recordPhiAccess(db, { actor, patientId: id, surface: "patient.allergies", sealed, reason });
  const allergies = (await listAllergies(db, id)).filter((a) => a.status === "active")
    .map((a) => ({ substance: a.substance, reaction: a.reaction ?? null, severity: a.severity ?? null }));
  await recordPhiAccess(db, { actor, patientId: id, surface: "opd.rx_history", sealed, reason });
  const rows = await db.select({ issuedAt: opdPrescriptions.issuedAt, lines: opdPrescriptions.lines }).from(opdPrescriptions)
    .where(and(eq(opdPrescriptions.patientId, id), eq(opdPrescriptions.status, "active"))).orderBy(desc(opdPrescriptions.issuedAt)).limit(20);
  const currentMedicines: RetailPatientContext["currentMedicines"] = [];
  for (const r of rows) {
    for (const l of (r.lines ?? []) as { drug?: unknown; dose?: unknown; frequency?: unknown; durationDays?: unknown }[]) {
      const durationDays = typeof l.durationDays === "number" ? l.durationDays : null;
      const cur = isCurrentDose(durationDays, r.issuedAt, now);
      if (!cur.current || typeof l.drug !== "string") continue;
      currentMedicines.push({
        drug: l.drug, dose: typeof l.dose === "string" ? l.dose : "", frequency: typeof l.frequency === "string" ? l.frequency : "",
        durationDays, issuedAt: r.issuedAt.toISOString(), assumedCurrent: cur.assumedCurrent,
      });
    }
  }
  return { allergies, currentMedicines };
}
