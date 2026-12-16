import { createContext, useContext } from "react";
import type { WirePatientHit, WireRegisterBody } from "../../lib/patients-api";
import type { WireDepartment, WireDoctorSummary, WireMoveTender, WireSlot, WireTimelineItem } from "../../lib/opd-api";
import type { WireFeeQuote, WireIssueInvoiceResult, TenderMode } from "../../lib/billing-api";
import type { WireRecognition } from "../../lib/membership-api";
import type { WireOpdUnit } from "../../lib/roster-api";
import type { BillLine, DeptQueue, Lane, LogLine, OpenVisit, Seat, Stage } from "./model";
import { ageBodyOf, parseAgeOrDob } from "../../../../../packages/contracts/src/desk-counter";

/**
 * ═══ THE PERSON IN HAND ═══
 *
 * §3 of the artifact: *"the left column IS the patient session … It empties only on Esc; that is
 * why nothing is ever lost between pages."* This is that session, and the fields are exactly what
 * the desk needs to say a sentence about the person — never the patient row wholesale. A restricted
 * row shows its alias and the desk shows what the server allowed it to show.
 */
export type Person = {
  id: string;
  uhid: string;
  name: string;
  phone: string | null;
  gender: string;
  dob: string | null;
  hasAddress: boolean;
  /** True the moment this desk allocated the UHID — the dossier says "first visit" rather than a date. */
  justRegistered: boolean;
  /**
   * Owner 2026-10-28 — the relative the rail shows beside the phone ("Father: Sunil Kumar"): from the search hit, or
   * from the registration form. `null` = none on file; absent = not known on this path (the rail shows nothing).
   */
  guardian?: { name: string; relation: string | null } | null;
};

/** The visit this desk opened. `tokenNo === null` is the held/deferred lane, never an error. */
export type Visit = {
  encounterId: string;
  patientId: string;
  visitNo: string;
  departmentId: string;
  departmentName: string;
  doctorId: string;
  doctorName: string;
  roomCode: string | null;
  /** How many were already waiting when the position was taken, and the wait that implied. */
  ahead: number;
  waitMinutes: number;
  tokenNo: number | null;
  joining: boolean;
  joinError: string | null;
};

/** A slot held for a later day. It never displaces today's session — the artifact's own rule. */
export type FutureHold = {
  appointmentId: string;
  doctorName: string;
  departmentName: string;
  slotStart: string;
};

/**
 * FD-27 — `papers` joins the five. It is the "I lost my bill" surface: the print jobs and the bills
 * raised for ONE encounter, with a way to hand each of them over again. See `papers.tsx`.
 */
export type Overlay = "palette" | "flow" | "queues" | "edit" | "schema" | "papers" | "history" | null;

/**
 * FD-12 — one entitlement the patient produced at the desk. Kept as STRINGS like the rest of this
 * form: a half-typed policy number is a normal intermediate state at a counter, and a form that
 * refuses to hold one makes the clerk fight it.
 */
export type CoverageDraft = {
  kind: "pmjay" | "insurance" | "tpa" | "corporate" | "cghs" | "esic" | "other";
  payerName: string;
  tpaName: string;
  policyNumber: string;
  cardNumber: string;
  beneficiaryId: string;
  employeeId: string;
  planClass: string;
  validFrom: string;
  validTo: string;
  verificationStatus: "self_declared" | "card_seen" | "verified";
};

export const EMPTY_COVERAGE: CoverageDraft = {
  kind: "pmjay", payerName: "", tpaName: "", policyNumber: "", cardNumber: "",
  beneficiaryId: "", employeeId: "", planClass: "", validFrom: "", validTo: "",
  verificationStatus: "self_declared",
};

/**
 * ═══ FD-12 — THE FORM GREW, AND THE FOUR FIELDS DID NOT MOVE ═══
 *
 * Owner ruling 2026-09-04: the four-field form "lacks many fields" beside a competitor's. Every
 * field below the first four is OPTIONAL and every one of them is behind a fold, because the two
 * demands are both real and they are opposite: a queue of walk-ins needs a name and a sex, and a
 * planned admission needs the whole record. A form that answers only one of them is wrong twice.
 *
 * `guardianName`/`guardianRelationship` are the exception that is not optional — see `StageRegister`.
 * The server has always refused a known minor without a guardian, so a paediatric walk-in could not
 * be registered from this desk at all until these existed.
 */
