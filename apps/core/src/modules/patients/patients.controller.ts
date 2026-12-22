import {
  BadRequestException, Body, Controller, ConflictException, ForbiddenException, Get, HttpCode,
  HttpException, Inject, NotFoundException, Param, Patch, PayloadTooLargeException, Post, Put, Query, Res,
} from "@nestjs/common";
import type { Response } from "express";
import { z } from "zod";
import type { Actor } from "@hmis/contracts";
import { CONFIG, DB, DOCUMENT_STORE } from "../../kernel/tokens";
import { CurrentActor, RequirePermission } from "../../kernel/auth/decorators";
import { hasPermission } from "../../kernel/auth/permissions";
import { SodViolationError } from "../../kernel/auth/sod";
import { ApprovalError } from "../../kernel/approvals/types";
import { WorkflowError } from "../../kernel/workflow/instances";
import { withTx } from "../../kernel/db/client";
import { PatientError } from "./uhid";
import { listPatientCoverages } from "./coverages";
import type { CoverageRow } from "./coverages";
import { getPatient, registerPatient, updatePatient } from "./registration";
import { nearMatches } from "./duplicates";
import { linkedPatients } from "./linked";
import type { LinkedPatients } from "./linked";
import { abhaCapabilityFrom } from "./abdm";
import type { AbhaCapability } from "./abdm";
import { AMENDMENT_REASONS, IDENTITY_ASSURANCE, touchesIdentity, upgradeAssurance } from "./identity";
import { recordPhiAccess } from "../../kernel/phi/audit";
import { guardiansOfHits, searchPatients } from "./search";
import { readPatientPhoto, storePatientPhoto } from "./photos";
import {
  captureDocument, listDocuments, markDocumentEnteredInError, readDocument,
} from "./documents";
import type { DocumentStore } from "../../kernel/documents/store";
import { addAllergy, listAllergies, markAllergyEnteredInError } from "./allergies";
import { effectiveGuardianAuthority, endGuardian, linkGuardian, updateGuardianAuthority } from "./guardians";
import { patientGuardians } from "../../kernel/db/schema";
import { and, eq } from "drizzle-orm";
import { buildQrPayload, reissueQrCard, verifyQrScan } from "./qr";
import {
  createMergeRequest, executeMerge, executeUnmerge, getMergeRequest, listMergeRequests, requestUnmerge, visitSummaries,
} from "./merge";
import type { MergeRequestListItem, VisitSummary } from "./merge";
import { displayNameFor } from "./display-name";
import { aliasCard, patientProfile } from "./profile";
import type { PatientProfile } from "./profile";
import { maskMergeSnapshotRow, maskPhoneLast4, mergeSnapshotDiffers, revealMergeSnapshot } from "./merge-reveal";
import type { SnapshotRow } from "./merge-reveal";
import type { AppConfig } from "../../kernel/config";
import type { Db } from "../../kernel/db/client";

const NOT_FOUND_CODES = new Set(["patient_not_found", "unknown_merge_request", "allergy_not_found", "guardian_not_found", "document_not_found"]);
/**
 * PLAN 22c-A — CLOSE REVIEW m8. The two privacy-write denials are FORBIDDEN, not BAD REQUEST.
 * They fell through `toHttp`'s default and arrived as 400s, indistinguishable — to a client or to
 * a log aggregator — from a malformed body. These are exactly the two an Indian hospital would
 * want alerting on: an attempted write to the confidential flag or to the deceased hard stop.
 */
const FORBIDDEN_CODES = new Set(["confidential_write_denied", "deceased_write_denied"]);
const CONFLICT_CODES = new Set([
  "patient_not_active", "merge_same_patient", "merge_into_unidentified", "merge_already_requested", "merge_not_requested",
  "merge_not_executed", "approval_not_granted", "unmerge_already_requested", "unmerge_not_requested",
  "allergy_not_active", "guardian_not_active",
  /* The stored bytes no longer match the hash taken at capture. The RECORD is wrong, not the
     server, so this is a conflict a human must resolve rather than a 500 to page somebody with. */
  "document_corrupt",
  // PLAN 22c-A T7 — an assurance move that is not an increase is a STATE conflict, not a malformed
  // body: the caller asked for a level the record is already at or above. Found by the full core
  // suite, which the narrow runs had not reached.
  "assurance_not_increasing",
  // UX-AUDIT 2026-09-28 · BOARD — a refused merge, and a sealed record the MS has not broken the
  // glass on, are both STATE the caller cannot fix by changing the body.
  "merge_refused", "sealed_needs_break_glass",
]);

/** Patients errors → HTTP, defined once. Unrecognized errors rethrow — a 500 is a genuine bug, loudly. */
function toHttp(e: unknown): never {
  if (e instanceof SodViolationError) throw new ForbiddenException(e.message);
  if (e instanceof PatientError) {
    /**
     * FD-8 — THE ONE CODE WHOSE WHOLE POINT IS ITS PAYLOAD.
     *
     * `duplicate_suspected` without its candidates is a dead end: the clerk is told "somebody
     * matches" and given nothing to compare against the person in front of them. Every other
     * `PatientError` is a message; this one is a question, so it travels as `{code, detail}` in the
     * body — the shape `OpdError` has used since 07b, so a client reads both refusals the same way.
     */
    if (e.code === "duplicate_suspected") {
      throw new HttpException({ statusCode: 409, message: e.message, code: e.code, detail: e.detail }, 409);
    }
    /* ABDM S0 — a 400 the client must be able to tell apart from a malformed body, so the code is a
       field and not only the message's prefix. */
    if (e.code === "abha_verified_only_by_abdm" || e.code === "age_or_dob_required" || e.code === "death_certificate_required") {
      throw new HttpException({ statusCode: 400, message: e.message, code: e.code, error: "Bad Request" }, 400);
    }
    /* ABDM S1 — two refusals a client must tell apart, so both carry the code; the duplicate carries
       the holder's UHID in `detail` only when this user may see it (`abha-holders.ts`). */
    if (e.code === "abha_already_linked") {
      throw new HttpException({ statusCode: 409, message: e.message, code: e.code, detail: e.detail }, 409);
    }
    if (e.code === "abha_demographics_locked") {
      throw new HttpException({ statusCode: 409, message: e.message, code: e.code }, 409);
    }
    if (NOT_FOUND_CODES.has(e.code)) throw new NotFoundException(e.message);
    if (FORBIDDEN_CODES.has(e.code)) throw new ForbiddenException(e.message);
    /* 413 beside the photo's, and for the same reason: the request was fine and the FILE was big.
       A 400 tells a client to fix its body when what it must fix is its downscaling. */
    if (e.code === "photo_too_large" || e.code === "document_too_large") throw new PayloadTooLargeException(e.message);
    if (CONFLICT_CODES.has(e.code)) throw new ConflictException(e.message);
    throw new BadRequestException(e.message);
  }
  // Merge-request paths surface these when the approval types are not yet registered (runbook)
  // or the backing definition moved — state conflicts, not client mistakes.
  if (e instanceof ApprovalError) throw new ConflictException(e.message);
  if (e instanceof WorkflowError) throw new ConflictException(e.message);
  throw e;
}

