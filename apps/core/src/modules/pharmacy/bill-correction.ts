import { and, asc, eq, inArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import { GUARDIAN_NAME_MAX, GUARDIAN_RELATIONS, newId } from "@hmis/contracts";
import { hasPermission } from "../../kernel/auth/permissions";
import { withTx } from "../../kernel/db/client";
import {
  events, invoices, opdPrescriptions, patients, pharmacyBillCorrections, pharmacyDispenses, pharmacyRetailSales,
} from "../../kernel/db/schema";
import { actorHoldsAnyRole } from "../../kernel/workflow/roles";
import { getDoctor } from "../opd";
import { getPatient } from "../patients";
import { isIsoDate, istDateOf } from "./config";
import { PharmacyError } from "./errors";
import { paperRxEntered } from "./events";
import { enqueueBillMessage } from "./messages";
import { userNames } from "./queue";
import type { Actor } from "@hmis/contracts";
import type { Db, Tx } from "../../kernel/db/client";
import type { BillCorrectionField } from "../../kernel/db/schema";
import type { BillEnqueueSkip } from "./messages";

/**
 * ═══ SPEC #1070 — CORRECT A POSTED BILL'S NON-MONEY DETAILS WITHOUT CANCELLING IT ═══
 *
 * Until now a posted pharmacy bill was fixed only by a cancel (`refund.ts`) or a return (`retail-returns.ts`), even
 * for a misspelt prescriber: a refund, a GST credit note and a row on the owner's Exceptions page each time. This
 * file corrects what is not money, on either counter's bill, found by its invoice:
 *
 *   - the walk-in (or downtime) sale's outside prescription: prescriber name, registration number, address, date;
 *   - a paper-prescription ticket's prescriber (`paper-rx.ts`): another hospital doctor, or the outside doctor's
 *     name, registration number and address — never a prescription the doctor signed on screen;
 *   - the collected-by attendant's name and relation (a hand-over that recorded one);
 *   - a remark printed on the bill (new, at most 120 characters);
 *   - the phone this bill's message goes to: the bill message is queued once to the new number, and the patient's
 *     own record is not touched (the registration desk changes that).
 *
 * NEVER: amounts, lines, batches, quantities, tax, tender, discount, the patient, the invoice number or date, the
 * pharmacist. A request naming any of them is refused whole (`correction_not_allowed`): those are still a cancel or
 * a return. Nothing here writes a billing table.
 *
 * THE REGISTERS STAY AS WRITTEN. `pharmacy_reg_h1` refuses UPDATE by trigger; a correction is an appended row of
 * `pharmacy_bill_corrections` (field, old, new, reason, who, when — itself append-only), and the H1 register's read
 * shows the corrected prescriber beside the entry as written (`registers.ts`). The pharmacy's OWN record of the sale
 * (`pharmacy_retail_sales.rx_*`, the remark, the collector) is brought up to date, so the bill reprints corrected.
 *
 * THE GATES: the right `pharmacy.bills.correct`; a reason, always; 30 days from the bill
 * (`correction_window_closed`); and a prescriber on a bill with a Schedule H/H1 line is corrected by the pharmacy
 * in-charge, who did not sell it (`correction_needs_incharge`) — that bill's correction is listed on the owner's
 * Exceptions page (`exceptions.ts`, kind `bill_correction`, ₹0).
 */
export const BILLS_CORRECT = "pharmacy.bills.correct";
export const CORRECTION_WINDOW_DAYS = 30;
export const BILL_REMARK_MAX = 120;
const IN_CHARGE_ROLE = "pharmacy_incharge";
const DAY_MS = 86_400_000;
/** The prescriber's fields: a change to any of these on a scheduled bill is the in-charge's. */
export const PRESCRIBER_FIELDS: readonly BillCorrectionField[] = ["prescriber_name", "prescriber_reg_no", "prescriber_address", "rx_date", "prescriber_doctor"];

const ALLOWED_KEYS = ["reason", "prescriber", "collector", "remark", "phone"] as const;
const inputSchema = z.object({
  reason: z.string().max(500),
  prescriber: z.object({
    name: z.string().max(200).optional(),
    regNo: z.string().max(100).optional(),
    address: z.string().max(500).optional(),
    rxDate: z.string().optional(),
    /** A paper-prescription ticket only: the hospital doctor written on the paper. */
    doctorId: z.string().min(1).optional(),
  }).strict().optional(),
  collector: z.object({ name: z.string().optional(), relation: z.string().optional() }).strict().optional(),
  /** An empty remark clears it. */
  remark: z.string().nullable().optional(),
  phone: z.string().optional(),
}).strict();
export type BillCorrectionInput = z.infer<typeof inputSchema>;

export type BillCorrectionView = {
  id: string; actId: string; field: BillCorrectionField; oldValue: string | null; newValue: string | null;
  reason: string; correctedBy: string; correctedByName: string; correctedAt: string;
};

type Prescriber = { name: string; regNo: string | null; address: string | null; rxDate: string | null };
type SaleRow = typeof pharmacyRetailSales.$inferSelect;
type DispenseRow = typeof pharmacyDispenses.$inferSelect;
type CorrectionRow = typeof pharmacyBillCorrections.$inferSelect;

/** One bill as a correction sees it: what it reads NOW, and who may not correct its prescriber. */
type Bill = {
  invoiceId: string; invoiceNo: string; issuedAt: Date; patientId: string;
  sale: SaleRow | null; dispense: DispenseRow | null;
  scheduled: boolean;
  /** Who sold it: the walk-in seller; at the desk, who billed it and who handed it over. */
  sellers: string[];
  /** `outside`: a walk-in's outside prescription; `paper`: a paper ticket's; `doctor`: signed on screen (never); null: none. */
  prescriberKind: "outside" | "paper" | "doctor" | null;
  prescriber: Prescriber | null;
  /** The paper ticket's hospital doctor (null for an outside one, or not a paper ticket). */
  doctorId: string | null;
  documentId: string | null;
  collector: { name: string; relation: string } | null;
  remark: string | null;
  phone: string | null;
  corrections: CorrectionRow[];
};

const latest = (rows: readonly CorrectionRow[], field: BillCorrectionField): CorrectionRow | undefined =>
  [...rows].reverse().find((r) => r.field === field);
/** The value a field reads now: the last correction's, else what the record holds. */
const current = (rows: readonly CorrectionRow[], field: BillCorrectionField, held: string | null): string | null => {
  const r = latest(rows, field);
  return r === undefined ? held : r.newValue;
};

async function loadBill(db: Db | Tx, invoiceId: string): Promise<Bill> {
  const [inv] = await db.select({ id: invoices.id, invoiceNo: invoices.invoiceNo, issuedAt: invoices.issuedAt, patientId: invoices.patientId, issuedBy: invoices.issuedBy })
    .from(invoices).where(eq(invoices.id, invoiceId));
  if (inv === undefined) throw new PharmacyError("not_found", `bill ${invoiceId} not found`);
  const [sale] = await db.select().from(pharmacyRetailSales).where(eq(pharmacyRetailSales.invoiceId, invoiceId));
  const [dispense] = sale !== undefined ? [] : await db.select().from(pharmacyDispenses).where(eq(pharmacyDispenses.invoiceId, invoiceId));
  if (sale === undefined && dispense === undefined) throw new PharmacyError("not_found", `${inv.invoiceNo} is not a pharmacy bill`);
  const corrections = await db.select().from(pharmacyBillCorrections)
    .where(eq(pharmacyBillCorrections.invoiceId, invoiceId)).orderBy(asc(pharmacyBillCorrections.seq));
  const [person] = await db.select({ phone: patients.phone }).from(patients).where(eq(patients.id, inv.patientId));
  const phone = current(corrections, "phone", person?.phone ?? null);
  const base = { invoiceId, invoiceNo: inv.invoiceNo, issuedAt: inv.issuedAt, patientId: inv.patientId, corrections, phone };

  if (sale !== undefined) {
    return {
      ...base, sale, dispense: null, scheduled: sale.scheduled, sellers: [sale.soldBy],
      prescriberKind: sale.rxPrescriberName === null ? null : "outside",
      prescriber: sale.rxPrescriberName === null ? null : { name: sale.rxPrescriberName, regNo: sale.rxPrescriberRegNo, address: sale.rxPrescriberAddress, rxDate: sale.rxDate },
      doctorId: null, documentId: sale.rxDocumentId, collector: null, remark: sale.billRemark,
    };
  }
  const d = dispense!;
  if (d.status === "cancelled") {
    throw new PharmacyError("dispense_not_in_state", `the bill of ${d.dispenseNo ?? d.id} was cancelled; there is nothing to correct`, { status: d.status });
  }
  const [rx] = await db.select({ doctorId: opdPrescriptions.doctorId, transcribedBy: opdPrescriptions.transcribedBy, outsideName: opdPrescriptions.outsidePrescriberName, outsideRegNo: opdPrescriptions.outsidePrescriberRegNo, outsideAddress: opdPrescriptions.outsidePrescriberAddress })
    .from(opdPrescriptions).where(eq(opdPrescriptions.id, d.prescriptionId));
  // A paper prescription typed at this desk says so in its own event; a doctor's e-prescription has none.
  const [paper] = await db.select({ payload: events.payload }).from(events)
    .where(and(eq(events.name, paperRxEntered.name), sql`${events.payload}->>'dispenseId' = ${d.id}`)).limit(1);
  let prescriber: Prescriber | null = null;
  let doctorId: string | null = null;
  if (rx !== undefined) {
    doctorId = current(corrections, "prescriber_doctor", rx.doctorId);
    const doctor = doctorId === null ? null : await getDoctor(db as Db, doctorId);
    const held: Prescriber = rx.doctorId === null
      ? { name: rx.outsideName ?? "outside prescriber", regNo: rx.outsideRegNo, address: rx.outsideAddress, rxDate: null }
      : { name: doctor?.displayName ?? rx.doctorId, regNo: doctor?.registrationNo ?? null, address: null, rxDate: null };
    prescriber = {
      name: current(corrections, "prescriber_name", held.name) ?? held.name,
      regNo: current(corrections, "prescriber_reg_no", held.regNo),
      address: current(corrections, "prescriber_address", held.address),
      rxDate: null,
    };
  }
  const payload = paper?.payload as { documentId?: string | null } | undefined;
  return {
    ...base, sale: null, dispense: d, scheduled: d.scheduled,
    sellers: [...new Set([inv.issuedBy, ...(d.handedOverBy === null ? [] : [d.handedOverBy])])],
    prescriberKind: rx === undefined ? null : paper !== undefined && rx.transcribedBy !== null ? "paper" : "doctor",
    prescriber, doctorId, documentId: payload?.documentId ?? null,
    collector: d.collectedBy === "attendant" && d.collectorName !== null && d.collectorRelation !== null ? { name: d.collectorName, relation: d.collectorRelation } : null,
    remark: d.billRemark,
  };
}

function bad(field: string, message: string): never {
  throw new PharmacyError("invalid_correction", message, { field });
}

type Change = { field: BillCorrectionField; oldValue: string | null; newValue: string | null };

/** What the request would change, field by field, judged against what the bill reads now. Refuses what it may not touch. */
async function changesOf(db: Db, bill: Bill, input: BillCorrectionInput): Promise<Change[]> {
  const out: Change[] = [];
  const push = (field: BillCorrectionField, oldValue: string | null, newValue: string | null): void => {
    if (oldValue !== newValue) out.push({ field, oldValue, newValue });
  };
  const p = input.prescriber;
  if (p !== undefined) {
    if (bill.prescriberKind === "doctor") {
      throw new PharmacyError("correction_not_allowed", "this prescription was signed by the doctor on screen; its prescriber is the doctor's record, not the bill's", { fields: ["prescriber"] });
    }
    if (bill.prescriberKind === null || bill.prescriber === null) {
      throw new PharmacyError("nothing_to_correct", "this bill has no prescription to correct");
    }
    const was = bill.prescriber;
    if (p.doctorId !== undefined) {
      if (bill.prescriberKind !== "paper") bad("prescriber.doctorId", "a walk-in sale's prescriber is an outside doctor: correct the name, registration number and address as written");
      if (p.name !== undefined || p.regNo !== undefined || p.address !== undefined) bad("prescriber", "choose a hospital doctor OR write an outside doctor, not both");
      const doctor = await getDoctor(db, p.doctorId);
      if (doctor === null || !doctor.active) bad("prescriber.doctorId", "choose an active hospital doctor");
      push("prescriber_doctor", bill.doctorId, doctor.id);
      push("prescriber_name", was.name, doctor.displayName);
      push("prescriber_reg_no", was.regNo, doctor.registrationNo ?? null);
      push("prescriber_address", was.address, null);
    } else {
      const words = (v: string | undefined, field: string, max: number): string | undefined => {
        if (v === undefined) return undefined;
        const t = v.trim();
        if (t === "" || t.length > max) bad(`prescriber.${field}`, `write the prescriber's ${field === "regNo" ? "registration number" : field} as it is on the prescription`);
        return t;
      };
      const name = words(p.name, "name", 200);
      const regNo = words(p.regNo, "regNo", 100);
      const address = words(p.address, "address", 500);
      if (bill.prescriberKind === "paper" && bill.doctorId !== null && (name !== undefined || regNo !== undefined || address !== undefined)) {
        bad("prescriber", "this paper names a hospital doctor: choose the right doctor instead of retyping one");
      }
      if (name !== undefined) push("prescriber_name", was.name, name);
      if (regNo !== undefined) push("prescriber_reg_no", was.regNo, regNo);
      if (address !== undefined) push("prescriber_address", was.address, address);
      if (p.rxDate !== undefined) {
        if (bill.sale === null) bad("prescriber.rxDate", "a paper ticket's date is the visit's; it is not corrected here");
        const rxDate = p.rxDate.trim();
        if (!isIsoDate(rxDate) || rxDate > istDateOf(bill.sale.soldAt)) bad("prescriber.rxDate", "the prescription's date is a real date, not after the day the medicine left");
        push("rx_date", was.rxDate, rxDate);
      }
    }
  }
  const c = input.collector;
  if (c !== undefined) {
    if (bill.collector === null) throw new PharmacyError("nothing_to_correct", "no attendant was recorded as collecting this bill's medicine");
    if (c.name !== undefined) {
      const name = c.name.trim();
      if (name === "" || name.length > GUARDIAN_NAME_MAX) bad("collector.name", "write the attendant's name as they gave it");
      push("collector_name", bill.collector.name, name);
    }
    if (c.relation !== undefined) {
      if (!(GUARDIAN_RELATIONS as readonly string[]).includes(c.relation)) bad("collector.relation", "choose the attendant's relation from the list");
      push("collector_relation", bill.collector.relation, c.relation);
    }
  }
  if (input.remark !== undefined) {
    const remark = (input.remark ?? "").trim();
    if (remark.length > BILL_REMARK_MAX) bad("remark", `a bill's remark is at most ${String(BILL_REMARK_MAX)} characters`);
    push("remark", bill.remark, remark === "" ? null : remark);
  }
  if (input.phone !== undefined) {
    const phone = input.phone.replace(/[\s-]/g, "").replace(/^\+?91(?=\d{10}$)/, "");
    if (!/^[6-9]\d{9}$/.test(phone)) bad("phone", "a mobile number of ten digits, starting 6 to 9");
    push("phone", bill.phone, phone);
  }
  return out;
}

export type BillCorrectionResult = {
  actId: string;
  corrections: BillCorrectionView[];
  /** A phone correction's bill message: the outbox row, or why none was queued (a zero bill, messages stopped). */
  message: { id: string | null; skipped: BillEnqueueSkip | null } | null;
};

async function views(db: Db | Tx, rows: readonly CorrectionRow[]): Promise<BillCorrectionView[]> {
  const names = await userNames(db, rows.map((r) => r.correctedBy));
  return rows.map((r) => ({
    id: r.id, actId: r.actId, field: r.field, oldValue: r.oldValue, newValue: r.newValue, reason: r.reason,
    correctedBy: r.correctedBy, correctedByName: names.get(r.correctedBy) ?? r.correctedBy, correctedAt: r.correctedAt.toISOString(),
  }));
}

/**
 * Correct one posted bill (`invoiceId`). `input` is what the client sent, judged here whole: a key outside
 * reason / prescriber / collector / remark / phone refuses the request before anything is read.
 */
export async function correctBill(db: Db, actor: Actor, invoiceId: string, input: unknown, now: Date): Promise<BillCorrectionResult> {
  if (actor.type !== "user" || !(await hasPermission(db, actor.id, BILLS_CORRECT, "hospital"))) {
    throw new PharmacyError("permission_denied", `correcting a bill needs ${BILLS_CORRECT}`);
  }
  const keys = input !== null && typeof input === "object" ? Object.keys(input) : [];
  const refused = keys.filter((k) => !(ALLOWED_KEYS as readonly string[]).includes(k));
  if (refused.length > 0) {
    throw new PharmacyError(
      "correction_not_allowed",
      `a correction changes the prescriber, the collector, the remark or the phone; ${refused.join(", ")} ${refused.length === 1 ? "is" : "are"} money, lines or the patient — cancel or return the bill instead`,
      { fields: refused },
    );
  }
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    if (issue?.code === "unrecognized_keys") {
      throw new PharmacyError("correction_not_allowed", `${issue.keys.join(", ")} cannot be corrected here`, { fields: issue.keys });
    }
    throw new PharmacyError("invalid_correction", issue?.message ?? "the correction does not read", { field: issue?.path.join(".") ?? null });
  }
  const ask = parsed.data;
  const reason = ask.reason.trim();
  if (reason === "") throw new PharmacyError("reason_required", "say why the bill is corrected");

  const bill = await loadBill(db, invoiceId);
  const closes = new Date(bill.issuedAt.getTime() + CORRECTION_WINDOW_DAYS * DAY_MS);
  if (now.getTime() > closes.getTime()) {
    throw new PharmacyError("correction_window_closed", `bill ${bill.invoiceNo} is more than ${String(CORRECTION_WINDOW_DAYS)} days old; it is corrected only by a cancel or a return now`, {
      issuedAt: bill.issuedAt.toISOString(), closedAt: closes.toISOString(),
    });
  }
  const changes = await changesOf(db, bill, ask);
  if (changes.length === 0) throw new PharmacyError("nothing_to_correct", `bill ${bill.invoiceNo} already reads that`);

  const prescriberChanged = changes.some((c) => PRESCRIBER_FIELDS.includes(c.field));
  if (prescriberChanged && bill.scheduled) {
    const inCharge = await actorHoldsAnyRole(db as unknown as Tx, actor.id, [IN_CHARGE_ROLE]);
    if (!inCharge || bill.sellers.includes(actor.id)) {
      throw new PharmacyError(
        "correction_needs_incharge",
        "the prescriber on a bill with a Schedule H/H1 medicine is corrected by the pharmacy in-charge, who did not sell it, with the filed prescription in front of them",
        { reason: inCharge ? "seller" : "not_incharge" },
      );
    }
  }

  const actId = newId();
  return withTx(db, async (tx) => {
    const after = (field: BillCorrectionField): Change | undefined => changes.find((c) => c.field === field);
    let message: BillCorrectionResult["message"] = null;
    if (bill.sale !== null) {
      const set: Partial<typeof pharmacyRetailSales.$inferInsert> = {};
      if (after("prescriber_name") !== undefined) set.rxPrescriberName = after("prescriber_name")!.newValue;
      if (after("prescriber_reg_no") !== undefined) set.rxPrescriberRegNo = after("prescriber_reg_no")!.newValue;
      if (after("prescriber_address") !== undefined) set.rxPrescriberAddress = after("prescriber_address")!.newValue;
      if (after("rx_date") !== undefined) set.rxDate = after("rx_date")!.newValue;
      if (after("remark") !== undefined) set.billRemark = after("remark")!.newValue;
      if (Object.keys(set).length > 0) await tx.update(pharmacyRetailSales).set(set).where(eq(pharmacyRetailSales.id, bill.sale.id));
    } else {
      // A paper ticket's prescriber stays on the prescription as typed (opd's row); the correction rows carry it.
      const set: Partial<typeof pharmacyDispenses.$inferInsert> = {};
      if (after("collector_name") !== undefined) set.collectorName = after("collector_name")!.newValue;
      if (after("collector_relation") !== undefined) set.collectorRelation = after("collector_relation")!.newValue;
      if (after("remark") !== undefined) set.billRemark = after("remark")!.newValue;
      if (Object.keys(set).length > 0) await tx.update(pharmacyDispenses).set(set).where(eq(pharmacyDispenses.id, bill.dispense!.id));
    }
    const phone = after("phone");
    if (phone !== undefined && phone.newValue !== null) {
      message = await enqueueBillMessage(tx, {
        patientId: bill.patientId, invoiceId: bill.invoiceId, occurredAt: now, sourceEventId: null, toPhone: phone.newValue, resendKey: actId,
      });
    }
    const rows = await tx.insert(pharmacyBillCorrections).values(changes.map((c) => ({
      id: newId(), actId, invoiceId: bill.invoiceId, dispenseId: bill.dispense?.id ?? null, retailSaleId: bill.sale?.id ?? null,
      field: c.field, oldValue: c.oldValue, newValue: c.newValue, reason, scheduled: bill.scheduled,
      correctedBy: actor.id, correctedAt: now, notificationId: c.field === "phone" ? message?.id ?? null : null,
    }))).returning();
    return { actId, corrections: await views(tx, [...rows].sort((a, b) => a.seq - b.seq)), message };
  });
}