export type Form = {
  // the four that were always here, and still the only ones the fast path fills
  name: string;
  phone: string;
  age: string;
  sex: "" | "male" | "female" | "other";
  address: string;
  // identity
  title: string;
  fatherHusbandName: string;
  dob: string;
  /** "age" | "dob" — which one the clerk is entering. The server refuses both together. */
  ageMode: "age" | "dob";
  maritalStatus: string;
  bloodGroup: string;
  altPhone: string;
  language: "" | "hi" | "en";
  // where they live
  area: string;
  district: string;
  stateName: string;
  pincode: string;
  // ABHA
  abhaNumber: string;
  abhaAddress: string;
  /**
   * ABDM S1 — an ABHA that ABDM has ALREADY confirmed for this person (an OTP verification, or a
   * profile they shared from their phone), waiting for the UHID. The form still registers the number
   * as `self_declared` — the counter can never say `verified` — and `enrol` links it the moment the
   * patient exists, which is when the SERVER stamps it verified. `accept` is the clerk having
   * accepted ABDM's name, birth and gender (DECIDED: ABDM-verified details are authoritative).
   */
  abdmLink: { kind: "abha"; transactionId: string; accept: boolean } | { kind: "share"; shareId: string; accept: boolean } | null;
  // documents
  nationality: string;
  nationalIdType: string;
  nationalIdNumber: string;
  // who sent them
  referredBySource: string;
  referredByName: string;
  referredByPhone: string;
  referredBySpeciality: string;
  // the rest of the record
  religion: string;
  occupation: string;
  monthlyIncome: string;
  legacyUhid: string;
  isConfidential: boolean;
  /** FD-25 — required by the server whenever `isConfidential` is set; see `registerBodyOf`. */
  alias: string;
  sensitiveContext: boolean;
  promotionalOptIn: boolean;
  // the guardian — REQUIRED for a minor, which is why it is not merely another optional block
  guardianName: string;
  guardianRelationship: "" | "father" | "mother" | "spouse" | "sibling" | "legal_guardian" | "other";
  guardianPhone: string;
  guardianIdType: string;
  guardianIdNumber: string;
  /*
    FD-25 — what the guardian may do on the child's behalf. The artboard's four pills, and the
    defaults are the ARTBOARD's, not the column's: messages and bills on, consents and records off.
    They travel explicitly on every registration precisely so the column defaults never decide a
    DPDP §9 question by omission.
  */
  guardianAuthorityMessages: boolean;
  guardianAuthorityBills: boolean;
  guardianAuthorityConsents: boolean;
  guardianAuthorityRecords: boolean;
  // how it gets paid for
  coverages: CoverageDraft[];
  /*
    Allergies told at the counter (owner, 2026-10-01). NOT part of `POST /patients`: `enrol` posts
    each to `/patients/:id/allergies` once the UHID exists. `allergyPending` is the row still in the
    box — typed, not yet added — and it is saved too, so Register never drops an allergen.
  */
  allergies: AllergyDraft[];
  allergyPending: AllergyDraft;
};

/** `saltId` / `allergenClass` are set only when the clerk PICKED a suggestion; free text carries neither. */
export type AllergyDraft = {
  substance: string; severity: "mild" | "moderate" | "severe";
  saltId: string | null; allergenClass: string | null;
};
export const EMPTY_ALLERGY: AllergyDraft = { substance: "", severity: "mild", saltId: null, allergenClass: null };

/** Every allergy the form holds, the one still in the box included. */
export function allergiesOf(f: Pick<Form, "allergies" | "allergyPending">): AllergyDraft[] {
  const p = f.allergyPending.substance.trim();
  if (p === "") return f.allergies;
  return [...f.allergies.filter((a) => a.substance.toLowerCase() !== p.toLowerCase()), { ...f.allergyPending, substance: p }];
}