const sexEnum = z.enum(["male", "female", "other", "unknown"]);
const languageEnum = z.enum(["hi", "en"]);
const bloodGroupEnum = z.enum(["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"]);
const severityEnum = z.enum(["mild", "moderate", "severe"]);
const relationshipEnum = z.enum(["father", "mother", "spouse", "sibling", "legal_guardian", "other"]);
const phoneField = z.string().regex(/^[6-9]\d{9}$/, "10-digit Indian mobile");

const guardianBody = z.object({
  name: z.string().min(1),
  phone: phoneField.optional(),
  relationship: relationshipEnum,
  idType: z.enum(["aadhaar", "pan", "voter_id", "other"]).optional(),
  idNumberMasked: z.string().max(4).optional(),
  idVerified: z.boolean().optional(),
  authorityMessages: z.boolean().optional(),
  authorityConsents: z.boolean().optional(),
  authorityDsr: z.boolean().optional(),
  authorityBills: z.boolean().optional(),
  consentNote: z.string().optional(),
});

/**
 * FD-12 — one entitlement the patient holds: PM-JAY, a retail policy, a TPA, an employer scheme.
 * Only `kind` is required, because a clerk handed an Ayushman card and no paperwork must still be
 * able to record that the card exists.
 */
const coverageBody = z.object({
  kind: z.enum(["pmjay", "insurance", "tpa", "corporate", "cghs", "esic", "other"]),
  payerName: z.string().max(200).optional(),
  tpaName: z.string().max(200).optional(),
  policyNumber: z.string().max(100).optional(),
  cardNumber: z.string().max(100).optional(),
  beneficiaryId: z.string().max(100).optional(),
  employeeId: z.string().max(100).optional(),
  planClass: z.string().max(100).optional(),
  sumInsuredPaise: z.number().int().min(0).optional(),
  validFrom: z.coerce.date().optional(),
  validTo: z.coerce.date().optional(),
  claimId: z.string().max(100).optional(),
  verificationStatus: z.enum(["self_declared", "card_seen", "verified"]).optional(),
  note: z.string().max(500).optional(),
});

const registerBody = z.object({
  /** FD-8 / DD8 — the clerk saw the near-matches and is registering anyway. A warning, never a gate. */
  acknowledgedDuplicates: z.boolean().optional(),
  name: z.string().min(1).max(200),
  phone: phoneField.optional(),
  altPhone: phoneField.optional(),
  dob: z.coerce.date().optional(),
  ageYears: z.number().int().min(0).max(130).optional(),
  /** An infant's age: "3 months" is `ageMonths: 3`, "45 days" is `ageDays: 45` (`registration.ts`). */
  ageMonths: z.number().int().min(0).max(11).optional(),
  ageDays: z.number().int().min(0).max(365).optional(),
  sex: sexEnum,
  addressLine: z.string().max(500).optional(),
  district: z.string().max(100).optional(),
  stateName: z.string().max(100).optional(),
  pincode: z.string().regex(/^\d{6}$/).optional(),
  language: languageEnum.optional(),
  bloodGroup: bloodGroupEnum.optional(),
  isConfidential: z.boolean().optional(),
  alias: z.string().max(200).optional(),
  sensitiveContext: z.boolean().optional(),
  abhaAddress: z.string().max(200).optional(),
  abhaNumber: z.string().max(20).optional(),
  abhaVerificationStatus: z.enum(["none", "self_declared", "verified"]).optional(),
  legacyUhid: z.string().max(50).optional(),
  guardian: guardianBody.optional(),
  /* ═══ FD-12 — the demographics a real Indian registration counter takes ═══ */
  title: z.string().max(20).optional(),
  fatherHusbandName: z.string().max(200).optional(),
  maritalStatus: z.enum(["single", "married", "widowed", "divorced", "separated"]).optional(),
  nationality: z.string().max(100).optional(),
  nationalIdType: z.enum(["aadhaar", "pan", "voter_id", "passport", "driving_licence", "other"]).optional(),
  /**
   * WIDE ON THE WIRE, NARROW IN THE COLUMN — and that is deliberate rather than sloppy.
   * `guardianBody` caps this at 4 and therefore 400s a clerk who types the whole card. That is the
   * wrong answer for the patient's own document: the counter's habit is to type what is printed,
   * and `normaliseIdTail` keeps the last four of whatever arrives. Rejecting the full number would
   * teach clerks to hand-truncate, which is a worse way to reach the same column.
   */
  nationalIdMasked: z.string().max(30).optional(),
  religion: z.string().max(100).optional(),
  occupation: z.string().max(100).optional(),
  monthlyIncomePaise: z.number().int().min(0).optional(),
  referredBySource: z.enum(["self", "doctor", "hospital", "camp", "employer", "online", "partner", "other"]).optional(),
  referredByName: z.string().max(200).optional(),
  referredByPhone: phoneField.optional(),
  referredBySpeciality: z.string().max(100).optional(),
  coverages: z.array(coverageBody).max(10).optional(),
  // D9 (DPDP): opt-IN means the patient acted — default false, never pre-checked (T6).
  promotionalOptIn: z.boolean().default(false),
})
  /**
   * WASA N-01 — REGISTRATION REFUSES AN UNKNOWN KEY, for the reason `patchBody` below does (C1's
   * second close review): zod strips what it does not know, so `blood_group` in snake_case or a stray
   * `isVip` came back 201 with the value silently gone. Every key Desk One (`registerBodyOf`) and the
   * lab desk send is declared above, so this refuses only what was already being discarded.
   */
  .strict();