/** What the correction sheet shows for one bill, found by its number: what it reads now, and its corrections. */
export type BillForCorrection = {
  invoiceId: string;
  invoiceNo: string;
  issuedAt: string;
  /** The last instant a correction is taken (30 days from the bill); `open` is false after it. */
  windowClosesAt: string;
  open: boolean;
  /** `walk_in` / `downtime`: a sale at the counter; `counter`: an OPD desk ticket. */
  kind: "walk_in" | "downtime" | "counter";
  saleId: string | null;
  dispenseId: string | null;
  dispenseNo: string | null;
  patient: { id: string; uhid: string; name: string };
  scheduled: boolean;
  soldByNames: string[];
  /** What may be corrected of the prescriber: an outside one's words, a paper ticket's, or nothing (a doctor's e-Rx, none). */
  prescriberEditable: "outside" | "paper" | null;
  prescriber: { name: string; regNo: string | null; address: string | null; rxDate: string | null; doctorId: string | null } | null;
  /** A prescriber correction on this bill is the in-charge's, who did not sell it. */
  prescriberNeedsInCharge: boolean;
  /** The filed prescription photo, shown beside the form. */
  documentId: string | null;
  collector: { name: string; relation: string } | null;
  remark: string | null;
  phone: string | null;
  corrections: BillCorrectionView[];
};