export const EMPTY_FORM: Form = {
  name: "", phone: "", age: "", sex: "", address: "",
  title: "", fatherHusbandName: "", dob: "", ageMode: "age", maritalStatus: "", bloodGroup: "",
  altPhone: "", language: "",
  area: "", district: "", stateName: "", pincode: "",
  abhaNumber: "", abhaAddress: "", abdmLink: null,
  nationality: "", nationalIdType: "", nationalIdNumber: "",
  referredBySource: "", referredByName: "", referredByPhone: "", referredBySpeciality: "",
  religion: "", occupation: "", monthlyIncome: "", legacyUhid: "",
  isConfidential: false, alias: "", sensitiveContext: false, promotionalOptIn: false,
  guardianName: "", guardianRelationship: "", guardianPhone: "",
  guardianIdType: "", guardianIdNumber: "",
  guardianAuthorityMessages: true, guardianAuthorityBills: true,
  guardianAuthorityConsents: false, guardianAuthorityRecords: false,
  coverages: [],
  allergies: [], allergyPending: { substance: "", severity: "mild", saltId: null, allergenClass: null },
};

export type Session = {
  stage: Stage;
  /** The find box. Kept on the session so Esc is the only thing that clears it. */
  query: string;
  /**
   * #1208 — the search row the find stage has SELECTED, previewed in the left column before anybody is
   * held. Published by the find stage (top row on arrival, a click or an arrow moves it); null when
   * the search is empty. Never a person in hand: `person` stays null while this is set.
   */
  preview: WirePatientHit | null;
  person: Person | null;
  /** The enrolment form is open — a new walk-in, before the UHID exists. */
  enrolling: boolean;
  form: Form;
  /** The near matches `POST /patients` refused on, rendered as a warning the clerk may override. */
  duplicates: WirePatientHit[] | null;
  /**
   * FD-14 — the patient's face, as a data URL. Held HERE and not posted immediately, because during
   * enrolment there is no patient to post it against: `PUT /patients/:id/photo` needs a UHID and the
   * UHID is what registration is on its way to allocating. `enrol` uploads it the instant one exists.
   */
  photo: string | null;
  complaint: string;
  /** The server's department ranking for `complaint`, and whether a model or the table produced it. */
  /**
   * `redFlag` set means the desk MUST NOT BOOK — `departmentIds` is empty by construction, because
   * a red flag refuses to route rather than ranking Casualty first (see `red-flags.ts`).
   */
  triage: {
    departmentIds: string[];
    source: "model" | "keywords" | "prior";
    redFlag: { reasonKey: string; matched: string } | null;
    /** #614 — handed back on the walk-in or booking, so the server can learn where the visit ended. */
    triageId?: string;
  } | null;
  triageBusy: boolean;
  tab: "now" | "future";
  visit: Visit | null;
  future: FutureHold | null;
  /** Coupon codes the clerk presented. They travel with the quote AND the invoice or the money disagrees. */
  coupons: string[];
  attributionCode: string;
  issued: WireIssueInvoiceResult | null;
  tender: TenderMode | null;
  /**
   * A NON-CASH TENDER IS TWO ACTS, NOT ONE, AND THE SERVER IS WHY.
   *
   * `invoices.ts:761` refuses any tender other than cash whose `refText` is blank —
   * `tender_ref_required`, "a upi tender needs a settlement reference" — because the reconciliation
   * upload matches a bank statement row to a receipt BY that reference (`recon.ts:159`). So UPI and
   * CARD arm first and settle second; CASH is still one key, which is the artifact's "one key
   * settles" for the tender it was drawn for. Measured against the running server, not assumed: the
   * first version of this screen sent no reference and every UPI collection was refused.
   */
  armedTender: TenderMode | null;
  tenderRef: string;
  /** Rupees this desk has taken since the screen was opened — the drawer, as this session moved it. */
  takenPaise: number;
  log: LogLine[];
  /** What is in flight, named, so a button can say what it is waiting for rather than just spin. */
  busy: string | null;
  error: string | null;
  overlay: Overlay;
  /**
   * FD-27 — WHICH ENCOUNTER the papers sheet is showing. A separate field rather than a variant of
   * `overlay` because it outlives the sheet being closed and reopened, and because the sheet is
   * opened from a HISTORY row — a visit that is not the one in hand, and therefore not derivable
   * from `s.visit`. Null means "the visit in hand", which is what the dock's own entry opens.
   */
  /** Owner 2026-10-05 — `visit` is the history row the card was opened from (its header and whether it may move). */
  papersFor: { encounterId: string; when: string | null; visit?: WireTimelineItem } | null;
  drawer: boolean;
  answer: string | null;
  /** Wall-clock ms the person arrived at the desk — the "2 min at desk" figure on the done stage. */
  startedAt: number | null;
};