const patchBody = registerBody
  // FD-8 — `acknowledgedDuplicates` is a REGISTRATION-time judgement and must not leak into PATCH
  // through `.partial()`: an update names an existing patient, so there is no duplicate to acknowledge.
  // FD-12 — `coverages` leaves PATCH for the same reason `guardian` did: it is a LIST, and
  // `.partial()` would give it replace-the-whole-set semantics on a route whose every other field
  // means "change just this one". Editing an entitlement is add/amend/end, not overwrite, and it
  // gets its own surface rather than a silently destructive corner of this one.
  .omit({ ageYears: true, ageMonths: true, ageDays: true, guardian: true, acknowledgedDuplicates: true, coverages: true })
  .partial()
  .extend({
    phone: phoneField.nullable().optional(),
    altPhone: phoneField.nullable().optional(),
    dob: z.coerce.date().nullable().optional(),
    dobEstimated: z.boolean().optional(),
    alias: z.string().max(200).nullable().optional(),
    bloodGroup: bloodGroupEnum.nullable().optional(),
    abhaAddress: z.string().max(200).nullable().optional(),
    abhaNumber: z.string().max(20).nullable().optional(),
    abhaLinkToken: z.string().max(500).nullable().optional(),
    legacyUhid: z.string().max(50).nullable().optional(),
    addressLine: z.string().max(500).nullable().optional(),
    district: z.string().max(100).nullable().optional(),
    stateName: z.string().max(100).nullable().optional(),
    pincode: z.string().regex(/^\d{6}$/).nullable().optional(),
    // Overridden here, NOT inherited via .partial(): registerBody's field carries
    // `.default(false)`, and zod v4 applies a default to a key the caller omits entirely —
    // `.partial()` alone would make every PATCH that never mentions consent parse to
    // `promotionalOptIn: false` and silently revert an existing opt-in on any unrelated edit.
    // Redeclaring it here (no default) restores "omitted key" as "leave it alone".
    promotionalOptIn: z.boolean().optional(),
    // D10 (D-33): settable on the existing edit surface — Phase 1 has no death-recording flow.
    // Strict ISO-8601 (not z.coerce.date()): the deceased hard stop is CRITICAL machinery and
    // the wire contract should reject a loosely-parsed date rather than silently accept one.
    deceasedAt: z.string().datetime().nullable().optional(),
    // OWNER RULING 2026-09-29 (law) — the death certificate number (MCCD Form 4 / 4A for a death in
    // this hospital). Optional on the wire; `updatePatient` refuses a date of death without it.
    deathCertificateNo: z.string().max(60).nullable().optional(),
    /**
     * PLAN 22c-A — CLOSE REVIEW C1 (CRITICAL). **THIS LINE WAS MISSING AND IT MADE THE WHOLE
     * PHASE UNREACHABLE THROUGH ITS OWN ROUTE.**
     *
     * `patchBody` derives from `registerBody`, which declares `sex` and — correctly, because the
     * counter captures one value — does NOT declare `administrativeGender`. zod strips unknown
     * keys, so a PATCH carrying the field had it removed before `updatePatient` ever saw it. The
     * resulting `patch` was empty, `touchesIdentity` was false so the reason gate did not fire,
     * `changes.length === 0` returned early, and the clerk got **HTTP 200 with nothing written**:
     * no column, no version, no event, no error. The one field DD4 exists to protect, and A12
     * asserts on, could not be amended by the only surface a human uses.
     *
     * Every test that amends it called `updatePatient` directly. That is what a test suite looks
     * like when it verifies a function and forgets the wire.
     */
    administrativeGender: sexEnum.optional(),
    /**
     * PLAN 22c-A T7 — THE AMENDMENT CONTEXT, AND `reasonClass` IS AN ENUM RATHER THAN FREE TEXT
     * (series R-018; the shipped precedent is `refunds.ts`'s `reasonClass`). Free text on an
     * amendment produces "correction", "corrected", "as per document" and a thousand other
     * spellings of five actual reasons, and nothing can ever be counted or audited from it.
     *
     * It is OPTIONAL at the schema and REQUIRED for a Class I change — enforced below rather than
     * here, because the same body also carries Class II edits (a phone fix) that owe no reason at
     * all, and a schema-level requirement would make the desk type a reason to correct a typo.
     */
    reasonClass: z.enum(AMENDMENT_REASONS).optional(),
    /** What the clerk saw: a document number, an upload id later. Free text by nature. */
    evidenceRef: z.string().max(200).nullable().optional(),
    /** The assurance level the presented evidence supports (DD5) — decides whether the stamp drops. */
    evidencedAt: z.enum(IDENTITY_ASSURANCE).optional(),
  })
  /**
   * SECOND CLOSE REVIEW — `.strict()` CLOSES C1's CLASS, not just C1's instance.
   *
   * C1 was "zod silently stripped an unknown key and the clerk got HTTP 200 with nothing written."
   * Adding the one missing field fixed that field. It did not fix the MECHANISM: a client sending
   * `administrative_gender` in snake_case — a plausible integration, or a future mobile client —
   * would still get 200, `changed: []`, no column, no version and no event. Silence on an unknown
   * key is the wrong default for a surface that amends a person's legal identity. Every key the
   * shipped form sends is declared above, so this refuses only what was already being discarded.
   */
  .strict();

/** PLAN 22c-A T7 — the assurance upgrade is its own act, with its own body. */
const assuranceBody = z.object({
  toLevel: z.enum(IDENTITY_ASSURANCE),
  evidenceRef: z.string().max(200).nullable().optional(),
});

const searchQuery = z.object({ q: z.string(), limit: z.coerce.number().int().positive().max(50).optional() });
const photoBody = z.object({ imageBase64: z.string().min(1) });
/**
 * The desk's photograph of a paper slip. `imageBase64` rather than multipart for the same reason
 * the patient photo uses it: this tree has no multipart surface at all, and one JSON body keeps the
 * capture on the same auth, error and logging path as every other write.
 *
 * `kind` is an enum here AND checked in the service — the route because a client should be told
 * which kinds exist, the service because a body can reach it without passing through this schema.
 */
const documentBody = z.object({
  imageBase64: z.string().min(1),
  mimeType: z.enum(["image/jpeg", "image/png", "application/pdf"]),
  kind: z.enum(["outside_prescription", "consult_prescription", "outside_report"]),
  encounterId: z.string().max(64).nullable().optional(),
  note: z.string().max(500).nullable().optional(),
});
const allergyBody = z.object({
  substance: z.string().min(1).max(200),
  reaction: z.string().max(500).optional(),
  severity: severityEnum.optional(),
  source: z.enum(["registration", "vitals", "consult"]),
  /**
   * The coded allergen, set only when the seat PICKED one from `/opd/cds/complete/allergen`.
   * Nullable and optional: free text is legal on this field and always was, and an uncoded row is
   * still matched by token exactly as before. What the code buys is a block that a typo cannot
   * silence — see the header on `patient_allergies.allergen_class`.
   */
  saltId: z.string().max(64).nullable().optional(),
  allergenClass: z.string().max(120).nullable().optional(),
});
const reasonBody = z.object({ reason: z.string().min(1) });
const guardianPatchBody = z.object({
  messages: z.boolean().optional(),
  consents: z.boolean().optional(),
  dsr: z.boolean().optional(),
  bills: z.boolean().optional(),
  phone: phoneField.nullable().optional(),
  idVerified: z.boolean().optional(),
  validTo: z.coerce.date().nullable().optional(),
  consentNote: z.string().nullable().optional(),
});
const qrVerifyBody = z.object({ payload: z.string().min(1).max(500) });
const mergeBody = z.object({ winnerId: z.string().min(1), loserId: z.string().min(1), note: z.string().min(1) });
const unmergeBody = z.object({ note: z.string().min(1), actFirst: z.boolean().optional() });
const mobileShownBody = z.object({ patientIds: z.array(z.string().min(1)).min(1).max(2) });

