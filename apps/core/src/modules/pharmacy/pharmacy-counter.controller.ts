import { Body, Controller, Get, Headers, Inject, Param, Post, Put, Query } from "@nestjs/common";
import { z } from "zod";
import { CONFIG, DB, DOCUMENT_STORE, MODULE_REGISTRY } from "../../kernel/tokens";
import { withTx } from "../../kernel/db/client";
import { CurrentActor, RequirePermission } from "../../kernel/auth/decorators";
import { collectOrderKinds } from "../../kernel/orders/kinds";
import { withIdempotency } from "../billing";
import { claimDispense, findAtCounter, openBalanceDispense, suggestAtCounter } from "./claim";
import { takeOverDispense } from "./takeover";
import { patientCredit } from "./credit-notes";
import { patientPharmacyBills } from "./ticket-books";
import type { PatientPharmacyBill } from "./ticket-books";
import type { PatientCredit } from "./credit-notes";
import type { CounterSuggestion } from "./claim";
import { enterPaperPrescription, paperRxContext } from "./paper-rx";
import type { PaperRxContext } from "./paper-rx";
import { searchShelfAt } from "./retail";
import { findStoreByCode } from "../materials";
import { cachedShelfIndex, matchOpenLines } from "./auto-match";
import { OPD_PHARMACY_STORE_CODE, istDateOf } from "./config";
import { PHARMACY_IDEMPOTENT_ROUTES, billPreviewQuery, discountAskSchema, discountFromQuery, discountOnBillSchema, idSchema, parsed, toHttp } from "./pharmacy-http";
import { closingFor } from "./closing";
import { loadPharmacySettings, updatePharmacySettings } from "./settings";
import type { PharmacySettings } from "./settings";
import type { Closing } from "./closing";
import { patientRail } from "./patient-rail";
import type { PatientRail } from "./patient-rail";
import { confirmSlip, getDispense, listQueue } from "./queue";
import type { Quote } from "./quote";
import { askDispenseDiscount, billDispense, previewDispenseBill } from "./bill";
import type { BillPreview } from "./bill";
import { discountRequestStatus } from "./discount";
import { handOverDispense } from "./handover";
import { captureRetainedPrescription } from "./controlled-dispense";
import { labelFor } from "./label";
import { pickDispense } from "./pick";
import { addDispenseLine } from "./add-line";
import { checkPickScan } from "./scan";
import { DECLINE_REASON_CODES, cancelDispense, checkedAlternativesFor, declineLine, placementsFor, precheckTicket, verifyDispense, writtenQuoteFor } from "./verify";
import { cancelBilledDispense } from "./refund";
import { authorisationDetail, decideAuthorisation, requestAuthorisation } from "./authorisations";
import { askSteward, stewardRequestDetail, stewardStates } from "./antimicrobial";
import type { StewardLineState, StewardRequestDetail, StewardVerdict } from "./antimicrobial";
import type { AuthorisationDetail } from "./authorisations";
import type { AuthorisationRow } from "./authorisation-reads";
import { reorderAdvice } from "./replenishment";
import { acceptLevelSuggestions, levelSuggestions, rejectLevelSuggestion, runLevelSuggestions } from "./levels";
import type { LevelPreview, LevelRunSummary } from "./levels";
import { acceptReturn } from "./returns";
import { h1Register } from "./registers";
import { LEAKAGE_STORE_CODES, pharmacyLeakage } from "./leakage";
import type { LeakageReport } from "./leakage";
import { counterSummaryFor } from "./summary";
import type { CounterSummaryView } from "./summary";
import type { H1Register } from "./registers";
import type { ReturnResult } from "./returns";
import type { ReorderAdvice } from "./replenishment";
import type { CancelBilledResult } from "./refund";
import { GUARDIAN_NAME_MAX, GUARDIAN_RELATIONS } from "@hmis/contracts";
import type { Actor } from "@hmis/contracts";
import type { AppConfig } from "../../kernel/config";
import type { DocumentStore } from "../../kernel/documents/store";
import type { Db } from "../../kernel/db/client";
import type { ModuleRegistry } from "../../kernel/modules/loader";
import type { FindResult } from "./claim";
import type { DispenseView, QueueRow } from "./queue";
import type { CheckedAlternative, LinePrecheck } from "./verify";
import type { RetailShelfEntry } from "./retail";
import type { LabelData } from "./label";
import { dispensePaper, dispensePrintJobs, sendDispensePaper } from "./print";
import type { PrintJobView, SendPaperResult } from "./print";
import { addShortBookEntry, listCounterShortBook, listOpenShortBook, resolveShortBookEntry } from "./short-book";
import type { ShortBookEntry, ShortBookView } from "./short-book";
import { myShift } from "./shift";
import type { MyShift } from "./shift";
import type { RenderedDocument } from "../../kernel/printing/render";