export async function billForCorrection(db: Db, actor: Actor, invoiceNo: string, now: Date): Promise<BillForCorrection> {
  if (actor.type !== "user" || !(await hasPermission(db, actor.id, BILLS_CORRECT, "hospital"))) {
    throw new PharmacyError("permission_denied", `correcting a bill needs ${BILLS_CORRECT}`);
  }
  const no = invoiceNo.trim();
  const [inv] = no === "" ? [] : await db.select({ id: invoices.id }).from(invoices).where(eq(invoices.invoiceNo, no));
  if (inv === undefined) throw new PharmacyError("not_found", `no bill numbered "${no}"`);
  const bill = await loadBill(db, inv.id);
  // The patient's name and phone on the sheet are a PHI read, logged by the patient module.
  const visible = await getPatient(db, actor, bill.patientId);
  if (visible === null) throw new PharmacyError("not_found", `no bill numbered "${no}"`);
  const names = await userNames(db, bill.sellers);
  const closes = new Date(bill.issuedAt.getTime() + CORRECTION_WINDOW_DAYS * DAY_MS);
  return {
    invoiceId: bill.invoiceId, invoiceNo: bill.invoiceNo, issuedAt: bill.issuedAt.toISOString(),
    windowClosesAt: closes.toISOString(), open: now.getTime() <= closes.getTime(),
    kind: bill.sale === null ? "counter" : bill.sale.channel === "downtime" ? "downtime" : "walk_in",
    saleId: bill.sale?.id ?? null, dispenseId: bill.dispense?.id ?? null, dispenseNo: bill.dispense?.dispenseNo ?? null,
    patient: { id: visible.patient.id, uhid: visible.patient.uhid, name: visible.patient.name },
    scheduled: bill.scheduled, soldByNames: bill.sellers.map((id) => names.get(id) ?? id),
    prescriberEditable: bill.prescriberKind === "outside" || bill.prescriberKind === "paper" ? bill.prescriberKind : null,
    prescriber: bill.prescriber === null ? null : { ...bill.prescriber, doctorId: bill.doctorId },
    prescriberNeedsInCharge: bill.scheduled,
    documentId: bill.documentId, collector: bill.collector, remark: bill.remark, phone: bill.phone,
    corrections: await views(db, bill.corrections),
  };
}