export function emptySession(): Session {
  return {
    stage: "find", query: "", preview: null, person: null, enrolling: false, form: EMPTY_FORM, duplicates: null,
    photo: null,
    complaint: "", triage: null, triageBusy: false, tab: "now", visit: null, future: null,
    coupons: [], attributionCode: "", issued: null, tender: null, armedTender: null, tenderRef: "", takenPaise: 0,
    log: [], busy: null, error: null, overlay: null, papersFor: null, drawer: false, answer: null, startedAt: null,
  };
}

/**
 * ═══ WHAT THE STAGES ARE ALLOWED TO DO ═══
 *
 * Every server write this screen performs is named here and implemented once, in the shell. A stage
 * component cannot reach `api()`: that is the property that makes the log total (§5 — everything
 * the desk does lands in it) and it is why RC-3's CRITICALs are structurally harder to write here —
 * the assembly's decisions are functions with names rather than JSX conditions.
 */
export type DeskApi = {
  s: Session;
  patch: (next: Partial<Session>) => void;
  /**
   * FD-26 — WHICH CHAIR THIS MOUNT IS. Not session state: the session is what the clerk is doing,
   * the seat is who they are. It never changes for the life of a mount, and `"counter"` — the
   * default everywhere — is the identity that keeps Desk One what it was.
   */
  seat: Seat;
  /**
   * #1212 — the desk is drawn one column wide (≤ 900px, the same `useMedia` that adds `.d1-body.phone`).
   * The find stage reads it: on a phone the preview opens under a tapped row, never by itself.
   */
  phone: boolean;
  lane: Lane;
  /** Server reads the whole screen shares. Undefined while loading, never invented. */
  departments: WireDepartment[];
  summaries: WireDoctorSummary[];
  /** The board, grouped by department and ordered by the shortest open line. */
  queues: DeptQueue[];
  /** 20-U U7 — the roster unit(s) holding each OPD department's clinic today, by OPD department id. */
  opdUnits: ReadonlyMap<string, readonly WireOpdUnit[]>;
  /** 2026-10-04 (owner) — "Unit I", "Guest Faculty": what the desk writes beside a doctor's name (`useDoctorLabel`). */
  doctorLabel: (doctor: { userId: string; designation?: string | null }) => string | null;
  quote: WireFeeQuote | null;
  /** The live bill, folded off the server's own priced draft — never re-added on the client. */
  bill: { lines: BillLine[]; totalPaise: number; free: boolean };
  /** Today, as an IST calendar date. One value for every read on the screen. */
  serviceDate: string;
  quoteError: string | null;
  recognition: WireRecognition | null;
  cashSession: { open: boolean; floatPaise: number } | null;
  dayStats: { label: string; value: string }[];
  clerkName: string;
  waiting: number;
  canSetFlow: boolean;
  /** FD-14 — what this patient already owes, before today's figure is quoted. 0 when clear. */
  duesPaise: number;
  duesCount: number;

  /** THE MONEY IS TAKEN — settled, credit-extended, a free visit, or a fee already on a live invoice. */
  moneyTaken: boolean;

  /**
   * DESK-FIXES A/B — today's un-ended visits for the person in hand, each with its fee quote on the
   * seats that take money (null while loading, and always null on a seat that does not).
   */
  openVisits: { visit: OpenVisit; quote: WireFeeQuote | null }[];
  /** Put one of `openVisits` in hand and go to its bill — opens nothing on the server. */
  adoptVisit: (encounterId: string) => void;

  note: (text: string, kind?: LogLine["kind"]) => void;
  hold: (person: Person) => void;
  startEnrolment: () => void;
  enrol: (acknowledgeDuplicates?: boolean) => Promise<void>;
  runTriage: (text: string) => void;
  assign: (departmentId: string, doctorId: string | null) => Promise<void>;
  unassign: () => void;
  /** `tele` is the booking's "how" (owner 2026-10-09): absent for an in-person booking, the number for a tele-call. */
  holdFutureSlot: (doctorId: string, slot: WireSlot, departmentName: string, doctorName: string, tele?: { mode?: "tele"; telePhone?: string }) => Promise<void>;
  presentCoupon: (code: string) => void;
  presentSlip: (code: string) => void;
  /** `ref` is REQUIRED by the server for anything but cash; the bill stage arms and then calls. */
  settle: (via: TenderMode | "free", ref?: string) => Promise<void>;
  /** FD-15 — the corrections a counter actually makes, age above all. Class I changes carry a reason. */
  amend: (patch: {
    /* FD-23 close review — `null` REMOVES the number; `""` is not a value the server's
       `phoneField.nullable().optional()` accepts, and sending it 400'd the whole amendment. */
    phone?: string | null; addressLine?: string;
    name?: string; sex?: "male" | "female" | "other"; dob?: string; dobEstimated?: boolean;
    administrativeGender?: "male" | "female" | "other";
    reasonClass?: string;
  }) => Promise<void>;
  /**
   * FD-15 — send the patient back to the appointment stage with the current seating ABANDONED on
   * the server. Refused once money has been taken: that is a credit note, not a desk correction.
   */
  changeDoctor: (reason: string) => Promise<void>;
  /**
   * Owner 2026-10-05 — "Wrong department — move patient": the server abandons this visit and opens
   * one in `departmentId` with `doctorId`, in one act. `null` when it moved; otherwise the refusal,
   * for the panel to show beside its own button.
   */
  moveDepartment: (departmentId: string, doctorId: string, reason: string, tenders?: WireMoveTender[]) => Promise<string | null>;
  /**
   * FD-18 — correct a misread visit type (the owner's billing override). Not a discount: the fee
   * quote re-derives from the corrected type, so a revisit is free because it IS a revisit.
   */
  reclassify: (visitType: "new" | "revisit" | "renewal", reason: string) => Promise<void>;
  setLane: (lane: Lane) => Promise<void>;
  /** Leaves the desk for `/billing/session` — the float is counted, so it is not an inline act. */
  openDrawer: () => void;
  clearDesk: () => void;
  ask: (question: string) => void;
  goto: (stage: Stage) => void;
  /**
   * FD-14 — set or clear the held face. When a patient is already in hand it uploads immediately;
   * during enrolment it only holds, because there is no UHID to upload against yet.
   */
  setPhoto: (dataUrl: string | null) => void;
};