const paperRxBody = z.object({
  patientId: idSchema,
  doctorId: idSchema.optional(),
  /** 2026-09-30 (owner) — an OUTSIDE doctor's paper: name; registration number and address for H/H1 (checked in the service). */
  outside: z.object({
    name: z.string().trim().min(1).max(120),
    registrationNo: z.string().max(60).nullable().optional(),
    address: z.string().max(300).nullable().optional(),
  }).optional(),
  rxDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  photo: z.object({ mimeType: z.enum(["image/jpeg", "image/png", "application/pdf"]), imageBase64: z.string().min(1) }).optional(),
  lines: z.array(z.object({
    itemId: idSchema,
    qtyBase: z.number().int().positive().max(100_000),
    dose: z.string().max(60).optional(),
    frequency: z.string().max(60).optional(),
    durationDays: z.number().int().positive().max(365).nullable().optional(),
    instructions: z.string().max(200).nullable().optional(),
  })).min(1).max(30),
});
/** Spec #1055, ruling 0094 — a medicine added to the ticket by hand: not prescribed, or written on the doctor's paper. */
const addLineBody = z.object({
  itemId: idSchema,
  reason: z.enum(["not_prescribed", "paper"]),
  qtyBase: z.number().int().positive().max(100_000),
  dose: z.string().max(60).optional(),
  frequency: z.string().max(60).optional(),
  durationDays: z.number().int().positive().max(365).nullable().optional(),
  instructions: z.string().max(200).nullable().optional(),
  photo: z.object({ mimeType: z.enum(["image/jpeg", "image/png", "application/pdf"]), imageBase64: z.string().min(1) }).optional(),
  prescriber: z.object({ name: z.string().max(120).nullable().optional(), registrationNo: z.string().max(60).nullable().optional() }).optional(),
});
const claimBody = z.object({ dispenseId: idSchema, door: z.enum(["rx_qr", "patient_qr", "token", "uhid"]) });
const verifyBody = z.object({
  lines: z.array(z.object({
    lineIdx: z.number().int().nonnegative(),
    qtyBase: z.number().int().positive(),
    dispensedMedicineId: idSchema.optional(),
    patientConsent: z.boolean().optional(),
  })),
});
const reasonBody = z.object({ reason: z.string().min(1).max(240) });
/** Spec #1064 — a decline's words, and (optional) its reason from the desk's short list; `not_in_stock` records lost demand. */
const declineBody = reasonBody.extend({ reasonCode: z.enum(DECLINE_REASON_CODES).optional() });
const refundBody = z.object({ reason: z.string().min(3).max(500), reasonClass: z.enum(["mistake", "genuine"]) });
const returnBody = z.object({
  lines: z.array(z.object({ lineIdx: z.number().int().nonnegative(), qtyBase: z.number().int().positive() })).min(1).max(50),
  sealedIntact: z.literal(true),
  reason: z.string().min(3).max(500),
  reasonClass: z.enum(["mistake", "genuine"]),
  /** Owner ruling 2026-10-03 — where loose units go: the loose tray (sealed in the pocket) or the damage tray (our mistake). */
  looseTo: z.enum(["loose", "damage"]).optional(),
  /** Owner ruling 2026-10-02 — `credit` keeps the amount as pharmacy credit instead of asking for a refund. */
  settle: z.enum(["refund", "credit"]).optional(),
});
const pickBody = z.object({
  lines: z.array(z.object({
    lineIdx: z.number().int().nonnegative(),
    qtyBase: z.number().int().positive().optional(),
    pickNote: z.string().max(240).optional(),
    /** Walk 2026-11-13 (#1055) — why the line is short: the shelf (owes a balance) or the patient's ask (owes nothing). */
    short: z.enum(["shelf", "patient"]).optional(),
    batchId: idSchema.optional(),
    /** P13 — the code read off the pack in hand. */
    scan: z.string().min(1).max(200).optional(),
  })).optional(),
});
const billBody = z.object({
  tenders: z.array(z.object({ mode: z.enum(["cash", "upi", "card"]), amountPaise: z.number().int().nonnegative(), refText: z.string().max(120).optional() })),
  panNumber: z.string().max(20).optional(),
  form60: z.boolean().optional(),
  changeGivenPaise: z.number().int().nonnegative().optional(),
  tags: z.array(z.string().min(1)).optional(),
  /** GAP A3b — on credit, on the owner's granted approval; billing checks the grant against the dispense and amount. */
  credit: z.object({ reason: z.string().trim().min(1).max(500), approvalId: z.string().min(1).max(64) }).optional(),
  /** OWNER RULING 2026-09-30 — the sale discount, and above 10% its granted approval (`discount.ts`). */
  discount: discountOnBillSchema.optional(),
  /** Owner ruling 2026-10-02 — pharmacy credit kept at a return, spent on this bill first. */
  useCreditPaise: z.number().int().positive().optional(),
  /** Spec #1023 — the preview said this bill is free. The server decides; this only lets it arrive with no tender. */
  free: z.literal(true).optional(),
}).refine((b) => b.tenders.length > 0 || b.credit !== undefined || b.useCreditPaise !== undefined || b.free === true, { message: "a bill is paid by a tender, by pharmacy credit, or on the owner's credit", path: ["tenders"] });
/** P1 — the short book. `itemId` when the counter knows the drug; the name as said otherwise. */
const shortBookBody = z.object({
  itemId: idSchema.optional(),
  drugName: z.string().max(200),
  qtyWanted: z.number().int().positive().max(100_000).optional(),
  source: z.enum(["desk", "agent", "reorder"]),
  dispenseId: idSchema.optional(),
  storeCode: z.string().min(1).max(40).optional(),
});
const resolveShortBody = z.object({ resolution: z.enum(["ordered", "received", "dismissed"]) });
/** Spec #1067 — Accept one suggested level, or every ticked one; Reject one with a reason. */
const acceptLevelsBody = z.object({ ids: z.array(idSchema).min(1).max(500) });
const rejectLevelBody = z.object({ reason: z.string().max(500) });
/** Spec #1046 D3 — `documents` narrows the paper: the bill at payment, the labels at hand-over; absent, both. */
const paperDocuments = z.array(z.enum(["pharmacy_bill", "pharmacy_labels"])).min(1).max(2);
const printBody = z.object({ reprint: z.boolean().optional(), documents: paperDocuments.optional() });
const handoverBody = z.object({
  /** D7 — token or the phone's last four; spec #1046 D1 — or who collected it: the patient, or a named attendant and their relation. */
  identity: z.union([
    z.object({ via: z.enum(["token", "phone_last4"]), value: z.string().min(1).max(12) }),
    z.object({ via: z.literal("collected_by"), who: z.literal("self") }),
    z.object({ via: z.literal("collected_by"), who: z.literal("attendant"), name: z.string().trim().min(1).max(GUARDIAN_NAME_MAX), relation: z.enum(GUARDIAN_RELATIONS) }),
  ]).optional(),
  /** PHARMACY P6 — a controlled line's hand-over (`controlled-dispense.ts`). */
  controlled: z.object({
    witness: z.object({ username: z.string().min(1).max(64), pin: z.string().min(1).max(32) }),
    collectedBy: z.object({ name: z.string().max(120), relation: z.string().max(60), idProof: z.string().max(120) }),
    retainedDocumentId: idSchema,
    endorsed: z.boolean().optional(),
  }).optional(),
});
const retainedBody = z.object({ photo: z.object({ mimeType: z.enum(["image/jpeg", "image/png", "application/pdf"]), imageBase64: z.string().min(1) }) });