function parsed<T>(schema: z.ZodType<T>, body: unknown): T {
  const r = schema.safeParse(body);
  if (!r.success) throw new BadRequestException(r.error.issues);
  return r.data;
}

@Controller("patients")
export class PatientsController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly cfg: AppConfig,
    /* The byte store behind a photographed slip. Injected, so "R2 or S3 later" changes one
       provider in `app.module.ts` and nothing here. */
    @Inject(DOCUMENT_STORE) private readonly documents: DocumentStore,
  ) {}

  // ——— literal-segment routes FIRST (Nest matches in declaration order) ———

  /**
   * FD-12 — WHAT THIS DESK CAN HONESTLY OFFER FOR ABHA, asked before the buttons are drawn.
   *
   * Declared above `@Get(":id")` because Nest matches in declaration order and `abha/capability`
   * would otherwise be read as a patient id — the same trap the comment above this block exists
   * for. Under `patients.register` and not `patients.read`: it answers a question only the person
   * about to REGISTER somebody has, and it describes the hospital's own configuration.
   */
  @RequirePermission("patients.register", "hospital")
  @Get("abha/capability")
  abhaCapabilityRoute(): AbhaCapability {
    // ABDM S1 — the injected CONFIG, the object the connector reads (`abdm.ts` says why).
    return abhaCapabilityFrom(this.cfg.abdm);
  }

  @RequirePermission("patients.read", "hospital")
  @Get("search")
  async search(@CurrentActor() actor: Actor, @Query() query: unknown): Promise<{ items: unknown[] }> {
    const q = parsed(searchQuery, query);
    try {
      const items = await searchPatients(this.db, actor, q.q, q.limit);
      // Owner 2026-10-23 — the counter's suggestion rows show the guardian (`guardiansOfHits`).
      const guardians = await guardiansOfHits(this.db, items);
      return { items: items.map((hit) => ({ ...hit, guardian: guardians.get(hit.id) ?? null })) };
    } catch (e) {
      toHttp(e);
    }
  }

  @RequirePermission("patients.read", "hospital")
  @Post("qr/verify")
  @HttpCode(200) // a failed scan is a domain answer (ok:false), not a transport error — never 4xx, and never Nest's POST-default 201
  async qrVerify(@CurrentActor() actor: Actor, @Body() body: unknown): Promise<unknown> {
    const b = parsed(qrVerifyBody, body);
    try {
      return await verifyQrScan(this.db, this.cfg, actor, b.payload);
    } catch (e) {
      toHttp(e);
    }
  }

  @RequirePermission("patients.merge", "hospital")
  @Post("merge-requests")
  async mergeRequest(@CurrentActor() actor: Actor, @Body() body: unknown): Promise<unknown> {
    const b = parsed(mergeBody, body);
    try {
      return await withTx(this.db, (tx) => createMergeRequest(tx, actor, b));
    } catch (e) {
      toHttp(e);
    }
  }

  /**
   * UX-AUDIT 2026-09-28 · BOARD (merge review) — the requests list the board's right column draws:
   * granted first, then waiting by time left, then refused, then unmerges (`listMergeRequests`).
   * `patients.read`, like the detail below — the MRD officer who asks and the MS who decides both
   * hold it, and neither needs the approvals engine's read grant to see their own desk.
   */
  @RequirePermission("patients.read", "hospital")
  @Get("merge-requests")
  async mergeList(@CurrentActor() actor: Actor): Promise<{ items: MergeRequestListItem[] }> {
    return { items: await listMergeRequests(this.db, actor) };
  }

  /**
   * UX-AUDIT 2026-09-28 · BOARD — visits and last visit for the two records being compared
   * (`?ids=a,b`, at most two). Counts and a date only; no clinical content crosses this route.
   * Declared above `@Get(":id")`, which would otherwise take `merge-visits` as a patient id.
   */
  @RequirePermission("patients.read", "hospital")
  @Get("merge-visits")
  async mergeVisits(@Query("ids") ids: unknown): Promise<{ items: VisitSummary[] }> {
    const list = typeof ids === "string" ? ids.split(",").map((x) => x.trim()).filter((x) => x !== "") : [];
    if (list.length === 0 || list.length > 2) throw new BadRequestException("ids: one or two patient ids, comma-separated");
    return { items: await visitSummaries(this.db, list) };
  }

  /**
   * #653 — THE MERGE REVIEW MASKS BOTH MOBILES; "SHOW" IS A LOGGED ACT. The comparison draws each
   * mobile as `•••••• 1236` (the "job needs the number" rule: the officer compares records, and most
   * of the time the last four answer "same phone?"). Pressing Show posts here first; each record is
   * resolved through the same sealed-record gate as `GET /patients/:id` (an unreadable one is a 404)
   * and gets one `patient.merge_reveal` access row. `patients.read`, like the merge reads above, so
   * the MRD officer who asks and the MS who decides can both use it.
   */
  @RequirePermission("patients.read", "hospital")
  @Post("merge-mobile-shown")
  async mergeMobileShown(@CurrentActor() actor: Actor, @Body() body: unknown): Promise<{ ok: true }> {
    const { patientIds } = parsed(mobileShownBody, body);
    const found = [];
    for (const id of patientIds) {
      const f = await getPatient(this.db, actor, id);
      if (!f) throw new NotFoundException(`unknown patient ${id}`);
      found.push(f);
    }
    // One row per record AS ASKED: a merged record's id is logged as itself, not as its survivor.
    for (const [i, f] of found.entries()) {
      await recordPhiAccess(this.db, {
        actor, patientId: patientIds[i]!, surface: "patient.merge_reveal",
        sealed: f.patient.isConfidential, reason: f.breakGlass?.reason ?? null,
      });
    }
    return { ok: true };
  }

  /**
   * #653 (S1) — the logged Show on a merge request. The detail below masks phone, DOB, address and
   * ABHA for every reader; this returns the frozen full values, after the sealed-record gate on both
   * records, and logs one `patient.merge_reveal` row per original record id (`merge-reveal.ts`).
   */
  @RequirePermission("patients.read", "hospital")
  @Post("merge-requests/:id/show")
  async mergeReveal(@CurrentActor() actor: Actor, @Param("id") id: string): Promise<unknown> {
    const out = await revealMergeSnapshot(this.db, actor, id);
    if (!out) throw new NotFoundException(`unknown merge request ${id}`);
    return out;
  }

  @RequirePermission("patients.read", "hospital")
  @Get("merge-requests/:id")
  async mergeDetail(@CurrentActor() actor: Actor, @Param("id") id: string): Promise<unknown> {
    const view = await getMergeRequest(this.db, id);
    if (!view) throw new NotFoundException(`unknown merge request ${id}`);
    /*
      UX-AUDIT 2026-09-28 · BOARD — the frozen snapshot now reaches the MS's seat on /merge, so the
      seal applies to it exactly as to every other surface: a confidential record's name is its alias
      unless this reader holds `patients.confidential.read` (`display-name.ts`).
    */
    type SnapRow = { name: string; alias: string | null; isConfidential: boolean };
    const snap = view.request.snapshot as { winnerBefore: SnapRow; loserBefore: SnapRow };
    const mask = async (row: SnapRow): Promise<SnapRow> =>
      row.isConfidential ? { ...row, name: await displayNameFor(this.db, actor, row) } : row;
    /*
      #653 (S1) — and phone, DOB, address and ABHA are masked for EVERY reader (`merge-reveal.ts`);
      `differs` is computed on the full values. The full values come only from the logged Show.
    */
    const full = view.request.snapshot as { winnerBefore: SnapshotRow; loserBefore: SnapshotRow };
    return {
      ...view,
      request: {
        ...view.request,
        snapshot: {
          ...snap,
          winnerBefore: maskMergeSnapshotRow(await mask(snap.winnerBefore) as unknown as SnapshotRow),
          loserBefore: maskMergeSnapshotRow(await mask(snap.loserBefore) as unknown as SnapshotRow),
        },
      },
      differs: mergeSnapshotDiffers(full.winnerBefore, full.loserBefore),
    };
  }

  @RequirePermission("patients.merge", "hospital")
  @Post("merge-requests/:id/execute")
  async mergeExecute(@CurrentActor() actor: Actor, @Param("id") id: string): Promise<unknown> {
    try {
      return await executeMerge(this.db, actor, id);
    } catch (e) {
      toHttp(e);
    }
  }

  @RequirePermission("patients.merge", "hospital")
  @Post("merge-requests/:id/unmerge-request")
  async unmergeRequest(@CurrentActor() actor: Actor, @Param("id") id: string, @Body() body: unknown): Promise<unknown> {
    const b = parsed(unmergeBody, body);
    try {
      return await withTx(this.db, (tx) => requestUnmerge(tx, actor, { mergeRequestId: id, ...b }));
    } catch (e) {
      toHttp(e);
    }
  }

  @RequirePermission("patients.merge", "hospital")
  @Post("merge-requests/:id/unmerge")
  async unmergeExecute(@CurrentActor() actor: Actor, @Param("id") id: string): Promise<{ ok: true }> {
    try {
      await executeUnmerge(this.db, actor, id);
      return { ok: true };
    } catch (e) {
      toHttp(e);
    }
  }

  /**
   * ═══ FD-8 — REGISTRATION ENDS AT THE UHID, SO THIS ROUTE IS NOW A COUNTER ACT ═══
   *
   * Desk One registers and seats as two stages: `enrol()` allocates the UHID and advances, and the
   * appointment stage opens the visit afterwards. That makes THIS the route the front desk creates
   * patients through — and it had no duplicate check at all, while `POST /opd/walk-in` (which used
   * to be the counter's only way to create one) has had one since 07b.
   *
   * Without this, moving to the authorised flow would have silently DELETED the near-match warning
   * FD-7 T1 had just made readable — a regression hiding inside a UX correction.
   *
   * DD8's rule is carried over exactly: a WARNING a human may override, never a gate. A real second
   * Asha Devi on a shared family phone must still be registrable, and a system that refuses her
   * teaches the desk to invent phone numbers, which is worse than the duplicate.
   */
  @RequirePermission("patients.register", "hospital")
  @Post()
  async register(@CurrentActor() actor: Actor, @Body() body: unknown): Promise<unknown> {
    const b = parsed(registerBody, body);
    try {
      /*
        ═══ DESK-FIXES E — AGE OR DATE OF BIRTH IS MANDATORY AT REGISTRATION (DECIDED 2026-09-28) ═══

        A real-Chromium walk registered a patient with neither, and every slip after it printed
        "Age: —". Standard Indian corporate-hospital practice (and the owner's standing instruction
        for non-money rulings): the registration desk does not create a record without an age — an
        ESTIMATED age (`ageYears`, stored `dob_estimated`) is enough for the adult who cannot recall
        a birth year. Doses, reference ranges and the minor/guardian rule all read it.

        Enforced HERE, on the counter's route, and not inside `registerPatient`: the pharmacy's
        walk-in customer and other in-module callers of the function keep their own rules. It runs
        before the duplicate probe so an incomplete form is told what is missing first.
      */
      if (b.dob === undefined && b.ageYears === undefined && b.ageMonths === undefined && b.ageDays === undefined) {
        throw new PatientError("age_or_dob_required", "an age (an estimate is fine) or a date of birth is required to register");
      }
      if (b.acknowledgedDuplicates !== true) {
        const candidates = await nearMatches(this.db, actor, b);
        if (candidates.length > 0) {
          throw new PatientError(
            "duplicate_suspected",
            `${String(candidates.length)} existing patient(s) closely match this registration`,
            { candidates },
          );
        }
      }
      // `acknowledgedDuplicates` is the clerk's recorded judgement and is NOT a patient column, so
      // it is dropped here rather than handed to `registerPatient`, whose input has no field for it.
      const input = { ...b };
      delete input.acknowledgedDuplicates;
      return await withTx(this.db, (tx) => registerPatient(tx, actor, input));
    } catch (e) {
      toHttp(e);
    }
  }

  // ——— :id routes ———

  @RequirePermission("patients.read", "hospital")
  @Get(":id")
  async detail(@CurrentActor() actor: Actor, @Param("id") id: string): Promise<unknown> {
    const found = await getPatient(this.db, actor, id);
    if (!found) throw new NotFoundException(`unknown patient ${id}`);
    // PLAN 07a T2 — recorded HERE and not inside `getPatient`, deliberately. `getPatient` is the
    // confidentiality decision every module calls, including the OPD read gate's own check; logging
    // there would record a row for every internal permission test and bury the reads a records-access
    // enquiry is actually about. The controller is the HTTP read surface, and that is what to log.
    await recordPhiAccess(this.db, {
      actor, patientId: found.patient.id, surface: "patient.detail",
      sealed: found.patient.isConfidential, reason: found.breakGlass?.reason ?? null,
    });
    return found;
  }

  /**
   * #657 — THE PROFILE SCREEN'S READ (`profile.ts`). A readable record answers what `:id` answers
   * plus "patient since · N visits", logged as the same `patient.detail` disclosure. A SEALED record
   * the reader may not open answers the alias-only shape (alias, UHID, age, allergies — the board's
   * restricted card) instead of a 404, logged as `patient.profile_alias` with `sealed: true`.
   */
  @RequirePermission("patients.read", "hospital")
  @Get(":id/profile")
  async profile(@CurrentActor() actor: Actor, @Param("id") id: string): Promise<PatientProfile> {
    const view = await patientProfile(this.db, actor, id);
    if (!view) throw new NotFoundException(`unknown patient ${id}`);
    await recordPhiAccess(this.db, view.view === "full"
      ? { actor, patientId: view.patient.id, surface: "patient.detail", sealed: view.patient.isConfidential, reason: view.breakGlass?.reason ?? null }
      : { actor, patientId: view.patient.id, surface: "patient.profile_alias", sealed: true, reason: null });
    return view;
  }

  /**
   * #657 — THE PROFILE'S LOGGED "SHOW" OF THE FULL MOBILE. The screen masks both numbers to the
   * last four ("job needs the number"); Show posts here first. The record is resolved through the
   * same sealed-record gate as `GET /patients/:id` (an unreadable one is a 404, nothing logged), one
   * `patient.profile_mobile` access row is written, and the numbers come back for the screen to draw.
   */
  @RequirePermission("patients.read", "hospital")
  @Post(":id/mobile-shown")
  @HttpCode(200)
  async mobileShown(@CurrentActor() actor: Actor, @Param("id") id: string): Promise<{ phone: string | null; altPhone: string | null }> {
    const found = await getPatient(this.db, actor, id);
    if (!found) throw new NotFoundException(`unknown patient ${id}`);
    await recordPhiAccess(this.db, {
      actor, patientId: found.patient.id, surface: "patient.profile_mobile",
      sealed: found.patient.isConfidential, reason: found.breakGlass?.reason ?? null,
    });
    return { phone: found.patient.phone, altPhone: found.patient.altPhone };
  }

  @RequirePermission("patients.update", "hospital")
  @Patch(":id")
  async patch(@CurrentActor() actor: Actor, @Param("id") id: string, @Body() body: unknown): Promise<unknown> {
    const { reasonClass, evidenceRef, evidencedAt, ...patch } = parsed(patchBody, body);
    /**
     * PLAN 22c-A T7 — A CLASS I AMENDMENT MUST SAY WHY, AND THE CHECK IS HERE RATHER THAN IN THE
     * DOMAIN FUNCTION. `updatePatient` is also reached by the merge path and the walk-in path,
     * which amend for reasons of their own and would be broken by a blanket requirement; this is
     * the human-facing door, and a person changing a patient's legal name owes a reason.
     *
     * Class II is deliberately exempt: making the desk pick a reason to fix a mistyped phone
     * number is how a required field becomes whatever is first in the list.
     */
    if (reasonClass === undefined && touchesIdentity(Object.keys(patch))) {
      throw new BadRequestException("reason_required: an identity amendment records why (22c-A T7)");
    }
    try {
      return await withTx(this.db, (tx) =>
        updatePatient(tx, actor, id, patch, { reasonClass, evidenceRef, evidencedAt }));
    } catch (e) {
      toHttp(e);
    }
  }

  /**
   * PLAN 22c-A T7 — raise a patient's identity assurance. Separate from PATCH because it is a
   * different act: PATCH changes what the record SAYS, this changes how much the hospital is
   * willing to VOUCH for it, and conflating them is how "I fixed a typo" becomes "I verified this
   * person's identity". Staff only, upgrades only, evidence required at `id_verified` and above —
   * all enforced in `upgradeAssurance` so a future caller cannot route around it.
   */
  @RequirePermission("patients.update", "hospital")
  @Post(":id/assurance")
  async setAssurance(
    @CurrentActor() actor: Actor, @Param("id") id: string, @Body() body: unknown,
  ): Promise<{ from: string; to: string }> {
    const b = parsed(assuranceBody, body);
    try {
      return await withTx(this.db, (tx) =>
        upgradeAssurance(tx, actor, id, b.toLevel, b.evidenceRef ?? null));
    } catch (e) {
      return toHttp(e);
    }
  }

  @RequirePermission("patients.update", "hospital")
  @Put(":id/photo")
  async putPhoto(@CurrentActor() actor: Actor, @Param("id") id: string, @Body() body: unknown): Promise<{ ok: true }> {
    const b = parsed(photoBody, body);
    try {
      const bytes = Buffer.from(b.imageBase64, "base64");
      await withTx(this.db, (tx) => storePatientPhoto(tx, actor, id, { mimeType: "image/jpeg", bytes }));
      return { ok: true };
    } catch (e) {
      toHttp(e);
    }
  }

  @RequirePermission("patients.read", "hospital")
  @Get(":id/photo")
  async getPhoto(
    @CurrentActor() actor: Actor, @Param("id") id: string, @Res({ passthrough: true }) res: Response,
  ): Promise<{ mimeType: string; imageBase64: string } | undefined> {
    const read = await readPatientPhoto(this.db, actor, id);
    /* Unknown or not visible to this reader: 404, unchanged — the photo is exactly as visible as its patient. */
    if (!read.visible) throw new NotFoundException("no photo");
    /*
      DESK-FIXES F — a visible patient with no photo is 204 No Content, not a 404. Most patients
      have none, and a 404 per patient opened painted the console red (18 on one walk) and made a
      real failure indistinguishable from the ordinary case.
    */
    if (read.photo === null) {
      res.status(204);
      return undefined;
    }
    return { mimeType: read.photo.mimeType, imageBase64: read.photo.bytes.toString("base64") };
  }

  /**
   * ═══ FD-25 — THE READ THAT MAKES `patient_coverages` NOT WRITE-ONLY ═══
   *
   * `POST /patients` has been writing these since FD-12 — every entitlement a patient produces at
   * the desk, in the same transaction as the patient — and NOTHING has ever read one back. A clerk
   * asked somebody for their policy number, typed it in, and the product could not show it to
   * anybody afterwards.
   *
   * ON `patients.read`, NOT a billing string, and that is the deliberate choice: a coverage row is
   * a fact about the PATIENT that billing happens to consume, not a fact about a bill. Gating it on
   * `billing.invoice.read` would say the opposite and would put it out of reach of the registration
   * seat that collected it. The cashier holds `patients.read` as of the owner's 2026-09-04 ruling,
   * so the billing counter can call it without a second grant.
   *
   * Every call that returns anything writes ONE `patient.coverage` PHI-access row — see the reader
   * for why that surface is its own name rather than a reuse of `patient.detail`.
   */
  @RequirePermission("patients.read", "hospital")
  @Get(":id/coverages")
  async coverages(@CurrentActor() actor: Actor, @Param("id") id: string): Promise<{ items: CoverageRow[] }> {
    return { items: await listPatientCoverages(this.db, actor, id) };
  }

  /**
   * ═══ FD-34 — WHO ELSE IS REGISTERED ON THIS PERSON'S MOBILE ═══
   *
   * `patients.read`, the same grant the record itself needs, and deliberately not a new permission:
   * every name this returns is a name the SAME actor can already reach by typing the number into
   * the search box on the next screen. A second grant would gate the convenience without gating the
   * disclosure, which is the shape of a control that only looks like one.
   *
   * The reader carries the seal, the merge chain, the cap and the audit row — see `linked.ts`.
   */
  @RequirePermission("patients.read", "hospital")
  @Get(":id/linked")
  async linked(@CurrentActor() actor: Actor, @Param("id") id: string): Promise<LinkedPatients> {
    try {
      return await linkedPatients(this.db, actor, id);
    } catch (e) {
      toHttp(e);
    }
  }

  @RequirePermission("patients.read", "hospital")
  @Get(":id/qr")
  async qrCard(@CurrentActor() actor: Actor, @Param("id") id: string): Promise<unknown> {
    const found = await getPatient(this.db, actor, id);
    if (!found) throw new NotFoundException(`unknown patient ${id}`);
    const p = found.patient;
    return { payload: buildQrPayload(this.cfg, p), uhid: p.uhid, name: p.name, administrativeGender: p.administrativeGender, dob: p.dob };
  }

  /**
   * #849 — the alias variant of the card above, for a SEALED record (board §4 "Print card (alias)").
   * The alias in the name's place, no DOB, the record's own signed QR (`profile.ts`). Logged as
   * `patient.card_alias` (sealed) — the ordinary card read above writes no access row today.
   */
  @RequirePermission("patients.read", "hospital")
  @Get(":id/qr/alias")
  async qrCardAlias(@CurrentActor() actor: Actor, @Param("id") id: string): Promise<unknown> {
    const card = await aliasCard(this.db, this.cfg, actor, id);
    if (!card) throw new NotFoundException(`unknown patient ${id}`);
    await recordPhiAccess(this.db, { actor, patientId: card.patientId, surface: "patient.card_alias", sealed: true, reason: null });
    return { payload: card.payload, uhid: card.uhid, name: card.name, administrativeGender: card.administrativeGender, dob: card.dob };
  }

  @RequirePermission("patients.update", "hospital")
  @Post(":id/qr/reissue")
  async qrReissue(@CurrentActor() actor: Actor, @Param("id") id: string): Promise<unknown> {
    try {
      return await reissueQrCard(this.db, this.cfg, actor, id);
    } catch (e) {
      toHttp(e);
    }
  }

  /**
   * ═══ THE SLIP THE DESK PHOTOGRAPHS ═══
   *
   * Owner, 2026-09-14. `patients.update` and NO new permission — the same grant `POST
   * /patients/:id/allergies` uses, and held by exactly the seats that would photograph a slip: the
   * front office and its supervisor, the vitals bay, lab reception, MRD and the doctor.
   *
   * The CLIENT downscales. A 413 says so rather than a 400, because the request was well formed and
   * the file was large — and a server that silently re-encoded would be deciding how legible a
   * prescription is.
   */
  @RequirePermission("patients.update", "hospital")
  @Post(":id/documents")
  async postDocument(
    @CurrentActor() actor: Actor, @Param("id") id: string, @Body() body: unknown,
  ): Promise<{ documentId: string; effects: Record<string, unknown> }> {
    const b = parsed(documentBody, body);
    const bytes = Buffer.from(b.imageBase64, "base64");
    try {
      return await withTx(this.db, (tx) => captureDocument(tx, this.documents, actor, id, {
        encounterId: b.encounterId ?? null, kind: b.kind, mimeType: b.mimeType, bytes, note: b.note ?? null,
      }));
    } catch (e) {
      toHttp(e);
    }
  }

  /** What is filed against this patient, newest first. A PHI read: gated and logged in the service. */
  @RequirePermission("patients.read", "hospital")
  @Get(":id/documents")
  async getDocuments(@CurrentActor() actor: Actor, @Param("id") id: string): Promise<unknown> {
    try {
      return { items: await listDocuments(this.db, actor, id) };
    } catch (e) {
      toHttp(e);
    }
  }

  /**
   * The bytes. A SECOND PHI read with its own surface, because opening the prescription is a
   * different act from seeing that it exists — and the access log is kept to answer which happened.
   *
   * Returned as base64 in JSON rather than as an image response, matching `getPhoto`: it keeps the
   * route on the same auth and error path, and the browser renders it from a data URI.
   */
  @RequirePermission("patients.read", "hospital")
  @Get("documents/:documentId")
  async getDocument(
    @CurrentActor() actor: Actor, @Param("documentId") documentId: string,
  ): Promise<{ mimeType: string; imageBase64: string }> {
    try {
      const doc = await readDocument(this.db, this.documents, actor, documentId);
      return { mimeType: doc.mimeType, imageBase64: doc.bytes.toString("base64") };
    } catch (e) {
      toHttp(e);
    }
  }

  /** E-8: a slip filed against the wrong patient is corrected, never deleted. */
  @RequirePermission("patients.update", "hospital")
  @Post("documents/:documentId/entered-in-error")
  async documentError(
    @CurrentActor() actor: Actor, @Param("documentId") documentId: string, @Body() body: unknown,
  ): Promise<{ ok: true }> {
    const b = parsed(reasonBody, body);
    try {
      await withTx(this.db, (tx) => markDocumentEnteredInError(tx, actor, documentId, b.reason));
      return { ok: true };
    } catch (e) {
      toHttp(e);
    }
  }

  @RequirePermission("patients.update", "hospital")
  @Post(":id/allergies")
  async postAllergy(@CurrentActor() actor: Actor, @Param("id") id: string, @Body() body: unknown): Promise<unknown> {
    const b = parsed(allergyBody, body);
    /* Resolved like the other allergy routes: the merge chain and the sealed-record gate, then the canonical id. */
    const patientId = await this.parentPatientId(actor, id);
    try {
      return await withTx(this.db, (tx) => addAllergy(tx, actor, patientId, b));
    } catch (e) {
      toHttp(e);
    }
  }

  @RequirePermission("patients.read", "hospital")
  @Get(":id/allergies")
  async getAllergies(@CurrentActor() actor: Actor, @Param("id") id: string): Promise<unknown> {
    const found = await getPatient(this.db, actor, id);
    if (!found) throw new NotFoundException(`unknown patient ${id}`);
    await recordPhiAccess(this.db, {
      actor, patientId: found.patient.id, surface: "patient.allergies",
      sealed: found.patient.isConfidential, reason: found.breakGlass?.reason ?? null,
    });
    return { items: await listAllergies(this.db, found.patient.id) };
  }

  /**
   * WASA L-05 — THE PARENT IN THE PATH, RESOLVED THE WAY THE READS RESOLVE IT. The three child
   * routes below used to act on the child id alone and never read `:id`, so patient A's URL could
   * correct patient B's allergy, and the sealed-record gate the GETs run was skipped entirely.
   * `getPatient` walks the merge chain and applies that gate (a §14 record without the grant or a
   * live break-glass is `null`, exactly as on read); the CANONICAL id it returns is then what the
   * child must belong to — checked inside the service, in the write's own transaction.
   */
  private async parentPatientId(actor: Actor, id: string): Promise<string> {
    const found = await getPatient(this.db, actor, id);
    if (!found) throw new NotFoundException(`unknown patient ${id}`);
    return found.patient.id;
  }

  @RequirePermission("patients.update", "hospital")
  @Post(":id/allergies/:allergyId/entered-in-error")
  async allergyError(
    @CurrentActor() actor: Actor,
    @Param("id") id: string,
    @Param("allergyId") allergyId: string,
    @Body() body: unknown,
  ): Promise<{ ok: true }> {
    const b = parsed(reasonBody, body);
    const patientId = await this.parentPatientId(actor, id);
    try {
      await withTx(this.db, (tx) => markAllergyEnteredInError(tx, actor, allergyId, b.reason, patientId));
      return { ok: true };
    } catch (e) {
      toHttp(e);
    }
  }

  @RequirePermission("patients.update", "hospital")
  @Post(":id/guardians")
  async postGuardian(@CurrentActor() actor: Actor, @Param("id") id: string, @Body() body: unknown): Promise<unknown> {
    const b = parsed(guardianBody, body);
    try {
      return await withTx(this.db, (tx) => linkGuardian(tx, actor, id, b));
    } catch (e) {
      toHttp(e);
    }
  }

  /** #1234 — each guardian's mobile leaves here as its last four; the whole number comes only from the logged Show below. */
  @RequirePermission("patients.read", "hospital")
  @Get(":id/guardians")
  async getGuardians(@CurrentActor() actor: Actor, @Param("id") id: string): Promise<unknown> {
    const found = await getPatient(this.db, actor, id);
    if (!found) throw new NotFoundException(`unknown patient ${id}`);
    const rows = await this.db
      .select()
      .from(patientGuardians)
      .where(eq(patientGuardians.patientId, found.patient.id));
    return {
      items: rows.map((g) => ({
        guardian: { ...g, phone: maskPhoneLast4(g.phone) },
        effectiveAuthority: effectiveGuardianAuthority(found.patient, g),
      })),
    };
  }

  /**
   * #1234 — THE LOGGED "SHOW" OF A GUARDIAN'S MOBILE, for the seats whose job is to call: the front
   * desk (`patients.register`) and the cashier (`billing.receipt.record`), checked here and not only
   * on the screen. `patients.read` stays the route's own gate, so a cashier who may not read patients
   * gains nothing. Refusals (seat, sealed record, somebody else's guardian) log nothing. An ended
   * guardian still answers: the profile still draws the card.
   */
  @RequirePermission("patients.read", "hospital")
  @Post(":id/guardians/:guardianId/mobile-shown")
  @HttpCode(200)
  async guardianMobileShown(
    @CurrentActor() actor: Actor,
    @Param("id") id: string,
    @Param("guardianId") guardianId: string,
  ): Promise<{ phone: string | null }> {
    const maySee = await hasPermission(this.db, actor.id, "patients.register", "hospital")
      || await hasPermission(this.db, actor.id, "billing.receipt.record", "hospital");
    if (!maySee) throw new ForbiddenException("only the front desk or a cashier may see this number");
    const found = await getPatient(this.db, actor, id);
    if (!found) throw new NotFoundException(`unknown patient ${id}`);
    const [guardian] = await this.db
      .select({ phone: patientGuardians.phone })
      .from(patientGuardians)
      .where(and(eq(patientGuardians.id, guardianId), eq(patientGuardians.patientId, found.patient.id)));
    if (!guardian) toHttp(new PatientError("guardian_not_found", `unknown guardian ${guardianId}`));
    await recordPhiAccess(this.db, {
      actor, patientId: found.patient.id, surface: "patient.guardian_mobile",
      sealed: found.patient.isConfidential, reason: found.breakGlass?.reason ?? null,
    });
    return { phone: guardian.phone };
  }

  @RequirePermission("patients.update", "hospital")
  @Patch(":id/guardians/:guardianId")
  async patchGuardian(
    @CurrentActor() actor: Actor,
    @Param("id") id: string,
    @Param("guardianId") guardianId: string,
    @Body() body: unknown,
  ): Promise<{ ok: true }> {
    const b = parsed(guardianPatchBody, body);
    const patientId = await this.parentPatientId(actor, id);
    try {
      await withTx(this.db, (tx) => updateGuardianAuthority(tx, actor, guardianId, b, patientId));
      return { ok: true };
    } catch (e) {
      toHttp(e);
    }
  }

  @RequirePermission("patients.update", "hospital")
  @Post(":id/guardians/:guardianId/end")
  async endGuardianRoute(
    @CurrentActor() actor: Actor,
    @Param("id") id: string,
    @Param("guardianId") guardianId: string,
  ): Promise<{ ok: true }> {
    const patientId = await this.parentPatientId(actor, id);
    try {
      await withTx(this.db, (tx) => endGuardian(tx, actor, guardianId, patientId));
      return { ok: true };
    } catch (e) {
      toHttp(e);
    }
  }
}