/** The last correction of each of these bills (any field): when, and by whom — what a reprint and the sale view say. */
export async function lastCorrectionOf(db: Db | Tx, invoiceIds: readonly string[]): Promise<Map<string, { at: Date; by: string }>> {
  if (invoiceIds.length === 0) return new Map();
  const rows = await db.select({ invoiceId: pharmacyBillCorrections.invoiceId, at: pharmacyBillCorrections.correctedAt, by: pharmacyBillCorrections.correctedBy })
    .from(pharmacyBillCorrections).where(inArray(pharmacyBillCorrections.invoiceId, [...new Set(invoiceIds)]))
    .orderBy(asc(pharmacyBillCorrections.seq));
  return new Map(rows.map((r) => [r.invoiceId, { at: r.at, by: r.by }] as const));
}

/**
 * The prescriber corrections of these bills' registers (`registers.ts`): per walk-in sale or desk ticket, the
 * corrected name, registration number and address, and when and by whom the last of them was made.
 */
export async function prescriberCorrections(
  db: Db | Tx, bills: { saleIds: readonly string[]; dispenseIds: readonly string[] },
): Promise<Map<string, { name: string | null; regNo: string | null; address: string | null; touched: Set<BillCorrectionField>; at: Date; by: string }>> {
  const out = new Map<string, { name: string | null; regNo: string | null; address: string | null; touched: Set<BillCorrectionField>; at: Date; by: string }>();
  const where = [
    ...(bills.saleIds.length === 0 ? [] : [inArray(pharmacyBillCorrections.retailSaleId, [...new Set(bills.saleIds)])]),
    ...(bills.dispenseIds.length === 0 ? [] : [inArray(pharmacyBillCorrections.dispenseId, [...new Set(bills.dispenseIds)])]),
  ];
  if (where.length === 0) return out;
  const rows = await db.select().from(pharmacyBillCorrections)
    .where(and(inArray(pharmacyBillCorrections.field, ["prescriber_name", "prescriber_reg_no", "prescriber_address"]), or(...where)))
    .orderBy(asc(pharmacyBillCorrections.seq));
  for (const r of rows) {
    const key = r.retailSaleId ?? r.dispenseId!;
    const o = out.get(key) ?? { name: null, regNo: null, address: null, touched: new Set<BillCorrectionField>(), at: r.correctedAt, by: r.correctedBy };
    if (r.field === "prescriber_name") o.name = r.newValue;
    if (r.field === "prescriber_reg_no") o.regNo = r.newValue;
    if (r.field === "prescriber_address") o.address = r.newValue;
    o.touched.add(r.field);
    o.at = r.correctedAt;
    o.by = r.correctedBy;
    out.set(key, o);
  }
  return out;
}