/**
 * PLAN 16c T3 — the counter's routes. `decls` come from the INSTALLED registry (17a F2), the
 * idempotency claim wraps the transaction rather than living inside it (the lab desk's shape),
 * and every route is gated by `@RequirePermission` alone.
 */
@Controller("pharmacy")
export class PharmacyCounterController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly cfg: AppConfig,
    @Inject(MODULE_REGISTRY) private readonly registry: ModuleRegistry,
    @Inject(DOCUMENT_STORE) private readonly documents: DocumentStore,
  ) {}

  private decls() { return collectOrderKinds(this.registry); }

  private readonly shelfForPoll = cachedShelfIndex(() => this.db);

  @RequirePermission("pharmacy.dispense.read", "hospital")
  @Get("queue")
  async queue(@CurrentActor() actor: Actor, @Query("serviceDate") serviceDate?: string): Promise<{ items: QueueRow[] }> {
    return { items: await listQueue(this.db, actor, { serviceDate: serviceDate ?? istDateOf(new Date()) }) };
  }

  /**
   * OWNER RULING 2026-10-02 — the desk's settings (quick desk mode). Read by anyone at the desk, because
   * the desk draws itself by it; changed under `pharmacy.licences.manage`, audited in `settings.ts`.
   */
  @RequirePermission("pharmacy.dispense.read", "hospital")
  @Get("settings")
  async settings(): Promise<{ settings: PharmacySettings }> {
    return { settings: await loadPharmacySettings(this.db) };
  }

  @RequirePermission("pharmacy.licences.manage", "hospital")
  @Put("settings")
  async changeSettings(@CurrentActor() actor: Actor, @Body() body: unknown): Promise<{ settings: PharmacySettings }> {
    const b = parsed(z.object({ quickDesk: z.boolean() }).strict(), body);
    try {
      return { settings: await withTx(this.db, (tx) => updatePharmacySettings(tx, actor, b, new Date())) };
    } catch (e) {
      return toHttp(e);
    }
  }

  @RequirePermission("pharmacy.dispense.read", "hospital")
  @Get("find")
  async find(@CurrentActor() actor: Actor, @Query("q") q?: string): Promise<FindResult> {
    try {
      return await findAtCounter(this.db, this.cfg, actor, q ?? "", new Date());
    } catch (e) {
      return toHttp(e);
    }
  }

  /** As the pharmacist types: who the words could be. Same gate as `find`, which the tap then runs. */
  @RequirePermission("pharmacy.dispense.read", "hospital")
  @Get("find/suggest")
  async suggest(@CurrentActor() actor: Actor, @Query("q") q?: string): Promise<{ items: CounterSuggestion[] }> {
    try {
      return { items: await suggestAtCounter(this.db, actor, (q ?? "").slice(0, 100), new Date()) };
    } catch (e) {
      return toHttp(e);
    }
  }

  @RequirePermission("pharmacy.dispense.read", "hospital")
  @Get("dispenses/:id")
  async one(@CurrentActor() actor: Actor, @Param("id") id: string): Promise<DispenseView> {
    try {
      /* A ticket claimed before the salt match shipped is matched when its holder opens it (idempotent). */
      await matchOpenLines(this.db, actor, id, new Date(), { shelf: this.shelfForPoll });
      return await getDispense(this.db, actor, id);
    } catch (e) {
      return toHttp(e);
    }
  }

  /** P13 — what a pack scan says about a line, as the pack is scanned. Nothing is reserved. */
  @RequirePermission("pharmacy.dispense.place", "hospital")
  @Get("dispenses/:id/lines/:idx/scan")
  async scan(@Param("id") id: string, @Param("idx") idx: string, @Query("code") code?: string): Promise<{ itemCode: string; batchNo: string | null; expiryDate: string | null }> {
    const q = parsed(z.object({ idx: z.coerce.number().int().nonnegative(), code: z.string().min(1).max(200) }), { idx, code });
    try {
      return await checkPickScan(this.db, id, q.idx, q.code);
    } catch (e) {
      return toHttp(e);
    }
  }

  /** WHAT CLOSED (the board's three boxes): the ticket, the money as the invoice and receipt record it, the registers. */
  @RequirePermission("pharmacy.dispense.read", "hospital")
  @Get("dispenses/:id/closing")
  async closing(@CurrentActor() actor: Actor, @Param("id") id: string): Promise<Closing> {
    try {
      return await closingFor(this.db, actor, id);
    } catch (e) {
      return toHttp(e);
    }
  }

  /**
   * WHO IS AT THE WINDOW (the board's left rail) — read ONCE when the ticket is opened, never polled:
   * it records a PHI access, and `getDispense` is on a fifteen-second poll.
   */
  @RequirePermission("pharmacy.dispense.read", "hospital")
  @Get("dispenses/:id/patient")
  async patientRail(@CurrentActor() actor: Actor, @Param("id") id: string): Promise<PatientRail> {
    try {
      return await patientRail(this.db, actor, id, new Date());
    } catch (e) {
      return toHttp(e);
    }
  }

  /** PD-7 C3 — each equivalent comes back already put to this patient's check (`checkedAlternativesFor`). */
  @RequirePermission("pharmacy.dispense.read", "hospital")
  @Get("dispenses/:id/lines/:idx/alternatives")
  async alternatives(@CurrentActor() actor: Actor, @Param("id") id: string, @Param("idx") idx: string): Promise<{ items: CheckedAlternative[]; written: Quote | null }> {
    try {
      const now = new Date();
      /* `written` — the line as the doctor wrote it, quoted — is what the co-pilot's "saves ₹x a strip" is measured against. */
      const items = await checkedAlternativesFor(this.db, actor, id, Number(idx), now);
      return { items, written: items.length === 0 ? null : await writtenQuoteFor(this.db, id, Number(idx), now) };
    } catch (e) {
      return toHttp(e);
    }
  }

  /**
   * PD-9 (owner ruling 2026-09-19) — ask THE PRESCRIBER to authorise one refusal on one line. The
   * counter's permission to ask; the Act's registration inside (`requestAuthorisation`).
   */
  @RequirePermission("pharmacy.dispense.place", "hospital")
  @Post("dispenses/:id/lines/:idx/authorisations")
  async askPrescriber(@CurrentActor() actor: Actor, @Param("id") id: string, @Param("idx") idx: string, @Body() body: unknown): Promise<AuthorisationRow> {
    const lineIdx = parsed(z.object({ idx: z.coerce.number().int().nonnegative() }), { idx }).idx;
    const input = parsed(z.object({
      book: z.enum(["allergy", "interaction", "duplicate", "drug_disease", "substitution"]), about: z.string().min(1).max(200),
      note: z.string().max(500).optional(), medicineId: idSchema.optional(),
    }), body);
    try {
      return await requestAuthorisation(this.db, actor, { dispenseId: id, lineIdx, ...input }, new Date());
    } catch (e) {
      return toHttp(e);
    }
  }

  /** PD-9 — the request as the prescriber reads it. The doctor's permission; the prescriber alone inside. */
  @RequirePermission("opd.consult", "hospital")
  @Get("authorisations/:id")
  async authorisation(@CurrentActor() actor: Actor, @Param("id") id: string): Promise<AuthorisationDetail> {
    try {
      return await authorisationDetail(this.db, actor, id);
    } catch (e) {
      return toHttp(e);
    }
  }

  /** PD-9 — the prescriber authorises or declines, with a reason. */
  @RequirePermission("opd.consult", "hospital")
  @Post("authorisations/:id/decision")
  async decide(@CurrentActor() actor: Actor, @Param("id") id: string, @Body() body: unknown): Promise<AuthorisationRow> {
    const input = parsed(z.object({ authorise: z.boolean(), reason: z.string().max(500) }), body);
    try {
      return await decideAuthorisation(this.db, actor, id, input, new Date());
    } catch (e) {
      return toHttp(e);
    }
  }

  /**
   * STAGE D5 — ask the ANTIMICROBIAL STEWARD to approve one restricted line (its moiety set on this dispense). The
   * counter's permission to ask, as for the prescriber; the Act's registration inside (`askSteward`). The decision is
   * made in /approvals.
   */
  @RequirePermission("pharmacy.dispense.place", "hospital")
  @Post("dispenses/:id/lines/:idx/steward")
  async askSteward(@CurrentActor() actor: Actor, @Param("id") id: string, @Param("idx") idx: string, @Body() body: unknown): Promise<StewardVerdict> {
    const lineIdx = parsed(z.object({ idx: z.coerce.number().int().nonnegative() }), { idx }).idx;
    const input = parsed(z.object({
      indication: z.string().min(1).max(300), cultureSent: z.boolean(), plannedDays: z.number().int().min(1).max(90), note: z.string().max(500).optional(),
    }), body);
    try {
      return await askSteward(this.db, actor, id, lineIdx, input, new Date());
    } catch (e) {
      return toHttp(e);
    }
  }

  /** STAGE D5 — where each restricted line of this ticket stands with the steward (the desk's line note and its ⋯ ask). */
  @RequirePermission("pharmacy.dispense.read", "hospital")
  @Get("dispenses/:id/steward")
  async stewardLines(@CurrentActor() actor: Actor, @Param("id") id: string): Promise<{ lines: StewardLineState[] }> {
    try {
      return { lines: await stewardStates(this.db, actor, id) };
    } catch (e) {
      return toHttp(e);
    }
  }

  /** STAGE D5 — the steward reads the prescription line the request is about, and whose it is, beside the inbox card. */
  @RequirePermission("pharmacy.antimicrobial.approve", "hospital")
  @Get("steward-requests/:approvalId")
  async stewardRequest(@CurrentActor() actor: Actor, @Param("approvalId") approvalId: string): Promise<StewardRequestDetail> {
    try {
      return await stewardRequestDetail(this.db, actor, approvalId);
    } catch (e) {
      return toHttp(e);
    }
  }

  /** C3b — the ticket's own lines, put to the check before anyone walks to the shelf (`precheckTicket`). */
  @RequirePermission("pharmacy.dispense.read", "hospital")
  @Get("dispenses/:id/precheck")
  async precheck(@CurrentActor() actor: Actor, @Param("id") id: string): Promise<{ lines: LinePrecheck[] }> {
    try {
      return await precheckTicket(this.db, actor, id, new Date());
    } catch (e) {
      return toHttp(e);
    }
  }

  /**
   * PD-5b — what a line the catalogue could not place may be read as. The counter's own permission,
   * not the downtime clerk's (`/pharmacy/downtime/shelf`): the search is part of working a ticket,
   * and the act that places the line is still verify's, by a registered pharmacist.
   */
  @RequirePermission("pharmacy.dispense.place", "hospital")
  @Get("dispenses/:id/lines/:idx/shelf")
  async shelf(@Param("id") id: string, @Param("idx") idx: string, @Query("q") q?: string): Promise<{ items: RetailShelfEntry[] }> {
    const input = parsed(z.object({ idx: z.coerce.number().int().nonnegative(), q: z.string().max(200).default("") }), { idx, q });
    try {
      return { items: await placementsFor(this.db, id, input.idx, input.q, new Date()) };
    } catch (e) {
      return toHttp(e);
    }
  }

  /** Owner 2026-10-03 — on the patient's profile: their pharmacy bills, each with its ticket and credit notes. */
  @RequirePermission("billing.invoice.read", "hospital", { alsoAdmits: ["pharmacy.dispense.read", "pharmacy.reports.read", "billing.dues.patient.read"] })
  @Get("patients/:patientId/pharmacy-bills")
  async pharmacyBills(@CurrentActor() actor: Actor, @Param("patientId") patientId: string): Promise<{ bills: PatientPharmacyBill[] }> {
    const id = parsed(z.string().min(1).max(64), patientId);
    try {
      return await patientPharmacyBills(this.db, actor, id);
    } catch (e) {
      return toHttp(e);
    }
  }

  /** Owner 2026-10-03 — on the patient's profile: their credit notes and the pharmacy credit available now. */
  @RequirePermission("billing.invoice.read", "hospital", { alsoAdmits: ["pharmacy.dispense.read", "pharmacy.reports.read", "billing.dues.patient.read"] })
  @Get("patients/:patientId/credit")
  async credit(@CurrentActor() actor: Actor, @Param("patientId") patientId: string): Promise<PatientCredit> {
    const id = parsed(z.string().min(1).max(64), patientId);
    try {
      return await patientCredit(this.db, actor, id);
    } catch (e) {
      return toHttp(e);
    }
  }

  @RequirePermission("pharmacy.dispense.place", "hospital")
  @Post("dispenses")
  async claim(@CurrentActor() actor: Actor, @Body() body: unknown, @Headers("idempotency-key") key?: string): Promise<DispenseView> {
    const input = parsed(claimBody, body);
    try {
      return await withIdempotency(this.db, { actorId: actor.id, route: PHARMACY_IDEMPOTENT_ROUTES.claim, key }, input,
        () => claimDispense(this.db, actor, input, new Date()));
    } catch (e) {
      return toHttp(e);
    }
  }

  /**
   * Spec #1046 D6 — open the balance ticket ("rest tomorrow") of a handed-over dispense that still owes
   * (`claim.ts` `openBalanceDispense`). The answer is the new queued ticket, which the desk then claims.
   */
  @RequirePermission("pharmacy.dispense.place", "hospital")
  @Post("dispenses/:id/balance")
  async balance(@CurrentActor() actor: Actor, @Param("id") id: string): Promise<DispenseView> {
    try {
      return await openBalanceDispense(this.db, actor, id, new Date());
    } catch (e) {
      return toHttp(e);
    }
  }

  /** Owner 2026-10-03 — take over a colleague's held ticket, with a reason (`takeover.ts`). */
  @RequirePermission("pharmacy.dispense.place", "hospital")
  @Post("dispenses/:id/take-over")
  async takeOver(@CurrentActor() actor: Actor, @Param("id") id: string, @Body() body: unknown): Promise<DispenseView> {
    const input = parsed(z.object({ reason: z.string().trim().min(3).max(200) }), body);
    try {
      return await takeOverDispense(this.db, actor, id, input.reason, new Date());
    } catch (e) {
      return toHttp(e);
    }
  }

  @RequirePermission("pharmacy.dispense.place", "hospital")
  @Post("dispenses/:id/verify")
  async verify(@CurrentActor() actor: Actor, @Param("id") id: string, @Body() body: unknown, @Headers("idempotency-key") key?: string): Promise<DispenseView> {
    const input = parsed(verifyBody, body);
    try {
      return await withIdempotency(this.db, { actorId: actor.id, route: PHARMACY_IDEMPOTENT_ROUTES.verify, key }, { id, ...input },
        () => verifyDispense(this.db, actor, this.decls(), id, input, new Date()));
    } catch (e) {
      return toHttp(e);
    }
  }

  /**
   * Spec #1055, ruling 0094 — add a medicine to the ticket by hand (`add-line.ts`): any schedule but X and narcotics,
   * not prescribed or written on the doctor's paper; the books run on it, and a collected ticket holds it at once.
   */
  @RequirePermission("pharmacy.dispense.place", "hospital")
  @Post("dispenses/:id/lines")
  async addLine(@CurrentActor() actor: Actor, @Param("id") id: string, @Body() body: unknown, @Headers("idempotency-key") key?: string): Promise<DispenseView> {
    const input = parsed(addLineBody, body);
    try {
      return await withIdempotency(this.db, { actorId: actor.id, route: PHARMACY_IDEMPOTENT_ROUTES.addLine, key }, { id, ...input },
        () => addDispenseLine(this.db, this.documents, actor, this.decls(), id, {
          ...input, photo: input.photo === undefined ? undefined : { mimeType: input.photo.mimeType, bytes: Buffer.from(input.photo.imageBase64, "base64") },
        }, new Date()));
    } catch (e) {
      return toHttp(e);
    }
  }

  @RequirePermission("pharmacy.dispense.place", "hospital")
  @Post("dispenses/:id/pick")
  async pick(@CurrentActor() actor: Actor, @Param("id") id: string, @Body() body: unknown, @Headers("idempotency-key") key?: string): Promise<DispenseView> {
    const input = parsed(pickBody, body);
    try {
      return await withIdempotency(this.db, { actorId: actor.id, route: PHARMACY_IDEMPOTENT_ROUTES.pick, key }, { id, ...input },
        () => pickDispense(this.db, actor, this.decls(), id, input, new Date()));
    } catch (e) {
      return toHttp(e);
    }
  }

  /**
   * ═══ FD-31 — THE PHARMACIST'S CROSS-CONFIRMATION (OWNER RULING 2026-09-12) ═══
   *
   * `pharmacy.dispense.place` — the counter's own key, which the pharmacist working the queue
   * already holds. Deliberately NOT `pharmacy.dispense.scheduled`: that is the registered
   * pharmacist's hand-over grant for Schedule H, and gating this on it would mean an ordinary
   * transcribed slip could not be confirmed by the person actually at the window.
   *
   * No body. The attestation is "I have the slip and it matches"; anything this route asked the
   * pharmacist to type would be a second-hand copy of what the slip already says.
   */
  @RequirePermission("pharmacy.dispense.place", "hospital")
  @Post("dispenses/:id/confirm-slip")
  async confirmSlipRoute(@CurrentActor() actor: Actor, @Param("id") id: string): Promise<{ slipConfirmedBy: string | null; slipConfirmedAt: Date | null }> {
    try {
      const row = await confirmSlip(this.db, actor, id, new Date());
      return { slipConfirmedBy: row.slipConfirmedBy, slipConfirmedAt: row.slipConfirmedAt };
    } catch (e) {
      return toHttp(e);
    }
  }

  @RequirePermission("pharmacy.dispense.place", "hospital")
  @Get("dispenses/:id/bill/preview")
  async preview(@CurrentActor() actor: Actor, @Param("id") id: string, @Query() query: unknown): Promise<BillPreview> {
    const q = parsed(billPreviewQuery, query);
    const discount = discountFromQuery(q);
    try {
      return await previewDispenseBill(this.db, actor, id, new Date(), {
        ...(q.tender === undefined ? {} : { tender: q.tender }), ...(discount === undefined ? {} : { discount }),
      });
    } catch (e) {
      return toHttp(e);
    }
  }

  /**
   * OWNER RULING 2026-09-30 — ask for a discount above the pharmacist's 10% on THIS dispense. The server
   * prices it, reads the tier (the in-charge up to 25%, the owner above it or over ₹25,000) and files it
   * with that approver. The same key as the bill: whoever may take the money may ask.
   */
  @RequirePermission("billing.invoice.issue", "hospital")
  @Post("dispenses/:id/discount-requests")
  async askDiscount(@CurrentActor() actor: Actor, @Param("id") id: string, @Body() body: unknown): Promise<{ approvalId: string; tier: string; amountPaise: number }> {
    const ask = parsed(discountAskSchema, body);
    try {
      return await askDispenseDiscount(this.db, actor, id, ask, new Date());
    } catch (e) {
      return toHttp(e);
    }
  }

  /** Where a discount ask stands — the desk polls it and bills the moment it reads `granted`. */
  @RequirePermission("billing.invoice.issue", "hospital")
  @Get("discount-requests/:approvalId")
  async discountRequest(@Param("approvalId") approvalId: string): Promise<Awaited<ReturnType<typeof discountRequestStatus>>> {
    try {
      return await discountRequestStatus(this.db, approvalId);
    } catch (e) {
      return toHttp(e);
    }
  }

  @RequirePermission("billing.invoice.issue", "hospital")
  @Post("dispenses/:id/bill")
  async bill(@CurrentActor() actor: Actor, @Param("id") id: string, @Body() body: unknown, @Headers("idempotency-key") key?: string): Promise<DispenseView> {
    const input = parsed(billBody, body);
    try {
      return await withIdempotency(this.db, { actorId: actor.id, route: PHARMACY_IDEMPOTENT_ROUTES.bill, key }, { id, ...input },
        () => billDispense(this.db, actor, id, input, new Date()));
    } catch (e) {
      return toHttp(e);
    }
  }

  @RequirePermission("pharmacy.dispense.place", "hospital")
  @Post("dispenses/:id/handover")
  async handover(@CurrentActor() actor: Actor, @Param("id") id: string, @Body() body: unknown, @Headers("idempotency-key") key?: string): Promise<DispenseView> {
    const input = parsed(handoverBody, body);
    // The witness's PIN is never part of what the idempotency record hashes: a four-digit secret in a stored digest is a lookup table.
    const fingerprint = { id, ...input, ...(input.controlled === undefined ? {} : { controlled: { ...input.controlled, witness: { username: input.controlled.witness.username } } }) };
    try {
      return await withIdempotency(this.db, { actorId: actor.id, route: PHARMACY_IDEMPOTENT_ROUTES.handover, key }, fingerprint,
        () => handOverDispense(this.db, actor, this.decls(), id, input, new Date()));
    } catch (e) {
      return toHttp(e);
    }
  }

  /**
   * PHARMACY P6 — the pharmacy's copy of a controlled prescription (Schedule X's duplicate), photographed
   * at the desk and filed on the patient's record; the hand-over names the document it returns.
   */
  @RequirePermission("pharmacy.dispense.place", "hospital")
  @Post("dispenses/:id/retained-prescription")
  async retained(@CurrentActor() actor: Actor, @Param("id") id: string, @Body() body: unknown): Promise<{ documentId: string }> {
    const input = parsed(retainedBody, body);
    try {
      return await captureRetainedPrescription(this.db, this.documents, actor, id, { mimeType: input.photo.mimeType, bytes: Buffer.from(input.photo.imageBase64, "base64") }, new Date());
    } catch (e) {
      return toHttp(e);
    }
  }

  @RequirePermission("pharmacy.dispense.read", "hospital")
  @Get("dispenses/:id/label")
  async label(@CurrentActor() actor: Actor, @Param("id") id: string): Promise<LabelData> {
    try {
      return await labelFor(this.db, actor, id);
    } catch (e) {
      return toHttp(e);
    }
  }

  /**
   * PARITY P1 — the desk's paper: the bill and the labels to the counter's roll through the print
   * relay, or `{ via: "browser" }` when no relay is serving it (`print.ts`). Advisory (R7): it never
   * touches the ticket.
   */
  @RequirePermission("pharmacy.dispense.place", "hospital")
  @Post("dispenses/:id/print")
  async print(@CurrentActor() actor: Actor, @Param("id") id: string, @Body() body: unknown): Promise<SendPaperResult> {
    const input = parsed(printBody, body ?? {});
    try {
      return await sendDispensePaper(this.db, actor, id, input, new Date());
    } catch (e) {
      return toHttp(e);
    }
  }

  /** P1 — what became of this ticket's paper, newest first: the done screen's "printed" or "not taken". */
  @RequirePermission("pharmacy.dispense.read", "hospital")
  @Get("dispenses/:id/print")
  async printJobs(@Param("id") id: string): Promise<{ jobs: PrintJobView[] }> {
    try {
      return { jobs: await dispensePrintJobs(this.db, id) };
    } catch (e) {
      return toHttp(e);
    }
  }

  /** P1 — the same bill and labels, rendered for the browser when no relay serves the roll. */
  @RequirePermission("pharmacy.dispense.read", "hospital")
  @Get("dispenses/:id/paper")
  async paper(@CurrentActor() actor: Actor, @Param("id") id: string, @Query("documents") documents?: string): Promise<RenderedDocument> {
    const only = documents === undefined || documents === "" ? undefined : parsed(paperDocuments, documents.split(","));
    try {
      return await dispensePaper(this.db, actor, id, new Date(), only);
    } catch (e) {
      return toHttp(e);
    }
  }

  /** P1 — the short book's open rows: a counter's store when named, else both counters' (#1064 follow-up), each with its store. */
  @RequirePermission("pharmacy.dispense.read", "hospital")
  @Get("short-book")
  async shortBook(@Query("store") store?: string): Promise<{ entries: ShortBookView[] }> {
    try {
      return { entries: store === undefined || store === "" ? await listCounterShortBook(this.db) : await listOpenShortBook(this.db, store) };
    } catch (e) {
      return toHttp(e);
    }
  }

  /**
   * P1 — note "out of X". The counter's own act (`pharmacy.dispense.place`): the person who meets
   * the empty shelf is the person who says so. The agent's draft reaches here only when a person
   * confirms it; `created: false` means the shortage was already open.
   */
  @RequirePermission("pharmacy.dispense.place", "hospital")
  @Post("short-book")
  async noteShort(@CurrentActor() actor: Actor, @Body() body: unknown): Promise<{ entry: ShortBookEntry; created: boolean }> {
    const input = parsed(shortBookBody, body);
    try {
      return await addShortBookEntry(this.db, actor, input, new Date());
    } catch (e) {
      return toHttp(e);
    }
  }

  @RequirePermission("pharmacy.dispense.place", "hospital")
  @Post("short-book/:id/resolve")
  async resolveShort(@CurrentActor() actor: Actor, @Param("id") id: string, @Body() body: unknown): Promise<ShortBookEntry> {
    const { resolution } = parsed(resolveShortBody, body);
    try {
      return await resolveShortBookEntry(this.db, actor, id, resolution, new Date());
    } catch (e) {
      return toHttp(e);
    }
  }

  /** P1 — the pharmacist's OWN shift for the desk's idle rail (`shift.ts`). Self-scoped; read-only. */
  @RequirePermission("pharmacy.dispense.read", "hospital")
  @Get("summary/mine")
  async mySummary(@CurrentActor() actor: Actor): Promise<MyShift> {
    try {
      return await myShift(this.db, actor, new Date());
    } catch (e) {
      return toHttp(e);
    }
  }

  @RequirePermission("pharmacy.dispense.place", "hospital")
  @Post("dispenses/:id/lines/:idx/decline")
  async decline(@CurrentActor() actor: Actor, @Param("id") id: string, @Param("idx") idx: string, @Body() body: unknown): Promise<DispenseView> {
    const { reason, reasonCode } = parsed(declineBody, body);
    try {
      return await declineLine(this.db, actor, this.decls(), id, Number(idx), reason, new Date(), reasonCode === undefined ? {} : { reasonCode });
    } catch (e) {
      return toHttp(e);
    }
  }

  /** P6 — a sealed pack comes back: restocked, credited, its refund requested. The act asserts the rest. */
  @RequirePermission("billing.refund.request", "hospital")
  @Post("dispenses/:id/returns")
  async returns(@CurrentActor() actor: Actor, @Param("id") id: string, @Body() body: unknown, @Headers("idempotency-key") key?: string): Promise<ReturnResult> {
    const input = parsed(returnBody, body);
    try {
      return await withIdempotency(this.db, { actorId: actor.id, route: PHARMACY_IDEMPOTENT_ROUTES.returns, key }, { id, ...input },
        () => acceptReturn(this.db, actor, this.decls(), id, input, new Date()));
    } catch (e) {
      return toHttp(e);
    }
  }

  /** P7 — the counter's day. `day` is an IST date; today when absent. Read-only. */
  @RequirePermission("pharmacy.dispense.read", "hospital")
  @Get("summary")
  async summary(@CurrentActor() actor: Actor, @Query("day") day?: string): Promise<CounterSummaryView> {
    try {
      /* OWNER RULING 2026-09-28 — BLIND COUNT: `counterSummaryFor` leaves the billed total off for an uncounted drawer's holder. */
      return await counterSummaryFor(this.db, actor, day ?? istDateOf(new Date()));
    } catch (e) {
      return toHttp(e);
    }
  }

  /**
   * P9 — the Schedule H1 register for `from`..`to` (IST dates, at most 31 days). The read asserts the
   * permission itself, and logs one PHI access row per patient it shows.
   */
  @RequirePermission("pharmacy.register.read", "hospital")
  @Get("registers/h1")
  async h1Register(
    @CurrentActor() actor: Actor, @Query("from") from?: string, @Query("to") to?: string,
  ): Promise<H1Register> {
    try {
      return await h1Register(this.db, actor, { from: from ?? "", to: to ?? "" });
    } catch (e) {
      return toHttp(e);
    }
  }

  /**
   * P12 — the leakage triangle for one IST day (today when absent). The Leakage Auditor's report is
   * the billing supervisor's and the owner's, not the counter's: `billing.reports.read`. P19b:
   * `store` picks the counter, `PHARM-OPD` (the default) or `PHARM-RETAIL`.
   */
  @RequirePermission("billing.reports.read", "hospital")
  @Get("leakage")
  async leakage(@Query("day") day?: string, @Query("store") store?: string): Promise<LeakageReport> {
    try {
      return await pharmacyLeakage(this.db, day ?? istDateOf(new Date()), parsed(z.enum(LEAKAGE_STORE_CODES), store ?? OPD_PHARMACY_STORE_CODE));
    } catch (e) {
      return toHttp(e);
    }
  }

  /** P4 — the reorder list: what the counter will run out of, and where it can come from. Read-only. */
  @RequirePermission("pharmacy.dispense.read", "hospital")
  @Get("reorder")
  async reorder(): Promise<ReorderAdvice> {
    try {
      return await reorderAdvice(this.db, new Date());
    } catch (e) {
      return toHttp(e);
    }
  }

  /**
   * Spec #1067 — the week's suggested min / reorder / max at the two counters: a preview with each row's ₹ impact and
   * the total. Who sets levels today (`setStockLevel`'s `materials.po.raise`) reads, runs, accepts and rejects; a run
   * writes no level, an Accept writes through `setStockLevel` (event `stock_level.set`).
   */
  @RequirePermission("materials.po.raise", "hospital")
  @Get("reorder/levels")
  async levels(@CurrentActor() actor: Actor): Promise<LevelPreview> {
    try {
      return await levelSuggestions(this.db, actor, new Date());
    } catch (e) {
      return toHttp(e);
    }
  }

  @RequirePermission("materials.po.raise", "hospital")
  @Post("reorder/levels/run")
  async runLevels(@CurrentActor() actor: Actor): Promise<LevelRunSummary> {
    try {
      return await runLevelSuggestions(this.db, actor, new Date(), { source: "now" });
    } catch (e) {
      return toHttp(e);
    }
  }

  @RequirePermission("materials.po.raise", "hospital")
  @Post("reorder/levels/accept")
  async acceptLevels(@CurrentActor() actor: Actor, @Body() body: unknown): Promise<{ accepted: string[] }> {
    const { ids } = parsed(acceptLevelsBody, body);
    try {
      return await acceptLevelSuggestions(this.db, actor, ids, new Date());
    } catch (e) {
      return toHttp(e);
    }
  }

  @RequirePermission("materials.po.raise", "hospital")
  @Post("reorder/levels/:id/reject")
  async rejectLevel(@CurrentActor() actor: Actor, @Param("id") id: string, @Body() body: unknown): Promise<{ id: string; status: "rejected" }> {
    const { reason } = parsed(rejectLevelBody, body);
    try {
      return await rejectLevelSuggestion(this.db, actor, id, reason, new Date());
    } catch (e) {
      return toHttp(e);
    }
  }

  /**
   * P5 — a paid dispense that cannot be collected. The act asserts the Act's registration and both
   * billing strings itself; this decorator is the first gate, not the only one.
   */
  @RequirePermission("billing.refund.request", "hospital")
  @Post("dispenses/:id/refund")
  async refund(@CurrentActor() actor: Actor, @Param("id") id: string, @Body() body: unknown, @Headers("idempotency-key") key?: string): Promise<CancelBilledResult> {
    const input = parsed(refundBody, body);
    try {
      return await withIdempotency(this.db, { actorId: actor.id, route: PHARMACY_IDEMPOTENT_ROUTES.refund, key }, { id, ...input },
        () => cancelBilledDispense(this.db, actor, this.decls(), id, input, new Date()));
    } catch (e) {
      return toHttp(e);
    }
  }

  @RequirePermission("pharmacy.dispense.place", "hospital")
  @Post("dispenses/:id/cancel")
  async cancel(@CurrentActor() actor: Actor, @Param("id") id: string, @Body() body: unknown): Promise<DispenseView> {
    const { reason } = parsed(reasonBody, body);
    try {
      return await cancelDispense(this.db, actor, this.decls(), id, reason, new Date());
    } catch (e) {
      return toHttp(e);
    }
  }

  /**
   * 2026-09-30 — DISPENSE FROM A PAPER PRESCRIPTION (`paper-rx.ts`). The sheet's context (the
   * patient's visits that day, the hospital's doctors), the OPD shelf to choose medicines from, and
   * the entry itself, which answers with the ticket already claimed by this pharmacist.
   */
  @RequirePermission("pharmacy.dispense.place", "hospital")
  @Get("paper-rx/context")
  async paperRxContext(@CurrentActor() actor: Actor, @Query("patientId") patientId?: string, @Query("rxDate") rxDate?: string): Promise<PaperRxContext> {
    const id = parsed(idSchema, patientId);
    try {
      return await paperRxContext(this.db, actor, id, rxDate ?? istDateOf(new Date()), new Date());
    } catch (e) {
      return toHttp(e);
    }
  }

  @RequirePermission("pharmacy.dispense.place", "hospital")
  @Get("paper-rx/shelf")
  async paperRxShelf(@Query("q") q?: string): Promise<{ items: RetailShelfEntry[] }> {
    try {
      const store = await findStoreByCode(this.db, OPD_PHARMACY_STORE_CODE);
      if (store === undefined) return { items: [] };
      return { items: await searchShelfAt(this.db, store.id, (q ?? "").slice(0, 200), new Date()) };
    } catch (e) {
      return toHttp(e);
    }
  }

  @RequirePermission("pharmacy.dispense.place", "hospital")
  @Post("paper-rx")
  async paperRx(@CurrentActor() actor: Actor, @Body() body: unknown, @Headers("idempotency-key") key?: string): Promise<DispenseView> {
    const input = parsed(paperRxBody, body);
    try {
      return await withIdempotency(this.db, { actorId: actor.id, route: PHARMACY_IDEMPOTENT_ROUTES.paperRx, key }, input,
        () => enterPaperPrescription(this.db, this.cfg, this.documents, actor, {
          patientId: input.patientId, doctorId: input.doctorId, outside: input.outside, rxDate: input.rxDate,
          photo: input.photo === undefined ? undefined : { mimeType: input.photo.mimeType, bytes: Buffer.from(input.photo.imageBase64, "base64") },
          lines: input.lines,
        }, new Date()));
    } catch (e) {
      return toHttp(e);
    }
  }
}