const DeskContext = createContext<DeskApi | null>(null);
export const DeskProvider = DeskContext.Provider;

export function useDesk(): DeskApi {
  const ctx = useContext(DeskContext);
  if (ctx === null) throw new Error("useDesk outside DeskProvider");
  return ctx;
}

/**
 * FD-27 — the same shape `usePatientInHandOptional` and `usePaletteOptional` already have, and
 * added for the same reason: `papers.tsx` is mounted BOTH inside Desk One and inside
 * `billing-counter.tsx`, which has no `DeskProvider` above it. A component shared across that seam
 * must be able to ask whether it has a desk instead of throwing at the one seat that has none.
 */
export function useDeskOptional(): DeskApi | null {
  return useContext(DeskContext);
}

/**
 * ═══ FD-12 — HOW OLD IS THIS PERSON, from whichever of the two boxes the clerk used ═══
 *
 * One function because the answer drives something that must not be got twice-differently: whether
 * the guardian block is required. Returns null when the clerk has told us nothing, and null is NOT
 * treated as a minor — the server takes the same position (its rule "binds only on data it has"),
 * and a desk that demanded a guardian for every unknown age would be unusable for the adults who
 * cannot recall a birth year.
 */
export function formAgeYears(f: Pick<Form, "age" | "dob" | "ageMode">): number | null {
  if (f.ageMode === "age") {
    const read = parseAgeOrDob(f.age);
    return read?.kind === "age" ? read.years : null;
  }
  const d = new Date(f.dob);
  if (Number.isNaN(d.getTime())) return null;
  const now = new Date();
  let years = now.getUTCFullYear() - d.getUTCFullYear();
  const monthDiff = now.getUTCMonth() - d.getUTCMonth();
  if (monthDiff < 0 || (monthDiff === 0 && now.getUTCDate() < d.getUTCDate())) years -= 1;
  return years >= 0 && years <= 130 ? years : null;
}

/*
  ONE BOX, AGE OR DATE OF BIRTH (owner 2026-10-01) — `parseAgeOrDob` lives in
  packages/contracts/src/desk-counter.ts since 2026-10-06; the phone's registration reads the same box.
*/
export { parseAgeOrDob, ageReadingText, agePartsOf } from "../../../../../packages/contracts/src/desk-counter";
export type { AgeOrDob } from "../../../../../packages/contracts/src/desk-counter";
/**
 * The box's text for a form that already holds an age or a date of birth (a prefill, an ABHA). An
 * age is kept as `ageReadingText` writes it — `34`, or `3m` / `1y 6m` for a baby — so it reads back.
 */
export function ageOrDobText(f: Pick<Form, "age" | "dob" | "ageMode">): string {
  if (f.ageMode !== "dob") return f.age;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(f.dob);
  return m === null ? "" : `${m[3]!}/${m[2]!}/${m[1]!}`;
}

/** MAJORITY_AGE_YEARS on the server. A known minor needs a guardian; an unknown age does not. */
export const MAJORITY_AGE = 18;

export function formNeedsGuardian(f: Pick<Form, "age" | "dob" | "ageMode">): boolean {
  const years = formAgeYears(f);
  return years !== null && years < MAJORITY_AGE;
}

/**
 * ═══ FD-25 — THE REGISTRATION BODY, BUILT IN ONE PLACE ═══
 *
 * This was 90 lines inside `desk-one.tsx`'s `enrol` callback, which was fine while exactly one
 * screen registered a patient. Three seats register a patient, so the mapping from what a clerk
 * typed to what `POST /patients` receives becomes a thing that can DISAGREE WITH ITSELF — and the
 * two defects below are what that looks like when it does. It is a pure function of the form, so
 * it is testable without a screen, which is how both of them are now pinned.
 *
 * ═══ WHAT MOVING IT FIXED ═══
 *
 * 1. `isConfidential` WAS A HARD 400 AT THE COUNTER. `registration.ts` refuses
 *    `alias_required` when the flag arrives with no alias; `desk-one.tsx` sent
 *    `...(f.isConfidential ? { isConfidential: true } : {})` and never sent an alias, and
 *    `WireRegisterBody` did not declare the field, so no compiler could point at it. Every clerk
 *    who ticked that box got a refusal with no way to satisfy it. The alias now travels, and the
 *    screen asks for one before it lets the box be ticked.
 *
 * 2. THE GUARDIAN'S FOUR AUTHORITIES WERE NEVER SENT. The server accepts and stores all four; no
 *    caller has ever supplied one, so every guardian on file holds the column defaults — and the
 *    defaults disagree with the signed-off design (`consents` defaults TRUE, `dsr` FALSE; the
 *    artboard says messages+bills ON, consents+records OFF). They now travel explicitly on every
 *    registration, because a DPDP §9 authority decided by a column default is a decision nobody made.
 *
 * ═══ THE RULE THIS FUNCTION KEEPS ═══
 *
 * FD-12: A BLANK BOX IS AN OMITTED KEY, NEVER AN EMPTY STRING. Posting `""` is a different claim
 * from saying nothing — zod's `.max()` accepts it, the column holds an empty string, and "the clerk
 * left this blank" and "the clerk answered nothing" stop being distinguishable in the master
 * forever after. Every optional field below is spread in only when it has a value.
 */
export function registerBodyOf(
  f: Form,
  opts: { acknowledgeDuplicates?: boolean } = {},
): WireRegisterBody {
  const t = (v: string): string => v.trim();
  const opt = (key: string, v: string): Record<string, string> => (t(v) === "" ? {} : { [key]: t(v) });
  const age = parseAgeOrDob(f.age);
  const income = Number.parseInt(f.monthlyIncome, 10);
  return {
    name: t(f.name),
    sex: f.sex as "male" | "female" | "other",
    ...(f.phone.replace(/\s/g, "") === "" ? {} : { phone: f.phone.replace(/\s/g, "") }),
    /*
      ONE OF THE TWO, NEVER BOTH — the server refuses `dob_or_age` outright. `ageMode` is what the
      clerk picked, so it is what decides, rather than "whichever box happens to be filled".
    */
    ...(f.ageMode === "dob"
      ? opt("dob", f.dob)
      : (age?.kind === "age" ? ageBodyOf(age) : {})),
    ...opt("addressLine", f.address),
    ...(f.altPhone.replace(/\s/g, "") === "" ? {} : { altPhone: f.altPhone.replace(/\s/g, "") }),
    ...opt("title", f.title),
    ...opt("fatherHusbandName", f.fatherHusbandName),
    ...opt("maritalStatus", f.maritalStatus),
    ...opt("bloodGroup", f.bloodGroup),
    ...(f.language === "" ? {} : { language: f.language }),
    ...opt("district", f.district),
    ...opt("stateName", f.stateName),
    ...opt("pincode", f.pincode),
    /*
      A RECORDED ABHA IS `self_declared` AND THE SCREEN CANNOT SAY OTHERWISE. Only ABDM answering
      may move it to `verified` — ABDM S1: even an ABHA ABDM has just confirmed (`abdmLink`) travels
      as `self_declared` here, and `enrol` links it once the UHID exists, which is where the server
      stamps it.
    */
    ...(t(f.abhaNumber) === "" && t(f.abhaAddress) === ""
      ? {}
      : {
        ...opt("abhaNumber", f.abhaNumber),
        ...opt("abhaAddress", f.abhaAddress),
        abhaVerificationStatus: "self_declared" as const,
      }),
    ...opt("nationality", f.nationality),
    ...opt("nationalIdType", f.nationalIdType),
    ...opt("nationalIdMasked", f.nationalIdNumber),
    ...opt("religion", f.religion),
    ...opt("occupation", f.occupation),
    ...(Number.isFinite(income) && income >= 0 ? { monthlyIncomePaise: income * 100 } : {}),
    ...opt("legacyUhid", f.legacyUhid),
    /*
      THE ALIAS TRAVELS WITH THE FLAG OR NEITHER TRAVELS. `alias_required` is thrown on exactly this
      pair, so sending the flag alone is a guaranteed refusal — which is what shipped. Sending an
      alias without the flag would be the opposite error: a public name recorded for a record that
      is not sealed. They are one fact and they move together.
    */
    ...(f.isConfidential
      ? { isConfidential: true, ...opt("alias", f.alias), ...(f.sensitiveContext ? { sensitiveContext: true } : {}) }
      : {}),
    ...(f.promotionalOptIn ? { promotionalOptIn: true } : {}),
    ...opt("referredBySource", f.referredBySource),
    ...opt("referredByName", f.referredByName),
    ...(f.referredByPhone.replace(/\s/g, "") === "" ? {} : { referredByPhone: f.referredByPhone.replace(/\s/g, "") }),
    ...opt("referredBySpeciality", f.referredBySpeciality),
    ...(t(f.guardianName) === "" || f.guardianRelationship === ""
      ? {}
      : {
        guardian: {
          name: t(f.guardianName),
          relationship: f.guardianRelationship,
          ...(f.guardianPhone.replace(/\s/g, "") === "" ? {} : { phone: f.guardianPhone.replace(/\s/g, "") }),
          ...(f.guardianIdType === "" ? {} : { idType: f.guardianIdType as "aadhaar" | "pan" | "voter_id" | "other" }),
          // last-4 only, and the server truncates whatever arrives regardless
          ...(t(f.guardianIdNumber) === "" ? {} : { idNumberMasked: t(f.guardianIdNumber).replace(/\D/g, "").slice(-4) }),
          /* All four ALWAYS, never a default — see the type's own comment for why. */
          authorityMessages: f.guardianAuthorityMessages,
          authorityBills: f.guardianAuthorityBills,
          authorityConsents: f.guardianAuthorityConsents,
          authorityDsr: f.guardianAuthorityRecords,
        },
      }),
    /* Only coverages the clerk actually filled in — an untouched blank row is not an entitlement. */
    ...(() => {
      const filled = f.coverages.filter((c) =>
        t(c.payerName) !== "" || t(c.policyNumber) !== "" || t(c.cardNumber) !== ""
        || t(c.beneficiaryId) !== "" || t(c.employeeId) !== "" || t(c.tpaName) !== "");
      return filled.length === 0 ? {} : {
        coverages: filled.map((c) => ({
          kind: c.kind,
          verificationStatus: c.verificationStatus,
          ...opt("payerName", c.payerName),
          ...opt("tpaName", c.tpaName),
          ...opt("policyNumber", c.policyNumber),
          ...opt("cardNumber", c.cardNumber),
          ...opt("beneficiaryId", c.beneficiaryId),
          ...opt("employeeId", c.employeeId),
          ...opt("planClass", c.planClass),
          ...opt("validFrom", c.validFrom),
          ...opt("validTo", c.validTo),
        })),
      };
    })(),
    ...(opts.acknowledgeDuplicates === true ? { acknowledgedDuplicates: true } : {}),
  };
}
